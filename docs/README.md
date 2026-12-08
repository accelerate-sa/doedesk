# DoeDesk docs

DoeDesk lets people use Claude, Codex and Gemini on confidential files without handing over client identities. It is an unofficial fork of [T3 Code](https://github.com/pingdotgg/t3code) by T3 Tools Inc., built for private knowledge work: lawyers, HR, compliance, finance, healthcare and founders.

- **What the fork adds:** de-identification (masking and redaction through `packages/privacy-gateway`), an operating-system sandbox that keeps the AI tool to the files a chat is given, sealed documents, an Arabic and right-to-left first interface, the `doedesk` command, and its own release process.
- **What it shares with T3 Code:** the agent runtime, the web, desktop and phone apps, remote access, and the developer tools that DoeDesk hides until **Developer mode** is on. Many pages below were written for T3 Code and still use its words (thread, project, provider, environment).
- **DoeDesk Cloud** is the optional hosted service for entity detection, OCR and the sealed-file worker. It is hosted in Saudi Arabia, stores no document content, and can be replaced by your own providers or a self-hosted service. It is not part of this repository.
- **Licence:** AGPL-3.0-or-later, with a commercial licence available; the code that comes from T3 Code is MIT. See the [README](../README.md#licence), [NOTICE](../NOTICE) and [TRADEMARK.md](../TRADEMARK.md).
- **Names that stay `t3`:** `t3.json`, `T3CODE_*` environment variables, the `t3_*` agent tools, and DoeDesk Connect (T3 Tools' tunnel service). The command you type is `doedesk`, and data lives in `~/.doedesk`.

## Using DoeDesk

New to DoeDesk? Start with the **[User Guide & Index](./user/README.md)** for how DoeDesk works, how it protects confidential files, and the complete directory of feature guides.

### Essentials

- [Install DoeDesk](./user/install.md) · [How protection works](./user/privacy.md) · [Which AI tools work on confidential files](./user/ai-tools.md) · [What DoeDesk does not protect](./user/limits.md)
- [DoeDesk on Windows](./user/windows.md) · [Welcome page](./user/welcome-page.md) · [FAQ](./user/faq.md)
- [Working with threads](./user/thread-sidebar.md) · [Messages and context](./user/composer.md) · [Permission modes](./user/permission-modes.md)
- [Diffs and workspace files](./user/diffs.md) · [Source control](./user/source-control.md) · [Subagents and delegation](./user/subagents.md)
- [Settings and project overrides](./user/project-settings.md) · [Project config (`t3.json`)](./user/t3-json.md) · [Multi-repo projects](./user/multi-repo-projects.md)

### Workspace tools & automation

- [Built-in browser](./user/browser.md) ([import sessions](./user/browser-import.md) · [default browser](./user/default-browser.md)) · [Devices](./user/devices.md)
- [Terminal](./user/terminal.md) · [Visual replies & MCP apps](./user/html-renders.md) · [SnapShots](./user/snap-shot.md) · [Voice input](./user/voice-input.md)
- [Workflows](./user/workflows.md) · [Text generation models](./user/text-generation.md) · [Prompt links](./user/prompt-links.md) · [MCP servers and skills](./user/tools.md)
- [Activity log](./user/activity-log.md) · [Appearance and themes](./user/appearance.md) · [Keybindings](./user/keybindings.md) · [Keyboard focus](./user/keyboard-focus.md)

### Remote, security & operations

- [Remote access](./user/remote-access.md) · [DoeDesk Connect troubleshooting](./user/t3-connect-troubleshooting.md) · [Mobile notifications](./user/mobile-notifications.md) · [Guest links](./user/guest-links.md)
- [Outside agents (MCP)](./user/outside-agents.md) · [Secrets](./user/secrets.md) ([1Password service account](./user/secrets-1password-service-account.md) · [1Password Connect](./user/secrets-1password-connect.md))
- [Background service](./user/background-service.md) · [Updating DoeDesk](./user/updating.md) · [Usage and limits](./user/usage.md) · [Maintenance & diagnostics](./user/diagnostics.md)
- [CLI reference (`doedesk`)](./user/cli.md) · [Product usage data](./user/telemetry.md) · [Managed policy](./user/managed-policy.md) · [Triage an issue](./user/triage.md) · [V1 migration](./user/thread-migration.md) · [Portable handoffs](./user/portable-handoffs.md) · [Question attachments](./user/question-attachments.md) · [Open source licenses](./user/open-source-licenses.md)

### Providers

[Codex](./user/providers-codex.md) · [Claude](./user/providers-claude.md) · [Antigravity](./user/providers-antigravity.md)

---

## Working on DoeDesk

Start with the [development runbook](./operations/00_development.md), the [release runbook](./operations/doedesk-release.md),
[contribution policy](../CONTRIBUTING.md), and [trademark policy](../TRADEMARK.md).

Internal docs preserve architectural decisions, trust boundaries, conventions, and cross-cutting
traps that the source alone does not explain. Most code changes do not need an internal
documentation update. Follow the [documentation rules](../AGENTS.md#documentation) before adding
anything.

### Internals (in reading order)

- [00 · Glossary](./internals/00_glossary.md)
- [01 · Architecture](./internals/01_architecture.md)
- [02 · Effect services](./internals/02_effect-services.md)
- [03 · Providers](./internals/03_providers.md)
- [04 · Environment auth](./internals/04_environment-auth.md)
- [05 · Remote environments](./internals/05_remote.md)
- [06 · DoeDesk Connect](./internals/06_t3-connect.md)
- [07 · Server updates](./internals/07_server-updates.md)
- [08 · Product analytics](./internals/08_product-analytics.md)
- [09 · Connection runtime](./internals/09_connection-runtime.md)
- [10 · Web UI](./internals/10_web-ui.md)
- [11 · Mobile layout](./internals/11_mobile-layout.md)
- [12 · Mobile navigation](./internals/12_mobile-navigation.md)
- [13 · Mobile development lifecycle](./internals/13_mobile-development.md)
- [14 · Translating the UI (i18n)](./internals/14_i18n.md)
- [15 · Testing](./internals/15_testing.md)
- [16 · Performance regression checks](./internals/16_performance-regressions.md)
- [17 · Scripts](./internals/17_scripts.md)

### Runbooks

- [00 · Development and local builds](./operations/00_development.md)
- [01 · Dev container](./operations/01_devcontainer.md)
- [02 · DoeDesk Connect setup](./operations/02_connect-setup.md)
- [03 · Release](./operations/03_release.md)
- [04 · Observability](./operations/04_observability.md)
- [05 · Relay observability](./operations/05_relay-observability.md)
- [Releasing DoeDesk](./operations/doedesk-release.md)
- [Consent and account rights](./operations/consent-and-rights.md)
