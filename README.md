# PC Timekeeper

[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](LICENSE)

An early-stage Electron desktop app for Windows and macOS: one-time shutdown
countdowns plus a weekly wake/shutdown routine.

## Run locally

Requires Node.js 22 or newer.

```sh
npm install
npm start
npm test
```

## Build installers

Build on the target OS (macOS signing/notarization is not configured yet):

```sh
npm run dist:win
npm run dist:mac
```

## Releases

GitHub Actions runs the checks and tests on every push and pull request.
Pushing a `v*` tag — or bumping `version` in `package.json` on `main` to a
version that has no tag yet — builds a Windows x64 `.exe` installer and
separate Intel/Apple Silicon macOS `.zip` packages (each contains
`PC Timekeeper.app`) and publishes them as a GitHub release. A tag that does
not match `package.json` fails the workflow instead of publishing.

The releases are unsigned and not notarized: Windows SmartScreen and macOS
Gatekeeper may show a warning. On macOS, right-click the app and choose Open
the first time.

## How scheduling works

- **One-time timer:** counts down in the app (closing the window keeps it
  running in the tray), warns 1 minute before shutdown, and starts shutdown
  with a 1-minute grace period you can cancel from the app or tray menu.
  Windows uses `shutdown /s /t 60`; macOS asks for administrator authorization
  with AppleScript.
- **Weekly schedule:** registered with the operating system, so it runs even
  if the app is closed. Windows gets two Task Scheduler tasks
  (`PC Timekeeper Shutdown`, running `shutdown.exe /s /t 60`, and optionally
  `PC Timekeeper Wake`, which wakes the PC from sleep and launches the app).
  macOS uses `pmset repeat wakeorpoweron … shutdown …` (administrator
  authorization is asked when saving). Saving a schedule also enables
  launch-at-login so the app is available in the tray.
- **Removing a schedule:** use the Remove button in the app. It deletes the
  Windows tasks / cancels the macOS `pmset repeat` registration. To remove it
  manually instead: `schtasks /Delete /TN "PC Timekeeper Wake" /F` and
  `schtasks /Delete /TN "PC Timekeeper Shutdown" /F` on Windows, or
  `sudo pmset repeat cancel` on macOS.

## Current scope and limitations

- Waking from full shutdown is not available on every Windows device
  (`WakeToRun` wakes from sleep only). Firmware settings, power state and OS
  permissions can affect both platforms.
- Windows weekly tasks run while the user is logged on. If the PC is asleep
  or off at the shutdown time, that occurrence is skipped rather than running
  late after the next wake.
- macOS has a single `pmset repeat` schedule per machine: saving here
  replaces any repeat wake/shutdown schedule set by another app, and Remove
  cancels it.
- Schedules saved by versions before 0.2.0 were only checked while the app
  was open. Open the app and save the schedule once to register it with the OS.
- This early build has not yet been tested on physical Windows or macOS
  machines. Validate wake and shutdown behavior on non-critical hardware
  before relying on it.

## License

Copyright (c) 2026 bouguerramoutia-dot

PC Timekeeper is released under the [MIT License](LICENSE). In short: you may
use, copy, modify, merge, publish, distribute, sublicense, and sell copies of
this software, as long as the copyright notice and the license text are
included in all copies or substantial portions of it.

The software is provided "as is", without warranty of any kind, and the
authors and copyright holders are not liable for any claim, damages, or other
liability arising from its use. In particular, this app can shut down and wake
your computer: save your work before a scheduled shutdown, and test schedules
on non-critical hardware before relying on them. The MIT License does not
grant any right to use the PC Timekeeper name or logo to endorse or promote
derived products.
