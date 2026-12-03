# DoeDesk Connect Relay

> [!NOTE]
> Turn DoeDesk Connect on from the app under Settings > Sharing & access. It uses your DoeDesk account.

The relay is the hosted control plane for DoeDesk Connect. It helps clients discover and connect to
remote environments, manages the cloud-side records needed for those connections, and delivers
optional mobile notifications and Live Activities.

The relay is intentionally not in the hot path for normal DoeDesk traffic. After a client connects,
regular API and WebSocket traffic goes directly between that client and the selected environment.
See the [DoeDesk Connect architecture note](../../docs/internals/06_t3-connect.md) for the larger system
design.

## Responsibilities

The relay currently owns:

- Linking DoeDesk environments to a DoeDesk Cloud account.
- Provisioning and tracking managed environment endpoints.
- Issuing short-lived credentials used to connect clients to linked environments.
- Listing linked environments and registered mobile devices for an account.
- Registering mobile notification preferences and APNs or FCM tokens.
- Receiving published agent activity and delivering notifications or Live Activity updates.
- Persisting relay state.

The environment server and relay have separate credentials and trust boundaries. Read
[Environment Authentication Profile](../../docs/internals/04_environment-auth.md) before changing token,
credential, or authorization behavior.

## Code Map

- [`alchemy.run.ts`](./alchemy.run.ts) defines the deployed Alchemy stack.
- [`src/worker.ts`](./src/worker.ts) wires Cloudflare bindings, runtime layers, queues, and HTTP APIs.
- [`src/http/Api.ts`](./src/http/Api.ts) contains the relay HTTP handlers and authentication
  boundaries.
- [`src/environments`](./src/environments) contains environment linking, credentials, endpoint
  provisioning, and connection flows.
- [`src/agentActivity`](./src/agentActivity) contains mobile device registration, activity state,
  APNs and FCM delivery, and queue processing.
- [`src/auth`](./src/auth) checks DoeDesk Cloud account tokens and handles relay tokens and DPoP proofs.
- [`src/persistence/schema.ts`](./src/persistence/schema.ts) defines persisted relay state. Keep
  schema and migration changes together.

Shared request and response schemas live in
[`packages/contracts/src/relay.ts`](../../packages/contracts/src/relay.ts). Shared client-side relay
calls live in
[`packages/client-runtime/src/relay/managedRelay.ts`](../../packages/client-runtime/src/relay/managedRelay.ts).

## Working Locally

Install dependencies from the repository root, then run relay-focused checks from this directory:

```sh
vp install
cd infra/relay
vp test run
vp run typecheck
```

To run a smaller test set while iterating:

```sh
vp test run src/environments/EnvironmentLinker.test.ts
```

Before considering a change complete, run the repository-wide checks from the root:

```sh
vp check
vp run typecheck
```

Backend changes should include tests. Prefer testing the real business logic with external
dependencies represented at their boundary rather than mocking internal behavior.

## Deployment

The relay deploys with the Alchemy CLI from a maintainer's machine (`vp run --filter t3code-relay deploy` is `alchemy deploy` in this directory):

```sh
vp run --filter t3code-relay migrate
vp run --filter t3code-relay deploy -- --stage prod
```

The stack provisions the Cloudflare Worker and queues, the Hyperdrive configuration, and the
managed endpoint resources. Copy [`infra/relay/.env.example`](./.env.example) to `infra/relay/.env`
and fill in the deployment's values first; Alchemy loads that file from this directory. Production
adopts the configured API and tunnel DNS zones as retained Cloudflare resources. Personal stages
reference the production-owned zones.

### Database

The relay keeps its state in a Postgres database the operator runs, reached through Cloudflare
Hyperdrive. Give each stage its own database in `DATABASE_URL`; the stack creates none.

`vp run --filter t3code-relay migrate` applies the migrations in `migrations/postgres` to that
database and records them in `relay_migrations`. Run it before a deploy that changes the schema.
The database must accept TLS connections from Cloudflare.

Hyperdrive encrypts that connection but accepts any certificate unless it is given the authority
that signed the database's. Put that authority's certificate in `DATABASE_CA_CERT`: the stack
uploads it and Hyperdrive then refuses a server it did not sign (`verify-ca`). `migrate` checks the
certificate on its own when `DATABASE_URL` says `sslmode=verify-full`; for a private authority, run
it with `NODE_EXTRA_CA_CERTS=<the certificate file>`.

### Values

Alchemy reads these from `infra/relay/.env` or the environment:

