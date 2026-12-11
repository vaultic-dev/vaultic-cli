import prompts from "prompts";
import type { AuthResponse } from "../shared/index.js";
import { ApiClient, ApiError } from "../lib/api.js";
import {
  saveCredentials,
  loadCredentials,
  clearCredentials,
  listProfiles,
  useProfile,
  resolveProfile,
  DEFAULT_SERVER_URL,
} from "../lib/credentials.js";
import { browserLogin } from "../lib/browser-login.js";

export async function loginCommand(opts: {
  token?: string;
  server?: string;
  email?: string;
  password?: string;
  browser?: boolean;
  profile?: string;
  otp?: string;
}) {
  // Bound to the hosted Vaultic instance by default — no prompt, no config needed. Self-hosters
  // can still point elsewhere via VAULTIC_API_URL or --server; neither is prompted for.
  const serverUrl = opts.server ?? process.env.VAULTIC_API_URL ?? DEFAULT_SERVER_URL;
  const profileSuffix = opts.profile ? ` (profile: ${opts.profile})` : "";

  if (opts.token) {
    // Simple token-paste flow (service token, or a personal session token obtained elsewhere).
    saveCredentials({ serverUrl, token: opts.token }, opts.profile);
    console.log(`Saved credentials for ${serverUrl}${profileSuffix}`);
    return;
  }

  // Default: open a browser and wait for the web app to approve the login (see
  // lib/browser-login.ts). Passing --email/--password/--no-browser opts into the
  // non-interactive/headless path below instead.
  if (!opts.email && !opts.password && opts.browser !== false) {
    const res = await browserLogin({ serverUrl });
    saveCredentials({ serverUrl, token: res.token, email: res.user.email }, opts.profile);
    console.log(`Logged in as ${res.user.email}${profileSuffix}`);
    return;
  }

  const email = opts.email ?? (await prompts({ type: "text", name: "email", message: "Email" })).email;
  const password =
    opts.password ?? (await prompts({ type: "password", name: "password", message: "Password" })).password;
  if (!email || !password) {
    throw new Error("Email and password are required.");
  }

  const api = new ApiClient({ serverUrl, token: "" });
  let first: AuthResponse | MfaChallenge;
  try {
    first = await api.post<AuthResponse | MfaChallenge>("/auth/login", { email, password });
  } catch (err) {
    if (err instanceof ApiError && err.status === 401) {
      console.error("No account found or wrong password. Accounts are created via GitHub — run `vaultic login` without --email/--password.");
      process.exit(1);
    }
    throw err;
  }
  // Outside the try above: a rejected two-factor code is its own error, not "wrong password".
  const res = "mfaRequired" in first && first.mfaRequired ? await completeTwoFactor(api, first, opts.otp) : (first as AuthResponse);
  saveCredentials({ serverUrl, token: res.token, email: res.user.email }, opts.profile);
  console.log(`Logged in as ${res.user.email}${profileSuffix}`);
}

/** What `/auth/login` returns instead of a session when the account has two-factor
 *  authentication on — redeem `challengeToken` with a code at `/auth/mfa/verify`. */
interface MfaChallenge {
  mfaRequired: true;
  challengeToken: string;
  expiresIn: number;
}

/**
 * Second step of an email/password login on an account with two-factor authentication: `--otp`
 * when given (scripts), otherwise an interactive prompt that allows a few retries. A recovery
 * code works anywhere a 6-digit code does. The browser flow (`vaultic login` with no flags)
 * needs none of this — 2FA happens in the web app before it approves the CLI.
 */
async function completeTwoFactor(api: ApiClient, challenge: MfaChallenge, otp: string | undefined): Promise<AuthResponse> {
  const verify = (code: string) =>
    api.post<AuthResponse & { method: string; recoveryCodesRemaining: number }>("/auth/mfa/verify", {
      challengeToken: challenge.challengeToken,
      code,
    });

  const report = (res: { method: string; recoveryCodesRemaining: number }) => {
    if (res.method === "recovery_code") {
      console.error(
        `Signed in with a recovery code — ${res.recoveryCodesRemaining} left. Generate new ones from your account page if you're running low.`
      );
    }
  };

  if (otp) {
    const res = await verify(otp.trim());
    report(res);
    return res;
  }

  if (!process.stdin.isTTY) {
    throw new Error(
      "This account has two-factor authentication on. Pass --otp <code> (from your authenticator app, or a recovery code), or run `vaultic login` without --email/--password to sign in through your browser."
    );
  }

  for (;;) {
    const { code } = await prompts({
      type: "text",
      name: "code",
      message: "Two-factor code (or a recovery code)",
      validate: (v: string) => (v && v.trim().length >= 6 ? true : "Enter the 6-digit code from your authenticator app"),
    });
    if (!code) throw new Error("Login cancelled.");
    try {
      const res = await verify(String(code).trim());
      report(res);
      return res;
    } catch (err) {
      // A wrong code with tries left: ask again. Anything else (expired/burned challenge,
      // lockout) ends the attempt with the server's own message.
      const remaining = err instanceof ApiError ? err.details?.attemptsRemaining : undefined;
      if (err instanceof ApiError && err.status === 401 && typeof remaining === "number" && remaining > 0) {
        console.error(`${err.message} (${remaining} ${remaining === 1 ? "try" : "tries"} left)`);
        continue;
      }
      throw err;
    }
  }
}

export async function logoutCommand(opts: { profile?: string } = {}) {
  const profile = resolveProfile(opts.profile);
  clearCredentials(opts.profile);
  console.log(`Logged out (profile: ${profile}).`);
}

export async function whoamiCommand(opts: { profile?: string } = {}) {
  const profile = resolveProfile(opts.profile);
  const creds = loadCredentials(opts.profile);
  if (!creds) {
    console.log(`Not logged in (profile: ${profile}).`);
    return;
  }
  if (creds.workload) {
    // Nothing to call /auth/me with — this profile holds no credential, just a pointer to the
    // provider each command exchanges the runtime's OIDC token against.
    const scope = creds.workload.workspace ? ` in workspace "${creds.workload.workspace}"` : "";
    console.log(
      `Authenticating as a workload against provider "${creds.workload.provider}"${scope} ` +
        `(${creds.serverUrl}) [profile: ${profile}]`
    );
    console.log("Run `vaultic workload-identity test` to see which trust rule currently matches.");
    return;
  }
  if (creds.token.startsWith("sht_")) {
    console.log(`Authenticated with a service token against ${creds.serverUrl} (profile: ${profile})`);
    return;
  }
  const api = new ApiClient({ serverUrl: creds.serverUrl, token: creds.token });
  const me = await api.get<{ email: string; name: string }>("/auth/me");
  console.log(`${me.name} <${me.email}> (${creds.serverUrl}) [profile: ${profile}]`);
}

export async function profileListCommand() {
  const profiles = listProfiles();
  if (profiles.length === 0) {
    console.log("No saved profiles. Run `vaultic login --profile <name>` to create one.");
    return;
  }
  for (const p of profiles) {
    console.log(`${p.active ? "* " : "  "}${p.name}${p.email ? ` <${p.email}>` : ""} (${p.serverUrl})`);
  }
}

export async function profileUseCommand(name: string) {
  useProfile(name);
  console.log(`Switched to profile "${name}".`);
}
