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
  try {
    const res = await api.post<AuthResponse>("/auth/login", { email, password });
    saveCredentials({ serverUrl, token: res.token, email: res.user.email }, opts.profile);
    console.log(`Logged in as ${res.user.email}${profileSuffix}`);
  } catch (err) {
    if (err instanceof ApiError && err.status === 401) {
      console.error("No account found or wrong password. Accounts are created via GitHub — run `vaultic login` without --email/--password.");
      process.exit(1);
    }
    throw err;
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
