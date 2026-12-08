# Remote access

Drive DoeDesk from your phone, browser (`app.doedesk.com`), or another desktop app while your agents run on a host computer or server. The host must stay awake and running while you work.

## DoeDesk Connect (recommended)

DoeDesk Connect links your host to your other devices without router port-forwarding. It is optional and uses your DoeDesk account, the one you sign in with under **Settings → Privacy**. There is no separate account to create.

While it is on, traffic between your other devices and the host passes through a Cloudflare Tunnel on its way and is never stored there. Connections over your local Wi-Fi or Tailscale never touch Cloudflare.

- **Desktop host**: Open **Settings → Sharing & access** and turn on **DoeDesk Connect**. If you are already signed in to DoeDesk, that is the only step (note: closing the desktop app's last window stops its local server—use the [background service](./background-service.md) for unattended access).
- **CLI / headless host**: Run `doedesk up` (or `doedesk connect` / `doedesk up --connect --lan --yes` for non-interactive scripts) . On a host where nobody has signed in yet, it asks for your email or phone number in the terminal and signs you in with a code or an emailed link, which also works over SSH. Check status with `doedesk status [--json]`.
- **Other devices**: Sign in with the same DoeDesk account. Every environment on the account is added and connects by itself. To leave one out on a device, switch it off or remove it in **Settings → Computers**. A removed environment stays removed on that device until you add it again or sign out.

### Add a machine without signing in on it

On the machine you want to add, run this command with a verified email address on your DoeDesk account. Check the address carefully. Whoever owns it can approve the request and control this machine.

```sh
doedesk connect --for you@example.com
```

Save the code the command prints. You can close the terminal. Within 7 days, open your account menu → **DoeDesk Connect** on a signed-in device. Check that the code matches before you approve the machine. The background service connects it automatically.

Run `doedesk connect request status` to check progress or `doedesk connect request cancel` to withdraw the request. If setup fails after the machine uses your approval, run the command again and approve the new code.

### Name your environments

Environments use their machine's name. To rename one on every device, choose **Rename…** from its menu in **Settings → Computers**, run `doedesk environment name "Big Box"` on the host, or set `"environmentName"` in its `userdata/settings.json`. Connected devices show the new name right away.

### Approve new devices

By default, any device signed in to your DoeDesk account can connect. Turn on **Require approval for new devices** in **Settings → Sharing & access** on the host so new devices must present a short code (valid 10 minutes) that you approve from an existing device or via `doedesk auth connect-device approve <code>`. Revoke devices anytime in **Settings → Sharing & access** or `doedesk auth connect-device revoke <code>`.

### How many machines

An account can link up to **2 host machines** through DoeDesk Connect (phones and browsers don't count). Turn it off on a host you no longer use to free its place, or reach more machines over Tailscale.

## Pair over a LAN or private network

- **Desktop host**: Enable **Settings → Sharing & access → Network access** (restarts desktop) and create a one-time pairing link.
- **CLI host**: Run `doedesk up --lan` (background service) or `doedesk serve --lan` (foreground), then run `doedesk pair` to generate a QR code / pairing URL (`t3code://pair` opens directly in the desktop app).
- **Hosted web app (`app.doedesk.com`)**: Requires an HTTPS endpoint (DoeDesk Connect or Tailscale HTTPS). For plain HTTP on a LAN, open the direct pairing URL in a local browser or pair from the desktop/mobile app. For custom CAs on Android, install the CA certificate in Android security settings.
- **Session lifetime**: Paired devices stay signed in while active; sessions unused for 30 days must re-pair.

### Reach one machine several ways

A host can have multiple routes (LAN, Tailscale, VPN, public URL, SSH, DoeDesk Connect). DoeDesk automatically learns LAN and Tailscale routes when network access is enabled, connects over the fastest working route, and switches back to higher-priority routes when you return home. On Android, connections follow the saved order. For example, placing LAN and Tailscale above DoeDesk Connect gives both direct routes time to respond before the app tries the relay. Reorder or add routes in **Settings → Computers** (**Add route**).

### Tailscale HTTPS

Join both devices to a tailnet with [MagicDNS and HTTPS certificates](https://tailscale.com/docs/how-to/set-up-https-certificates) enabled (on Linux, grant [operator permission](https://tailscale.com/docs/reference/troubleshooting/linux/linux-operator-permission)).

- **Desktop**: Enable **Settings → Sharing & access → Tailscale HTTPS**. In WSL-only mode, sign in to Tailscale on Windows and keep WSL localhost forwarding enabled.
- **CLI**: Run `doedesk serve --tailscale-serve` or `doedesk pair --tailscale` (use `--tailscale-serve-port` if 443 is taken; remove with `tailscale serve --https=443 --set-path=/ off`).

### Balance new threads across machines

On web and desktop with 2+ connected machines, enable **Settings → Computers → Load balancing** (per client) to auto-select a host for new threads in shared projects. Set each machine to **Prefer**, **Normal**, **Less often**, or **Manual only**.

### Machines that are often offline

DoeDesk learns which machines stay online. A machine that is online less than 22 hours on most days, such as a laptop, counts as often offline after two days of use. While another machine is connected or connecting, mobile loads without waiting for it and does not report it as failing to connect. Load balancing picks it only when no other machine can take the thread, also while it is online. There is no setting.

## Desktop-managed SSH

In the desktop app, open **Settings → Computers → Add environment → SSH** and enter a host or SSH alias (e.g. `user@example.com`). DoeDesk downloads its runtime to `~/.doedesk/runtime` on the Linux or Apple Silicon macOS host, starts or reuses a server, and manages port forwarding automatically.

- Provider CLIs must be on a non-interactive login shell's `PATH` (check with `ssh user@example.com 'sh -lc "command -v claude codex"'`).
- For 2FA/Duo hosts on macOS/Linux, enable SSH `ControlMaster` in `~/.ssh/config` and open a terminal SSH session first.
- Revoke unused SSH sessions in **Settings → Sharing & access** or `doedesk auth session revoke <id>`.

## Browser on a remote environment

Browser tabs belong to the host environment so you and your agents share them from any device.

- **Streaming & local loading**: Web and mobile stream tabs from the host. In the desktop app, tabs you open for a remote environment load locally while routing `localhost` requests to the host over the **preview tunnel** (so element picker and annotations work locally).
- **Port forwarding (desktop)**: Forward any remote host port to your local `localhost` via the thread's **Servers** list or **Forwarded ports** in the command palette (`Cmd/Ctrl-click` forwards and opens in your browser).
- **Open on this device (mobile)**: Tap **Open on this device** on a streamed `localhost` tab or long-press a `localhost` link in chat for native touch scrolling.
- **Disable preview tunnel**: Turn off **Settings → Sharing & access → Preview tunnel** on the host (or via [managed policy](./managed-policy.md#other-capabilities)) to disable port forwarding and **Open on this device** (streamed tabs continue working).
- **Take control**: Click **Take control** before typing into an agent's tab, and release control when done.
- **Local servers**: DoeDesk lists listening ports from your terminals and agents as `http://localhost:<port>` (set a script's **Preview URL** for HTTPS or subpaths). Disable discovery with `T3CODE_PORT_DISCOVERY=0`.

### Browser host setup

The first server browser tab downloads ~120 MB headless Chromium (shared with [HTML renders](./html-renders.md)). On Ubuntu 23.10+ or minimal Linux containers, run the one-time setup command on the host:

```sh
sudo doedesk browser setup
```

This installs an AppArmor profile for Chrome's sandbox plus missing libraries and fonts. Never run the T3 server as root (Chrome's sandbox rejects root); if sandboxing is impossible on your host, set `T3CODE_SERVER_BROWSER_SANDBOX=0` in the server environment and restart.

## Link another environment

Link two DoeDesk machines (beta) so agents on one can launch, message, delegate to, and manage threads on the other.

1. Enable **Settings → Labs → Linked environments** on **both** machines (or `"linkedEnvironmentsEnabled": true` in `userdata/settings.json`).
2. On the source machine, open **Settings → Computers → Linked environments → Link** (or drag from one machine's `+` to another on the Environments map, or run `doedesk environment link <address> --pairing-code <code> --access <mode>`). Use **Link several…** or `--from <file>` for batch linking.
3. Links are one-way (tick **Also link … back** for two-way) and do not chain. Links expire after 30 days of inactivity and can be revoked in **Settings → Sharing & access** or **Forget**.

- **Access boundary**: Agents never get more permissions on the target than the link's access level or their own thread mode. Below Full access, linked agents can only modify threads they started and skip project setup scripts.
- **Delegation**: Agents can target a linked machine with `delegate_task`, or ask you to link an unlinked machine via an in-thread approval card.

### Read a linked machine's threads

Open a delegated task or thread link on a linked machine to follow it live (read-only) in the right panel without pairing your client directly. Click **Connect to interact** to pair and take action (one-click if the link has Full access and you can manage access). Files, images, and HTML renders stay on the remote machine until you connect directly.

### Continue a thread on another machine

A thread can move to a linked machine with its conversation and its code: commits you have not pushed, uncommitted edits and new files. Choose **Continue on another machine** from the thread's menu or the command palette (the thread's long-press menu on mobile), then pick the machine. The thread has to be idle.

You can also tell the agent to move it, for example "I need to wrap up, move this to my VPS". The agent can only ask: a card in the thread lets you pick the machine and confirm, or decline. Once you accept, the agent finishes its reply, then the thread moves and picks up where it said it would. Sending a message before then cancels the move.

If you choose a machine this app is connected to and it still needs a link, you can set up that link from the move card. If the project is missing, choose **Add project and move** to clone it on the destination as part of the move.

The thread continues there in a new worktree of the project with the same repository, and the copy here becomes read-only with a way to open it there. Ignored files such as `.env` stay behind, and a move larger than 50 MB asks you to push the branch first. A long conversation arrives with its most recent messages. Submodules are checked out on the other machine from their remotes according to its worktree submodule setting (a move with uncommitted submodule or parent gitlink changes is refused if that setting is **Skip**—commit the parent gitlink change or choose another submodule setting on the other machine), so commit and push any changes inside a submodule first; run `git submodule init -- <path>` there if you later run Git submodule commands in the moved worktree.

If the other machine's branch has commits this one lacks, the move is refused and nothing changes on either side. Repositories with Git LFS files stay on the source machine, and a thread whose folder is not a Git repository with at least one commit cannot move.

Over a link with less than full access, the thread arrives limited the way that link's delegated work is: it runs at most in the link's mode, and its agent cannot change your other threads there or use that machine's links. Moving it from an app that is also connected to the other machine lifts this. Otherwise open the thread there and choose **Make it a normal thread**.

## Manage or revoke access

Manage pairing links and active client sessions in **Settings → Sharing & access** or via `doedesk auth --help`.

- **Scoped tokens**: Pass `--scope <scope>` (repeatable) to `doedesk pair`, `doedesk auth pairing create`, or `doedesk auth session issue` to restrict permissions (e.g. `orchestration:read`, `source-control:write`, `filesystem:read`, `filesystem:write`, `terminal:operate`, `relay:configure`). Re-pair with a fresh link to change an existing client's scopes.
- **Remove a host from DoeDesk Connect**: Open your account → **DoeDesk Connect → Deregister** (or `doedesk connect unlink` / `doedesk connect logout` on CLI hosts). Idle tunnels are automatically cleaned up after 5–10 minutes offline and recreated on reconnect (hosts on older versions offline for 7+ days need an update first).
- Treat pairing URLs and codes as passwords—never paste them into logs or screenshots.

## Desktop app as a remote only

Switch off **Settings → Computers → Local environment** in the desktop app to run with no local server, WSL backend, or incoming connections while continuing to drive remote hosts (if a local background service uses the same T3 home, **Open in** still works locally).

## Troubleshooting

See [DoeDesk Connect troubleshooting](./t3-connect-troubleshooting.md) for step-by-step connection diagnostics, and [Outside agents](./outside-agents.md) for MCP connections.
