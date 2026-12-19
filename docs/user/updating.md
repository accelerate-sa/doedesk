# Updating DoeDesk

DoeDesk clients and servers can run on different machines and must share a compatible orchestration protocol. When a server or provider is behind, the sidebar update button and **Settings → Computers** handle updates.

## Update everything at once

The desktop app and servers running as a DoeDesk background service download updates for their current track in advance. Preparing an update leaves the app and server running. Choose when to install it, since restarting can interrupt work.

Click the **Update** button at the bottom of the sidebar (web or desktop) to update outdated providers, behind servers, and the desktop app in one step.

- Hover to preview what will update; click while running to view per-machine progress or retry failures.
- Confirmation dialogs show which machines are skipped (offline or manual-only) and how many active threads will pause/resume.
- Choose **Later** on the desktop restart countdown to restart when ready.

## Stable updates

DoeDesk publishes one public desktop release, Stable. Regular updates come on Sundays when there are changes to share. Fixes for security problems, privacy issues and serious bugs can arrive sooner.

If an earlier installation still points to Nightly, choose **Settings → About → Switch to Stable**.
On a Stable installation this corrects the saved preference. If a different build needs to be
installed, review the affected computers first. A computer cannot switch to a release that doesn't
support its database yet. Switch a Mac desktop app on that Mac.

## Continue threads after restarts

**Settings → Maintenance → Continue threads after restarts** is enabled by default. After an update, crash, or reboot (once DoeDesk starts again), supported active threads automatically resume—and threads waiting on subagents or monitors are woken and notified that background work stopped.

- Threads waiting for your approval/answer/secret—or archived, snoozed, or settled—are not auto-resumed.
- After 3 consecutive crash recoveries of an unfinished turn, the thread waits for your next message.
- Updating from V1? Read [Threads from older DoeDesk versions](./thread-migration.md).

## Update a connected server manually

| Situation                           | Action                                                                                                          |
| ----------------------------------- | --------------------------------------------------------------------------------------------------------------- |
| Background service / desktop server | Click **Update server** in **Settings → Computers** (desktop hosts relaunch automatically).                     |
| Installed `doedesk` CLI             | Run `doedesk update <version>` on the host (then `doedesk service restart` if you declined the restart prompt). |

Each server checks npm/Homebrew/pnpm using its own local registry and proxy settings.

## Update providers

Open **Settings → AI accounts** and click **Update now** on individual providers or **Update all** across connected environments. Running chats keep using their current CLI until they end; new sessions and model catalogs refresh automatically. (Provider update checks in **Settings → Maintenance** must be enabled to fetch model catalog updates.)

Turn on **Automatically update provider CLIs** in **Settings → AI accounts → Advanced** to install compatible updates per environment when no agent is working or waiting for your approval. A new release is installed once it has been out for a day, and a failed update is retried once a day later (requires provider update checks).

## Mobile updates

- Update connected environments and providers from **Settings → Computers** on mobile.
- Update the mobile app via the App Store or Google Play (background over-the-air updates apply on next app switch and preserve drafts/queued messages).

## Troubleshooting

- **Version mismatch**: Update whichever side (app or server) the connection notice names.
- **Failed update**: Retry once; confirm you updated the host machine (not just the client) and that only one server owns the DoeDesk home directory.
- **Mac app that cannot update itself**: DoeDesk on a Mac updates itself only from the startup disk, for example in Applications. On an external disk, or opened from the disk image, it tells you when a new version is out. Choose **Download** and replace the app with the new one, or move DoeDesk to Applications to get updates automatically.
- **Desktop won't start?** If the recovery window reports an incompatible migration history, use the build that last wrote to the database or install a compatible update. Select **Update** if available or **Copy details** for a bug report.