| Name                                                                                                 | Needed             | What it is                                                                                                                                    |
| ---------------------------------------------------------------------------------------------------- | ------------------ | --------------------------------------------------------------------------------------------------------------------------------------------- |
| `CLOUDFLARE_ACCOUNT_ID`                                                                              | yes                | The account the stack deploys to. Used by Alchemy only, never bound into the Worker.                                                          |
| `CLOUDFLARE_API_TOKEN`                                                                               | no, secret         | What Alchemy signs in to Cloudflare with when it has no login of its own. See below.                                                          |
| `RELAY_API_ZONE_NAME`                                                                                | yes                | Zone of the relay API: `doedesk.com` serves `relay.doedesk.com`.                                                                              |
| `RELAY_TUNNEL_ZONE_NAME`                                                                             | yes                | Zone managed tunnels are created under: `doedesk.link`.                                                                                       |
| `DATABASE_URL`                                                                                       | yes, secret        | `postgres://user:password@host:port/database` for this stage.                                                                                 |
| `DATABASE_CA_CERT`                                                                                   | production         | PEM certificate of the authority that signed the database's certificate. Set, Hyperdrive verifies it; unset, any certificate is accepted.     |
| `RELAY_ADMIN_SECRET`                                                                                 | production, secret | Lets DoeDesk Cloud delete or export an account's relay data. Unset disables both routes.                                                      |
| `DOEDESK_ACCOUNT_ISSUER`, `DOEDESK_ACCOUNT_AUDIENCE`                                                 | no                 | Default to `https://api.doedesk.com` and `doedesk-relay`.                                                                                     |
| `RELAY_DOMAIN`                                                                                       | no                 | Overrides the derived relay hostname.                                                                                                         |
| `RELAY_TUNNEL_CLEANUP_MODE`, `RELAY_LEGACY_TUNNEL_CLEANUP_MODE`, `RELAY_LEGACY_TUNNEL_GRACE_MINUTES` | no                 | Inactive tunnel cleanup. See [`.env.example`](./.env.example).                                                                                |
| `APNS_ENABLED`                                                                                       | no                 | Defaults to `false`. `true` also needs `APNS_ENVIRONMENT`, `APNS_TEAM_ID`, `APNS_KEY_ID`, `APNS_BUNDLE_ID` and the secret `APNS_PRIVATE_KEY`. |
| `FCM_SERVICE_ACCOUNT`                                                                                | no, secret         | Turns Android push on.                                                                                                                        |
| `T3CHAT_LINK_SECRET`, `T3CHAT_URL`                                                                   | no                 | The T3 Chat plan link inherited from T3 Code. Leave unset.                                                                                    |

The stack makes two secrets itself and keeps them in its state: the key pair that signs
bootstrap-credential requests to environments, and the secret that signs queued APNs jobs.

A deploy needs no API token made in the dashboard. Alchemy signs in through the same Cloudflare
login as the `cf` CLI: connect it once with `alchemy profile edit`, or pass the access token of a
current `cf auth login` session as `CLOUDFLARE_API_TOKEN` for that one deploy. The login has to be
the one doing the deploy because the stack makes the Worker's own token (tunnels on the account,
DNS on the tunnel zone), and Cloudflare lets a login make that token but will not let it hand the
right to make tokens to another token. A dashboard token works only if it carries Account API
Tokens Write.

Alchemy defaults personal deployments to the `dev_$USER` stage. Relay custom domains apply the same
DNS-safe sanitization as Alchemy physical resource names, so `prod` uses
`relay.<RELAY_API_ZONE_NAME>` and `dev_fawaz` uses `relay-dev-fawaz.<RELAY_API_ZONE_NAME>`. Managed
environment endpoints are provisioned below `RELAY_TUNNEL_ZONE_NAME`, which may be a different
Cloudflare zone. Production tunnel hostnames use `prod-<digest>.<RELAY_TUNNEL_ZONE_NAME>`; personal
stages use `<stage>-<digest>.<RELAY_TUNNEL_ZONE_NAME>`.

The stack's `PublishClientConfig` action ([`src/clientConfig.ts`](./src/clientConfig.ts)) writes the
deployed relay URL into the repository-root `.env`, so subsequent source builds point at the relay
that was just deployed. It runs only when that URL changed, and `T3CODE_RELAY_CLIENT_CONFIG_ENV`
redirects it to another file.

### What the relay does not keep

The relay sends its request spans to no tracing service and forwards no app telemetry. It keeps
Cloudflare's own sampled Worker logs and nothing else; see
[Relay Observability](../../docs/operations/05_relay-observability.md).

See:

- [DoeDesk Connect setup](../../docs/operations/02_connect-setup.md) for accounts, account deletion and push.
- [DoeDesk Connect architecture](../../docs/internals/06_t3-connect.md) for environment linking and trust boundaries.
