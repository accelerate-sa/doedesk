# FAQ

## What is DoeDesk?

A desktop app that lets you use the AI subscription you already have on confidential files.
Before your AI sees a file, the details that identify people are replaced with stand-ins. You
review what was found, your AI works on that copy, and the real values come back in its answers
and in your own files. See [Privacy](./privacy.md).

DoeDesk does not include an AI of its own. It runs the AI tool you sign in to, such as Claude
or Codex (ChatGPT), and does not work without one.

## Can I use DoeDesk with my Claude or ChatGPT subscription?

Yes. Sign in on the welcome page or in **Settings → AI accounts**. Which tools can be used on
confidential files depends on your computer: see
[Which AI tools work on confidential files](./ai-tools.md).

## Can using DoeDesk get my AI account banned?

DoeDesk runs the AI company's own program (Claude Code, Codex, or Google's Antigravity for
Gemini) and changes nothing that program sends. That is the way each company allows its
subscription to be used. DoeDesk cannot promise what any AI company will decide about an
account.

## How much does DoeDesk cost?

The app is free and open source. You pay your AI company for your own subscription; DoeDesk
does not resell it.

DoeDesk Cloud, which finds names and reads scanned pages, is free during its limited beta, with
a [monthly allowance](./privacy.md#finding-the-names). A paid monthly subscription is planned,
with at least 30 days' notice before anything changes. If you run your own detection service
you need no DoeDesk account.

## Where does my text go?

- **To your AI company**, from your computer, under your own subscription. In a Masked or
  Redacted chat it receives your messages and files with personal details replaced or removed.
- **To your detection service**, so that names, organizations and addresses can be found. With
  DoeDesk Cloud that is a server in Saudi Arabia, which checks the text in memory and keeps no
  copy. It receives the text before you review it. With your own detection service, nothing
  goes to DoeDesk Cloud.
- **Nowhere else.** DoeDesk also reports which of its features are used, without your text;
  you can turn that off. See [Product usage data](./telemetry.md).

What is not hidden, and what is sent as written, is in
[What DoeDesk does not protect](./limits.md).

## Does it work on Windows, Mac, and Linux?

Yes: Macs with Apple Silicon, 64-bit Windows, and Linux. Claude, Codex and Gemini can be used
on confidential files on all three. The few differences between systems are in
[What DoeDesk does not protect](./limits.md#masked-and-redacted-chats-on-each-system). See
[Install DoeDesk](./install.md) and [DoeDesk on Windows](./windows.md).

## Does DoeDesk work without the internet, or with a local model?

No. Your AI tool runs at the AI company you subscribe to, over the internet. Two parts can run
on servers of your own: the [detection service](./privacy.md#running-your-own-service) and the
[worker that reads sealed files](./privacy.md#who-runs-the-worker).

## Can I use an API key or OpenRouter instead of a subscription?

Yes. Add another instance of the AI tool in **Settings → AI accounts** with its own environment
variables and endpoint; your subscription setup stays untouched. See
[OpenRouter for Claude](./providers-claude.md#openrouter-and-local-routers) and
[Providers](./install.md#providers).

## Can I add a bunch of accounts for one provider?

DoeDesk has no automatic switcher between many accounts, so as not to put an account at risk
under an AI company's terms. Adding a separate work or personal account is supported
([Codex](./providers-codex.md#use-multiple-accounts),
[Claude](./providers-claude.md#multiple-accounts-and-presets)).

## Is DoeDesk open source?

Yes, under the GNU Affero General Public License, version 3 or later. It is built on T3 Code by
T3 Tools, whose code is under the MIT license. An organization that cannot take software under
the AGPL can ask for a commercial licence at hello@doedesk.com. See
[Open source licenses](./open-source-licenses.md).

## Is there voice input?

Yes. See [Voice input](./voice-input.md). Transcript clean-up, if you turn it on, is sent as
written: see [What is sent as written](./limits.md#what-is-sent-as-written).

## I am a programmer. Where are the terminal and Git?

Turn on **Developer mode** in **Settings → General**. It shows the terminal, Git, pull requests
and the other programming tools DoeDesk shares with T3 Code. Their pages are under
[Developer mode](./README.md#developer-mode) in the guide.

## Can I use DoeDesk from my phone or another computer?

Yes. Your chats run on the computer where DoeDesk is installed, which has to
stay on; a phone or another computer shows them, with real values restored by that computer.
See [Remote access](./remote-access.md).

## Why is my AI tool not showing up?

Usually the tool is not installed, not signed in, or not on the `PATH` of the computer the
chats run on (especially with version managers). Claude and ChatGPT can be installed and signed
in from **Settings → AI accounts**. For a tool you installed yourself, sign in on that computer
first (for example `codex login`) and set **Binary path** there if needed.
