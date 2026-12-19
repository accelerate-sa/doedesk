# Permission modes

Permission modes control when your AI must ask for your approval before it changes files or runs commands. Set the mode per chat from the composer (`mod+shift+a` or the model picker's **Permissions** menu).

DoeDesk offers two modes. A new chat starts in **Don't ask**; change the default under **Permissions** in **Settings → Chats** (folders can override). Administrators can cap available modes with a [managed policy](./managed-policy.md#permission-modes).

| Mode          | Behavior                                        |
| ------------- | ----------------------------------------------- |
| **Ask first** | Asks before changing files or running commands. |
| **Don't ask** | Changes files and runs commands without asking. |

## In a Masked or Redacted chat

Your AI works in a de-identified copy of the files you gave the chat, so its commands and edits there need no approval in either mode: they cannot reach your files. What the mode decides is when its work reaches your folder:

- **Ask first**: its changes wait until you approve them. See [When a change is waiting for you](./privacy.md#when-a-change-is-waiting-for-you).
- **Don't ask**: its changes are carried to your folder when the turn ends. A change that would write over something of yours still waits.

If you want to look at every change before it touches your files, choose **Ask first**.

## Developer mode

With **Developer mode** on, two more modes are offered, and the rest of this page uses DoeDesk's names for all four: **Supervised** is **Ask first**, and **Full access** is **Don't ask**.

| Mode                  | Behavior                                                                                  |
| --------------------- | ----------------------------------------------------------------------------------------- |
| **Auto-accept edits** | Approves file edits automatically; commands and other actions may still ask.              |
| **Auto**              | Uses the provider's automatic review to approve routine actions and ask about risky ones. |

Permission modes never stop an agent from asking clarifying questions. Subagent approval requests appear in the parent conversation with the subagent's name so you can approve without switching threads.

## Remembering DoeDesk tool approvals

When Codex asks to run a built-in DoeDesk tool, such as starting a delegate, choose **Always allow in this project** to remember your approval for that tool and Codex instance. New threads in the same project use the saved approval.

Open **Settings → Tools → DoeDesk tools** to revoke an approval. On mobile, open **Settings → Chats → DoeDesk tools**. **Reset all** clears the approvals shown by your current filters.

## Git push hooks below Full access

When an agent below **Full access** opens a PR using DoeDesk's built-in pull request tool and the push would execute local Git hooks (`pre-push`, `reference-transaction`, or `hook.<name>.command`), DoeDesk prompts you every time—naming the branch and hook files/commands—before pushing.

- Declining cancels the push. There is no "always allow" option, and Plan mode prompts too.
- Providers that can't show this prompt push without running hooks and inform the agent.
- Direct shell commands (`git push`, `gh pr create`) follow the provider's normal command approval rules instead.

## Provider differences

Providers enforce permissions differently, and some read-only actions proceed even in **Supervised**:

- **Auto mode**: Supported by Codex, Claude, and Antigravity (account-dependent; falls back to Supervised if unavailable).
- **Claude**: In **Auto**, asks about actions its review leaves open (unavailable if disabled in Claude settings or by the model). In **Full access**, Claude's own settings can still require approval or block dangerous removals. While an approval is pending, typing a reply declines it with feedback directly to that agent or subagent.
- **Codex**: In **Full access**, skips dangerous-command prompts, though managed network restrictions can still prompt unless commands were allowed for the session.
  Codex offers only the modes your organization's `requirements.toml` or device management allows. If it rules out `danger-full-access`, **Full access** is unavailable and a thread already set to it runs in **Supervised**; if it also rules out `read-only`, pick a mode Codex offers. This covers sandbox requirements only, not approval-policy requirements, and when Codex can't report its requirements every mode stays offered.
- **Antigravity**: May still send native approval prompts in **Full access**.

See the [provider guides](./install.md#providers) for provider-specific setup and limits.
