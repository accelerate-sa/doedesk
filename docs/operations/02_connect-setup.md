# DoeDesk Connect setup

Deployment and client configuration for DoeDesk Connect. See [DoeDesk Connect](../internals/06_t3-connect.md) for trust boundaries and [infra/relay/README.md](../../infra/relay/README.md#deployment) for relay provisioning.

## Public application configuration

DoeDesk Connect is off in a fresh clone. It needs one public value, the relay's address, set in `.env` / `.env.local` (process env > `.env.local` > `.env`):

```dotenv
T3CODE_RELAY_URL=https://relay.doedesk.com
```

Client and bundled-server builds embed it at build time. A relay deploy writes it to the repository-root `.env` itself. Release builds do not rely on that file: they are given the value in their environment, see [Releasing DoeDesk](doedesk-release.md#doedesk-connects-address). Nothing else gates the feature: there is no separate identity provider to configure.

## Accounts

DoeDesk Connect has no accounts of its own. The account is the person's DoeDesk Cloud account (`https://api.doedesk.com`), and the relay accepts a short-lived token DoeDesk Cloud signs for it (`aud: doedesk-relay`, five minutes, ES256, keys at `/.well-known/jwks.json`).

- **Desktop app and local web.** The server signs in once, in Settings under Privacy, and mints relay tokens from that session. Turning DoeDesk Connect on asks for no second sign-in.
- **Command line.** `doedesk connect login` uses the app's sign-in when there is one. On a computer nobody signed in on in the app, it signs in from the terminal with a phone code or an emailed link, which works over SSH.
- **Hosted web app (`app.doedesk.com`).** It has no server of its own, so it signs in to DoeDesk Cloud directly and keeps the session in that origin's storage.

A new account accepts the Terms in the DoeDesk app, where they are shown. The command line and the hosted app sign in to existing accounts only.

Set `DOEDESK_CLOUD_URL` on a server, and `DOEDESK_ACCOUNT_ISSUER` on the relay, only to point at a DoeDesk Cloud that is not the public one.

### Account deletion

When an account is deleted, DoeDesk Cloud calls the relay:

```sh
curl -X DELETE https://<relay domain>/internal/accounts/<account id> \
  -H "Authorization: Bearer $RELAY_ADMIN_SECRET"
```

The relay records the deletion and answers `202`; its five-minute cron then tears down the account's managed tunnels and deletes its relay rows, retrying until a pass succeeds after the account's relay tokens have expired. Each deletion is a row in `relay_account_deletions`: pending while `completed_at` is null (`attempts` climbing means it keeps failing), then kept as the record of which account was deleted and when. Before restoring the relay database from a backup, export `relay_account_deletions`: the backup may predate some requests. After the restore, insert the exported rows that are missing, then set `completed_at` back to null on every row so the restored data is deleted again. Without `RELAY_ADMIN_SECRET` the route answers 404.

### Account export

For a person's copy of their data, DoeDesk Cloud asks the relay what it holds about the account:

```sh
curl https://<relay domain>/internal/accounts/<account id>/export \
  -H "Authorization: Bearer $RELAY_ADMIN_SECRET"
```

The answer is one JSON object: the computers the account linked, its tunnel hostnames, its registered devices and how many of them receive push. It never carries a token, key or credential, and an account the relay never knew answers `200` with empty lists. The same secret guards it, so without `RELAY_ADMIN_SECRET` this route answers 404 too.

## Push notifications

Push is off at launch: the relay runs with `APNS_ENABLED=false` and no `FCM_SERVICE_ACCOUNT`.

Whatever is enabled later, a push never names a chat or a project. The server replaces both before it publishes activity, and the relay replaces them again before anything reaches Apple or Google, so a notification says only that a chat is waiting, finished or stopped.

### Android FCM

The relay sends Android push notifications directly via FCM HTTP v1 (no Expo Push account required):

1. Register each Android package in Firebase and download `google-services.json`.
2. Pass `T3CODE_ANDROID_GOOGLE_SERVICES_FILE=/abs/path/google-services.json` when prebuilding/building locally or as an EAS file variable (available to fingerprint generation as well).
3. Enable the FCM API and store the Firebase service-account JSON only in the relay's `FCM_SERVICE_ACCOUNT` secret (never in EAS app env or the repo).
4. For local smoke/watch verification without deploying a relay, use `vp run push:android:smoke` and `vp run push:android:watch` from `infra/relay`.
