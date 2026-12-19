# Product usage data and diagnostics

## Product usage data

Usage data tells DoeDesk which features are used. The DoeDesk server sends it to DoeDesk Cloud at
`api.doedesk.com/ingest`; DoeDesk Cloud stores the events itself and does not forward them to an
analytics company.

Nothing is sent until you have seen the choice. Where the law requires your agreement first,
DoeDesk asks at first run with an unticked box, and sends nothing unless you tick it. Elsewhere it
tells you at first run that usage data is on and shows the switch. DoeDesk decides which applies
from the country of your connection, your system's region and its time zone, and asks first
whenever one of them points to a place that requires it or the country cannot be told.

Each event carries a random installation identifier. DoeDesk makes it on your computer the first
time usage data is on. It is not derived from your DoeDesk account, your AI provider account or
your device, and turning usage data off discards it. **Settings > Privacy > Usage data** shows the
identifier, so you can quote it in a privacy request.

Basic events cover app starts, feature and privacy mode use, AI provider connections, request and
document processing results, duration ranges, app version, client type and operating system.
DoeDesk Cloud adds the country and keeps these events for 30 days. It can keep daily totals for
400 days for milestones reached by at least five installations, without identifiers.

**Share detailed diagnostics** in **Settings > Privacy** is a separate choice. It starts off.
If enabled, individual turn results, precise timings, model family, reasoning settings and token
counts are kept under that installation ID for 14 days. Switching usage data off resets this choice.

Events do not include prompts, responses, file contents,
names or other masked values, authentication tokens, conversation IDs, raw provider events,
child-agent output, your phone number, your email address or your optional onboarding answers.

## Turn usage data off

Turn off **Send usage data** in **Settings > Privacy**. The setting takes effect at once. These
turn it off as well:

- **Server / CLI**: Set `T3CODE_TELEMETRY_ENABLED=false` or `DO_NOT_TRACK=1` before starting (`DO_NOT_TRACK=1` takes precedence). Development and test runs, including CI, do not send product analytics to DoeDesk Cloud. Create an empty `~/.doedesk/test-machine` file and restart to apply that rule to release builds on a test computer. Remove the file and restart to restore your existing choice.
- **Desktop app**: Export `T3CODE_TELEMETRY_ENABLED=false` or `DO_NOT_TRACK=1` in your shell profile (macOS/Linux) or user environment variables (Windows) and restart.
- **Managed policy**: Administrators can set `"telemetry": false` in [managed policy](./managed-policy.md#other-capabilities) for servers and desktop apps.
- **Mobile app**: Crash reports and connection traces are off by default. Manage them separately in **Settings → About → Diagnostics**.

## Relay connection diagnostics

On a computer, relay diagnostics are off unless you set `DOEDESK_RELAY_DIAGNOSTICS=1` before starting. When enabled, DoeDesk Connect sends connection timings, request paths, environment/thread IDs, and error types (no addresses, logs, or stack frames) to Axiom. Disabled by the server telemetry opt-outs above or by `T3CODE_OTEL_SDK_DISABLED` / `OTEL_SDK_DISABLED`.

## Agent feedback

Agents can report DoeDesk bugs or missing capabilities from an **Unmasked** chat. Masked and Redacted chats cannot submit reports, even on request, because a report could include restored names or conversation text. Reports go to DoeDesk Cloud only while usage data is on. Configure this in **Settings → Labs → Agent feedback**:

- **Off** (default): Feedback tools and `doedesk feedback` are disabled.
- **When I ask**: Agents submit a report only when you ask, shown as an interactive approval card before anything leaves your machine.
- **Automatic** also lets agents report DoeDesk problems on their own. These reports can include the problem kind, tool or command name, error code, provider, and model. They exclude report and conversation text. This mode enables `doedesk feedback` CLI reporting (up to 10 reports per hour).

Approval cards show exact payloads (expected/actual/workaround, turn outline with no text, and optional **Include the conversation** up to 16 KB). File paths, usernames, hostnames, git remotes, and secret-like strings are scrubbed before saving, and reports use one-off random IDs. Inspect local reports with `doedesk feedback list [--json]`.

## Agent activity for mobile notifications

**Settings → Sharing & access → Publish agent activity** sends project/thread titles, model names, and turn status to the DoeDesk Connect relay for [mobile notifications and live activities](./mobile-notifications.md). This is independent of telemetry—turn it off directly on the host if you don't want it.

## Export diagnostics to your own OpenTelemetry receiver

Open **Settings → Maintenance → Diagnostics** (per environment) and enter OTLP HTTP endpoints (e.g. `http://localhost:4318/v1/traces`), save, and restart the server. Use **Test** to verify connectivity.

`T3CODE_OTLP_*_URL` and standard `OTEL_EXPORTER_OTLP_*` env vars override saved settings (use `T3CODE_OTLP_HEADERS` / `T3CODE_OTLP_PROTOCOL=http/protobuf` or the standard `OTEL_EXPORTER_OTLP_*` equivalents for auth and protobuf). Saved endpoints are sent without headers (neither `T3CODE_OTLP_HEADERS` nor `OTEL_EXPORTER_OTLP_*HEADERS`). For a collector that needs auth headers, set its endpoint with `T3CODE_OTLP_*_URL` plus `T3CODE_OTLP_HEADERS`, or with `OTEL_EXPORTER_OTLP_ENDPOINT` / `OTEL_EXPORTER_OTLP_<SIGNAL>_ENDPOINT` plus the matching `OTEL_EXPORTER_OTLP_[<SIGNAL>_]HEADERS`.
