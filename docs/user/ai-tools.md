# Which AI tools work on confidential files

DoeDesk runs the AI tool you already have: Claude, Codex (ChatGPT) and others. A chat can be
**Masked** or **Redacted** only with a tool that DoeDesk can keep to the files you give that
chat, on the computer the chat runs on. Every tool can be used in an **Unmasked** chat, which
sends your files as written. The three modes are explained in
[Privacy](./privacy.md#choosing-how-a-chat-is-sent).

| AI tool                               | Mac                        | Linux                      | Windows                    |
| ------------------------------------- | -------------------------- | -------------------------- | -------------------------- |
| Claude                                | Masked, Redacted, Unmasked | Masked, Redacted, Unmasked | Masked, Redacted, Unmasked |
| Codex (ChatGPT)                       | Masked, Redacted, Unmasked | Masked, Redacted, Unmasked | Unmasked only              |
| OpenCode                              | Masked, Redacted, Unmasked | Masked, Redacted, Unmasked | Unmasked only              |
| Pi                                    | Masked, Redacted, Unmasked | Unmasked only              | Unmasked only              |
| Gemini (Antigravity)                  | Unmasked only              | Unmasked only              | Unmasked only              |
| Cursor, Grok, Kiro and any other tool | Unmasked only              | Unmasked only              | Unmasked only              |

- **Unmasked only** means the tool has not yet been shown to stay inside the files you give it
  on that system. DoeDesk does not use it for a Masked or Redacted chat until it has.
- On Linux, Masked and Redacted chats need the `bubblewrap` package, and with Claude also
  `socat`. Install them with your system's package manager.
- OpenCode means OpenCode 1 with the server DoeDesk starts for it. OpenCode 2, and an OpenCode
  server you run yourself, are Unmasked only.
- On Windows, read [DoeDesk on Windows](./windows.md) first.
- Gemini and Pi are offered only in Developer mode. See
  [Gemini and Pi](#gemini-and-pi) below.

## If the chat says a tool cannot be used

A new chat starts as Masked. When the AI tool you chose cannot be used that way on this
computer, DoeDesk never sends your message with it anyway. The message stays unsent, and the
chat says why:

> {tool} cannot be used in a Masked or Redacted chat…

Under the message you have two choices:

- **Choose another AI tool.** Pick one that the table lists for your system. Your message is
  still in the message box.
- **Send this chat Unmasked.** The chat is then sent as written: nothing is replaced, and your
  AI works in your real folder. The first time, DoeDesk asks you to confirm. Do this only for
  work that is not confidential.

The sentence ends with the reason. What to do for each:

| The chat says                                                                | What it means                                                            | What to do                                                                                                                               |
| ---------------------------------------------------------------------------- | ------------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------- |
| "…yet: DoeDesk cannot keep it to the files you give a chat."                 | DoeDesk has no way yet to hold this tool to a chat's files.              | Use Claude, Codex or OpenCode.                                                                                                           |
| "…yet: it has not been tested on the kind of computer this chat runs on."    | The tool is held to a chat's files here, but no real chat has proved it. | Use Claude, Codex or OpenCode.                                                                                                           |
| "…on the operating system of the computer this chat runs on."                | On Windows, only Claude can be used this way today.                      | Use Claude, or run the chat on a Mac or a Linux computer.                                                                                |
| "…the computer this chat runs on is missing a program DoeDesk needs for it." | On Linux, `bubblewrap` or `socat` is not installed.                      | Install the missing package and send again. On Windows, install DoeDesk again from [doedesk.com/download](https://doedesk.com/download). |
| "…its sign-in cannot be reached from one."                                   | The tool keeps its sign-in where a held tool cannot read it.             | Sign in to the tool again in **Settings → AI accounts**, then send again. If the chat says the same, use another tool.                   |

A chat that runs on another computer follows that computer's system, not the one you are
reading on.

## Gemini and Pi

DoeDesk offers two sign-ins only after you turn on **Developer mode** in **Settings →
General**, and shows a warning where you set them up:

- **Gemini, through Google's Antigravity.** Google has said that using an Antigravity sign-in
  with tools other than its own breaks its terms, and has suspended accounts for it. DoeDesk
  cannot make this safe. Use an API key if the Google account matters to you. Gemini cannot be
  used in a Masked or Redacted chat yet.
- **Pi**, when it signs in to a Claude, ChatGPT, Gemini or Copilot plan as a program of its
  own. Anthropic and Google say that using a plan this way breaks their terms. An API key in Pi
  does not have this problem.

See also [Can using DoeDesk get my AI account banned?](./faq.md#can-using-doedesk-get-my-ai-account-banned)
