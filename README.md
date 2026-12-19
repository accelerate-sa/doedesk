<p align="center">
  <img src="./assets/prod/logo.svg" width="72" height="72" alt="">
</p>

<h1 align="center">DoeDesk</h1>

<p align="center">Use Claude, Codex (ChatGPT) and Gemini on confidential files — without handing over client identities.</p>

<p align="center">
  <a href="https://doedesk.com/download">Download</a> ·
  <a href="https://doedesk.com">Website</a> ·
  <a href="./docs/user/privacy.md">How protection works</a> ·
  <a href="./docs/user/t3-code.md">Differences from T3 Code</a> ·
  <a href="./COMMERCIAL-LICENSE.md">Commercial licence</a>
</p>

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="./.github/readme/welcome-dark.png">
    <img src="./.github/readme/welcome-light.png" width="720" alt="DoeDesk desktop app for confidential AI workflows.">
  </picture>
</p>

In a **Masked** chat, DoeDesk replaces detected names, IDs and account numbers in a copy of your files. You can review the copy in **De-identification Studio** before your AI sees it. DoeDesk restores the real values in replies and edits. **Unmasked** chats send the originals.

DoeDesk is an unofficial fork of [T3 Code](https://github.com/pingdotgg/t3code), rebuilt for private knowledge work: lawyers, HR, compliance, finance, healthcare and founders whose client files must not reach an AI provider in the clear. It is not affiliated with, endorsed by, or maintained by T3 Tools, Inc. See [DoeDesk and T3 Code](#doedesk-and-t3-code) for what the fork changes.

## Project status

[**DoeDesk v2026.12.14**](https://github.com/accelerate-sa/doedesk/releases/tag/v2026.12.14) is based on T3 Code v0.1.15. Desktop builds are available for Apple Silicon Macs, Windows x64 and Linux x64/arm64. Claude, Codex and Gemini now support Masked and Redacted chats on all three systems.

This release adds [folder protection](./docs/user/privacy.md#folder-protection). Choose **General**, **Enhanced** or **Custom** for each folder, and list phrases to always hide. Detection now checks across pages, including scans. **Review the protected copy before sending**: faint scans, short names and private references can still be missed.

## Three ways to protect sensitive files

| Mode                      | How it works                                                                                                                                                                                              | Best for                                                                                     |
| ------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------- |
| **Mask (Reversible)**     | Replaces names, IDs, IBANs, phone numbers, and references with random stand-ins (`DOE_PERSON_FBJD2`) mapped in a local vault on your device, then restores real values in replies and written files.      | Drafting contracts, analyzing client matters, summarizing financial & HR files with your AI. |
| **Redact (Irreversible)** | Permanently strips detected identifiers with **zero vault writes** so nothing can be re-identified later.                                                                                                 | Preparing sanitized copies for external sharing, audits, or non-reversible workflows.        |
| **Seal (Private Worker)** | Keeps a document's contents away from your AI provider — read only by a worker on your own server, or one DoeDesk Cloud hosts for organizations. Your AI receives short answers about it, never the file. | Restricted legal, financial, or regulated records that cannot touch third-party AI APIs.     |

## What DoeDesk does today

- **De-identification Studio & review before sending:** Before a message gives your AI new files, DoeDesk stops and shows what it found in each: review them in the Studio, where you can mask, redact or keep every item, or send as found. A folder can be set to **Always require my review**.
- **Your own files, edited:** Your AI's work is carried back to your folder with real values restored. An edit to a Word, Excel or PowerPoint file lands in your own file, paragraph by paragraph and cell by cell. With **Ask first**, its changes wait for your approval, and a file you changed meanwhile is never overwritten.
- **Full document coverage:** Native handlers for `.txt`/`.md`, `.pdf` and scanned images (given to your AI as pictures with each value covered), `.docx`, `.xlsx`/`.csv`, and `.pptx` — plus **local QR and barcode detection** (including Saudi ZATCA e-invoice TLV payloads).
- **Arabic, English & Saudi-native detection:** Built from the ground up for bilingual workspaces — detects Arabic and English names, Saudi national/resident IDs, 70-series Unified Numbers, IBANs, bank account numbers, serials, shortlinks, and Arabic-Indic digits.
- **Fail-closed & local vault:** The mapping vault never leaves your computer. A message or a file that cannot be checked is never given to your AI.
- **Decoupled enterprise providers (zero lock-in):** Independently choose **OCR (8 providers)**, **Entity Detection (8 providers)**, and **Sealed Worker (3 providers)** in Settings — use DoeDesk Cloud, your own Azure / AWS / Google Cloud endpoints, or a fully self-hosted stack without signing out.
- **Your own AI subscription:** Sign in to Claude, Codex (ChatGPT) or Gemini (Antigravity) with your own account.
- **Verifiable cloud infrastructure:** DoeDesk Cloud processes text and scans in stateless encrypted memory (AMD SEV-SNP confidential VM in Jeddah, Saudi Arabia), stores zero document content, publishes its server code at [accelerate-sa/doedesk-server](https://github.com/accelerate-sa/doedesk-server), and signs every production release into a public Sigstore transparency log (`https://api.doedesk.com/v1/release`).

## Install

Download DoeDesk from [doedesk.com/download](https://doedesk.com/download) or the [latest release](https://github.com/accelerate-sa/doedesk/releases/latest):

- **macOS (Apple Silicon):** Open `DoeDesk-arm64.dmg` (signed and Apple notarized) and drag DoeDesk to Applications.
- **Windows (x64):** Run `DoeDesk-x64.exe`. Starting with 2026.12.15, verify the publisher is **ESTABLISHMENT ALTASAROUH AL TIKANI**.
- **Linux (x64 or arm64):** Make `DoeDesk-x86_64.AppImage` or `DoeDesk-arm64.AppImage` executable and run it, or install `DoeDesk-amd64.deb` / `DoeDesk-arm64.deb` with `apt`.

> [!IMPORTANT]
> **Windows 11: no “Run anyway” option?** Smart App Control can block the installer outright. It has no per-app exception. If the message mentions the Microsoft Store instead, you may only need to change where Windows gets apps. [Match the warning to the right setting](./docs/user/windows.md#windows-11-installation-blocks) before turning off any protection.

macOS, Windows, and Linux AppImage builds update automatically. The user guide starts at [docs/user/README.md](./docs/user/README.md). Sign in with a Saudi phone number, by email anywhere, or connect your own detection and OCR providers directly under **Settings → Privacy**.

## Which AI tools work on confidential files

Claude, Codex (ChatGPT) and Gemini (Antigravity) support all three chat modes on macOS, Linux and Windows. Masked and Redacted chats require an operating-system sandbox. If the computer blocks it, DoeDesk stops before sending anything. This can happen on Ubuntu 24.04. Switching to Unmasked sends the original content.

See [Which AI tools work on confidential files](./docs/user/ai-tools.md), [DoeDesk on Windows](./docs/user/windows.md) and [What DoeDesk does not protect](./docs/user/limits.md).

## Bring your own detection & OCR

DoeDesk supports decoupled enterprise providers out of the box (Azure, AWS, Google Cloud, Presidio, Ollama, custom OpenAI-compatible workers, and self-hosted HTTP services). Any custom HTTP service answering these two endpoints works immediately:

```http
POST /v1/detect   { "texts": ["..."] }  ->  { "results": [{ "entities": [{ "start", "end", "kind" }] }] }
POST /v1/ocr      <image or PDF bytes>  ->  { "text": "..." }
```

Configure providers independently in **Settings → Privacy**. See [docs/user/privacy.md](./docs/user/privacy.md) for architecture details and known boundaries.

## Enterprise & teams

For law firms, financial institutions, healthcare, and regulated organizations, DoeDesk offers:

- **14-day Free Evaluation Pass** (up to 10 seats, with hosted regional worker access)
- **Organization controls:** Pooled monthly allowances, domain onboarding, region locking (`sa` / `global`; the hosted worker is not offered in the EU yet), and dedicated isolated worker pools
- **Customer-hosted & commercial licensing:** Deploy inside your own VPC or on-premise environment under a commercial licence ([COMMERCIAL-LICENSE.md](./COMMERCIAL-LICENSE.md))

Write to [hello@doedesk.com](mailto:hello@doedesk.com) to request an evaluation pass or our Security & PDPL Trust Pack.

## Build from source

```sh
curl -fsSL https://vite.plus | bash   # installs the `vp` command
vp i
vp run dev
```

`packages/privacy-gateway` holds the de-identification engine, local detectors, QR/ZATCA scanner, PDF/Office handlers, and decoupled provider adapters as a standalone Node package with no dependency on the desktop shell.

## Contact

Please contact us before opening a pull request. For bug reports and proposed changes, write to [hello@doedesk.com](mailto:hello@doedesk.com).

## DoeDesk and T3 Code

[T3 Code](https://github.com/pingdotgg/t3code), by T3 Tools Inc., is an open-source app for running coding agents such as Claude Code and Codex with your own subscription. The agent runtime, the interface foundation, remote access and the phone app in DoeDesk come from it. DoeDesk merges in new T3 Code versions, and every DoeDesk release names the T3 Code version it is based on.

What DoeDesk changes:

- **De-identification.** `packages/privacy-gateway` finds names, IDs and account numbers, replaces them in a copy, keeps the mapping in a vault on your computer, and restores the real values in answers and edited files. Chats are Masked by default; Redacted and Unmasked are the other two modes.
- **Agents kept to the files you give them.** In a Masked or Redacted chat the AI tool runs under an operating-system sandbox on macOS, Linux and Windows, so it reads the de-identified copy and not your real folder. See [sandbox requirements](#which-ai-tools-work-on-confidential-files).
- **Sealed documents.** A sealed file is never given to your AI provider. A worker on your own server, or one DoeDesk Cloud hosts, reads it and returns short answers.
- **Three AI tools.** DoeDesk offers Claude, Codex and Gemini (Antigravity). T3 Code's other providers stay in the source tree, hidden, so that new T3 Code versions merge cleanly.
- **Arabic first.** The interface is translated and laid out right-to-left, with serif typography: Redaction for English and Noto Naskh Arabic in this repository, and Thmanyah Serif in official builds (its licence does not allow redistribution, so its files are not in the repository).
- **Its own names.** The apps, the installers and the command line are DoeDesk's: the command is `doedesk`, and data lives in `~/.doedesk`. Some internal names keep the `t3` prefix (package names such as `@t3tools/*`, `T3CODE_*` environment variables, `t3.json`, the `t3_*` tools agents call) so the fork stays close to T3 Code.
- **Its own releases.** DoeDesk uses calendar versions (`2026.12.0`) and runs checks and release builds locally on the maintainer’s machines. The [local CI reporter](./infra/local-ci/README.md) posts commit statuses without exposing the PC to GitHub Actions. See [docs/operations/doedesk-release.md](./docs/operations/doedesk-release.md).

**DoeDesk Cloud** is the hosted service behind the default setup: entity detection, OCR and the hosted sealed-file worker. Detection and OCR run in a confidential VM in Jeddah, Saudi Arabia, store no document content, and their server code is published at [accelerate-sa/doedesk-server](https://github.com/accelerate-sa/doedesk-server). It is optional: every part of it can be replaced with your own provider or a self-hosted service in **Settings → Privacy**. DoeDesk Cloud and the features for organizations are separate products and are not part of this repository.

**Names and trademarks.** "T3 Code", "T3 Connect", "T3 Tools" and the T3 logos belong to T3 Tools, Inc.; [TRADEMARK.md](./TRADEMARK.md) is their policy, and DoeDesk uses those names only to say where its code comes from. The name DoeDesk and its logo belong to Accelerate Technology Establishment ([NOTICE](./NOTICE)).

## Licence

DoeDesk is free software under the [GNU Affero General Public License, version 3 or later](./LICENSE) (AGPL-3.0-or-later).

- **DoeDesk as a whole, and what Accelerate Technology Establishment wrote for it**, including `packages/privacy-gateway`, is under the AGPL.
- **The code that comes from T3 Code** is released by T3 Tools Inc. under the MIT licence ([LICENSE.T3-Code-MIT](./LICENSE.T3-Code-MIT)) and remains available under MIT from [their repository](https://github.com/pingdotgg/t3code).
- **Versions up to and including `v2026.11.1`** were released under the MIT licence and remain under it.
- **Third-party AI provider SDKs** loaded or started by DoeDesk keep their own terms, covered by the section 7 additional permission in [NOTICE](./NOTICE).
- **A commercial licence** is available from Accelerate Technology Establishment for organizations that cannot adopt AGPL: see [COMMERCIAL-LICENSE.md](./COMMERCIAL-LICENSE.md) or write to [hello@doedesk.com](mailto:hello@doedesk.com).

The app links to the exact source of the running version under **Settings → About → Source code**. If you modify DoeDesk and offer it over a network, AGPL section 13 requires offering your modified source (`SOURCE_REPOSITORY_URL` in `packages/shared/src/sourceCode.ts`).
