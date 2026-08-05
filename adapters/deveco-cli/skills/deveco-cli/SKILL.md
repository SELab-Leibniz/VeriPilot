---
name: deveco-cli
description: Use this external capability adapter when a VeriPilot workflow needs DevEco CLI project creation, build, run, preflight, device/emulator discovery, logs, local docs, or hdc-backed UI evidence. This adapter prefers devecocli and only uses hdc directly for screenshot, dump-layout, click/click-by-layout, swipe, input-text, key-event, unlock, and aa-start evidence commands.
---

# DevEco CLI Adapter

This is the preferred HarmonyOS toolchain capability for VeriPilot. It keeps
VeriPilot core out of the toolchain while routing real DevEco CLI and hdc
results into standard VeriPilot adapter JSON and evidence.

## Always Start With Doctor

```powershell
node lib/capability-registry.js doctor deveco.cli --json
node lib/capability-runner.js deveco.cli doctor --json
node lib/capability-runner.js deveco.cli preflight --project <PROJECT_PATH> --req-dir VeriPilotWorkspace/<req-id> --artifacts VeriPilotWorkspace/<req-id>/artifacts/external --milestone <Mx> --archive-evidence --json
```

`--project` is optional in normal VeriPilot use. If omitted, the capability
runner resolves it with `workspaceConfig.resolveProjectRoot()`, which defaults
to the current Claude project directory. For `create`, pass the resolved
project root itself; do not synthesize a child directory from the req-id, app
name, feature name, or a slug such as `todolist`. Use `VERIPILOT_APP_NAME`,
`VERIPILOT_BUNDLE_NAME`, or other adapter metadata when only the app identity
needs to change.

`create`, `build`, `clean`, and `run` require the request-owned v2 project lock
and its `--lock-token`. For `create`, acquire the lock on the empty target's
parent, create into that untouched target, release the parent lock, then acquire
the newly created project before building. Recheck leases on resume. The
deadline only enables dead-owner recovery; a live recorded owner remains
exclusive after expiry.

Read the `veripilot.adapter_doctor.v1` output before acting. It reports:

- `devecocli` path and version.
- The command surface parsed from `devecocli --help`.
- command-line-tools version and SDK/API level when discoverable.
- `hdc`, Emulator, and hilog paths.
- DevEco MCP `check` availability as inferred from the local CLI surface.

Use `preflight` before reporting signing, emulator/device, screenshot, or UI
automation gaps. If it has not been run, report `not_probed`. Debug signing is
not required for DevEco CLI debug build/run; release signing is separate.

## Version Drift Rule

DevEco CLI may change independently of VeriPilot. Before using a command, trust
doctor output over memory:

- If `cli_commands` is missing an expected command, surface the gap and do not
  invent success.
- If flags changed but the command still exists, prefer the override
  environment variables such as `VERIPILOT_DEVECO_CREATE_ARGS`,
  `VERIPILOT_DEVECO_BUILD_ARGS`, `VERIPILOT_DEVECO_RUN_ARGS`, and
  `VERIPILOT_DEVECO_LOG_ARGS`.
- If a new DevEco CLI version changes output format, keep the raw log as
  `verify_output` or `build_log` and let QA report the exact failure.

## Primary Commands

| Command | Purpose | Notes |
|---|---|---|
| `create` | Initialize a missing or empty HarmonyOS project | Uses `devecocli create --app-name ... --project-path <resolved-project-root>`; override app/bundle/API with `VERIPILOT_APP_NAME`, `VERIPILOT_BUNDLE_NAME`, `VERIPILOT_API_LEVEL`, or the full argv with `VERIPILOT_DEVECO_CREATE_ARGS`. |
| `preflight` | Probe toolchain, hdc targets, emulator list, and debug/release signing state | Does not require a connected device; `no_targets` is a current state, not a capability failure. |
| `build` | Build with DevEco CLI | Uses `devecocli build`; archives `hap_artifact`; override with `VERIPILOT_DEVECO_BUILD_ARGS`. |
| `clean` | Clean build outputs | Uses `devecocli build clean`; override with `VERIPILOT_DEVECO_CLEAN_ARGS`. |
| `run` | Build, install, and launch | Defaults to `devecocli run --uninstall`; set `VERIPILOT_DEVICE` to target a device, `VERIPILOT_RUN_UNINSTALL=0` to skip uninstall, or override with `VERIPILOT_DEVECO_RUN_ARGS`. |
| `device-list` | List connected devices | Uses `devecocli device list`. |
| `hdc-targets` | List hdc targets | Uses `hdc list targets`; empty output is `no_targets`. |
| `emulator-list` | List emulator instances | Uses `devecocli emulator list`. |
| `emulator-start` | Start an emulator instance | Set `VERIPILOT_EMULATOR_NAME` or override `VERIPILOT_DEVECO_EMULATOR_START_ARGS`. |
| `emulator-stop` | Stop an emulator instance | Set `VERIPILOT_EMULATOR_NAME` or override `VERIPILOT_DEVECO_EMULATOR_STOP_ARGS`. |
| `log` | Capture logs | Uses `devecocli log`; override with `VERIPILOT_DEVECO_LOG_ARGS`. |
| `docs-catalog` | List local docs catalogs | Uses `devecocli docs catalog --format json`. |
| `docs-search` | Search local docs | Set `VERIPILOT_DEVECO_DOCS_QUERY`; optional `VERIPILOT_DEVECO_DOCS_CATALOG` and `VERIPILOT_DEVECO_DOCS_LIMIT`. |
| `docs-read` | Read a local docs page | Set `VERIPILOT_DEVECO_DOC_ID`. |

