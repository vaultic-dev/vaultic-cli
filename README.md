# @vaultic-dev/cli

Command-line client for [Vaultic](https://vaultic.dev) — encrypted, versioned secrets management
with environment inheritance, rotation, and audit logging. This package installs the `vaultic`
binary; it talks to a Vaultic server over the REST API and never handles crypto itself beyond
decrypting values already fetched over the wire.

This repo holds the CLI only. The server, web app, and the rest of Vaultic live in the main
[vaultic-dev/open-vaultic](https://github.com/vaultic-dev/open-vaultic) repo.

## Install

```bash
npm install -g @vaultic-dev/cli
vaultic --help
```

Requires Node.js >= 20. You'll also need a Vaultic server to talk to — either
[vaultic.dev](https://vaultic.dev)'s hosted service, or your own self-hosted instance (see the
[main repo README](https://github.com/vaultic-dev/open-vaultic#readme) for self-hosting
instructions).

## Quick start

```bash
vaultic login                      # opens a browser to approve the login (--no-browser for the
                                    # email/password prompt, --token to paste one; add --otp <code>
                                    # on an account with two-factor authentication)
vaultic init                       # interactive: pick/create workspace -> project -> default env
                                    # writes .vaultic.yaml in the current directory

vaultic secrets set FOO bar        # stored encrypted server-side, versioned
vaultic secrets list               # masked by default
vaultic secrets list --reveal      # explicit reveal, audited separately from list/read

vaultic secrets set HOST db.internal --path /db   # inside a folder of the environment
vaultic secrets get /db/HOST --reveal

vaultic run -- printenv FOO        # injects secrets as env vars into the subprocess -> "bar"
vaultic run --mount .env -- npm run dev   # also serves .env from memory, never written to disk
vaultic export                     # writes .env (dotenv format) with a checksum header
vaultic status                     # compares local .env vs the server
vaultic sync                       # pulls latest values, regenerates .env, runs post_sync hook
```

By default, `vaultic --server <url>` (or the `VAULTIC_API_URL` env var) points at your server;
otherwise it defaults to `http://localhost:4000`.

## Command reference

| Group | Commands |
|---|---|
| Auth | `login`, `logout`, `whoami` |
| Project setup | `init` (writes `.vaultic.yaml`) |
| Secrets | `secrets list/get/set/delete/history/rollback/rename/rotate/retire/substitute`, `secrets override set/clear`, `rotation-providers` |
| Folders | `folders list/create/move/delete`, `folders imports list/add/remove`; `--path <folder>` on `secrets …`, `run`, `mount`, `import`, `env diff/promote`; `--folder <folder>` on `export`, `status`, `sync`, `push`; `--recursive` and `--flatten` to read several folders at once |
| Local file sync | `run`, `mount`, `export`, `import`, `status`, `sync` |
| Offline cache | `cache list/clear`, `--offline auto/never/only` on `run`, `export` and `secrets substitute` |
| Environments | `env list/create/duplicate/diff/promote/lock/unlock/proposals/approve/reject` |
| Environment history & restore | `env history`, `env restore --at/--snapshot`, `env snapshot create/list/rm`, `env diff <env> --at` |
| Workspace | `workspace invite/invites/revoke-invite/members/set-role/remove-member/accept-invite` (`set-role <email> --custom <role>` for a custom role) |
| Custom roles | `workspace roles list/show/permissions/create/delete` |
| Access grants | `access grant/list/revoke` (`access grant --expires 8h` for a temporary grant, `--env <env> --path <folder>` for one folder, `--custom-role <role>` for a custom role) |
| Time-bound access requests | `access request/requests/approve/deny/cancel/end/extend/review`, `access policy list/set/delete` |
| Service tokens | `tokens create/list/revoke` |
| Sharing | `share <key>` — one-time/limited-view unauthenticated link |
| Webhooks | `webhooks create/list/delete/deliveries` |
| Audit streaming | `audit-streams list/add/test/replay/pause/resume/deliveries/remove` (Splunk HEC, Datadog, S3, syslog/TLS, Sentinel, Sumo Logic, HTTPS) |
| Third-party push | `push github`, `push vercel` |
| Git integration | `git-integration setup/show/remove` — ephemeral preview environments |

Run `vaultic <command> --help` for a command's full options.

## Development

```bash
npm install
npm run dev -- --help    # run from source via tsx, no build step
npm run build             # bundles to dist/index.js (tsup)
npm test
npm run typecheck
```

Releasing (maintainers): `node scripts/release.mjs [patch|minor|major]` bumps the version,
commits, tags, and pushes to `main`. That push runs the single pipeline in
`.github/workflows/ci.yml` — typecheck/build/test on every push and PR, plus (only on this kind
of push to `main`) a publish-to-npm step via OIDC trusted publishing.

## Links

- [Vaultic homepage](https://vaultic.dev)
- [Full documentation, deployment guide, and security model](https://github.com/vaultic-dev/open-vaultic#readme)
- [Changelog](https://github.com/vaultic-dev/open-vaultic/blob/main/CHANGELOG.md)
- [Issues](https://github.com/vaultic-dev/vaultic-cli/issues)

## License

[Apache 2.0](LICENSE)
