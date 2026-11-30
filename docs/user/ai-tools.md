# Which AI tools work on confidential files

DoeDesk offers three AI tools: Claude, Codex (ChatGPT), and Gemini through Google's
Antigravity. A chat can be **Masked** or **Redacted** only with a tool that DoeDesk can keep to
the files you give that chat, on the computer the chat runs on. Every one of the three can be
used in an **Unmasked** chat, which sends your files as written. The three modes are explained in
[Privacy](./privacy.md#choosing-how-a-chat-is-sent).

| AI tool              | Mac                        | Linux                      | Windows                    |
| -------------------- | -------------------------- | -------------------------- | -------------------------- |
| Claude               | Masked, Redacted, Unmasked | Masked, Redacted, Unmasked | Masked, Redacted, Unmasked |
| Codex (ChatGPT)      | Masked, Redacted, Unmasked | Masked, Redacted, Unmasked | Masked, Redacted, Unmasked |
| Gemini (Antigravity) | Masked, Redacted, Unmasked | Masked, Redacted, Unmasked | Masked, Redacted, Unmasked |

- On Linux, nothing else needs to be installed: DoeDesk brings the sandbox it keeps an AI tool
  in. Some computers do not allow it, Ubuntu 24.04 among them unless whoever manages the computer
  allows it; Masked and Redacted chats then do not start (see below).
- In a Masked or Redacted chat your AI can use the programs that came with your computer or that
  you installed for everyone (Git, Python, the tools under `/usr` or `/opt`). Programs installed
  only in your own home folder, such as a `node` from a version manager, are not available to it
  there.
- On Windows, read [DoeDesk on Windows](./windows.md) first.
- If you signed in to Gemini before, you may have to sign in again first. See [Gemini](#gemini)
  below.
- What still differs between the systems is in
  [What DoeDesk does not protect](./limits.md#masked-and-redacted-chats-on-each-system).

## If the chat says a tool cannot be used

A new chat starts as Masked. When the AI tool you chose cannot be used that way on this
computer, DoeDesk never sends your message with it anyway. The message stays unsent, and the
chat says why:

> {tool} cannot be used in a Masked or Redacted chat…

Under the message you have two choices:

- **Choose another AI tool.** Pick one that the table lists for your system. Your message is
  still in the message box.
- **Send this chat Unmasked.** The chat is then sent as written: nothing is replaced, and your
  AI works in your real folder and can reach your whole computer. The first time, DoeDesk asks
  you to confirm. Do this only for work that is not confidential. In a folder with sealed files
  Unmasked is refused: choose another AI tool there, or unseal the files.

The sentence ends with the reason. What to do for each:

| The chat says                                                                 | What it means                                                               | What to do                                                                                                                   |
| ----------------------------------------------------------------------------- | --------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------- |
| "…yet: DoeDesk cannot keep it to the files you give a chat."                  | DoeDesk has no way yet to hold this tool to a chat's files.                 | Use Claude, Codex or Gemini.                                                                                                 |
| "…yet: it has not been tested on the kind of computer this chat runs on."     | The tool is held to a chat's files here, but no real chat has proved it.    | Use Claude, Codex or Gemini.                                                                                                 |
| "…on the operating system of the computer this chat runs on."                 | This tool cannot be held to a chat's files on this system yet.              | Use Claude, Codex or Gemini.                                                                                                 |
| "…the computer this chat runs on is missing a program DoeDesk needs for it."  | This copy of DoeDesk lacks the program that keeps a tool to a chat's files. | Install DoeDesk again from [doedesk.com/download](https://doedesk.com/download).                                             |
| "…does not allow the protection that keeps it inside the copy of your files." | The computer's settings forbid that program, as Ubuntu 24.04's do.          | Ask whoever manages the computer to allow it (see [Linux](./install.md#linux-and-ubuntu-2404)), or work on a Mac or Windows. |
| "…its sign-in cannot be reached from one."                                    | The tool keeps its sign-in where a held tool cannot read it.                | Sign in to the tool again in **Settings → AI accounts**, then send again. If the chat says the same, use another tool.       |

A chat that runs on another computer follows that computer's system, not the one you are
reading on.

## Gemini

DoeDesk uses your Gemini subscription through Antigravity, Google's own program, which is the
way Google allows a Gemini subscription to be used. Add it under **Settings → AI accounts**.

Gemini can be used in Masked and Redacted chats on a Mac, on Windows and on Linux.

If you signed in to Gemini before updating DoeDesk, or signed in through Antigravity itself, your
sign-in may be kept where a Masked chat cannot reach it. The chat then says "…its sign-in cannot
be reached from one." Sign in to Gemini again under **Settings → AI accounts** (sign out first if
it shows you as signed in), then send again.

See also [Can using DoeDesk get my AI account banned?](./faq.md#can-using-doedesk-get-my-ai-account-banned)
