# DoeDesk

DoeDesk lets people use Claude, Codex and Gemini on confidential files without handing over client identities. It is for private knowledge work (lawyers, HR, compliance, finance, healthcare, founders): files are de-identified before an AI provider sees them, the agent is kept to the copy it was given, and answers and edits come back with the real values.

## DoeDesk is a fork of T3 Code

DoeDesk is an unofficial fork of [T3 Code](https://github.com/pingdotgg/t3code) by T3 Tools Inc. (Theo, Julius and their team), a minimal GUI for coding agents: a Node WebSocket server wraps provider CLIs and agents and serves web, desktop, and mobile clients. That architecture, and most of this file's engineering guidance, is theirs. `upstream` is pingdotgg/t3code, `origin` is accelerate-sa/doedesk, and work happens on the `doedesk` branch. DoeDesk is not affiliated with or endorsed by T3 Tools, Inc.

What DoeDesk adds or changes:

- **De-identification.** `packages/privacy-gateway` detects identifiers, masks or redacts them in a copy, keeps the mapping in a local vault, and restores real values in replies and written files. Read [privacy-isolation.md](docs/internals/privacy-isolation.md) before touching it.
- **Agent isolation.** Masked and Redacted chats run the provider under an operating-system sandbox on macOS, Linux and Windows, so it reads the copy and not the real folder.
- **Sealed documents.** A sealed file is read only by a worker on the user's own server or one DoeDesk Cloud hosts; the AI provider gets short answers, never the file.
- **Three offered providers.** Claude, Codex and Gemini (Antigravity). The other drivers stay in the tree, hidden; see [03_providers.md](docs/internals/03_providers.md).
- **Arabic and right-to-left first**, with serif typography (Redaction, Noto Naskh Arabic, and Thmanyah Serif in official builds only).
- **DoeDesk names.** The product is DoeDesk, the command is `doedesk`, the home directory is `~/.doedesk`.
- **DoeDesk Connect.** Remote access to a computer through DoeDesk's own relay (`infra/relay`) and a Cloudflare Tunnel, with the DoeDesk Cloud account as the only sign-in. It is opt-in; see [06_t3-connect.md](docs/internals/06_t3-connect.md).
- **Local releases.** Calendar versions, built on the maintainer's machines; see [doedesk-release.md](docs/operations/doedesk-release.md).

**DoeDesk Cloud** is the hosted account, detection, OCR and sealed-worker service (Saudi-hosted, no document content stored, self-hostable). Its server and the features for organizations live in other repositories; never add their code here.

**Licence.** DoeDesk is AGPL-3.0-or-later ([LICENSE](LICENSE), [NOTICE](NOTICE)), with a commercial licence available ([COMMERCIAL-LICENSE.md](COMMERCIAL-LICENSE.md)). The code that comes from T3 Code is MIT ([LICENSE.T3-Code-MIT](LICENSE.T3-Code-MIT)). Releases up to `v2026.11.1` were MIT. T3 Tools, Inc. owns the T3 names and logos ([TRADEMARK.md](TRADEMARK.md)); Accelerate Technology Establishment owns the DoeDesk name and logo. Use "T3 Code" in user-facing text only to say where the code comes from.

### What keeps the `t3` name

Renaming these would break compatibility or make every upstream merge conflict, so they stay:

- Workspace package names (`@t3tools/*`, and the server package `t3`, as in `vp run --filter t3`).
- Environment variables (`T3CODE_*`), MCP tool names (`t3_*`), RPC method strings, and `t3.json`.
- Git refs and branch prefixes DoeDesk writes in a user's repository (`refs/t3`, `t3/…`).
- File and symbol names inherited from T3 Code, the `t3code/*` lint rules, and the `test-t3-*` skills.
- **T3 Chat**, which is T3 Tools' service and keeps its name where the app talks to it.
- The dev home in a worktree (`.t3/`).

Everything a user reads or types is DoeDesk: write "DoeDesk" and `doedesk <command>` in new copy, CLI help, errors and docs.

## What we can never compromise on

### 1. Confidential data stays confidential

A message or file that cannot be checked is never given to the AI provider, and a tool that cannot be kept to a chat's files is never used silently. Fail closed. No change may weaken this, and no convenience outranks it.

### 2. Open at the core

DoeDesk's source is public under the AGPL, and the running app links to the source of its own version. Keep it that way.

### 3. Performance without compromise

T3 Code is fast and DoeDesk must stay fast. Regressions usually come from sending too much data over websockets, CSS animations causing GPU spikes, and lists that are hard to render. Make sure all changes are considerate of performance impact.

### 4. Remote ready

The websocket layer enables remote use: over the local network, Tailscale, or DoeDesk Connect (the tunnel solution, also in this repo). New features need to work there too.

### 5. Multi-surface

DoeDesk has 3 key app surfaces: **web**, **desktop**, and **mobile**.

**Web** is the React app, served locally through the `doedesk` command and shown inside the desktop app.

**Desktop** is the main surface most users install first. It's a full Electron app that bundles the server runner as well. The desktop app can also be used as the host server, allowing remote connections from the mobile app or another computer.

**Mobile** is a React Native app for both iOS and Android. It connects to a DoeDesk server to control work remotely.

### 6. Powerful without Developer mode

**DoeDesk stays powerful for technical users who are not developers, even with Developer mode off. Developer mode is the switch that turns DoeDesk back into T3 Code with the privacy features added: it adds only actual software-developer features.**

- **Behind Developer mode:** the terminal, git (source control, diffs, worktrees), pull requests and issues, simulators and devices, IDE integrations.
- **For everyone, by default:** anything powerful that is not code-only. That includes MCP servers and tools (`Settings → Tools`), Labs (except simulator pools and fast git worktrees), Connections and remote computers, Secrets, Usage metrics, Triage, Chat Details (computer, load, tasks), Read Aloud, and Phone setup.

When you add or merge a feature, ask whether only a programmer would use it. If not, it ships in non-developer mode, worded for a non-programmer. Never hide a feature behind Developer mode because it is advanced, or because its upstream copy assumes a developer.

## A note from Theo (T3 Code)

This guidance comes with the fork and DoeDesk keeps it.

I like ambitious ideas, simple systems, and software that feels obvious. Do not preserve complexity just because it already exists. Do not introduce machinery because it looks architecturally impressive. Understand the real constraint, then fight for the smallest model that makes the correct behavior unsurprising.

Channel both "measure twice, cut once" and "yagni". Fight scope creep. Try to honor the dev's intent in both a minimal and realistic fashion.

The rest of this document is meant to help you navigate the codebase and make changes effectively. Think of these instructions less as "hard rules", more as "good defaults". The developer's preferences should be able to override anything here.

Of note: Most DoeDesk contributions come from a coding agent running inside DoeDesk or T3 Code, often controlled remotely. This means you should be careful about accessing data, killing dev servers, and other things that may damage the instance that the contributor is using.

## Terminology

- **you** = the agent reading this file. **we / us / maintainers** = the people building DoeDesk. **user** = person working with AI tools in DoeDesk. **agent** = coding agent running inside DoeDesk.
- Domain terms (environment, project, thread, turn, provider, checkpoint, etc.): [00_glossary.md](docs/internals/00_glossary.md).

## The three ways to hurt yourself

1. **Killing by pattern.** Never `pkill -f`, `pgrep | kill`, or `kill` a PID you found by matching a name, path, or worktree string. Your own agent process has this worktree's path in its argv, and this machine runs several other dev servers at once. Kill only a PID you captured at spawn, or the owner of your port from `ss -H -ltnp` after confirming `/proc/<pid>/cwd` is your worktree.
2. **Writing to the live install.** `~/.doedesk/userdata` is the developer's real DoeDesk database, and `~/.t3/userdata` is the real T3 Code one when T3 Code is installed. Either may be in use while you work. Reading or copying from them is fine. Never start a server against them, never open them read-write, never clean them up.
3. **Baking in origins.** Never set `VITE_HTTP_URL` or `VITE_WS_URL` for dev. Dev is single-origin and Vite proxies `/api`, `/ws`, `/oauth`, and `/.well-known`. Setting them bakes localhost into the bundle and silently breaks every remote browser.

## Hit every surface

The most common defect in this repo is a change that works on the path you tested and is missing everywhere else. Before calling frontend work done, walk this list and say which entries applied:

- **Entry points.** Chat view, Settings, command palette, and keybindings. Fixing one is not fixing the feature.
- **Clients.** Web, desktop (Electron shell/IPC), and both mobile clients (`apps/mobile` React Native and `apps/mobile-nitro` Nitro UI). Shared logic lives in `packages/client-runtime`.
- **Providers.** Every provider adapter needs a decision, even if the decision is "not supported here".
- **Agents.** Capabilities a user triggers should be service methods reachable by MCP tools and scheduled tasks, not inline handler code.
- **Contracts.** Wire changes go in `packages/contracts` so server, web, mobile, and desktop follow.
- **Developer mode.** Say which side of the switch the feature sits on and check it there. Only code-only features go behind it; see [Powerful without Developer mode](#6-powerful-without-developer-mode).
- **Reverse states.** Every way in needs a way out and a way to see it (snooze/unsnooze, close/reopen). A one-way door is a bug.
- **Connection modes.** Local, remote/relay, and tunnel; multi-device and multi-environment.
- **Languages.** Translate user-facing copy in `apps/{web,mobile}/src/i18n/translations` (`vp run i18n:generate` / `vp run i18n:check`) and `apps/marketing/src/i18n`. See [14_i18n.md](docs/internals/14_i18n.md).
- **Docs.** Check whether the change makes existing guidance inaccurate. Follow [Documentation](#documentation).

## Dev servers and test data

See [00_development.md](docs/operations/00_development.md) for setup, ports, seeding (`vp run migrate-dev-db`), and [reusable dev auth](docs/operations/00_development.md#reusable-dev-credential). Agent-specific rules:

- **Worktree setup:** Wait while `.t3/setup-running` names a live PID; do not run `vp i` concurrently. If no `.t3/setup-*` marker exists, run `vp i` yourself.
- **Process lifecycle:** Start dev servers, Metro, and builds from your own shell so they exit with your session—never detach with `systemd-run`, `nohup`, `setsid`, or `tmux` unless asked. Stop background tasks with your harness's own stop (`vp` does not forward SIGTERM to child Vite/server processes).
- **Sharing (`vp run dev --share`):** Wait for `pairingUrl:` and hand the full URL to the user. Never wire `tailscale serve` by hand, open the URL yourself, or consume the user's one-time pairing link. Mint another with `node apps/server/src/bin.ts pair` if needed.
- **Test data:** Always copy in (never symlink) and refresh `statev2.sqlite`, not `state.sqlite`. Bring `secrets` / `settings.json` only if the flow under test needs them.
- **Extra checkouts:** Put `git worktree add` next to this worktree, not in `/tmp`, and remove it when done.
- **CI/CD & release builds:** Run builds locally on this Mac (macOS) and on the Windows PC via `ssh pc` (Windows/Linux). Do not rely on paid Blacksmith.sh hosted runners.

## Verifying

- Before you push, run `vp run check:changed`. **Do not run repo-wide checks** (`vp run -r test`) unless asked—CI owns the full suite.
- Iterate with `vp test run <files>` (add `-t "<name>"` for large files) and `vp run check <paths>` (format, lint, type errors and the Effect rules in one pass; without paths it checks the whole workspace in about a minute). Plain `vp lint` and `vp check` fail with an unknown `effecttsgo` plugin: only this script loads the Effect build of Oxlint. Run `node -e` snippets from the owning package (`effect` does not resolve from repo root).
- Proof of a fix is not automatically a permanent test: commit a new test only when it clears the keep bar in [15_testing.md](docs/internals/15_testing.md) (zero new tests is valid, and almost never add a new standalone test file for a single bug fix). Follow [15_testing.md](docs/internals/15_testing.md) for draining async work (no sleeps/polling), web browser tests (`await using screen = await render(...)`), and real-app [Scenarios](docs/internals/15_testing.md#scenarios) (`vp run scenarios:prove`).
- Give user-visible frontend changes one integrated pass in a real client: `test-t3-app` for web, `test-t3-mobile` for mobile (primary agent only; subagents do not launch dev servers). Inspect the rendered result and walk the flow as a user using the feature—checking layout, visual hierarchy, and ergonomics—and fix anything rough until you are satisfied before handing back. Use the free `Replay (dev)` provider unless the change depends on a real provider (then pick its cheapest model, e.g. Haiku or Luna). On mobile, run `vp run mobile:install <ios|android> [device-id]` before Metro rather than rebuilding from scratch.

## Evals

`evals/` checks how real models behave with DoeDesk's model-facing text: agent instructions, MCP tool descriptions and schemas, and generated titles. Before changing that text, read [evals/README.md](evals/README.md) and run the evals it names. When fixing a model behavior bug, add a case that fails before the fix.

## Pull requests

- Never make a PR unless the developer explicitly asks you to do so.
- `origin` is not always GitHub. Check `git remote get-url origin` before your first forge command and use that forge's CLI and skill. See [Forge mirror](docs/operations/00_development.md#forge-mirror-optional).
- Conventional commit titles, plain language: `fix(web): new threads no longer spike CPU`.
- Body: the problem in a sentence or two, then how you fixed it. In Verification, list your proof (including ephemeral repro output or captures); `Tests kept: none` is normal when a fix does not clear the keep bar. End with the model and harness that did the work.
- UI changes need before/after images; motion or timing needs a short video. Upload PR evidence to GitHub—never commit PR-only screenshots or assets.
- One request is one PR. Split only when asked. Outside contributions follow [CONTRIBUTING.md](CONTRIBUTING.md#one-problem).
- When babysitting: call `watch_pull_request` and end your turn. Do not poll or sleep. Verify each bot finding against the source, fix real ones, dismiss false positives with a written reason. Stay quiet when nothing is new; stop when bots are green on the latest commit.

## Documentation

Most code changes do not need an internal documentation change. Agents can read the code.

- `docs/internals/` is for architectural decisions and their reasons, constraints that span components, and implementation traps that are hard to discover from the source. Before adding a paragraph, ask what a maintainer would get wrong without it. If reading the relevant code answers the question, leave it out.
- Do not document every feature, enumerate fields, methods, constants, timeouts, or migration numbers, narrate control flow, maintain file catalogs, or append PR summaries. Anything that can drift will drift; types, tests, and code already record the implementation. The glossary defines shared vocabulary; it is not a feature index.
- A local reason the code can't show goes in a short nearby code comment. Use an internal doc when the reasoning crosses boundaries or needs context the code cannot carry well. Link to the relevant source instead of copying it.
- When a documented decision or constraint changes, rewrite or remove the affected text. Do not append another account of the new behavior. A new internal page needs a distinct, durable reason to exist.
- `docs/user/` helps users accomplish tasks in the shipped product's voice, without implementation details or contributor tooling. Focus on what a feature does, how to start, and anything unintuitive—not descriptions of buttons, layouts, or UI tweaks.
- `docs/operations/` holds maintainer setup, release, and debugging runbooks. Keep end-user server instructions in `docs/user/`.

## Plans and work artifacts

- Do not commit implementation plans, research notes, or agent scratch files (keep temporary material outside the worktree).
- Track active maintainer work in its GitHub issue or project item; external proposals belong in Ideas discussions. A merged PR is the implementation record.

## Where code lives

- `apps/server` - WebSocket, event-sourced orchestration (`Orchestrator` → `EventSink` → `EffectWorker`), providers, checkpointing. Read [02_effect-services.md](docs/internals/02_effect-services.md) and `.repos/effect/LLMS.md`.
- `apps/web` - React/Vite UI. `apps/desktop` wraps it; `apps/mobile` is React Native; `apps/mobile-nitro` is the Nitro UI mobile client; `apps/marketing` is the site.
- `packages/contracts` - Effect/Schema wire contracts plus small derived helpers. No heavy runtime logic.
- `packages/shared` - shared runtime utils, subpath exports, no barrel.
- `packages/client-runtime` - client connection and domain state shared by web and mobile.
- `.repos/` - vendored read-only references. Never edit or import from them (`vpr sync:repos` updates them; if sparse-checked-out, read via `git show origin/main:.repos/<path>`).

### Internal docs by area

Read the matching doc before changing code in that area; code review enforces them.

| Area                                       | Read first                                                                                                                                                                                        |
| ------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Architecture & orchestration               | [00_glossary.md](docs/internals/00_glossary.md), [01_architecture.md](docs/internals/01_architecture.md)                                                                                          |
| Server Effect services & errors            | [02_effect-services.md](docs/internals/02_effect-services.md)                                                                                                                                     |
| Providers & ACP                            | [03_providers.md](docs/internals/03_providers.md)                                                                                                                                                 |
| Auth, MCP, guest links, assets, security   | [04_environment-auth.md](docs/internals/04_environment-auth.md), [SECURITY.md](SECURITY.md)                                                                                                       |
| Masked chats, sandbox & privacy isolation  | [privacy-isolation.md](docs/internals/privacy-isolation.md)                                                                                                                                       |
| Remote routes, peer links, previews        | [05_remote.md](docs/internals/05_remote.md)                                                                                                                                                       |
| DoeDesk Connect & relay                    | [06_t3-connect.md](docs/internals/06_t3-connect.md)                                                                                                                                               |
| Server updates & crash recovery            | [07_server-updates.md](docs/internals/07_server-updates.md)                                                                                                                                       |
| Telemetry & analytics                      | [08_product-analytics.md](docs/internals/08_product-analytics.md)                                                                                                                                 |
| Client connection & sync runtime           | [09_connection-runtime.md](docs/internals/09_connection-runtime.md)                                                                                                                               |
| Web UI primitives, styles & React Compiler | [10_web-ui.md](docs/internals/10_web-ui.md)                                                                                                                                                       |
| Mobile layout, navigation & dev lifecycle  | [11_mobile-layout.md](docs/internals/11_mobile-layout.md), [12_mobile-navigation.md](docs/internals/12_mobile-navigation.md), [13_mobile-development.md](docs/internals/13_mobile-development.md) |
| Translations & UI copy                     | [14_i18n.md](docs/internals/14_i18n.md)                                                                                                                                                           |
| Writing & reviewing tests                  | [15_testing.md](docs/internals/15_testing.md)                                                                                                                                                     |
| Wire budgets, server metrics & perf        | [16_performance-regressions.md](docs/internals/16_performance-regressions.md)                                                                                                                     |
| Repo & package scripts                     | [17_scripts.md](docs/internals/17_scripts.md)                                                                                                                                                     |

## Taste

- Complexity belongs at the adapter boundary. Orchestration stays pure, UI stays dumb.
- Client mutations use `createEnvironmentRpcCommand`, declare protected methods in `CLIENT_GUARDED_RPC_SCOPES`, and gate UI with `permissionAtom` (server stays authoritative). Keep raw RPC clients inside `rpc/`.
- Server features are Effect services using `Effect.fn("Service.operation")` with thin transport handlers; see [02_effect-services.md](docs/internals/02_effect-services.md).
- `apps/web/src/components/ui` exports own their look (`shadcn/no-restyle` enforces this); see [10_web-ui.md](docs/internals/10_web-ui.md).
- Inferred types over annotations. `any` is the enemy.
- Default to no comment. Write one only for a constraint, external quirk, or invariant the code can't show (1–4 lines max; `t3code/no-low-value-comments` enforces this).
- React effects are only for synchronizing with external systems. Derive in render and act in handlers; any remaining effect states its reason via `// oxlint-disable-next-line t3code/no-unreasoned-state-sync -- <why>`.
- No continuously repainting animations; they peg the GPU on high-refresh displays.
- Security matters, but do not over-index on dev-mode or maintainer-only features. Read [SECURITY.md](SECURITY.md) before auditing or triaging reports.
- If a rule here fights the task in front of you, say so loudly and get a human sign-off before breaking it.
