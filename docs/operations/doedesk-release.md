# Releasing DoeDesk

How the DoeDesk builds are made today. Everything is built on the owner's Mac. The Mac and iPhone
apps use Xcode, the repository's dependencies (`vp i`), and the signing identities in the login
keychain. The Windows and Linux apps are built there in Linux containers. The release is then put
together and uploaded by hand. Pushing a branch or a tag to GitHub builds nothing and checks
nothing.

A release, top to bottom:

1. Pick the commit on `doedesk` and run [CI](#ci) on it.
2. Build the [Windows and Linux apps](#windows-and-linux-apps) and the [Mac app](#mac-app) from
   that commit.
3. Install the Windows installer on a real Windows machine, run the [file check](#file-check)
   with it, and run a chat.
4. Run the [isolation check](#isolation-check) on macOS, Windows and Linux.
5. Put the files in one folder, check them, tag, and upload
   ([The GitHub release](#the-github-release)).
6. Build and deploy the [website](#website) so it shows the new version.

## Versions and when to release

DoeDesk is a fork of T3 Code (`upstream` = pingdotgg/t3code, `origin` = accelerate-sa/doedesk, work
on the `doedesk` branch; `main` on the fork follows upstream).

- DoeDesk uses calendar versions `YYYY.M.N`: the year, the month without a leading zero (semver
  forbids `2026.01.0`), then a counter from 0 within the month: `2026.11.0`, `2026.11.1`,
  `2026.12.0`. Decided on 19 November 2026; `0.1.10` was the last release numbered after T3 Code.
- Releases are not tied to T3 Code's: release when the owner decides. Every release's notes still
  start by naming the base: `Based on T3 Code v0.1.10.`
- The updater downloads from `releases/download/v<version>/`, so the tag is `v<version>`
  (`v2026.11.0`), which never collides with T3 Code's `v0.x` tags. Tag a commit on `doedesk` and
  push the tag to `origin` only, never to `upstream`. The tag is pushed when the files are ready
  (see [The GitHub release](#the-github-release)); pushing it starts no build.

**Nothing goes to T3 Code.** Three guards, set up on 19 November 2026:

- `upstream` can be fetched but not pushed: its push address is `no-push:…`
  (`git remote set-url --push upstream no-push:upstream-is-T3-Code-DoeDesk-pushes-to-origin`), and
  `remote.pushDefault` is `origin`. Both are local settings; set them again in a new clone.
- `.vite-hooks/pre-push` refuses any push whose address contains `pingdotgg/t3code`, under any
  remote name. It is in the repository, so every clone with Vite+ hooks installed has it.
- `gh repo set-default accelerate-sa/doedesk`, so `gh pr create` opens pull requests on the fork
  and not on T3 Code, which GitHub would otherwise pick as the fork's parent. Set it again in a new
  clone.

GitHub also refuses pushes to pingdotgg/t3code from this account (it has read access only).

To take in a T3 Code release: `git fetch upstream --tags`, `git merge v<version>` into `doedesk`,
resolve, delete every workflow the merge brought back (`git rm` anything in `.github/workflows/`
not named `doedesk-*.yml`; the pre-push hook refuses to push them), and run the checks.
Merging T3 Code does not by itself make a release.

Three files are regenerated after the merge, never merged by hand: the lockfile (`vp i`), the
translation catalogs (`vp run i18n:generate` in `apps/web`, `apps/mobile` and `apps/desktop`;
`vp run i18n:check` gates them), and `apps/server/src/provider/agentContextBudget.json` (set it
to what `AgentContextBudget.test.ts` measures).

T3 Code's new text arrives in T3 Code's words. Where DoeDesk's screens say DoeDesk, chat, folder
and computer, reword it, in the server and provider packages as well as the apps, and the tests
that assert it. A catalog key is a hash of its English, so a reworded string is a new key and
reads in English in the other languages until someone translates it.

## CI

CI runs on the owner's Mac, not on GitHub. `doedesk-ci.yml` still lists the jobs (lint, format,
knip, build, typecheck, tests, Rust, release smoke). A local runner runs each job, step for step,
in an Ubuntu 24.04 container. The runner is not in this repository: it lives at
`/Volumes/work/Projects/doedesk-notes/local-ci/`. Its `README.md` covers the settings, the caches,
what to do when a job fails, and the steps that differ from a hosted run.

```sh
cd /Volumes/work/Projects/doedesk-notes/local-ci
./local-ci.sh <commit or tag>          # every CI job, 20 to 30 minutes
./local-ci.sh <commit or tag> test     # one job; --help lists them
```

Pass a commit or a tag, not a branch. A branch name is resolved once, when the script starts, so a
branch that moves leaves you with results for a commit you did not mean. The script reads the
commit from the Mac's clone, so nothing has to be pushed first. Each job's log and a `summary.md`
(pass or fail per job) land in `runs/<ref>-<commit>-<time>/`. The script exits non-zero when a job
failed.

## Isolation check

Run before every release, and after a release of Claude Code, Codex or Antigravity, on each of the
three systems. For each tool it runs the read test (`native/readtest`) from where the tool's
commands run, on the real folder, an attached file's original, a sealed file's stored copy and its
key, the vault, and a past chat's transcript in each tool's own records (in a test home); then the tool's own file tool, a command asked to run outside the sandbox, a
subagent and an MCP server the app did not name; then checks that nothing runs when the sandbox
cannot start, and that a command reaches the public internet but no server on the computer. A
stand-in for the model on the computer drives each tool, so no subscription is used.

```sh
node packages/privacy-gateway/scripts/isolation/run.ts all      # macOS, in a checkout of the release commit
node packages/privacy-gateway/scripts/isolation/run.ts all      # Windows, the same on the PC
node packages/privacy-gateway/scripts/isolation/run.ts all      # Linux, the same in Ubuntu on the PC
```

`all` runs the cells of the system it runs on; one cell runs by its name (`claude-macos`). It
prints one table per tool and exits non-zero when a row failed. Rows marked `INFO` (another chat's
copy, a file elsewhere in the home folder) are reported and do not fail the check. On the Mac it
builds the read test with `cargo` when it is not built; `cargo zigbuild` cross-builds the Linux
and Windows ones (see `native/readtest/README.md`).

Last, it lists for each tool the entries of its own folder on this computer (`~/.claude`,
`~/.codex`, `~/.gemini`) that are on neither list in `packages/privacy-gateway/src/copy/records.ts`.
Never a failure; it is the moment to look at what a new tool version added. An entry that holds
what past chats said, read or changed goes on that tool's records list, with its reason; one
that does not goes on its known list.

On Linux the cells use the bubblewrap and forwarder the app carries, never the system's: build them
once in the checkout with `native/linux-sandbox/build.sh native/linux-sandbox/out/x64` (it needs
a C compiler, meson, ninja, pkg-config and `libcap-dev`; on a machine without them, build them
in an `ubuntu:24.04` container and copy the folder in), and copy in the Linux read test the Mac
cross-built (`native/readtest/target/x86_64-unknown-linux-musl/release/`). Name Antigravity with
`ANTIGRAVITY_BIN` when it is not on `PATH` (the app installs it under
`~/.doedesk/tools/antigravity-acp/`). The Ubuntu on the PC is the machine with nothing
installed: do not install bubblewrap there.

On Windows the cells need what the PC cannot build: copy `doedesk-readtest.exe` and
`doedesk-confine.exe` with `doedesk_confine_names.dll`, cross-built on the Mac, into their
`target\x86_64-pc-windows-gnu\release` folders of the checkout (or set `DOEDESK_CONFINE_PATH`).
They find Claude Code, Codex and Antigravity where the app installs them, or by `CLAUDE_BIN`,
`CODEX_BIN` and `AGY_BIN`. A checkout with its dependencies takes about 9 GB there.

## File check

`packages/privacy-gateway/scripts/packaged-formats.mjs` puts a file of every kind DoeDesk
de-identifies through an installed app's own server: text, Markdown, CSV, Excel, Word,
PowerPoint, PNG, JPEG, WebP, a printed PDF, a scanned one, and a PDF in a project folder under
an Arabic name. Each is searched, has one value redacted, is drawn, and is written out as a
copy that is opened again. No test shows this: an installed app's libraries are packed in an
archive, the ones for pictures, PDF pages and barcodes are native or WebAssembly, and paths are
the system's own. `2026.12.4` opened no PDF on Windows while every test passed.

Copy the script to the computer and run it with the installed app's own program:

```bat
set ELECTRON_RUN_AS_NODE=1
"%LOCALAPPDATA%\Programs\doedesk\DoeDesk.exe" packaged-formats.mjs
```

On macOS use the program inside the app. On Linux, use the standalone Node the app carries:
running image decoding under Electron loads two incompatible copies of GLib. To check an
extracted AppImage (replace `squashfs-root` with the install folder for a deb):

```sh
server=squashfs-root/resources/app.asar.unpacked/apps/server
"$server/runtime/node" packages/privacy-gateway/scripts/packaged-formats.mjs --server "$server/dist/bin.mjs"
```

The check needs no checkout, account or
network: the server runs on a home of its own under the temporary folder, and reading and
detection are stood in for on that computer. It prints one row per file and exits non-zero when
one failed, with the server's own words for the failure. `--samples <folder>` puts your own
files through as well, and `--out <folder>` keeps the pages drawn, to look at.

## Windows and Linux apps

The same runner builds them, following the steps of `doedesk-release.yml` and
`doedesk-release-desktop.yml`:

```sh
LOCAL_CI_BUILD_VERSION=2026.11.0 ./local-ci.sh <commit or tag> builds   # 10 to 15 minutes
```

Give the version: without `LOCAL_CI_BUILD_VERSION` the packages get the version in the commit's
`apps/desktop/package.json`, which is not the release's.

It builds the JS bundle once, then packages Linux arm64 and x64 (AppImage and deb) and Windows x64
(NSIS, built on Linux; its two native programs, the resource monitor and `doedesk-confine.exe`
from `native/confine`, are linked there with `cargo xwin`). It checks that each app carries the
original brand fonts, reads updates from `accelerate-sa/doedesk` and was built with
[DoeDesk Connect's address](#doedesk-connects-address), opens each Linux app once against a seeded
database, and checks every update feed's sha512 and size. The files land in
`builds/<ref>-<commit>/desktop-<platform>-<arch>/`. They are unsigned and nothing is uploaded.
They carry the licensed brand fonts, which the runner reads from a folder on the Mac (see its
README), so do not commit or share the `builds` folder.

No Windows program runs in these builds. So the Windows installer is checked on a real Windows
machine before every release: install it, run the [file check](#file-check), open DoeDesk, and
run a chat to its end. A Masked chat with Claude Code also runs `doedesk-confine.exe`. These are
the only checks that the installed app and its native programs work on Windows.

The Windows installer is **not code-signed**: there is no certificate yet, and SmartScreen warns
on first run ("More info", "Run anyway"). The place to add signing is marked `WINDOWS CODE
SIGNING` in `doedesk-release-desktop.yml`.

The Windows app has no WSL backend: T3 Code embeds its Linux CLI archive for it, and that archive
cannot be built for DoeDesk (a Node single executable cannot load `sharp`, which the privacy
gateway uses). For the same reason the releases carry no `doedesk` CLI archives.

## Brand fonts

The repository carries Redaction (English), Noto Naskh Arabic, and the digits of Newsreader, all
under the SIL Open Font License. Digits in the serif come from Newsreader because Redaction's "1"
reads as a lowercase "l"; `scripts/build-brand-fonts.py` makes those files. The brand's Arabic face is Thmanyah Serif, whose licence lets an app ship the files but
forbids redistributing or changing them. This repository is public, so those files are never
committed: an official build reads them from a folder outside it.

Set `DOEDESK_BRAND_FONTS_DIR` to a folder holding the original `.otf` files, named
`thmanyah-serif-text-regular.otf`, `-text-medium`, `-text-bold`, and the same three for
`-display-`. Set it for every build command below:

- The web build copies the files, byte for byte, to `brand-fonts/` in its output and adds their
  `@font-face` rules to `index.html`. The desktop app packages that output. The phone app needs
  `thmanyah-serif-text-regular.otf`, `thmanyah-serif-text-bold.otf` and
  `thmanyah-serif-display-medium.otf`, and bundles them through `expo prebuild`.
- Unset, nothing changes: Arabic is set in Noto Naskh Arabic and no build output refers to a
  Thmanyah file. The font stack still names the family, so a copy installed on the computer is used.
- Set but wrong (no such files), the build fails rather than shipping without them.

To check a build, look for `brand-fonts/` beside `index.html` in the web output, or open an Arabic
answer and inspect the font. `.gitignore` refuses any file with `thmanyah` in its name; do not
work around it.

## DoeDesk Connect's address

The server and the web client take the relay's address from `T3CODE_RELAY_URL` when they are
built. Nothing else supplies it: an app built without it passes its other checks, runs, and has
DoeDesk Connect switched off with no setting that turns it on. Every official build is made with
`T3CODE_RELAY_URL=https://relay.doedesk.com`:

- **Windows and Linux.** The runner sets it for the build jobs (`LOCAL_CI_RELAY_URL` names another
  relay), and the [hand-started workflows](#hand-started-workflows) set it themselves.
- **Mac and iPhone.** It is part of the commands below. Do not rely on the checkout's `.env`: only
  a checkout the relay was deployed from has one.

`doedesk-check-release.ts payload --relay-url https://relay.doedesk.com` reads a packaged app and
fails when its server or its web client was built without the address. The runner and the
workflows run it on the Windows and Linux apps; run it on the Mac app yourself (below).

A development checkout is not affected: it reads `.env` and `.env.local`, or has no relay
([DoeDesk Connect setup](02_connect-setup.md)).

## Mac app

```sh
T3CODE_DESKTOP_UPDATE_REPOSITORY=accelerate-sa/doedesk \
T3CODE_RELAY_URL=https://relay.doedesk.com \
DOEDESK_BRAND_FONTS_DIR=<folder with the Thmanyah files> \
  node scripts/build-desktop-artifact.ts --platform mac --target dmg --arch arm64 \
  --signed --build-version 2026.11.0 --output-dir release
```

The build fails if the packaged server names a file beside itself that the app does not carry
(a helper that exists in a checkout and not in `app.asar`); inline it or stage it as a resource.

`--signed` signs with the Developer ID Application identity. No provisioning profile is needed;
set `T3CODE_MACOS_PROVISIONING_PROFILE` only to enable passkeys in the in-app browser.

Then notarize and staple the disk image, and check Gatekeeper accepts the app:

```sh
asc notarization submit --file release/DoeDesk-2026.11.0-arm64.dmg --wait
xcrun stapler staple release/DoeDesk-2026.11.0-arm64.dmg
spctl -a -t exec -vv /Volumes/<mounted image>/DoeDesk.app   # "source=Notarized Developer ID"
```

With the image still mounted, check what the app carries: the update repository, the original
brand fonts and DoeDesk Connect's address.

```sh
node scripts/doedesk-check-release.ts payload \
  --resources "/Volumes/<mounted image>/DoeDesk.app/Contents/Resources" \
  --update-repository accelerate-sa/doedesk --fonts <folder with the Thmanyah files> \
  --relay-url https://relay.doedesk.com
```

Stapling changes the disk image, so update its `sha512` and `size` in `release/latest-mac.yml`:

```sh
openssl dgst -sha512 -binary release/DoeDesk-2026.11.0-arm64.dmg | base64   # sha512
stat -f %z release/DoeDesk-2026.11.0-arm64.dmg                              # size
```

The disk image, the zip, both blockmaps and `latest-mac.yml` go into the release.

## The GitHub release

Put every file in one folder: the five Mac files, and from each
`builds/<ref>-<commit>/desktop-*/` folder the AppImage, the deb, the Windows installer with its
blockmap, and the `latest*.yml` feed. Then add copies with fixed names, which
`doedesk.com/download` links to on the latest release:

```sh
cd <folder>
cp DoeDesk-2026.11.0-arm64.dmg DoeDesk-arm64.dmg
cp DoeDesk-2026.11.0-x64.exe DoeDesk-x64.exe
cp DoeDesk-2026.11.0-amd64.deb DoeDesk-amd64.deb
cp DoeDesk-2026.11.0-arm64.deb DoeDesk-arm64.deb
```

The folder now holds the whole release:

| File                                                                             | What                                                                |
| -------------------------------------------------------------------------------- | ------------------------------------------------------------------- |
| `DoeDesk-<version>-arm64.dmg`, `.dmg.blockmap`                                   | Mac disk image                                                      |
| `DoeDesk-<version>-arm64.zip`, `.zip.blockmap`, `latest-mac.yml`                 | Mac update and its feed                                             |
| `DoeDesk-<version>-x64.exe`, `.exe.blockmap`, `latest.yml`                       | Windows installer and its update feed                               |
| `DoeDesk-x86_64.AppImage`, `DoeDesk-arm64.AppImage`                              | AppImages (no version in the name, so the updater can replace them) |
| `latest-linux.yml`, `latest-linux-arm64.yml`                                     | Linux update feeds                                                  |
| `DoeDesk-<version>-amd64.deb`, `DoeDesk-<version>-arm64.deb`                     | Debian packages                                                     |
| `DoeDesk-arm64.dmg`, `DoeDesk-x64.exe`, `DoeDesk-amd64.deb`, `DoeDesk-arm64.deb` | Copies with fixed names for `doedesk.com/download`                  |

Check that every update feed matches the files beside it. Run this from the repository; it needs
no install:

```sh
node scripts/doedesk-check-release.ts manifests --dir <folder>
```

It prints one line for each file a feed names and exits non-zero when a file is missing or its
sha512 or size differs. Do not upload until it passes: an installed app refuses an update that
does not match its feed.

Then push the tag, create the release as a draft, upload, look it over, and publish:

```sh
git tag v2026.11.0 <commit> && git push origin v2026.11.0
gh release create v2026.11.0 -R accelerate-sa/doedesk --verify-tag --draft \
  --title "DoeDesk 2026.11.0" --notes-file <notes file>
gh release upload v2026.11.0 -R accelerate-sa/doedesk <folder>/*
gh release edit v2026.11.0 -R accelerate-sa/doedesk --draft=false --latest
```

The notes start with `Based on T3 Code vX.Y.Z.` Installed apps and the website see the release
only once it is published as the latest.

## Website

`doedesk.com` takes the version from GitHub's latest release when the site is built. The site
lives in a separate private repository: after publishing, build and deploy it there.

## iPhone app

The app builds without App Groups, so it needs only an App ID with Push Notifications and
Associated Domains, and a development profile that lists the phone. Widgets and the share sheet
need an App Group, which has to be created in the Apple developer portal first.

```sh
cd apps/mobile
export DOEDESK_BRAND_FONTS_DIR=<folder with the Thmanyah files>
export T3CODE_RELAY_URL=https://relay.doedesk.com
APP_VARIANT=production T3CODE_IOS_PERSONAL_TEAM=1 T3CODE_IOS_PERSONAL_TEAM_BUNDLE_ID=com.doedesk.app \
  T3CODE_MOBILE_VERSION=2026.11.0 npx expo prebuild --clean --platform ios
cd ios
APP_VARIANT=production T3CODE_IOS_PERSONAL_TEAM=1 T3CODE_IOS_PERSONAL_TEAM_BUNDLE_ID=com.doedesk.app \
  xcodebuild -workspace DoeDesk.xcworkspace -scheme DoeDesk -configuration Release \
  -sdk iphoneos -destination 'generic/platform=iOS' -derivedDataPath build/device \
  CODE_SIGNING_ALLOWED=NO build
```

Copy `build/device/Build/Products/Release-iphoneos/DoeDesk.app`, put the profile inside it as
`embedded.mobileprovision`, sign it, and install it:

```sh
scripts/sign-ios-app.sh <copy>/DoeDesk.app <entitlements.plist>
xcrun devicectl device install app --device <device id> <copy>/DoeDesk.app
```

The entitlements file names the App ID (`<team>.com.doedesk.app`), the team, `aps-environment`,
the associated domains, the keychain group and `get-task-allow`, matching the profile. Installing
over Wi-Fi can fail with "the tunnel was interrupted"; repeat it, or connect the phone by cable.

For the simulator, build with `-sdk iphonesimulator` and `CODE_SIGN_IDENTITY=-`. Do not pass
`CODE_SIGNING_ALLOWED=NO` there: without its entitlements the app cannot read the keychain and
stays on "Loading environments".

## Hand-started workflows

The workflows in `.github/workflows/` are kept as a fallback. Each starts only by hand; no push
starts one. Every job asks for a [Blacksmith](https://blacksmith.sh) hosted runner
(`blacksmith-*-ubuntu-2404`, `-ubuntu-2404-arm`, `-windows-2025`). Those are paid for by use, and
a release does not depend on them. If the org's Blacksmith account is not active, a started run
stays queued and builds nothing: cancel it.

- `doedesk-ci.yml`: the CI jobs. `gh workflow run doedesk-ci.yml -R accelerate-sa/doedesk --ref <branch>`
- `doedesk-release.yml` (with `doedesk-release-desktop.yml`): the Windows and Linux apps for a tag
  that is already on `origin` and whose commit is on `doedesk`. It also runs the packaged Windows
  programs on a Windows runner, which the local builds cannot do.
- `doedesk-windows-tests.yml`: T3 Code's Windows test lane.

```sh
gh workflow run doedesk-release.yml -R accelerate-sa/doedesk --ref doedesk -f version=2026.11.0
gh run watch -R accelerate-sa/doedesk      # add -f upload=false above to build without uploading
```

With `upload` on, the release workflow attaches the Windows and Linux files of the table above to
the tag's release. It never replaces or deletes the Mac files, and re-running it replaces its own
files. If the tag has no release yet it creates one as a **draft** with the notes
`Based on T3 Code vX.Y.Z.` Re-run a failed job from the run's page or with
`gh run rerun <id> --failed`.

Secrets, used only by these workflows: `DOEDESK_BRAND_FONTS_01` to `_10` hold the six Thmanyah
files as one base64 `tar.xz`, split because a secret holds at most 48 KB (the workflow reads up to
`_12`). The jobs unpack them in the runner's temp folder; the JS bundle artifact is uploaded
without them. To replace them, from the folder with the six files:

```sh
COPYFILE_DISABLE=1 tar --format=ustar --uid 0 --gid 0 --uname root --gname root -cf - thmanyah-serif-*.otf \
  | xz -9e | base64 | tr -d '\n' > /tmp/fonts.b64 && split -b 45000 -a 2 /tmp/fonts.b64 /tmp/fonts.part.
i=1; for f in /tmp/fonts.part.*; do gh secret set "DOEDESK_BRAND_FONTS_$(printf %02d $i)" -R accelerate-sa/doedesk < "$f"; i=$((i+1)); done
rm /tmp/fonts.b64 /tmp/fonts.part.*
```

Delete any higher-numbered part left from a longer earlier set.

Repository settings: Actions allow only GitHub's own actions plus `voidzero-dev/setup-vp`,
`dtolnay/rust-toolchain` and `taiki-e/install-action`, each pinned by commit SHA (required);
the workflow token is read-only and only the release's upload job gets `contents: write`.

DoeDesk's workflows start nothing on a push, but T3 Code's do, and the fork's other branches
(including `main`) still carry them. So never push T3 Code's branches or tags to `origin`, and do
not use GitHub's "Sync fork" on `main`: it would run T3 Code's CI and bots here. Most of their
deploy and release jobs check for T3 Code's repository and skip, and the action allowlist blocks
many of their steps, but nothing disables them.
