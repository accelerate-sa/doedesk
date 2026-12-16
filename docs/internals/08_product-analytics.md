# Product analytics

The server owns analytics delivery, opt-out, and identity for every connected client. Clients never
load an analytics browser SDK, and visiting hosted web without an authenticated connection does not
count as product use.

## Installations

An event is sent only while the person's choice allows it
([UsageDataConsent](../../apps/server/src/telemetry/UsageDataConsent.ts)): the analytics service
asks on every record and every send, and keeps nothing recorded before the choice. What the choice
is, and how the region rule decides it, is in
[Consent and account rights](../operations/consent-and-rights.md).

`distinct_id` and `installId` are the same random UUID, made when usage data is first on and
discarded when it is turned off. Count installations with it, and expect a new one after off and
on. Nothing ties an installation to a person: there are no owner events, and a connecting client
sends no account or device identifier. Do not add one; the Privacy Policy says there is none.

## Attribution boundaries

- Client dimensions (`surface`, etc.) belong to the event's WebSocket connection, never a
  server-global "current client". Keep client and server dimensions separate, and leave missing
  client metadata unknown rather than backfilling from server properties.
- Active-use reports count `client.turn.requested` (deduplicated by command ID), not connections
  (DoeDesk Connect sessions renew hourly).

## Collection boundary and delivery

- [ProductEvent](../../apps/server/src/telemetry/ProductEvent.ts) projects each event **before** it
  enters the queue. Keep the projection identical in the Cloud server, including for older clients.
  Unknown events are dropped. Basic requests carry a latency band, not timings, token counts,
  model names, prompts, paths, IDs or credentials. Only separate diagnostic consent permits
  per-turn reports. Queued events cannot cross installation or diagnostic grants.
- The sole exception is opt-in `agent.feedback`, which
  [`FeedbackService`](../../apps/server/src/feedback/FeedbackService.ts) scrubs of paths, private
  values, and secret-shaped strings, and only attaches bounded conversation traces when the user
  explicitly previews and sends them. Each report is sent under its own id without `installId` or
  host properties, in a request of its own, so it links to no install or other report; reports sent
  without a preview carry only their categories and the closed code of the tool failure they
  follow. With no install to count, the machine dedupes instead: it sends one such report per
  subject and code a day and keeps repeats local, so a day's reports of a problem count machines.
  Like every event, a report goes to DoeDesk Cloud and only while usage data is on.
- Delivery ([`AnalyticsService.ts`](../../apps/server/src/telemetry/AnalyticsService.ts)) attaches a
  UUID per event, backs off on failure, and drops batches after bounded retries so a stuck batch
  cannot loop forever.
- Source, non-stable, dev-server, test and CI runs, and any host with `~/.doedesk/test-machine`
  skip product reporting, even with a saved choice. To exercise analytics, use a disposable
  home and set **both** `T3CODE_TELEMETRY_ENABLED=true` and
  `T3CODE_TELEMETRY_HOST=http://127.0.0.1:8787/ingest` with a local collector. Never point
  test runs at production. `DO_NOT_TRACK`, a managed policy that
  denies telemetry, and the person's own choice each override that. Relay tracing also needs
  `DOEDESK_RELAY_DIAGNOSTICS=1`. Mobile diagnostics have separate, default-off settings.
