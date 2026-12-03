# Welcome page

DoeDesk shows setup when you open a new installation. Existing workspaces skip
it. Setup asks one thing per step, in English or Arabic: the language, how names
and numbers are masked, your DoeDesk account, two optional questions about your
work, usage data where it applies, and the AI to use. In Developer mode it also
offers folders from your Claude Code and Codex history, and the phone app.
Steps that do not apply are left out.

Setup remembers where you are. If you quit, it reopens at the same step with
your answers kept. **Back** returns to an earlier step to change the masking or
usage-data choice or to check the AI again. An account you created or Terms you
accepted cannot be undone from setup, so that step shows them as done; to use
another account, sign out in **Settings → Privacy**.

To see the page again, go to **Settings → About → Welcome page** and select
**Open**. Direct links, such as Settings, open normally before setup is done.

The hosted app at app.doedesk.com does not open the page. With no computer connected,
it asks you to sign in to DoeDesk Connect, then to install DoeDesk and run
`doedesk connect` on your computer. From home, it adds compatible computers linked to your account and
opens the app. To add more computers later, use **Settings → Computers**.

If DoeDesk cannot confirm the workspace during startup, it shows
**Still connecting** instead of opening the app. Select **Reload** to try again.

If DoeDesk cannot read your saved settings, it shows **Could not read settings**.
Select **Retry** after storage becomes available. Setup does not replace
unreadable settings with defaults.

## Agents

DoeDesk lists the agents it found on the computer first, ready ones on top.
**Add more** lists every other agent DoeDesk supports, A to Z. When no agent
is found, it reads **Set up an AI** and opens by itself:

- **Turn on** enables an agent that is off on this computer, including one only
  some projects use. DoeDesk then checks whether it is installed and signed in.
- For Claude, **Set up** downloads Claude and then opens sign-in in your browser.
  Nothing is typed in a terminal. If Claude is already on the computer, **Sign in**
  goes straight to the browser, and DoeDesk finishes by itself once you approve.
  When you use DoeDesk from another device, the page shows a code instead: paste
  it into the box on the card. If your browser does not come back to DoeDesk,
  choose **Sign in with a code instead**.
- For Codex, **Set up** offers sign-in with your ChatGPT account or your own
  Codex CLI. **Use existing CLI** opens the terminal to install or sign in, and
  **Continue with ChatGPT** stays available until Codex is signed in.
- When DoeDesk knows an installed version does not work with it, **Update** opens
  the agent in **Settings → AI accounts**, which shows the version to use and updates it
  when it can.
- Other agents, and agents that could not load, open their page in
  **Settings → AI accounts**.

In Developer mode on the desktop app, when the folder of the `doedesk` command is not
on your `PATH`, **Add to PATH** adds one line to your shell's startup file.

### Finding AI programs

Open **Find an installed AI program** to see each AI program DoeDesk found,
with its path and version. It looks without asking in your terminal's `PATH`, the
usual install folders (Homebrew, `~/.local/bin`, npm, nvm, fnm, Volta, Bun, asdf,
mise, pnpm), and inside the ChatGPT, Codex and Claude apps. Select **Use** to run a
different copy; DoeDesk saves it as the AI's program path in **Settings → AI accounts**.

If your tools live on another drive, select **Look on other drives**, tick the
drives to search, and select **Search**. Nothing else is searched. Network drives
and disk images are listed only after **Show network drives and disk images**.
DoeDesk reads file and folder names only, skips caches, version control folders,
package folders and virtual machines, and stops after two minutes or **Stop**.
What it finds stays on this computer. To name a program yourself, select
**Point to a program** and enter its full path.

The setup terminal, which only Codex's **Use existing CLI** opens, uses the home
directory and environment configured for the provider instance. Sensitive values remain redacted in Settings and
terminal metadata while the terminal process can use them.

**Continue** waits for one ready AI. Select **Skip for now** (or **Start without
an AI** on the last step) to go on without one. Checked folders are still imported.
A chat then shows **Connect an AI tool to start chatting** above the message box,
with **Set up Claude** right there, until one tool is ready. **Find an installed AI
program** is also at the bottom of the list in **Settings → AI accounts**.

## Phone

Scan the code with your phone to open the App Store on an iPhone or Google Play
on Android. Then select **Sign in to DoeDesk Connect**, which uses your DoeDesk
account, and allow this computer when DoeDesk asks, so the app can reach
it. Sign in to the mobile app with that same DoeDesk account. If you are
signed in but this computer is not shared yet, select **Set up DoeDesk Connect**. If DoeDesk Connect is on but the app cannot reach this computer,
select **Check DoeDesk Connect** to see why. The page leaves the phone out on builds
without DoeDesk Connect, or when your organization turns it off. You can still pair the
app with a code from **Settings → Sharing & access**.

## Projects

DoeDesk finds directories that Claude Code or Codex has used. Git repositories
are listed first, newest activity on top. When the remote is on GitHub, the
group shows the repository as `owner/name`. Clones with the same remote share
one group. Directories that are not git repositories sit under "Other folders".

The page offers git repositories active within the last 30 days with at least
three conversations, already checked. Projects already in DoeDesk are not checked
again. Uncheck the box to start without them, or
select **Review all** to pick from everything found, with "Select all" and
"Select none". Linked worktrees of bare repositories
can be offered as separate projects. Conversations in other linked git worktrees
count toward their main checkout, so a repository is offered even if you only
worked in its worktrees. Codex scratch directories under `Documents/Codex`, and
anything under `Downloads` are not offered.

A large or malformed history can reach the scan limit. DoeDesk keeps the
projects it found and warns when projects or conversations may be missing.

Imported projects include Claude and Codex conversations active within the last
30 days. You can continue those conversations in DoeDesk.

Conversation import is best effort. DoeDesk keeps the first user prompt and the
newest remaining visible user and assistant messages, with 200 messages total.
It omits tool activity and attachments. For Codex, it omits generated setup
context only when a canonical user event and a valid shared turn ID identify the
same user turn. Ambiguous legacy or response-only context stays in the imported
conversation so DoeDesk does not remove user text. For Claude, slash commands
and `!` shell commands appear as you typed them; their output, background task
notifications and interruption markers are left out, and a conversation that
only ran commands such as `/clear`, with no reply, is skipped. It reads one
conversation at a time and skips files larger than 4 GiB. It also skips a conversation when the
message text and metadata it keeps need more than 32 MiB of memory. Tool output
does not count toward that limit. It skips a conversation with more than 100,000
records every time, so opening the page again does not import it. It ignores
malformed records and conversations with no messages, such as a session opened
in an editor but never used. It skips unreadable or unparseable conversations.

Each import attempt reads up to 100 conversations and 4 GiB per project.
Conversations with no messages count toward the 4 GiB but not the 100. To
continue a large batch, open the Welcome page again and pick the project in
**Review all**. Completed conversations are not imported again. You can continue
without the remaining history.

You can start without importing. While an import runs, DoeDesk stays on the
Welcome page. If you quit, open the Welcome page again from **Settings → About**; the
projects you started stay checked.
