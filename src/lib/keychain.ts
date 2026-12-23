import { spawnSync } from "node:child_process";

/** Holds the offline cache's data keys in the OS keychain, through the tool each OS ships with so
 *  the CLI needs no native dependency: `security` (macOS), `secret-tool` (Linux, libsecret) and
 *  PowerShell + Credential Manager (Windows). Keys go over stdin/stdout, never on a command line. */

const SERVICE = "dev.vaultic.cli";
/** Long enough to answer an "unlock your keyring" prompt. */
const TIMEOUT_MS = 30_000;

export class KeychainUnavailableError extends Error {
  constructor(detail: string) {
    super(`the OS keychain is not available (${detail})`);
  }
}

interface Result {
  status: number;
  stdout: string;
  stderr: string;
}

function exec(command: string, args: string[], input = ""): Result {
  const res = spawnSync(command, args, { input, encoding: "utf8", timeout: TIMEOUT_MS, windowsHide: true });
  if (res.error) {
    const code = (res.error as NodeJS.ErrnoException).code;
    throw new KeychainUnavailableError(code === "ENOENT" ? `${command} not found` : `${command}: ${code ?? res.error.message}`);
  }
  return { status: res.status ?? 1, stdout: res.stdout.trim(), stderr: res.stderr.trim() };
}

const failure = (command: string, res: Result) =>
  new KeychainUnavailableError(`${command}: ${res.stderr.split("\n")[0] || `exit code ${res.status}`}`);

interface Backend {
  get(account: string): string | null;
  set(account: string, secret: string): void;
  delete(account: string): void;
}

const macos: Backend = {
  get(account) {
    const res = exec("security", ["find-generic-password", "-s", SERVICE, "-a", account, "-w"]);
    if (res.status === 0) return res.stdout;
    if (res.status === 44) return null; // errSecItemNotFound
    throw failure("security", res);
  },
  set(account, secret) {
    // `-i` reads the command from stdin, which keeps the key out of `ps`.
    const res = exec("security", ["-i"], `add-generic-password -U -s ${SERVICE} -a ${account} -w ${secret}\n`);
    if (res.status !== 0) throw failure("security", res);
  },
  delete(account) {
    exec("security", ["delete-generic-password", "-s", SERVICE, "-a", account]);
  },
};

const linux: Backend = {
  get(account) {
    const res = exec("secret-tool", ["lookup", "service", SERVICE, "account", account]);
    if (res.status === 0) return res.stdout || null;
    if (!res.stderr) return null; // not found exits 1 silently
    throw failure("secret-tool", res);
  },
  set(account, secret) {
    const res = exec("secret-tool", ["store", "--label=Vaultic CLI offline cache", "service", SERVICE, "account", account], secret);
    if (res.status !== 0) throw failure("secret-tool", res);
  },
  delete(account) {
    exec("secret-tool", ["clear", "service", SERVICE, "account", account]);
  },
};

