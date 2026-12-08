# Welcome page

DoeDesk shows setup when you open a new installation. Existing workspaces skip it. Setup puts
privacy first and asks one thing per step, in English or Arabic:

1. **Language.**
2. **De-identification**: how names and addresses are found, with DoeDesk Cloud or your own
   detection service. See [Finding the names](./privacy.md#finding-the-names).
3. **Account**: sign in to DoeDesk or create an account, and accept the Terms.
4. **About your work**: two optional questions.
5. **Usage data**, where the choice applies. See [Product usage data](./telemetry.md).
6. **Connect an AI tool**: Claude, Codex or Antigravity (Gemini). See [AI tools](#ai-tools).
7. **Phone**: optional. See [Phone](#phone).

In Developer mode, setup also offers to [import folders](#folders) from your Claude Code and
Codex history, before the phone step. Steps that do not apply are left out.

Setup remembers where you are. If you quit, it reopens at the same step with your answers
kept. **Back** returns to an earlier step to change the de-identification or usage-data choice
or to check the AI tools again. An account you created or Terms you accepted cannot be undone
from setup, so that step shows them as done; to use another account, sign out in
**Settings → Privacy**.

To see the page again, go to **Settings → About → Welcome page** and select **Open**. Direct
links, such as Settings, open normally before setup is done.

The hosted app at app.doedesk.com does not open the page. With no computer connected,
it asks you to sign in to DoeDesk Connect, then to install DoeDesk and run
`doedesk connect` on your computer. From home, it adds compatible computers linked to your account and
opens the app. To add more computers later, use **Settings → Computers**.

If DoeDesk cannot confirm the workspace during startup, it shows
**Still connecting** instead of opening the app. Select **Reload** to try again.

If DoeDesk cannot read your saved settings, it shows **Could not read settings**.
Select **Retry** after storage becomes available. Setup does not replace
unreadable settings with defaults.

## AI tools

DoeDesk uses the AI subscription you already have. The step lists Claude, Codex and
Antigravity (Gemini) with what each still needs: **Ready**, **Installed · up next** or **Not
set up**. Other AI tools DoeDesk found on the computer come after them.

Select **Set up** on one tool, or **Set up all** to do every tool that needs it, one after
another. The tool's row opens into numbered steps, and the same steps serve all three tools:

1. **Install.** DoeDesk downloads the tool with its official installer and shows the progress.
   A tool already on the computer skips this step.
2. **Open the sign-in page.** Select **Open** to sign in at the vendor's own page (claude.ai,
   ChatGPT or Google) in your browser. DoeDesk never asks for that account's password. When the
   browser is on the computer that runs DoeDesk, setup finishes by itself once you approve.
3. **Paste the code.** When you use DoeDesk from another device, the sign-in page cannot hand
   back to DoeDesk. Claude's page shows a code to paste into the box on the row. Codex works the
   other way: copy the code DoeDesk shows and enter it on OpenAI's page. The first time, turn on
   device code sign-in in your ChatGPT security settings.

**Cancel** stops a setup in progress, and **Copy link** lets you open the sign-in page in a
different browser.

**Other ways to sign in**, under the current step, offers the tool's other methods, such as an
API key, and **Use a terminal** for people who prefer the tool's own commands. Where the
computer cannot install a tool for you, the step says so and offers a terminal instead.

Also in the list:

- **Turn on** enables a tool that is off on this computer. DoeDesk then checks whether it is
  installed and signed in.
- **Update** appears when an installed version does not work with DoeDesk. It opens the tool in
  **Settings → AI accounts**, which shows the version to use and updates it when it can.
- **Add another AI tool** lists the other tools DoeDesk supports. When nothing was found, it
  reads **Set up an AI tool** and opens by itself.

**Continue** waits for one ready AI tool. Select **Skip for now** (or **Start without an AI
tool** on the last step) to go on without one.

### In a chat

With no AI tool ready, a chat shows **Connect an AI tool to start chatting** above the message
box, with a **Set up** button for the tool (**Set up Claude**, for example). It opens the same
numbered steps, so you never need a terminal to recover. **Other AI tools** opens
**Settings → AI accounts**.

### Find an installed AI program

If DoeDesk does not see a tool you already installed, open **Find an installed AI program**,
on this step and at the bottom of the list in **Settings → AI accounts**. It shows each AI
program DoeDesk found, with its path and version. It looks without asking in your terminal's
`PATH`, the usual install folders (Homebrew, `~/.local/bin`, npm, nvm, fnm, Volta, Bun, asdf,
mise, pnpm), and inside the ChatGPT, Codex and Claude apps. Select **Use** to run a different
copy; DoeDesk saves it as that tool's program path.

If your tools live on another drive, select **Search other drives**, tick the drives to search,
and select **Search**. Nothing else is searched. Network drives and disk images are listed only
after **Show network drives and disk images**. DoeDesk reads file and folder names only, skips
caches, version control folders, package folders and virtual machines, and stops after two
minutes or **Stop**. What it finds stays on this computer. To name a program yourself, select
**Choose a program manually** and enter its full path.

In Developer mode on the desktop app, when the folder of the `doedesk` command is not on your
`PATH`, **Add to PATH** adds one line to your shell's startup file.

## Phone

Scan the code with your phone to open the App Store on an iPhone or Google Play
on Android. Then select **Sign in to DoeDesk Connect**, which uses your DoeDesk
account, and allow this computer when DoeDesk asks, so the app can reach
it. Sign in to the mobile app with that same DoeDesk account. If you are
signed in but this computer is not shared yet, select **Set up DoeDesk Connect**. If DoeDesk
Connect is on but the app cannot reach this computer, select **Check DoeDesk Connect** to see
why. Setup leaves the phone step out on builds without DoeDesk Connect, or when your
organization turns it off. You can still pair the app with a code from
**Settings → Sharing & access**. The phone step needs no Developer mode.

## Folders

In Developer mode, setup offers folders that Claude Code or Codex has used. Outside Developer
mode, or to import more later, open **Settings → Folders → Import folders and their chats**.
It scans the computer shown there and opens the full list; pick another computer in Settings to
import from it.

Git repositories are listed first, newest activity on top. When the remote is on GitHub, the
group shows the repository as `owner/name`. Clones with the same remote share one group.
Directories that are not git repositories sit under "Other folders".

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
