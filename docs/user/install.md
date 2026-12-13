# Install DoeDesk

DoeDesk is a desktop app for Mac, Windows and Linux. Download it from
[doedesk.com/download](https://doedesk.com/download), or from the
[latest release](https://github.com/accelerate-sa/doedesk/releases/latest).

| System  | What to download                                                     | What it needs                                                                                                           |
| ------- | -------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------- |
| Mac     | `DoeDesk-arm64.dmg`                                                  | A Mac with Apple Silicon (M1 or later). Intel Macs are not supported yet.                                               |
| Windows | `DoeDesk-x64.exe`                                                    | A 64-bit PC. No administrator is needed. Read [DoeDesk on Windows](./windows.md) before you work on confidential files. |
| Linux   | `DoeDesk-x86_64.AppImage` or `DoeDesk-arm64.AppImage`, or the `.deb` | Nothing else: DoeDesk brings what Masked and Redacted chats need. On Ubuntu 24.04, see [below](#linux-and-ubuntu-2404). |

- **Mac:** open the `.dmg` and drag DoeDesk to Applications. The app is signed and notarized by
  Apple. Keep it on the Mac's startup disk: from an external disk or the disk image it cannot
  update itself.
- **Windows:** run the installer. If Windows blocks it, [check which warning you see](./windows.md#windows-11-installation-blocks)
  before changing any security settings.
- **Linux:** make the AppImage executable and run it (`chmod +x DoeDesk-*.AppImage`), or
  install the package with `sudo apt install ./DoeDesk-amd64.deb` (`DoeDesk-arm64.deb` on Arm).

### Linux and Ubuntu 24.04

DoeDesk keeps an AI tool to a chat's files with a sandbox program it brings itself. Ubuntu 24.04
forbids ordinary programs the kind of sandbox it makes, unless whoever manages the computer
allows it. Where it is forbidden, Masked and Redacted chats do not start and the chat says the
computer does not allow the sandbox; Unmasked chats work. To allow it, the administrator adds an
AppArmor rule that lets DoeDesk's sandbox program
(`/opt/DoeDesk/resources/linux-sandbox/bwrap` for the `.deb`) create user namespaces, or turns
the restriction off (`kernel.apparmor_restrict_unprivileged_userns=0`). Running Linux DoeDesk
directly inside Ubuntu on WSL does not hit this restriction (connecting the Windows app to a WSL
distro in **Settings → Sharing & access** is untested; see [Windows Subsystem for
Linux](#windows-subsystem-for-linux)).

The Mac, Windows and Linux AppImage builds update themselves. See
[Updating DoeDesk](./updating.md).

## First run

DoeDesk opens its [welcome page](./welcome-page.md) and asks one thing per step, in English or
Arabic: the language, de-identification, your DoeDesk account and the Terms, two optional
questions about your work, usage data where it applies, an AI tool, and the phone app. In
Developer mode it also offers to import folders. The two steps that matter most:

1. **De-identification.** Sign in to DoeDesk Cloud with a Saudi mobile number or an email
   address, or enter the address of your own detection service. See
   [Finding the names](./privacy.md#finding-the-names).
2. **Connect an AI tool.** DoeDesk uses the AI subscription you already have. It lists Claude,
   Codex and Antigravity (Gemini) and sets up the ones you pick.

Then open a folder, start a chat, and read [Privacy](./privacy.md) for how to give your AI
files and review what was found.

## Set up your AI

You need one AI tool that is installed and signed in. Setup is the same three steps for
**Claude**, **Codex (ChatGPT)** and **Antigravity (Gemini)**, with no terminal:

1. **Install.** Select **Set up** on a tool, or **Set up all**. DoeDesk downloads it with its
   official installer.
2. **Open the sign-in page.** Sign in at claude.ai, ChatGPT or Google in your browser. DoeDesk
   never asks for that account's password.
3. **Paste the code**, only when you use DoeDesk from another device.

**Other ways to sign in** offers an API key or a terminal. **Find an installed AI program**
points DoeDesk at a tool you installed yourself. If you skipped this step, a chat shows a
**Set up** button for an AI tool above the message box. See
[AI tools on the welcome page](./welcome-page.md#ai-tools), and manage the tools later in
**Settings → AI accounts**.

All three work in Masked and Redacted chats on Mac, Windows and Linux; see
[Which AI tools work on confidential files](./ai-tools.md) for what differs on each system.

## Phone app

The phone step of setup, and **Settings → About → Mobile app**, show where to get the phone app.
It needs no Developer mode. It connects to DoeDesk on your computer through
[remote access](./remote-access.md); your computer runs the chats and has to stay on. In a
Masked chat the phone shows real values restored by that computer.

## For developers

The rest of this page is for people who turned on **Developer mode** in **Settings → General**.

### Command line

The desktop app includes the `doedesk` command and sets it up on first launch. Manage it under
**Settings → About → doedesk command**; use **Add to PATH** if needed, then open a new terminal. See
the [CLI reference](./cli.md).

- **Open a folder in the running desktop app**: Run `doedesk app` (or `doedesk app ../my-project`) from a
  terminal, or drag folders from your file manager onto the desktop sidebar.
- If `doedesk` reports a server is already running, connect with `doedesk pair` or pass a separate
  `--base-dir`. Run `doedesk --help` for all commands.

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

## Providers

DoeDesk offers three AI tools. Open **Settings → AI accounts**, select the computer, and turn on
the ones you use. Installation and sign-in always happen on the computer
the chats run on.

| Provider        | Install and authenticate                                                                                                                            | Guide                                     |
| --------------- | --------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------- |
| **Codex**       | **Set up** installs the Codex CLI and signs in with ChatGPT, or install [Codex CLI](https://developers.openai.com/codex/cli) and run `codex login`. | [Codex](./providers-codex.md)             |
| **Claude**      | **Set up** installs Claude and signs in at claude.ai, or use a `claude` already on the computer.                                                    | [Claude](./providers-claude.md)           |
| **Antigravity** | **Set up** installs the managed runtime and signs in with Google.                                                                                   | [Antigravity](./providers-antigravity.md) |

All three tools work in Masked and Redacted chats on Mac, Windows and Linux; see
[Which AI tools work on confidential files](./ai-tools.md).

- **Binary path**: If a CLI isn't on the server's `PATH` (common with version managers), set **Binary path** in the provider's settings.
- **Updates**: Click **Update now** on outdated provider cards (supports Homebrew, mise `latest`, npm/pnpm/Yarn/Bun/Volta/Vite+, or the CLI's own updater; update Nix, Chocolatey, or pinned mise installs manually).
- **Multiple instances**: Add extra provider instances for separate accounts, API keys, or custom endpoints (mark secret env vars as sensitive).

### Provider check timeouts

If a working CLI times out during DoeDesk's readiness check, increase its probe deadline (in milliseconds) in the server's environment (or systemd override / `service.env`) and restart:

```bash
T3CODE_CODEX_PROBE_TIMEOUT_MS=60000 T3CODE_CLAUDE_PROBE_TIMEOUT_MS=60000 doedesk serve
```

| Provider    | Environment variable                  |
| ----------- | ------------------------------------- |
| Codex       | `T3CODE_CODEX_PROBE_TIMEOUT_MS`       |
| Claude      | `T3CODE_CLAUDE_PROBE_TIMEOUT_MS`      |
| Antigravity | `T3CODE_ANTIGRAVITY_PROBE_TIMEOUT_MS` |

## Next steps

- [User guide](./README.md): where everything is.
- [Privacy](./privacy.md): working on confidential files.
- [Which AI tools work on confidential files](./ai-tools.md).
- [What DoeDesk does not protect](./limits.md).
