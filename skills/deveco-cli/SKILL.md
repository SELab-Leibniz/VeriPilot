---
name: deveco-cli
description: Use the deveco.cli external capability when a VeriPilot workflow needs DevEco CLI build/run/docs, emulator/device checks, screenshots, layout dumps, simulated clicks/input, logs, or HAP evidence.
---

# DevEco CLI Capability

Use this Skill whenever a VeriPilot request needs HarmonyOS toolchain evidence.
The core repo must not call DevEco Studio, SDK tools, hdc, signing tools, or
emulators directly. Route those actions through:

```powershell
node lib/capability-registry.js list --json
node lib/capability-registry.js doctor deveco.cli --json
node lib/capability-runner.js deveco.cli <command> --project <PROJECT_PATH> --req-dir workspace/<req-id> --artifacts workspace/<req-id>/artifacts/external --milestone <Mx> --archive-evidence --json
```

## Evidence-First Rule

Before telling the user that signing, emulator/device, screenshot, or UI
automation is unavailable, run:

```powershell
node lib/capability-runner.js deveco.cli preflight --project <PROJECT_PATH> --req-dir workspace/<req-id> --artifacts workspace/<req-id>/artifacts/external --milestone <Mx> --archive-evidence --json
```

Interpret `preflight` as a probe, not a pass/fail build result:

- `device_targets.status=no_targets` means no current hdc target is connected;
  it does not mean the machine lacks emulator capability.
- `debug signing` is not required for normal DevEco CLI debug build/run
  evidence. Release signing is separate and only blocks release/distribution.
- If preflight has not been run, report `not_probed` instead of claiming
  "no simulator", "no screenshot ability", or "missing signing material".

## Build And Runtime Commands

| Command | Purpose |
|---|---|
| `doctor` | Detect adapter, tool paths, versions, SDK/API, hdc, Emulator, and command surface. |
| `preflight` | Probe toolchain, hdc targets, emulator list, and debug/release signing state. |
| `create` | Create a HarmonyOS project through DevEco CLI when project creation is explicitly in scope. |
| `build` | Run `devecocli build` and archive `build_log` plus `hap_artifact`. |
| `clean` | Run `devecocli build clean`. |
| `run` | Build/install/launch via DevEco CLI and archive run evidence. |
| `device-list` / `hdc-targets` | Check DevEco and hdc device visibility. |
| `emulator-list` / `emulator-start` / `emulator-stop` | Inspect or control local emulator instances. |
| `log` | Capture runtime logs as `verify_output`. |
| `docs-catalog` / `docs-search` / `docs-read` | Query local DevEco CLI docs. |

## UI Evidence Commands

Use these through `capability-runner.js`; they are hdc-backed adapter commands:

| Command | Purpose | Inputs |
|---|---|---|
| `screenshot` | Capture a device/emulator screenshot. | Optional `VERIPILOT_DEVICE`. |
| `dump-layout` | Archive `uitest dumpLayout` JSON. | Optional `VERIPILOT_DEVICE`. |
| `click` | Tap coordinates. | `VERIPILOT_UI_X/Y` or `VERIPILOT_UI_CLICK=x,y`. |
| `click-by-layout` | Dump layout, find text/id, tap its bounds center. | `VERIPILOT_UI_TEXT` or `VERIPILOT_UI_ID`. |
| `swipe` | Swipe gesture. | `VERIPILOT_UI_SWIPE` or `VERIPILOT_UI_X1/Y1/X2/Y2`. |
| `input-text` | Type text, optionally at coordinates. | `VERIPILOT_UI_TEXT`, optional `VERIPILOT_UI_X/Y`. |
| `key-event` | Send a key event. | `VERIPILOT_KEY_EVENT`. |
| `unlock` | Swipe up to unlock. | Optional `VERIPILOT_UNLOCK_SWIPE`. |
| `aa-start` | Start an installed ability. | `VERIPILOT_BUNDLE_NAME`, optional `VERIPILOT_ABILITY`. |

Prefer `dump-layout` and `click-by-layout` for deterministic UI checks, then
capture `screenshot` for visual QA evidence.

## Reporting Gaps

Only report a capability gap from observed adapter JSON:

- Tool missing: cite `doctor` or `preflight.toolchain.<tool>.status`.
- No current device/emulator target: cite `preflight.device_targets.status`.
- UI screenshot/click blocked: cite the specific command result and log path.
- Signing: cite `preflight.signing.debug` or `preflight.signing.release`; do
  not treat unsigned debug HAP output as a failure.

Always keep `artifacts/capability-calls.jsonl` and archived evidence as the
source of truth for resumed `/veripilot:pilot` sessions.
