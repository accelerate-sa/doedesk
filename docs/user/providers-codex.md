# Codex

> **Confidential files:** Codex can be used in Masked and Redacted chats on a Mac, on Linux and on Windows. See [Which AI tools work on confidential files](./ai-tools.md).

DoeDesk runs OpenAI's Codex CLI on your computer and uses the CLI's own sign-in. It can also [connect a ChatGPT account](#connect-a-chatgpt-account).

## Set up Codex

Select **Set up** on Codex during [first run](./welcome-page.md#ai-tools), or choose **Add provider → Codex → Sign in to Codex** in **Settings → AI accounts** (select the computer first when it is not this one). No terminal is needed. The row opens into numbered steps:

1. **Install Codex.** DoeDesk installs the Codex CLI with OpenAI's installer. A Codex already on the computer skips this step.
2. **Sign in at OpenAI's page.** Select **Open** and sign in with your ChatGPT account. On the computer that runs Codex, setup finishes by itself.
3. **Enter your code.** From another device, DoeDesk shows a code: select **Copy code**, open the page, and enter it there. The first time, turn on device code sign-in in your ChatGPT security settings.

**Other ways to sign in** offers an **API key** and **Use a terminal**, where you run `codex login` yourself on the computer that runs Codex. To use a custom binary or `CODEX_HOME`, add a Codex instance with **Configure manually**; see [provider setup](./install.md#providers). If DoeDesk does not see a Codex you installed, use [Find an installed AI program](./welcome-page.md#find-an-installed-ai-program).

If provider status checks time out on a slower machine, set `T3CODE_CODEX_PROBE_TIMEOUT_MS=60000` in the server environment and restart. See [Provider check timeouts](./install.md#provider-check-timeouts).

## Use multiple accounts

Configure multiple CLI logins with a **shadow home** so work and personal accounts can continue the same threads:

```bash
mkdir -p ~/.codex_personal
CODEX_HOME=~/.codex_personal codex login
```

| Instance       | CODEX_HOME path | Shadow home path    |
| -------------- | --------------- | ------------------- |
| Codex Work     | `~/.codex`      | _(leave empty)_     |
| Codex Personal | `~/.codex`      | `~/.codex_personal` |

![Settings → AI accounts with a Codex instance selected; its CODEX_HOME path and Shadow home path fields are highlighted](./images/provider-instance-card.webp)

- Both instances must share the same **CODEX_HOME path**. Keep the shadow directory fresh—don't copy your full Codex home into it.
- The shadow account needs file-based credential storage (`auth.json`); see [OpenAI's credential storage guide](https://learn.chatgpt.com/docs/auth#credential-storage).
- Use a separate **CODEX_HOME path** (no shadow home) if you want completely isolated sessions.

To switch accounts mid-thread, pick another compatible Codex instance sharing the same **CODEX_HOME path** from the model picker.

## Connect a ChatGPT account

DoeDesk can also run its own Codex runtime on a ChatGPT account connection. Open **Settings → AI accounts → Add provider → Codex** and choose **Connect a ChatGPT account instead**. Connections you made earlier keep working as before.

- **Usage limits**: DoeDesk cannot show 5-hour and weekly limits for this connection. **Manage usage** opens shared usage and credits in ChatGPT. Use a Codex CLI subscription sign-in to see limits in DoeDesk.
- **Remote sign-in**: If sign-in doesn't return automatically, paste the full `localhost` redirect URL into the sign-in panel.
- **Speed options**: Fast and Ultrafast speeds are not available on this connection. Use the Codex CLI sign-in for them.
- **Use existing CLI** on the connection's settings switches it to the Codex CLI.
- Disconnecting stops running threads while preserving history.

## Features and options

- Choose **Persistent** under **Reasoning** in the model picker to let Codex work longer on a task. This can use up your limits faster. Choose another level to turn it off. Only models and accounts that offer Persistent show it.
- **Image generation**: Supported when your Codex version, model, and account allow it. If disabled in Codex config, add `-c features.image_generation=true` to the instance's **Launch arguments** (applies to new sessions).
- **Async questions**: Codex can ask a question while continuing to work; answer in the question panel (steers the active turn or starts a new one) or dismiss it without sending.
- **App access approvals**: Respond to external app access requests directly in chat (one-time, session, or permanent depending on the tool).
- **MCP OAuth sign-in**: Open **Settings → Tools**, select **Sign in** next to the server, approve in your browser, and paste the final redirect URL into **Finish sign-in** (requires provider management permission).
- **Daybreak**: Models with cyber access programs show a **Cyber Access** option (`Standard` or `Daybreak`, initialized from `daybreak = true` in `config.toml`).
- **Usage limits**: Limit stops display the exhausted window, reset time, and (on workspace plans) whether credits or spend limits need adjustment.
- **Feedback to OpenAI**: Send `/feedback <description>` in an existing Codex thread to upload conversation and Codex logs to OpenAI.

## OpenAI Chrome extension

Using your signed-in Chrome profile via [OpenAI's Chrome extension](https://learn.chatgpt.com/docs/chrome-extension) requires a browser connection for the Codex thread. For remote environments, forward the remote page's port or use a reachable URL—DoeDesk's built-in preview browser uses its own separate session.
