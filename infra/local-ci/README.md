# Local GitHub checks

The Windows PC uses Ubuntu under WSL and Docker Desktop. It **pulls** the latest
`doedesk` tip every five minutes while running. There is no webhook, public port,
Actions runner or remote command queue. Closely spaced pushes may be coalesced.
Results appear on the commit and PR, not in the Actions run list.

## Reviewing an outside pull request

Review the diff and copy the full 40-character **head** SHA. In Ubuntu on the PC, run:

```sh
cd ~/doedesk-ci/control
./report pr 123 HEAD_SHA
```

Replace both arguments. Only an open PR into `doedesk` with that exact head is eligible.
A different head needs another review. A comment, label, workflow, PR title or branch
name cannot start a job. Do not check out the PR on the PC, run its setup scripts,
approve a hosted workflow for it, or give it access to the trusted runner.

**doedesk/offline** runs the same checks on reviewed PRs and the default branch.
It scans TypeScript and TSX under app and package source directories with Bun, then
runs the shared String, CLI argument and changed-file classification tests using
Bun's test API. It does not install dependencies, typecheck, build or run the full suite.
The code and tests can both change in a PR; a green status does not replace review.

The controller downloads a size-limited public GitHub archive by SHA. Only the guest
unpacks it. Each run boots a new Linux guest with no NIC or persistent disk. Guest
checks run as an unprivileged user. The emulator runs without capabilities in a
read-only, networkless container with CPU, memory, process and time limits. No host
mounts, Docker socket, credentials, shared caches or artifact uploads. The controller
accepts a fixed result marker and publishes only a fixed description and status.
No PR output is displayed or posted to GitHub.

This is defense in depth, not a guarantee against a hostile guest. The PC lacks KVM;
[QEMU does not promise TCG isolation](https://www.qemu.org/docs/master/system/security.html).
Keep Docker, WSL and the guest image patched. Decline suspicious changes or use a
disposable machine separate from personal devices. Never add host shares or networking
to get a PR through the offline check.

## Trusted CI

Only after reviewing the current, already merged `doedesk` tip:

```sh
./report full HEAD_SHA           # doedesk/full
./report release_smoke HEAD_SHA  # doedesk/release_smoke only
```

These commands use the maintainer's existing networked runner at
`~/doedesk-ci/local-ci/local-ci.sh`, not the PR VM. See [release operations](../../docs/operations/doedesk-release.md#ci).
They fetch a fresh shallow bare repository, not the working tree. Job logs stay in
`~/doedesk-ci/local-ci/runs/`. Exit 75 means another job holds the lock; retry later.
Do not require a trusted-only status on outside PRs.

## Install or update

Use a reviewed copy of this directory **outside** the checkout, owned by the local
user, at `~/doedesk-ci/control`. Never auto-update it from the branch being tested.
The controller needs Docker, curl, git, systemd and authenticated GitHub CLI access.
Prefer a repository-only credential with contents and pull requests read, and
[commit statuses write](https://docs.github.com/en/rest/commits/statuses).
Keep credentials out of the build context and the guest.

```sh
cd ~/doedesk-ci/control
mkdir -p ../docker-config ~/.config/systemd/user
DOCKER_CONFIG=../docker-config docker build --pull -t doedesk-offline:v1 .
install -m 644 doedesk-ci.{service,timer} ~/.config/systemd/user/
systemctl --user daemon-reload
systemctl --user enable --now doedesk-ci.timer
systemctl --user list-timers doedesk-ci.timer
journalctl --user -u doedesk-ci.service -n 20
```

Stop polling with `systemctl --user disable --now doedesk-ci.timer`. To retry a
completed default-branch check, remove `../last-offline` and start
`systemctl --user start doedesk-ci.service`. An infrastructure error retries on
the next timer tick. If WSL or Docker is stopped, no new checks can complete.
