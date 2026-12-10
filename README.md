# PC Timekeeper

An early-stage Electron desktop project targeting Windows and macOS.

## Run locally

```sh
npm install
npm start
```

## Build installers

Build on the target OS (macOS signing/notarization is not configured yet):

```sh
npm run dist:win
npm run dist:mac
```

GitHub Actions builds a Windows x64 `.exe` installer and separate Intel/Apple Silicon macOS `.zip` packages (each contains `PC Timekeeper.app`) when a `v*` tag is pushed. The releases are unsigned and not notarized; macOS Gatekeeper may show a warning.

## Current scope and limitations

- One-time shutdown countdown UI and platform-specific shutdown command.
- Windows shutdown invokes `shutdown /s /t`; macOS requests administrator authorization with AppleScript.
- Weekly stop schedules are persisted and checked by the app process; the app must be open at the configured shutdown time.
- Weekly start/wake configuration is registered through Windows Task Scheduler (`WakeToRun`, for sleep only) or macOS `pmset repeat wakeorpoweron` (hardware support varies). The app reports OS permission/configuration errors in the schedule status.
- Waking from full shutdown is not available on every Windows device. Firmware settings, power state and OS permissions can affect both platforms.
- This early build has not yet been tested on physical Windows or macOS machines. Validate wake and shutdown behavior on non-critical hardware before relying on it.
