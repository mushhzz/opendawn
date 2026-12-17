# Run OpenDawn while your laptop sleeps

Use a private Linux computer that stays awake. It runs the desktop, scheduler and worker together. You can close your browser, disconnect SSH and put your laptop to sleep. The Linux computer needs power, local storage, a mounted home directory and an available model. A locked encrypted home, sleeping host or stopped model server can delay work.

On a Mac, closing the app window keeps a local workspace running. **Open OpenDawn at login** starts it when you sign in. **Keep this Mac awake while OpenDawn works** delays idle sleep during active work for up to two hours. Neither setting wakes a sleeping Mac for a future reminder. See [Mac app preferences](mac.md#menu-bar-sleep-and-login).

**Choose one computer to run each schedule.** The Linux service has a separate workspace. It does not mirror your laptop, transfer sign-ins or take over a running job. For an existing workspace, [plan the move](#move-work-from-a-laptop) before enabling duplicate routines.

Use a trusted, single-user host. Local processes on a computer with desktop access can use the full API. Avoid shared servers, network drives, public tunnels and ephemeral containers. Run OpenDawn under a regular user account.

## 1. Prepare the Linux computer

Use a current systemd user manager and a stable Node 24.12+ or 26 installation with built-in SQLite. Run these commands in a clean, permanent OpenDawn checkout **on Linux**. The service records the actual Node executable and checkout paths.

```sh
node --version
npm ci
npm run build
node scripts/linux/host.mjs --check
node scripts/linux/unit.mjs
```

The last two commands are read-only. The first checks the checkout, production entry assets, private paths and existing SQLite worker guard. On Linux it looks for port conflicts in the kernel’s TCP listener tables. It never reserves a port. If the tables are unavailable, check the three ports yourself with `ss -lnt`. The second command prints the exact proposed unit. On another OS, these commands are previews only.

Start without a checkout-local `.env`. If you need one, create it on the host, keep it private to the service user with mode 0600 and avoid links. The server loads it at startup. The diagnostic checks its permissions without reading its contents. Keep credentials out of the unit, terminal history, bug reports and repository. Configure [browser](browser.md) and [voice](voice.md) dependencies separately on Linux if needed. Interactive browser features may need a graphical session.

| Resource      | Default on Linux                                        | Behavior                                                           |
| ------------- | ------------------------------------------------------- | ------------------------------------------------------------------ |
| Desktop       | `127.0.0.1:4419`                                        | Separate from the Mac app on 4417 and development on 4418          |
| Phone gateway | `127.0.0.1:4429`                                        | Off until explicitly enabled in this workspace                     |
| Ollama        | `127.0.0.1:11434`                                       | Runs independently on Linux                                        |
| Workspace     | `$XDG_STATE_HOME/opendawn` or `~/.local/state/opendawn` | Created by systemd with mode 0700 and a file creation mask of 0077 |

For custom ports, append the same `--port 5419 --phone-port 5429` options to every `host.mjs` and `unit.mjs` command and adjust the SSH tunnel. Use distinct unused ports between 1024 and 65535. The user manager and your shell must agree on [the state directory](https://www.freedesktop.org/software/systemd/man/latest/systemd.exec.html) and [the %S specifier](https://www.freedesktop.org/software/systemd/man/latest/systemd.unit.html).

### Install the model on the host

Follow [Ollama’s Linux instructions](https://docs.ollama.com/linux) for the host and GPU. Set `OLLAMA_HOST=127.0.0.1:11434` and `OLLAMA_NO_CLOUD=1` in the **Ollama server’s environment**. Restart Ollama after changing its configuration and verify that it starts independently at boot. See [Ollama’s FAQ](https://docs.ollama.com/faq).

```sh
ollama pull qwen3.5:4b
ollama list
```

The download needs internet access. The generated OpenDawn unit sets `OPENDAWN_LOCAL_ONLY=1` to disable hosted models and Stripe. Configured sources, web browsing and search can still use the network. For offline operation, leave those features disconnected.

## 2. Create and review the user service

```sh
node scripts/linux/host.mjs --prepare
unit_dir="${XDG_CONFIG_HOME:-$HOME/.config}/systemd/user"
systemd-analyze --user verify "$unit_dir/opendawn.service"
cat "$unit_dir/opendawn.service"
```

**Prepare** repeats the checks and creates the user unit with mode 0600. It creates missing configuration directories and refuses existing files or links. It never starts or enables anything, changes login settings, opens a listener or copies data. If a unit already exists, [review an update](#update-stop-or-roll-back) separately.

When satisfied, activate the reviewed service on Linux.

```sh
systemctl --user daemon-reload
systemctl --user enable --now opendawn.service
loginctl show-user "$USER" --property=Linger
```

For unattended startup at boot and after logout, the user manager needs lingering. If it is off and you want **all this user’s enabled services** to run outside login sessions, enable it separately with `loginctl enable-linger "$USER"`. This can require administrative approval. [Lingering](https://www.freedesktop.org/software/systemd/man/latest/loginctl.html) cannot keep hardware awake. Check the host’s power policy.

## 3. Verify operation

```sh
node scripts/linux/host.mjs --status
```

Use **--status** while the service runs and **--check** while it is stopped. A running writer or occupied desktop port correctly prevents a second launch. Before each service start, a preflight checks the selected private profile, permissions, loopback settings and conflicting listeners. The application acquires its own exclusive SQLite guard for the entire run, including the interval after preflight.

The status report checks the installed unit, systemd activation and enablement, login lingering, the active writer’s guard, the live private desktop, the last completed scheduler check, background work and the selected Ollama listing. A scheduler check older than 30 seconds is stale. A paused schedule setting means the app can answer while reminders remain paused. A local API using credentials needs a manual model test. The report never signs into an account or sends a model prompt.

Add `--json` for a bounded report with fixed messages and no account data, hostnames, workspace identifiers or response bodies. A failed check exits with code 1. Warnings need review. A successful report cannot guarantee power, a successful model reply, folder availability or a future boot. The basic `/api/health` endpoint alone confirms only the desktop process.

## 4. Connect from the laptop

Use your existing trusted SSH connection. Replace `user@linux-host` with your account and host, verify the SSH host key and leave this command running on the laptop.

```sh
ssh -NT -o ExitOnForwardFailure=yes -L 127.0.0.1:4419:127.0.0.1:4419 user@linux-host
```

Open [the Linux workspace](http://127.0.0.1:4419/) in a browser. Both desktop port numbers must match for Host and origin checks. If the tunnel fails, resolve the conflict before opening the page. Do not assume that an unrelated process on that port is OpenDawn. The tunnel grants full desktop access to local processes on the laptop. Control-C closes it. Reconnect after sleep.

1. Open **Settings → General → Computers → Open → Workspace host**. Check for **Linux user service** and a running scheduler. The panel refreshes while visible. **Check host** also checks the selected Ollama catalog on demand. **Current session** means the server could not confirm the generated Linux unit.
2. In **Settings → Models**, select an installed model and use **Test model** to verify a real reply. In **Settings → Notifications**, check the time zone, quiet hours and **Work in the background**.
3. Try a harmless one-time reminder due in a few minutes. Disconnect SSH and put the laptop to sleep. Reconnect later and check the conversation and **Tasks → Scheduled**. Test again after logging out of Linux and after a host reboot.

## Move work from a laptop

1. On the source, save unfinished edits, let jobs finish and review pending actions. Pause the schedules you plan to move. To pause all scheduled work, turn off **Work in the background** in **Settings → Notifications**. If retiring the Mac workspace, turn off **Open OpenDawn at login** and quit the app.
2. Start fresh on Linux. For selected history, use **Settings → Account → Export workspace** on the source. In the Linux workspace, use [Import chats](past-chats.md) to preview and select conversations from that private JSON file. This imports eligible text only. Recreate schedules, tasks, files and preferences you still need. Protect the export as private data.
3. Reconnect required folders, projects and accounts on Linux. Files must be accessible there while the laptop sleeps. Mac-only EventKit and TextEdit integrations stay on the Mac. Review OAuth callback requirements for each connector before relying on a tunneled browser.
4. Enable the chosen schedules only on the destination. Check their times and next runs. For rollback, pause the Linux schedules and stop the service before resuming the source. Inspect any activity that happened during the transition.

Never live-sync SQLite, run two writers on one profile, remove a worker guard to force a start or start a second copy of a restored profile. A second port does not isolate shared data. A copied database can retain queued jobs, grants, private paths and account state. For disaster recovery, keep a private encrypted backup of the complete **stopped** profile and its matching key material. A JSON export cannot restore a complete workspace.

## Phone access and restarts

Set up [Phone access](companion.md) in the **Linux** workspace. Revoke old pairings on the source when retiring it. Pair again on the destination. Use the exact private Tailscale Serve command the destination displays, targeting only the phone gateway on `127.0.0.1:4429` by default. **Never publish the desktop API, Ollama or a whole checkout. Never use Funnel.**

Run foreground Serve on the host in a session that will survive laptop disconnection, for example a host-side terminal multiplexer. An ordinary SSH shell can close when the laptop sleeps. Stop Serve with Control-C before stopping OpenDawn or disabling phone access, and verify `tailscale serve status`. After a restart a prior grant can reopen the loopback gateway. Check Phone access before restarting Serve manually. A busy local phone port can leave the desktop running and the gateway unavailable.

The worker checks due work about every ten seconds. Missed recurring slots collapse to one eligible run. Interrupted local inference can resume. Interrupted hosted requests and browser sessions stop. An interrupted approved external action is never replayed automatically. Check its destination before retrying. See [runtime limits](routines.md#runtime-limits).

## Update, stop or roll back

- **Diagnose** with `node scripts/linux/host.mjs --status`. Review `journalctl --user -u opendawn.service -n 60` privately if needed. The unit retries failures after ten seconds, with a limit of five starts in two minutes. Correct repeated failures before using `systemctl --user reset-failed opendawn.service` and starting it again.
- **Update** by stopping Serve, then running `systemctl --user stop opendawn.service`. Back up the stopped workspace and matching key material. Update the checkout, run `npm ci`, `npm run build` and `node scripts/linux/host.mjs --check`. Regenerate the unit if Node, the checkout path or service settings changed.
- **Compare** an older unit with a separate proposal using `node scripts/linux/unit.mjs --write ./opendawn-proposed.service`. Review the private diff locally. Install the reviewed replacement with mode 0600, keep the previous copy for rollback and run `systemctl --user daemon-reload`. Start with `systemctl --user start opendawn.service` and repeat the checks above.
- **Disable** with `systemctl --user disable --now opendawn.service` after stopping Serve. This leaves data intact. Remove only the reviewed user unit if desired, then reload the user manager. Undo lingering only if you enabled it for OpenDawn and no other user services depend on it.

## Test without a Linux installation

```sh
node --test tests/linux-unit.test.ts tests/linux-host.test.ts tests/host.test.ts
```

The tests use temporary checkouts, disposable SQLite profiles, simulated systemd and login responses, loopback fixtures and synthetic model catalogs. They do not start system services, access real accounts or alter login or power settings. Actual boot, logout, hardware sleep, Tailscale access and inference still need verification on the chosen host.
