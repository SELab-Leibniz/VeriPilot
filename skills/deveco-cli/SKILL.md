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
node lib/capability-runner.js deveco.cli <command> --project <PROJECT_PATH> --req-dir VeriPilotWorkspace/<req-id> --artifacts VeriPilotWorkspace/<req-id>/artifacts/external --milestone <Mx> --archive-evidence [--lock-token <owner-token>] --json
```

`--project` is optional for normal `/veripilot:pilot` flows: when omitted, the
runner resolves it through `workspaceConfig.resolveProjectRoot()`, defaulting to
the current Claude project directory. When creating a new project in an empty
Claude directory, use that directory itself as the project root. Do not append
the req-id, app name, feature name, or a slug such as `todolist`; set
`VERIPILOT_APP_NAME` when the DevEco app name needs to differ from the folder
name.

`create`, `build`, `clean`, and `run` are mutations. Acquire the current
request's v2 lock and pass its returned token as `--lock-token`. For `create`,
lock the empty target's parent, create into the untouched target, release the
parent lock, then acquire the created project before build/run. Reacquire after
the bounded dead-owner recovery lease expires. An expired lease remains held
while its recorded owner process is still alive.

## Evidence-First Rule

Before telling the user that signing, emulator/device, screenshot, or UI
automation is unavailable, run:

```powershell
node lib/capability-runner.js deveco.cli preflight --project <PROJECT_PATH> --req-dir VeriPilotWorkspace/<req-id> --artifacts VeriPilotWorkspace/<req-id>/artifacts/external --milestone <Mx> --archive-evidence --json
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

## Runtime Evidence Closure

When `preflight` shows `devecocli`, `hdc`, and a connected device target are
available, attempt runtime evidence before accepting visual debt. When
`device_targets.status=no_targets` but `emulator_tool` is available and the
emulator list contains a stopped or running instance, first try:

```powershell
node lib/capability-runner.js deveco.cli build --project <PROJECT_PATH> --req-dir VeriPilotWorkspace/<req-id> --artifacts VeriPilotWorkspace/<req-id>/artifacts/external --milestone <Mx> --archive-evidence --lock-token <owner-token> --json
node lib/capability-runner.js deveco.cli emulator-start --project <PROJECT_PATH> --req-dir VeriPilotWorkspace/<req-id> --artifacts VeriPilotWorkspace/<req-id>/artifacts/external --milestone <Mx> --archive-evidence --json
node lib/capability-runner.js deveco.cli run --project <PROJECT_PATH> --req-dir VeriPilotWorkspace/<req-id> --artifacts VeriPilotWorkspace/<req-id>/artifacts/external --milestone <Mx> --archive-evidence --lock-token <owner-token> --json
$env:VERIPILOT_UI_EXPECT = "<literal UI text present in the current PRD acceptance contract>"
node lib/capability-runner.js deveco.cli dump-layout --project <PROJECT_PATH> --req-dir VeriPilotWorkspace/<req-id> --artifacts VeriPilotWorkspace/<req-id>/artifacts/external --milestone <Mx> --archive-evidence --json
node lib/capability-runner.js deveco.cli screenshot --project <PROJECT_PATH> --req-dir VeriPilotWorkspace/<req-id> --artifacts VeriPilotWorkspace/<req-id>/artifacts/external --milestone <Mx> --archive-evidence --json
```

Set `VERIPILOT_EMULATOR_NAME` when more than one emulator is available.
Do not write `visual-deferral` just because `device_targets.status=no_targets`; either
record a runtime command attempt (`emulator-start`, `run`, `screenshot`, or
`dump-layout`) or record explicit human confirmation to defer final visual QA.

## UI Evidence Commands

Use these through `capability-runner.js`; they are hdc-backed adapter commands:

| Command | Purpose | Inputs |
|---|---|---|
| `screenshot` | Capture a device/emulator screenshot. | Optional `VERIPILOT_DEVICE`. |
| `dump-layout` | Archive `uitest dumpLayout` JSON and validate the expected UI text. | `VERIPILOT_UI_EXPECT` must be meaningful and appear literally in current PRD for automated acceptance; optional `VERIPILOT_DEVICE`. |
| `click` | Tap coordinates. | `VERIPILOT_UI_X/Y` or `VERIPILOT_UI_CLICK=x,y`. |
| `click-by-layout` | Dump layout, find text/id, tap its bounds center. | `VERIPILOT_UI_TEXT` or `VERIPILOT_UI_ID`. |
| `swipe` | Swipe gesture. | `VERIPILOT_UI_SWIPE` or `VERIPILOT_UI_X1/Y1/X2/Y2`. |
| `input-text` | Type text, optionally at coordinates. | `VERIPILOT_UI_TEXT`, optional `VERIPILOT_UI_X/Y`. |
| `key-event` | Send a key event. | `VERIPILOT_KEY_EVENT`. |
| `unlock` | Swipe up to unlock. | Optional `VERIPILOT_UNLOCK_SWIPE`. |
| `aa-start` | Start an installed ability. | `VERIPILOT_BUNDLE_NAME`, optional `VERIPILOT_ABILITY`. |

For automated acceptance, use the current build → successful `run` → matched
`dump-layout` assertion → `screenshot` order. Prefer `dump-layout` and
`click-by-layout` for deterministic UI checks, then capture `screenshot`.

## Reporting Gaps

Only report a capability gap from observed adapter JSON:

- Tool missing: cite `doctor` or `preflight.toolchain.<tool>.status`.
- No current device/emulator target: cite `preflight.device_targets.status`.
- UI screenshot/click blocked: cite the specific command result and log path.
- Signing: cite `preflight.signing.debug` or `preflight.signing.release`; do
  not treat unsigned debug HAP output as a failure.

Always keep `artifacts/capability-calls.jsonl` and archived evidence as the
source of truth for resumed `/veripilot:pilot` sessions.
