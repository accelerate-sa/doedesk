# Install DoeDesk

DoeDesk is a desktop app for Mac, Windows and Linux. Download it from
[doedesk.com/download](https://doedesk.com/download), or from the
[latest release](https://github.com/accelerate-sa/doedesk/releases/latest).

| System  | What to download                                                     | What it needs                                                                                                           |
| ------- | -------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------- |
| Mac     | `DoeDesk-arm64.dmg`                                                  | A Mac with Apple Silicon (M1 or later). Intel Macs are not supported yet.                                               |
| Windows | `DoeDesk-x64.exe`                                                    | A 64-bit PC. No administrator is needed. Read [DoeDesk on Windows](./windows.md) before you work on confidential files. |
| Linux   | `DoeDesk-x86_64.AppImage` or `DoeDesk-arm64.AppImage`, or the `.deb` | For Masked and Redacted chats, the `bubblewrap` package, and with Claude also `socat`.                                  |

- **Mac:** open the `.dmg` and drag DoeDesk to Applications. The app is signed and notarized by
  Apple.
- **Windows:** run the installer. It is not code-signed yet, so Windows shows a SmartScreen
  warning: choose **More info**, then **Run anyway**.
- **Linux:** make the AppImage executable and run it (`chmod +x DoeDesk-*.AppImage`), or
  install the package with `sudo apt install ./DoeDesk-amd64.deb` (`DoeDesk-arm64.deb` on Arm).

The Mac, Windows and Linux AppImage builds update themselves. See
[Updating DoeDesk](./updating.md).

## First run

DoeDesk opens its [welcome page](./welcome-page.md) and asks one thing per step, in English or
Arabic: the language, how names are found, your DoeDesk account, two optional questions about
your work, usage data where it applies, and the AI to use. The two that matter most:

1. **How names are found.** Sign in to DoeDesk Cloud with a Saudi mobile number or an email
   address, or enter the address of your own detection service. See
   [Finding the names](./privacy.md#finding-the-names).
2. **Your AI.** DoeDesk uses the AI subscription you already have. It lists the AI tools it
   found on the computer and helps you install or sign in to one.

Then open a folder, start a chat, and read [Privacy](./privacy.md) for how to give your AI
files and review what was found.

## Set up your AI

You need one AI tool that is installed and signed in. Set it up on the welcome page or later in
**Settings → AI accounts**.

| AI tool             | How to set it up                                                                                            |
| ------------------- | ----------------------------------------------------------------------------------------------------------- |
| **Claude**          | **Install** or **Sign in** on the welcome page opens a terminal with the command ready to run.              |
| **Codex (ChatGPT)** | **Continue with ChatGPT** signs you in with your ChatGPT account. **Use existing CLI** uses your own Codex. |
| **OpenCode**        | Install [OpenCode](https://opencode.ai) and run `opencode auth login`, then turn it on in **AI accounts**.  |

Which of them can be used on confidential files depends on your computer: see
[Which AI tools work on confidential files](./ai-tools.md).

## For developers

The rest of this page is for people who turned on **Developer mode** in **Settings → General**.

### Command line

The desktop app includes the `t3` command and sets it up on first launch. Manage it under
**Settings → About → t3 command**; use **Add to PATH** if needed, then open a new terminal. See
the [CLI reference](./cli.md).

- **Open a folder in the running desktop app**: Run `t3 app` (or `t3 app ../my-project`) from a
  terminal, or drag folders from your file manager onto the desktop sidebar.
- If `t3` reports a server is already running, connect with `t3 pair` or pass a separate
  `--base-dir`. Run `t3 --help` for all commands.

### Build from source

```sh
git clone https://github.com/accelerate-sa/doedesk
cd doedesk
curl -fsSL https://vite.plus | bash   # installs the `vp` command
vp i
vp run dev
```

### Windows Subsystem for Linux

Select a WSL distro in **Settings → Sharing & access** to run agents and folders inside WSL
(install the AI tools inside that distro). Masked and Redacted chats have not been tested
there: see [DoeDesk on Windows](./windows.md#windows-subsystem-for-linux).

### Mobile app

**Settings → About → Mobile app** shows where to get the phone app. It connects to DoeDesk on
your computer through [remote access](./remote-access.md); your computer runs the chats and has
to stay on. In a Masked chat the phone shows real values restored by that computer.

## Providers

DoeDesk can run more AI tools than the three above. Open **Settings → AI accounts**, select the
computer, and turn on the ones you use. Installation and sign-in always happen on the computer
the chats run on.

| Provider         | Install and authenticate                                                                                                 | Guide                                     |
| ---------------- | ------------------------------------------------------------------------------------------------------------------------ | ----------------------------------------- |
| **Codex**        | Connect with ChatGPT in Settings, or install [Codex CLI](https://developers.openai.com/codex/cli) and run `codex login`. | [Codex](./providers-codex.md)             |
| **Claude**       | Install [Claude Code](https://claude.com/product/claude-code) and run `claude auth login`.                               | [Claude](./providers-claude.md)           |
| **OpenCode**     | Install [OpenCode](https://opencode.ai) and run `opencode auth login`.                                                   | [OpenCode](./providers-opencode.md)       |
| **Cursor**       | Sign in in Settings or install [Cursor CLI](https://cursor.com/cli) and run `agent login`.                               | [Cursor](./cursor.md)                     |
| **Grok Build**   | Install [Grok Build CLI](https://x.ai/cli) and run `grok login`.                                                         | [Grok](./providers-grok.md)               |
| **Kiro**         | Install [Kiro CLI](https://kiro.dev/docs/cli/) and run `kiro-cli login`.                                                 | [Kiro](./providers-kiro.md)               |
| **Muse Code**    | Install [Muse Code](https://dev.meta.ai/docs/muse-code) and run `muse login`.                                            | [Muse Code](./providers-muse.md)          |
| **fx**           | Install [fx](https://fx.sh) and run `fx login`.                                                                          | [fx](./providers-fx.md)                   |
| **ACP Registry** | Add GitHub Copilot and other agents in **Settings → AI accounts → Add provider → Show more**.                            | [ACP](./providers-acp.md)                 |
| **Antigravity**  | Developer mode only. Install the managed runtime and sign in with Google in Settings.                                    | [Antigravity](./providers-antigravity.md) |
| **Pi**           | Developer mode only. Install [Pi](./providers-pi.md) (Node.js 22.19+) and run `pi` → `/login`.                           | [Pi](./providers-pi.md)                   |

Only Claude, Codex, OpenCode and Pi can be used on confidential files, and not on every system:
see [Which AI tools work on confidential files](./ai-tools.md). Antigravity and Pi carry a
warning about their sign-ins, explained there.

- **Binary path**: If a CLI isn't on the server's `PATH` (common with version managers), set **Binary path** in the provider's settings.
- **Updates**: Click **Update now** on outdated provider cards (supports Homebrew, mise `latest`, npm/pnpm/Yarn/Bun/Volta/Vite+, or the CLI's own updater; update Nix, Chocolatey, or pinned mise installs manually).
- **Multiple instances**: Add extra provider instances for separate accounts, API keys, or custom endpoints (mark secret env vars as sensitive).

### Provider check timeouts

If a working CLI times out during DoeDesk's readiness check, increase its probe deadline (in milliseconds) in the server's environment (or systemd override / `service.env`) and restart:

```bash
T3CODE_CODEX_PROBE_TIMEOUT_MS=60000 T3CODE_CLAUDE_PROBE_TIMEOUT_MS=60000 t3 serve
```

| Provider     | Environment variable                   |
| ------------ | -------------------------------------- |
| Codex        | `T3CODE_CODEX_PROBE_TIMEOUT_MS`        |
| Claude       | `T3CODE_CLAUDE_PROBE_TIMEOUT_MS`       |
| Cursor       | `T3CODE_CURSOR_PROBE_TIMEOUT_MS`       |
| Antigravity  | `T3CODE_ANTIGRAVITY_PROBE_TIMEOUT_MS`  |
| Grok         | `T3CODE_GROK_PROBE_TIMEOUT_MS`         |
| Kiro         | `T3CODE_KIRO_PROBE_TIMEOUT_MS`         |
| fx           | `T3CODE_FX_PROBE_TIMEOUT_MS`           |
| Pi           | `T3CODE_PI_PROBE_TIMEOUT_MS`           |
| Muse Code    | `T3CODE_MUSE_PROBE_TIMEOUT_MS`         |
| OpenCode     | `T3CODE_OPENCODE_PROBE_TIMEOUT_MS`     |
| ACP Registry | `T3CODE_ACP_REGISTRY_PROBE_TIMEOUT_MS` |

## Next steps

- [User guide](./README.md): where everything is.
- [Privacy](./privacy.md): working on confidential files.
- [Which AI tools work on confidential files](./ai-tools.md).
- [What DoeDesk does not protect](./limits.md).
