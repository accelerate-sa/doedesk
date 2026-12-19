# DoeDesk Connect

DoeDesk Connect is DoeDesk's own remote-access service. Its only account is the DoeDesk Cloud
account: DoeDesk Cloud signs a person in and the relay accepts a short-lived token it signs for
them ([`AccountTokens.ts`](../../infra/relay/src/auth/AccountTokens.ts)), so there is no second
identity provider and no second sign-in. The relay manages environment links, bootstrap
credentials, and managed tunnel allocations. Regular HTTP and WebSocket traffic goes directly from
clients to the environment's tunnel hostname: the relay Worker is not in the data path, and
Cloudflare carries that traffic in transit without storing it. Local Wi-Fi and Tailscale
connections never touch Cloudflare, and the app says so wherever remote access is switched on.

The one forwarded exception is automation webhooks
([`HookForwarder.ts`](../../infra/relay/src/hooks/HookForwarder.ts)), which give senders a stable
URL while leaving token/signature verification to the environment and keeping bodies/tokens out of
traces. Opt-in offline holding stores raw webhook requests in a per-link Durable Object
([`HookInboxObject.ts`](../../infra/relay/src/hooks/HookInboxObject.ts)) rather than Queues or
Postgres because held requests need per-link ordering, retry timing, and larger payload limits.

Deployment and account configuration live in the [Connect setup runbook](../operations/02_connect-setup.md).

## The relay is a trusted broker

- **DPoP-bound bootstrap minting.** For a linked user, the relay asks the environment to mint a
  one-time bootstrap credential bound to the client's DPoP key. The client redeems it directly with
  the environment for an [environment session](./04_environment-auth.md). The relay never sees session
  tokens, and a bootstrap credential is useless without the client's proof key.
- **Mutual authentication.** The environment accepts only bounded, replay-guarded relay proofs for
  its own identity, linked user, and operation; the relay verifies signed environment responses
  bound to the request nonce and client proof key so nothing behind the tunnel can impersonate the
  environment ([`CloudLink.ts`](../../apps/server/src/cloud/CloudLink.ts),
  [`EnvironmentConnector.ts`](../../infra/relay/src/environments/EnvironmentConnector.ts)).
- **Explicit trust assumption & device approval.** DPoP protects an honest exchange, not a
  compromised relay signing key. Enabling `requireConnectDeviceApproval` shifts trust from the relay
  to approved DPoP key thumbprints: untrusted keys mint credentials that cannot be spent until
  someone with `access:write` approves the key, and revoking a key revokes all of its sessions and
  pending credentials. Approving admits a device already signed in to the owner's cloud account
  and returns no credential to the approver, so `access:write` alone is enough, as it is for
  turning the setting off.
- **Key agreement is delegated; signatures are classical.** Connect has no key exchange of its
  own. Confidentiality is the TLS of each network hop: by default the connector starts cloudflared
  in its post-quantum mode, which refuses a classical handshake with the edge
  ([`ManagedEndpointRuntime.ts`](../../apps/server/src/cloud/ManagedEndpointRuntime.ts)), and
  clients and the server's outbound requests use their platform's TLS. Signatures are classical.
  Clients sign DPoP proofs with ES256, so replacing it needs every client and server version to
  follow. Relay and environment JWTs are Ed25519 between the relay and the server
  ([`relayJwt.ts`](../../packages/shared/src/relayJwt.ts)), so replacing it moves those two
  together.
- **Connect sessions never renew on the host.** They last an hour and every new one is minted
  through the relay, so unlinking or account changes cut a device off without the host learning
  about them. A device that wants a route independent of the relay pairs directly instead: over its
  Connect session it asks for a pairing code bound to that session's DPoP key (`bindToSessionKey`),
  so a code read off a plain-HTTP LAN is useless to anyone else, and redeems it on the found
  address. The result is an ordinary renewable pairing the host lists and revokes, and the client
  marks the route `pairedOver: "t3-connect"` so a Connect sign-out or account switch removes it.
- **Anti-hijack and anti-SSRF rules.** Managed tunnels expose only the server's own loopback HTTP
  origin (ignoring caller-supplied origins). The relay refuses to relink an active environment ID
  under a different key until unlinked, resolves endpoints only from its own managed allocations,
  and never follows redirects on health or mint requests.

## Link, allocation, and tunnel lifetimes

- CLI authorization, desired exposure, and a running connector have separate lifetimes: linking can
  record intent while stopped, and logout revokes cloud credentials without uninstalling the
  background service.
- Normal CLI shutdown releases its paid tunnel while keeping the hostname reservation and allocation
  record (so the environment shows offline rather than unauthorized). Client-installed links and
  update handoffs retain the tunnel across shutdown so updates do not pay DNS/routing propagation
  delay.
- Every allocation mutation bumps its `generation`. Unlink commits authorization revocation before
  external teardown, and release/reclamation lock on the claimed generation so delayed cleanup never
  deletes a tunnel reused by a concurrent restart or relink
  ([`ManagedEndpointProvider.ts`](../../infra/relay/src/environments/ManagedEndpointProvider.ts)).
- Idle tunnel reclamation deletes only tunnels whose host has registered recovery (and never
  unallocated orphans) so hosts that cannot self-heal are left alone.

## Host requests

`doedesk connect --for <email>` lets a host wait for approval after the CLI exits. The usual device
grant expires too soon for unattended setup and would sign the host into the account.

The relay matches a verified account address and binds approval to the host key the user saw.
The displayed code helps the user identify the machine. It grants no access. The relay consumes
the approval once, before the normal link operation. If that attempt fails, the user must approve
a new request. This keeps a past approval from restoring a link after the user removes it.

## One account, three places it is read

- **A DoeDesk server** reads the account from the DoeDesk Cloud session its privacy controller
  keeps, and falls back to a session made with `doedesk connect login`
  ([`CliTokenManager.ts`](../../apps/server/src/cloud/CliTokenManager.ts)). The command line is a
  separate process, so it reads the stored session rather than the running controller.
- **That server's own app** (desktop, or web on the same origin) asks it for a relay token at
  `/api/connect/account-token`. The route requires `relay:configure`, which only the owner's own
  sessions hold: a relay token reaches every computer the account has linked, so a device paired
  with one computer must not be able to take it.
- **The hosted app and the phone app** have no server to ask and sign in to DoeDesk Cloud
  themselves ([`cloudAccountSession.ts`](../../packages/client-runtime/src/relay/cloudAccountSession.ts)).

A sign-in DoeDesk Cloud says has ended signs the client out. A DoeDesk Cloud that cannot be reached
leaves it signed in, so being offline never removes saved computers.

## Tunnel cap

An account may hold two managed tunnels by default. The T3 Chat plan link inherited from T3 Code
stays in the tree but is off: it needs a shared secret with T3 Chat and the account's email, and
the relay holds neither.

## What never leaves the computer

Activity published for phones carries a phase and a time, never a chat's title or a project's name.
The server replaces both before it publishes
([`AgentAwarenessRelay.ts`](../../apps/server/src/relay/AgentAwarenessRelay.ts)), and the relay
replaces them again before a payload reaches Apple or Google, so a server that sent them would
still not have them forwarded.
