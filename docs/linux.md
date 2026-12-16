# Keep OpenDawn running on a Linux computer

Use a personal Linux computer with local storage, a current systemd user manager and a stable Node installation. The user service runs the web app and its worker together. A browser can close while reminders and routines continue. The host must stay awake, its home directory must be mounted, and local models must remain available. Sleep, power loss and a locked encrypted home can delay work.

**Use a computer you trust exclusively.** Other processes and users on that computer can access loopback services. OpenDawn’s desktop API assumes that local access is trusted. Avoid shared servers, publicly accessible tunnels and ephemeral build containers. Do not run OpenDawn as root.

## Prepare the target

Run commands from a clean, permanent checkout on Linux under the account that will own the workspace. Node 24.12 or newer with built-in SQLite is required. Use a current Node 24 or 26 release. The generator captures the actual Node executable and checkout paths. Regenerate the unit if either moves.

```sh
node --version
npm ci
npm run build
node scripts/linux/unit.mjs --check
node scripts/linux/unit.mjs
```

The last two commands only check files and print a proposed unit. No model, port or systemd service is started. The check looks for the application, Express and production client entry assets. It does not verify host uptime, port availability or model readiness.

The app also reads a checkout-local `.env` at startup. Review it before deployment. Keep secrets and connector keys out of the unit and protect any configuration file containing them. Start with a clean configuration. Account sign-ins and Mac-only integrations such as Apple Calendar through EventKit do not transfer automatically. Optional browser and speech features need the [browser setup](browser.md) and [voice setup](voice.md) on the Linux machine. Running without a graphical session limits interactive browser features.

## Keep the model local

Follow [Ollama’s Linux instructions](https://docs.ollama.com/linux) for the host and GPU. In the environment of the **Ollama server**, set `OLLAMA_HOST=127.0.0.1:11434` and `OLLAMA_NO_CLOUD=1`. Restart Ollama after changing its service configuration. See [Ollama’s configuration and local-only mode](https://docs.ollama.com/faq). Keep this endpoint private.

```sh
ollama pull qwen3.5:4b
ollama list
OPENDAWN_LOCAL_ONLY=1 OPENDAWN_OLLAMA_URL=http://127.0.0.1:11434 npm run doctor -- --require-local
```

Model downloads require network access. The doctor command checks the configured loopback catalogs. Select an installed Ollama model in **Settings → Models** and test a short conversation. The unit sets `OPENDAWN_LOCAL_ONLY=1` to disable hosted model adapters and Stripe. This setting still permits network use by configured sources, browsing and search. Leave those features unconfigured for an offline workspace.

## Choose a workspace and ports

| Resource               | Linux service default                                       | Why it matters                                                                                    |
| ---------------------- | ----------------------------------------------------------- | ------------------------------------------------------------------------------------------------- |
| Desktop                | `127.0.0.1:4419`                                            | Can coexist with a Mac app on 4417 and a development server on 4418.                              |
| Optional phone gateway | `127.0.0.1:4429`                                            | Remains off until enabled from the Linux workspace. The standard checkout uses 4427.              |
| Ollama                 | `127.0.0.1:11434`                                           | Uses the Linux host’s own local models.                                                           |
| Data                   | `$XDG_STATE_HOME/opendawn` or `~/.local/state/opendawn` | Private profile created by the user manager with directory mode 0700 and file creation mask 0077. |

The profile follows systemd’s [user state directory](https://www.freedesktop.org/software/systemd/man/latest/systemd.exec.html) and [%S specifier](https://www.freedesktop.org/software/systemd/man/latest/systemd.unit.html). The Linux service starts a separate workspace from `npm start` and the Mac app. A different port alone does not isolate two instances using the same data directory. Use one writer per profile. Do not live-sync an active SQLite directory or duplicate schedules across computers. To avoid maintaining two sets of reminders, designate one computer to run them.

For custom ports, append the same `--port 5419 --phone-port 5429` options to each generator command. Check both ports are free on the Linux machine and the desktop port is free on the machine used for an SSH tunnel.

## Install only after reviewing the unit

First create a new file and check it with the [systemd verifier](https://www.freedesktop.org/software/systemd/man/latest/systemd-analyze.html). The generator refuses existing paths, including symlinks. If a service already exists, generate a separate proposal and compare with the installed version.

```sh
unit_dir="${XDG_CONFIG_HOME:-$HOME/.config}/systemd/user"
mkdir -p "$unit_dir"
node scripts/linux/unit.mjs --write "$unit_dir/opendawn.service"
systemd-analyze --user verify "$unit_dir/opendawn.service"
cat "$unit_dir/opendawn.service"
```

When ready, activate the service **on Linux**.

```sh
systemctl --user daemon-reload
systemctl --user enable --now opendawn.service
systemctl --user status opendawn.service
curl --fail http://127.0.0.1:4419/api/health
```

For boot and logout operation, inspect `loginctl show-user "$USER" --property=Linger`. If lingering is off and the owner wants **all this user’s enabled services** to run outside login sessions, `loginctl enable-linger "$USER"` is a separate, optional administrative choice. See [loginctl](https://www.freedesktop.org/software/systemd/man/latest/loginctl.html). It cannot wake a sleeping computer. Test the service after a reboot and logout on the target. Check that Ollama starts independently.

## Connect from a Mac

Use an existing trusted SSH connection. Run the following command on the Mac, substituting your own account and Linux hostname. Leave the session open.

```sh
ssh -N -o ExitOnForwardFailure=yes -L 127.0.0.1:4419:127.0.0.1:4419 user@linux-host
```

Open [the Linux workspace](http://127.0.0.1:4419/) in a browser. The local and remote desktop ports must match for OpenDawn’s Host and origin checks. This tunnel grants full desktop access to local processes on the Mac. Close it with Control-C when done. Files, projects and models are on the Linux host.

For optional mobile access, use [the private phone companion](companion.md) on the **Linux** workspace. Use the exact command it displays, targeting `http://127.0.0.1:4429` by default. The user unit never starts a proxy. Never forward the desktop API or Ollama through Tailscale Serve or Funnel.

## Maintain or stop the service

- Check recent messages with `journalctl --user -u opendawn.service -n 60`. Treat logs as private. Check Node paths, model availability and occupied ports first.
- Before stopping OpenDawn, stop any foreground Tailscale Serve proxy. For updates, run `systemctl --user stop opendawn.service`, back up the complete private profile and its key material, then update the checkout. Run `npm ci`, `npm run build` and `node scripts/linux/unit.mjs --check`. Review changed paths or unit settings, reload the user manager after unit changes and run `systemctl --user start opendawn.service`. Verify health and the selected model.
- To stop automatic startup and leave data intact, use `systemctl --user disable --now opendawn.service`. If removing the unit, remove only the reviewed user file and run `systemctl --user daemon-reload`. Only undo lingering if you enabled it for OpenDawn and no other user services rely on it.

## Check the generator without an installation

```sh
node --test tests/linux-unit.test.ts
```

The tests generate and validate units inside disposable paths with synthetic application files. They check separate ports, private permissions, escaped paths, conflicting options, incomplete builds and refusal to overwrite files. They do not install units, call systemctl, create a workspace, query accounts or open a listening socket.
