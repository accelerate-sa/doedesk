# How DoeDesk differs from T3 Code

DoeDesk is an independent fork of [T3 Code](https://github.com/pingdotgg/t3code).
Both apps let you run several agents, group chats, queue messages and work across
computers from a desktop, browser or phone. DoeDesk adds controls for working on confidential
documents and puts programming tools behind a separate switch.

This page describes the **source in this branch**, based on
[T3 Code v0.1.17](https://github.com/pingdotgg/t3code/tree/v0.1.17). For the version
you can download, check the [DoeDesk release notes](https://github.com/accelerate-sa/doedesk/releases).
A source update is not a new installer.

## What happens to a file

Suppose you ask an AI to revise a contract for Layla Hassan. You decide which details
to hide and can review the copy before the AI gets it.

| Chat mode    | What the AI works with                                                 | What you see                                                                          |
| ------------ | ---------------------------------------------------------------------- | ------------------------------------------------------------------------------------- |
| **Masked**   | A copy with a stand-in such as `DOE_PERSON_FBJD2` for a detected name. | DoeDesk uses a local mapping to put Layla's name back in replies and supported edits. |
| **Redacted** | A copy with `[REDACTED]` in place of the name.                         | The name stays redacted in the reply.                                                 |
| **Unmasked** | The text as written and access to the real folder.                     | The original names. DoeDesk does not confine the agent to a copy.                     |

In Masked and Redacted chats, the operating system keeps the agent in a separate
workspace. If DoeDesk cannot check the content or start the required sandbox, it
stops the protected operation. [Review the copy](./privacy.md#review-before-sending):
detection can miss details, and the story itself can identify someone.

**Who sees the original?** The services you choose for detection and document reading
can receive the original text or scans **before** your review. You can use DoeDesk
Cloud or configure your own services. [See the limits](./limits.md).

[Sealing](./privacy.md#sealed-files) is a separate choice for a file or subfolder.
A worker you configure reads the original and answers questions about it. The chat
model gets limited answers rather than the file. A folder containing sealed material
cannot run an Unmasked chat.

## What changes in everyday use

- **Documents.** Review detected details in De-identification Studio and set
  [rules for a folder](./privacy.md#folder-protection). Choose **Ask first** to review
  edits to Word, Excel and PowerPoint files before applying them to the originals.
- **Language.** DoeDesk adds Arabic and right-to-left layouts. A thread is called a
  chat, a project a folder, and an environment a computer.
- **Tools.** You can use scheduled tasks, skills, MCP servers, Secrets, Usage, phone
  access and connected computers without turning on Developer mode.
- **Voice.** In an Unmasked chat, supported models can receive the original recording.
  In a protected chat's message box, you can dictate text locally when available, but
  you cannot send raw audio or use cloud transcription. Other editors, including issue
  comments, use your chosen [voice settings](./voice-input.md).
- **Browser and tools.** A protected chat can use the [built-in browser](./browser.md)
  with de-identified page content. It cannot use the Claude extension in your personal
  Chrome profile, supply raw secret files to the agent or create Home Screen widgets.
- **Agent feedback.** Agents cannot send [bug reports](./telemetry.md#agent-feedback) from
  protected chats, even on request. A report could include restored names.
- **Moving work.** You can connect from another device to the computer running a
  protected chat. Moving the chat itself to a different computer requires Unmasked
  mode. Those are different operations.

## If you use T3 Code for programming

Turn on **Settings → General → Developer mode** for the terminal, Git, diffs,
worktrees, pull requests, issues, code editors and simulators. **Developer mode
does not change a chat's privacy mode.** Programs you start yourself in the terminal
work on your real files, even beside a protected chat.

Developer mode with an Unmasked chat is the closest match to T3 Code. These
differences remain:

- **AI accounts.** DoeDesk offers [Claude, Codex and Gemini through Antigravity](./ai-tools.md).
  Other upstream drivers are not offered, even with Developer mode on. DoeDesk's
  [Usage](./usage.md) view does not connect to external account hubs to poll stored logins.
- **Remote access.** [DoeDesk Connect](./remote-access.md) uses a DoeDesk account
  and DoeDesk's relay. It is optional and separate from your AI subscription.
- **App and updates.** The command is `doedesk`, the data directory is `~/.doedesk`,
  and [updates](./updating.md) follow DoeDesk's own releases. Existing integrations
  still use names such as `t3.json`, `T3CODE_*` and `t3_*` MCP tools.
- **Builds.** The Windows installer does not include the Windows Subsystem for Linux
  (WSL) backend.
  [Home Screen widgets](./home-screen-widgets.md) require an experimental phone
  build and a server feature flag. Developer mode does not install them.

See the [user guide](./README.md) for setup, [usage data and diagnostics](./telemetry.md)
for reporting choices, and the [repository](../../README.md#licence) for licensing
and attribution. DoeDesk is not affiliated with or endorsed by T3 Tools, Inc.