const WINDOWS_NOT_FOUND = 3;
/** Reads three lines from stdin: operation, credential name, secret. */
const WINDOWS_SCRIPT = `
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
Add-Type -TypeDefinition @'
using System;
using System.ComponentModel;
using System.Runtime.InteropServices;
using System.Text;
public static class VaulticCred {
  [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
  struct CREDENTIAL {
    public uint Flags; public uint Type; public string TargetName; public string Comment;
    public System.Runtime.InteropServices.ComTypes.FILETIME LastWritten;
    public uint CredentialBlobSize; public IntPtr CredentialBlob; public uint Persist;
    public uint AttributeCount; public IntPtr Attributes; public string TargetAlias; public string UserName;
  }
  [DllImport("advapi32.dll", EntryPoint = "CredWriteW", CharSet = CharSet.Unicode, SetLastError = true)]
  static extern bool CredWrite(ref CREDENTIAL credential, uint flags);
  [DllImport("advapi32.dll", EntryPoint = "CredReadW", CharSet = CharSet.Unicode, SetLastError = true)]
  static extern bool CredRead(string target, uint type, uint flags, out IntPtr credential);
  [DllImport("advapi32.dll", EntryPoint = "CredDeleteW", CharSet = CharSet.Unicode, SetLastError = true)]
  static extern bool CredDelete(string target, uint type, uint flags);
  [DllImport("advapi32.dll")]
  static extern void CredFree(IntPtr credential);
  const int NOT_FOUND = 1168;
  public static string Get(string target) {
    IntPtr p;
    if (!CredRead(target, 1, 0, out p)) {
      int error = Marshal.GetLastWin32Error();
      if (error == NOT_FOUND) return null;
      throw new Win32Exception(error);
    }
    try {
      CREDENTIAL c = (CREDENTIAL)Marshal.PtrToStructure(p, typeof(CREDENTIAL));
      byte[] blob = new byte[c.CredentialBlobSize];
      Marshal.Copy(c.CredentialBlob, blob, 0, blob.Length);
      return Encoding.UTF8.GetString(blob);
    } finally { CredFree(p); }
  }
  public static void Set(string target, string secret) {
    byte[] blob = Encoding.UTF8.GetBytes(secret);
    IntPtr p = Marshal.AllocHGlobal(blob.Length);
    try {
      Marshal.Copy(blob, 0, p, blob.Length);
      CREDENTIAL c = new CREDENTIAL();
      c.Type = 1; c.TargetName = target; c.UserName = "vaultic"; c.Persist = 2;
      c.CredentialBlob = p; c.CredentialBlobSize = (uint)blob.Length;
      if (!CredWrite(ref c, 0)) throw new Win32Exception(Marshal.GetLastWin32Error());
    } finally { Marshal.FreeHGlobal(p); }
  }
  public static void Delete(string target) { CredDelete(target, 1, 0); }
}
'@
$op = [Console]::In.ReadLine()
$target = [Console]::In.ReadLine()
if ($op -eq 'get') {
  $value = [VaulticCred]::Get($target)
  if ($null -eq $value) { exit ${WINDOWS_NOT_FOUND} }
  [Console]::Out.Write($value)
} elseif ($op -eq 'set') {
  [VaulticCred]::Set($target, [Console]::In.ReadLine())
} else {
  [VaulticCred]::Delete($target)
}
`;

function powershell(op: "get" | "set" | "delete", account: string, secret = ""): Result {
  const encoded = Buffer.from(WINDOWS_SCRIPT, "utf16le").toString("base64");
  return exec(
    "powershell.exe",
    ["-NoProfile", "-NonInteractive", "-EncodedCommand", encoded],
    `${op}\n${SERVICE}/${account}\n${secret}\n`
  );
}

const windows: Backend = {
  get(account) {
    const res = powershell("get", account);
    if (res.status === 0) return res.stdout;
    if (res.status === WINDOWS_NOT_FOUND) return null;
    throw failure("powershell", res);
  },
  set(account, secret) {
    const res = powershell("set", account, secret);
    if (res.status !== 0) throw failure("powershell", res);
  },
  delete(account) {
    powershell("delete", account);
  },
};

function backend(): Backend {
  if (process.platform === "darwin") return macos;
  if (process.platform === "win32") return windows;
  return linux;
}

const KEY_BYTES = 32;

/** The 32-byte key stored for `account`, or null when there is none. */
export function readKey(account: string): Buffer | null {
  const stored = backend().get(account);
  if (!stored) return null;
  const key = Buffer.from(stored, "base64");
  return key.length === KEY_BYTES ? key : null;
}

export function storeKey(account: string, key: Buffer): void {
  backend().set(account, key.toString("base64"));
  // `security -i` can report success for a command that failed, so check.
  if (!readKey(account)?.equals(key)) throw new KeychainUnavailableError("it did not keep the key");
}

/** Best effort: a leftover key is useless without its cache file. */
export function deleteKey(account: string): void {
  try {
    backend().delete(account);
  } catch {
    // no keychain, so no key either
  }
}
