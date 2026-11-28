# DoeDesk User Guide

DoeDesk lets you use the AI subscription you already have, such as Claude or ChatGPT, on
confidential files. Details that identify people are replaced before your AI sees a file. You
review what was found, your AI works on a copy with stand-ins, and the real names come back in
its answers and in your own files.

DoeDesk is made for lawyers, finance and audit staff and physicians. You do not need to be a
programmer to use it.

## Start here

1. [Install DoeDesk](./install.md): Mac, Windows and Linux, and what each needs.
2. [First run](./welcome-page.md): the language, how names are found, your DoeDesk account,
   and your AI.
3. [Privacy](./privacy.md): how DoeDesk protects your files, and how to work with it:
   - [Choose how a chat is sent](./privacy.md#choosing-how-a-chat-is-sent): Masked, Redacted
     or Unmasked.
   - [Give your AI files or the whole folder](./privacy.md#give-your-ai-files-or-the-whole-folder).
   - [Review before sending](./privacy.md#review-before-sending), and its three choices.
   - [When a change is waiting for you](./privacy.md#when-a-change-is-waiting-for-you).
   - [Editing Word, Excel and PowerPoint files](./privacy.md#editing-word-excel-and-powerpoint-files).
   - [Sealed files](./privacy.md#sealed-files): files your AI may ask about and never reads.

## Before you rely on it

- [Which AI tools work on confidential files](./ai-tools.md): the table by tool and system,
  and what to do when a chat says a tool cannot be used.
- [DoeDesk on Windows](./windows.md): what is different there, in one place.
- [What DoeDesk does not protect](./limits.md): every limit, in one place.
- [FAQ](./faq.md): cost, your AI account, where your text goes.

## Everyday use

- [Chats](./thread-sidebar.md): starting, pinning, archiving and finding chats.
- [Messages](./composer.md): writing, attaching files, queueing, and editing an earlier
  message.
- [Permission modes](./permission-modes.md): **Ask first** or **Don't ask**.
- [Voice input](./voice-input.md): dictating a message.
- [Built-in browser](./browser.md): letting your AI read a web page, de-identified.
- [Window capture](./snap-shot.md): attaching a picture of a window.
- [Appearance](./appearance.md) and [keyboard shortcuts](./keybindings.md).
- [Scheduled tasks and folder settings](./project-settings.md).
- [Updating DoeDesk](./updating.md).
- [Usage](./usage.md): how much of your AI subscription you used.

## For IT and data-protection leads

- [Finding the names](./privacy.md#finding-the-names): DoeDesk Cloud, your own detection and
  reading services, and the monthly allowance.
- [Where the copies are kept](./privacy.md#where-the-copies-are-kept).
- [Who runs the worker](./privacy.md#who-runs-the-worker) for sealed files, and
  [your account's region](./privacy.md#your-accounts-region).
- [Product usage data](./telemetry.md): what DoeDesk reports about its own use, and how to
  turn it off.
- [Managed policy](./managed-policy.md): settings an organization fixes for its computers.
- [Open source licenses](./open-source-licenses.md).

## Developer mode

DoeDesk is built on T3 Code, a tool for software developers. Its programming tools (the
terminal, Git, pull requests, worktrees, simulators) are hidden until you turn on **Developer
mode** in **Settings → General**. The pages below describe them and the other parts DoeDesk
shares with T3 Code.

These pages were written for T3 Code and for programmers. Three things to know when reading
them:

- **Words.** A _thread_ is a chat, a _project_ is a folder, a _provider_ is an AI tool, and
  an _environment_ or _host_ is a computer that runs chats.
- **Names in Settings.** The settings pages are named as DoeDesk names them: **AI accounts**
  (T3 Code's Providers), **Chats** (Threads), **Folders** (Projects) and **Computers**
  (Environments). Some of them, and some rows on them, show only in Developer mode.
- **Confidential files.** None of these pages says whether a tool keeps a Masked chat masked.
  The built-in terminal does not: a program you start there works on your real files. See
  [What DoeDesk does not protect](./limits.md).

### AI tools

- [Claude](./providers-claude.md), [Codex](./providers-codex.md),
  [OpenCode](./providers-opencode.md): the three for confidential files.
- [Pi](./providers-pi.md) and [Antigravity (Gemini)](./providers-antigravity.md): Developer
  mode only, with a warning about their sign-ins.
- [Cursor](./cursor.md), [Grok Build](./providers-grok.md), [Kiro](./providers-kiro.md),
  [Muse Code](./providers-muse.md), [fx](./providers-fx.md),
  [ACP providers](./providers-acp.md): Unmasked chats only.
- [Subagents and delegation](./subagents.md), [context when switching tools](./portable-handoffs.md),
  [text generation models](./text-generation.md).

### Code

- [Diffs and workspace files](./diffs.md), [source control](./source-control.md),
  [terminal](./terminal.md), [activity log](./activity-log.md).
- [Project configuration (`t3.json`)](./t3-json.md),
  [projects with several repositories](./multi-repo-projects.md), [workflows](./workflows.md).
- [Devices](./devices.md): simulators and emulators.
- [Visual replies and MCP apps](./html-renders.md),
  [files in question answers](./question-attachments.md), [prompt links](./prompt-links.md).
- [Import browser sessions](./browser-import.md),
  [default browser](./default-browser.md), [keyboard focus](./keyboard-focus.md).

### Other computers and the phone

- [Remote access](./remote-access.md) and
  [T3 Connect troubleshooting](./t3-connect-troubleshooting.md).
- [Mobile notifications](./mobile-notifications.md), [guest links](./guest-links.md),
  [outside agents](./outside-agents.md).
- [Running in the background](./background-service.md),
  [maintenance and diagnostics](./diagnostics.md), [CLI reference (`t3`)](./cli.md).
- [Secrets](./secrets.md), [1Password service account](./secrets-1password-service-account.md),
  [1Password Connect](./secrets-1password-connect.md).
- [Triage an issue](./triage.md), [threads from older versions](./thread-migration.md).
