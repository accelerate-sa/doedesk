# Relay observability

The relay sends its request spans to no tracing service. What it keeps is Cloudflare's own: Workers Logs, sampled at 1% ([`deploymentConfig.ts`](../../infra/relay/src/deploymentConfig.ts)), with invocation logs off so request URLs are not recorded as received. A span still wraps each request inside the Worker, so a failure's log line carries its span and trace ids.

Read logs in the Cloudflare dashboard under the relay Worker, or tail them:

```sh
cd infra/relay && vp exec wrangler tail <worker name>
```

## What to check

- **Traffic dropped:** `https://relay.doedesk.com/health` first.
- **Links or tunnel recovery failing, Cloudflare 429s:** Cloudflare API status, then the Worker's logs for `relay.managed_endpoint` errors. Sustained 429s mean Cloudflare API rate limiting or a recovery loop; slow Postgres points at the database or Hyperdrive.
- **Environments unreachable:** Cloudflare Tunnel status and recent relay deploys before blaming hosts. A `/connect` 502 is normal for a host that is offline.
- **Push delivery failing:** `relay.apns_deliveries.process_signed_job` or `relay.fcm.process` errors. An expired APNs key or FCM service account fails every job.
- **Tunnel cleanup stopped or deletions failing:** `relay.managed_endpoint_reaper.sweep` log lines and Cloudflare API errors. To pause cleanup during an incident, set `RELAY_TUNNEL_CLEANUP_MODE=off` and redeploy the relay (see [Managed tunnel cleanup rollout](./03_release.md#managed-tunnel-cleanup-rollout)).
- **Account deletions failing:** `select * from relay_account_deletions where completed_at is null order by attempts desc` shows which, and the `Account deletion attempt failed` log line names the stage (usually Cloudflare tunnel teardown). The row stays and retries every 5 minutes until it succeeds.

## The phone app's telemetry

The relay no longer receives the phone app's `expo-observe` telemetry: the route that forwarded it is gone, and with it the source-map bucket. A phone build still configured with that endpoint gets a 404 and keeps nothing.