## UI Evidence Commands

These use hdc directly because DevEco CLI does not expose element-level UI
automation as first-class subcommands.

| Command | Purpose | Key environment |
|---|---|---|
| `screenshot` | Capture app screenshot evidence | `VERIPILOT_DEVICE` optional. |
| `dump-layout` | Capture `uitest dumpLayout` JSON and assert expected UI text | `VERIPILOT_UI_EXPECT` must be meaningful and occur literally in current PRD for automated acceptance; `VERIPILOT_DEVICE` optional. |
| `click` | Click absolute coordinates | `VERIPILOT_UI_X`, `VERIPILOT_UI_Y` or `VERIPILOT_UI_CLICK=x,y`. |
| `click-by-layout` | Find text/id in dump-layout output and click the bounds center | `VERIPILOT_UI_TEXT` or `VERIPILOT_UI_ID`. |
| `swipe` | Swipe coordinates | `VERIPILOT_UI_SWIPE` or `VERIPILOT_UI_X1/Y1/X2/Y2`. |
| `input-text` | Enter text | `VERIPILOT_UI_TEXT`, optional `VERIPILOT_UI_X/Y`. |
| `key-event` | Send key event | `VERIPILOT_KEY_EVENT`. |
| `unlock` | Swipe up to unlock | Optional `VERIPILOT_UNLOCK_SWIPE="x1 y1 x2 y2 duration"`. |
| `aa-start` | Start an installed ability | `VERIPILOT_BUNDLE_NAME` required; `VERIPILOT_ABILITY` defaults to `EntryAbility`. |

Prefer `dump-layout` assertions over screenshot guessing for automated UI
verification. If a device command reports no target or a locked screen, surface
that gap instead of fabricating success.

## Runtime Evidence Closure

When `preflight` reports `devecocli`, `hdc`, and a connected device target, run
runtime evidence commands before accepting visual debt. When
`device_targets.status=no_targets` but `emulator_tool` is available and
`emulators.instances` includes a stopped or running emulator, try this sequence:

```powershell
node lib/capability-runner.js deveco.cli build --project <PROJECT_PATH> --req-dir VeriPilotWorkspace/<req-id> --artifacts VeriPilotWorkspace/<req-id>/artifacts/external --milestone <Mx> --archive-evidence --lock-token <owner-token> --json
node lib/capability-runner.js deveco.cli emulator-start --project <PROJECT_PATH> --req-dir VeriPilotWorkspace/<req-id> --artifacts VeriPilotWorkspace/<req-id>/artifacts/external --milestone <Mx> --archive-evidence --json
node lib/capability-runner.js deveco.cli run --project <PROJECT_PATH> --req-dir VeriPilotWorkspace/<req-id> --artifacts VeriPilotWorkspace/<req-id>/artifacts/external --milestone <Mx> --archive-evidence --lock-token <owner-token> --json
$env:VERIPILOT_UI_EXPECT = "<literal UI text present in the current PRD acceptance contract>"
node lib/capability-runner.js deveco.cli dump-layout --project <PROJECT_PATH> --req-dir VeriPilotWorkspace/<req-id> --artifacts VeriPilotWorkspace/<req-id>/artifacts/external --milestone <Mx> --archive-evidence --json
node lib/capability-runner.js deveco.cli screenshot --project <PROJECT_PATH> --req-dir VeriPilotWorkspace/<req-id> --artifacts VeriPilotWorkspace/<req-id>/artifacts/external --milestone <Mx> --archive-evidence --json
```

Set `VERIPILOT_EMULATOR_NAME` when needed. Do not write `visual-deferral` just
because `device_targets.status=no_targets`; first archive a runtime attempt
(`emulator-start`, `run`, `screenshot`, or `dump-layout`) or an explicit human
confirmation that final manual visual QA is being deferred.
Automated runtime acceptance is valid only in current build → successful
install/run smoke test → PRD-linked matched layout assertion → screenshot order.

## Evidence

Run through the capability runner when evidence should be archived:

```powershell
node lib/capability-runner.js deveco.cli build --project <PROJECT_PATH> --req-dir VeriPilotWorkspace/<req-id> --artifacts VeriPilotWorkspace/<req-id>/artifacts/external --milestone <Mx> --archive-evidence --lock-token <owner-token> --json
node lib/capability-runner.js deveco.cli screenshot --req-dir VeriPilotWorkspace/<req-id> --artifacts VeriPilotWorkspace/<req-id>/artifacts/external --milestone <Mx> --archive-evidence --json
```

The runner records `artifacts/capability-calls.jsonl`, which QA uses to
distinguish real external tool execution from copied files.
