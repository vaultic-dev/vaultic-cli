import { spawn } from "node:child_process";

export interface BrowserLoginResult {
  token: string;
  user: { id: string; email: string; name: string };
}

export interface BrowserLoginOptions {
  serverUrl: string;
  /** Milliseconds to wait for approval before giving up (capped by the server's own expiry). */
  timeoutMs?: number;
  /** Test hook: called with the code/URL that would normally be printed and opened in a
   *  browser, instead of actually doing either. */
  onCode?: (info: { userCode: string; verificationUri: string }) => void;
}

interface DeviceCodeInit {
  deviceCode: string;
  userCode: string;
  expiresIn: number;
  interval: number;
}

type DevicePollResult =
  | { status: "pending" }
  | { status: "expired" }
  | { status: "approved"; token: string; user: BrowserLoginResult["user"] };

/** Best-effort cross-platform browser launch -- no dependency needed for this. If it fails
 *  (headless box, unknown platform), the caller has already printed the code and URL to use
 *  by hand. */
export function openInBrowser(url: string): void {
  try {
    const platform = process.platform;
    const [cmd, args] =
      platform === "darwin"
        ? ["open", [url]]
        : platform === "win32"
          ? ["cmd", ["/c", "start", '""', url]]
          : ["xdg-open", [url]];
    spawn(cmd, args, { stdio: "ignore", detached: true }).unref();
  } catch {
    // The code/URL are already printed to the terminal for the user to open manually.
  }
}

const DEFAULT_TIMEOUT_MS = 5 * 60 * 1000;

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/** Implements `vaultic login`'s default (browser) flow: a device-code exchange (RFC 8628-style,
 *  same shape as `gh auth login`) instead of a localhost callback server. The CLI asks the
 *  server for a code pair (see packages/server/src/routes/auth-cli.ts), prints/opens the short
 *  `userCode` for the user to approve from any browser, and polls until it's approved -- no
 *  network path back to the CLI's own host is required, so this works identically over SSH, in
 *  containers, or when the code is relayed to a completely different device. */
export async function browserLogin(opts: BrowserLoginOptions): Promise<BrowserLoginResult> {
  const { serverUrl, timeoutMs = DEFAULT_TIMEOUT_MS, onCode } = opts;

  const providers = await fetch(`${serverUrl}/auth/providers`)
    .then((res) => (res.ok ? (res.json() as Promise<{ webAppUrl?: string }>) : null))
    .catch(() => null);
  const webAppUrl = providers?.webAppUrl;
  if (!webAppUrl) {
    throw new Error(
      "This server doesn't support browser login (no webAppUrl from /auth/providers) -- use --email/--password or --token instead.",
    );
  }

  const initRes = await fetch(`${serverUrl}/auth/cli/device`, { method: "POST" });
  if (!initRes.ok) {
    throw new Error("Failed to start browser login -- try again, or use --email/--password or --token instead.");
  }
  const init = (await initRes.json()) as DeviceCodeInit;

  const verificationUri = `${webAppUrl}/cli-login`;
  const verificationUriComplete = `${verificationUri}?user_code=${encodeURIComponent(init.userCode)}`;

  if (onCode) {
    onCode({ userCode: init.userCode, verificationUri });
  } else {
    console.log(`First copy your code: ${init.userCode}`);
    console.log(`Then open ${verificationUri} in your browser to approve (Ctrl+C to cancel)…`);
    openInBrowser(verificationUriComplete);
  }

  const deadline = Date.now() + Math.min(timeoutMs, init.expiresIn * 1000);
  const intervalMs = Math.max(init.interval, 1) * 1000;

  while (Date.now() < deadline) {
    await sleep(intervalMs);

    let poll: DevicePollResult;
    try {
      const res = await fetch(`${serverUrl}/auth/cli/device/token`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ deviceCode: init.deviceCode }),
      });
      poll = (await res.json()) as DevicePollResult;
    } catch {
      continue; // transient network error -- retry on the next tick
    }

    if (poll.status === "approved") return { token: poll.token, user: poll.user };
    if (poll.status === "expired") {
      throw new Error("This login code expired or was already used. Run `vaultic login` again.");
    }
    // "pending" -- keep polling
  }

  throw new Error("Timed out waiting for browser login approval.");
}
