# CLI reference (`doedesk`)

The `doedesk` command runs and manages DoeDesk servers, background services, remote access, threads, workflows, and diagnostics. Run `doedesk --help` or `doedesk <command> --help` for full flags.

The DoeDesk desktop app includes the `doedesk` command: see [Command line](./install.md#command-line).

## Running and connecting

| Command                            | Description                                                                                                                           |
| ---------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------- |
| `doedesk [path]` / `doedesk start` | Start a foreground server and open the web app (optionally in a project directory).                                                   |
| `doedesk serve`                    | Start the server without opening a browser (`--lan`, `--tailscale-serve`, `--host`, `--port`, `--base-dir`).                          |
| `doedesk app [path]`               | Open a directory as a project/thread in the running desktop app.                                                                      |
| `doedesk up`                       | Interactive setup for remote access (DoeDesk Connect and/or LAN) plus background service (`--connect`, `--lan`, `--no-lan`, `--yes`). |
| `doedesk connect`                  | Manage DoeDesk Connect (`doedesk connect`, `--for <email>`, `request`, `status`, `login`, `logout`, `link`, `unlink`).                |
| `doedesk status`                   | Show how other devices can reach this host (`--json`).                                                                                |
| `doedesk pair`                     | Generate a one-time pairing URL / QR code (`--tailscale`, `--scope <scope>`).                                                         |

## Background service and updates

| Command                    | Description                                                                                                                                         |
| -------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------- |
| `doedesk service`          | Manage the background service (`install`, `status`, `restart`, `uninstall`, `protect [--undo]`). See [Background service](./background-service.md). |
| `doedesk update [version]` | Update `doedesk` and the service (`--allow-downgrade`, `--yes`).                                                                                    |
| `doedesk install`          | Install this version as the `doedesk` command. To install the background service, run `doedesk service install`.                                    |
| `doedesk uninstall`        | Remove the launcher, background service, and downloaded versions (keeps `~/.doedesk/userdata` and `service.env`).                                   |

## Threads, projects, and workflows

| Command            | Description                                                                                                                                                                                                                     |
| ------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `doedesk thread`   | Script threads on the host (`start`, `send`, `show`, `configure`, `list`; supports `--wait`, `--json`, `--worktree`, `--provider`, `--model`, `--option`). See [Host scripts](./outside-agents.md#host-scripts-doedesk-thread). |
| `doedesk project`  | Manage projects on the host (e.g. `doedesk project add <path> --track <folder>`).                                                                                                                                               |
| `doedesk workflow` | Start and steer durable workflows (`start`, `list`, `show`, `resume`, `cancel`, `questions`, `signal`, `withdraw`, `hooks`, `store`). See [Workflows](./workflows.md).                                                          |

## Environments, auth, themes, and policy

| Command               | Description                                                                                                                                                                                |
| --------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `doedesk environment` | Name this environment on every device (`doedesk environment name "Big Box"`, `--reset`), or link peer environments (`link <addr> --pairing-code <code> --access <mode>`, `--from <file>`). |
| `doedesk auth`        | Manage pairing codes, sessions, and DoeDesk Connect device approvals (`pairing create`, `session list/revoke/issue`, `connect-device list/approve/revoke`).                                |
| `doedesk theme`       | Manage server-published themes (`set <id>`, `clear`, `show`). See [Appearance](./appearance.md#environment-themes).                                                                        |
| `doedesk policy`      | Validate, inspect, and generate MDM/GPO templates for [managed policies](./managed-policy.md) (`check`, `show`, `settings`, `templates`).                                                  |

## Diagnostics and maintenance

| Command                 | Description                                                                                                |
| ----------------------- | ---------------------------------------------------------------------------------------------------------- |
| `doedesk doctor`        | Inspect database size and reclaim disk space (`--dry-run`, `--fix`); names a settings file it cannot read. |
| `doedesk browser setup` | One-time Linux host setup (AppArmor sandbox profile, libraries, fonts) for the headless preview browser.   |
| `doedesk browser open`  | Open a URL in the thread's built-in browser or the default browser; Linux terminals use it as `BROWSER`.   |
| `doedesk trace summary` | Summarize local server trace latency and errors (`--since 30m`, `--limit 50`).                             |
| `doedesk triage`        | Launch Claude Code, Codex, or Antigravity in your terminal with the DoeDesk triage playbook.               |
| `doedesk feedback`      | Send or inspect agent feedback reports (`list [--json]`, `--kind`, `--subject`, `--expected`, `--actual`). |
