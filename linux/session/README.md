# Optional Linux session launcher

Use the same running Companion for interactive use and short local automation jobs. The launcher runs the unpacked Linux binary from a versioned directory. Choosing **Quit** in the tray can leave Chromium children alive briefly after Electron exits. Their files stay available until they finish, including during upgrades.

## Install

On a Linux desktop with systemd, Node 22 or newer at `/usr/bin/node` and the project dependencies installed, run from the repository root.

```sh
npm run package:session
linux/session/install.sh
```

This opts the local account into the launcher. It updates the menu entry and an existing login entry, installs both commands in `~/.local/bin`, and keeps the old menu and login entries under the printed build directory. It preserves an existing Companion AppImage helper as `whatsapp-companion-ctl.appimage`. The old AppImage and account data are untouched. Close any previous instance before using the new commands. To roll back, quit the new instance, restore the saved entries and helper, then reload the user manager. Keep any build directory that is still in use.

## Background jobs

Use `whatsapp-companion-ctl status`, `start`, `stop` or `restart` for app lifecycle. For a job, run `whatsapp-companion-ctl cdp-start` and use the printed port on `127.0.0.1`. The command starts Companion hidden if needed. Wait for the WhatsApp page in `/json/list` and check the chat before interacting. Always call `whatsapp-companion-ctl cdp-stop` after a successful start, including on failure. Never disconnect another job.

Only use trusted local clients. A debugging session grants control of the browser, including access to account data. While a job is active, other local processes running as the same user can also connect. The launcher rejects web origins, other users, overlapping jobs and attempts to start while the window is visible. It revokes the session on show or after 30 minutes. Check the chat for any pending send before resuming an interrupted job. No TCP listener is needed between jobs.
