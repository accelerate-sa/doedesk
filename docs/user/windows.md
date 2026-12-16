# DoeDesk on Windows

What is different on Windows, in one place. Everything else in this guide applies as written.

## Installing

Download `DoeDesk-x64.exe` from [doedesk.com/download](https://doedesk.com/download) or the
[official release](https://github.com/accelerate-sa/doedesk/releases/latest). It installs for
your account without administrator access. Starting with 2026.12.15, the installer
is digitally signed by **ESTABLISHMENT ALTASAROUH AL TIKANI**.

### Windows 11 installation blocks

Edge may describe a new release as uncommon. Check the source and publisher before installing.
If the signature is missing or invalid, or Windows blocks the app, stop and contact support or
your IT team. Leave Smart App Control and SmartScreen on.

## Which AI tools work on confidential files

Claude, Codex (ChatGPT) and Gemini (Antigravity) can all be used in Masked and Redacted chats.
This was tested on Windows 10. Every other tool can be used in an Unmasked chat only; see
[If the chat says a tool cannot be used](./ai-tools.md#if-the-chat-says-a-tool-cannot-be-used).

- **Codex** works with either sign-in. If you signed in with **Continue with ChatGPT** in
  DoeDesk, there is nothing to do. If you use your own Codex sign-in and the chat says it has to
  be renewed, open Codex once, then send again.
- **Gemini** uses the sign-in you made under **Settings → AI accounts**.

## What your AI can reach in a Masked or Redacted chat

The whole AI tool runs in a container that Windows itself enforces. It can open the chat's copy
of your files and its own program files. It cannot open your other folders, other drives,
network shares, or servers on this computer or your office network, whether it tries with a
command or with its own tools.

Three things are not closed on Windows. The first two are limits of Windows that DoeDesk cannot
close without an administrator:

- **The names of recent files can be read.** The AI tool can read the names, never the
  contents, of files and folders you opened recently or typed into Explorer. If a file's name
  names a client, that name is not de-identified.
- **Your account's environment variables can be read.** These are settings stored for your
  Windows account. If a key or a password is stored there, the tool can read it.
- **The AI tool's own sign-in can be read by its commands.** As when you use the tool without
  DoeDesk, the sign-in it runs with sits where its own commands can read it. It is your sign-in
  to the AI company, not a client's detail.

If a client name in a path or a secret in an account setting must stay private, use a Mac or
Linux computer for the chat. On Windows, a separate standard account can reduce exposure to
your everyday account's history. Give it neutral file and folder names, keep secrets out of
its environment variables, and do not open identifying paths in that account. Its own history
is still readable. Changing the chat folder alone does not separate Windows accounts.

Also different:

- Your AI runs commands in PowerShell. Bash is not available in a Masked or Redacted chat.
- A command can reach the public internet, as on every system, but Windows' own programs (such
  as PowerShell's `Invoke-WebRequest` and `curl`) cannot open `https://` addresses from inside
  the container. The AI tools themselves connect as usual.

## On an office computer

These were not tested on a locked-down company laptop. If your IT department restricts your
computer, a Masked chat may not start. It never falls back to sending your real files.

- **A proxy server.** If your office reaches the internet only through a proxy server, a
  Masked chat may not connect: a contained tool cannot reach a proxy on this computer or on the
  office network.
- **Folders at the top of `C:\`.** The copies are kept in a folder named `DoeDesk-…` at the top
  of the system drive, which only your Windows account can open. If you are not allowed to
  create a folder there, a Masked chat does not start.
- **Rules about which programs may run.** DoeDesk copies the AI tool's program into that
  folder and runs it from there. A rule that allows programs only from approved folders or
  publishers blocks it.
- **Windows 11 and Arm computers** have not been tried.

## Where the copies are, and removing them

Each chat's copy is in the `DoeDesk-…` folder at the top of the system drive. A chat's copy is
removed when you delete the chat, and the whole folder when no chat uses it. Uninstalling
DoeDesk removes the folder too. Your chats, settings and the vault stay in `.doedesk` in your
user folder until you delete them yourself.

## Windows Subsystem for Linux

Connecting the Windows app to a WSL distro in **Settings → Sharing & access** has not been tested
with Masked or Redacted chats.

All limits, on every system, are in [What DoeDesk does not protect](./limits.md).
