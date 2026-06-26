# Workspace Specification

Each request owns one directory:

```text
workspace/<req-id>/
  README.md
  IR.md
  ir-state.json
  SR.md
  PilotPlan.md
  relations.json
  pilot-state.json
  kit-map.md
  PRD.md
  prd-status.md
  qa-report.md
  assumptions.md
    artifacts/
      granularity-choice.json
      skill-calls.jsonl
      agent-calls.jsonl
      capability-calls.jsonl
    runtime-metrics.jsonl
    screenshots/
    external/
```

`workspace/registry.json` indexes known requests.

## Workspace README

`README.md` is the human entrypoint for a request workspace. It is generated
from current state files, QA output, and `artifacts/`:

```powershell
node lib/workspace-readme.js update workspace/<req-id> --milestone M1
```

VeriPilot scripts that write state or evidence should refresh it after the
write. The README is a navigation/index artifact, not an SSOT. Edit `IR.md`,
`SR.md`, `PilotPlan.md`, `PRD.md`, `prd-status.md`, or the relevant state/evidence
source, then regenerate `README.md`.

## Phase Artifacts

| Phase | Required Before Entering |
|---|---|
| `plan` | confirmed or auto-confirmed `IR.md` |
| `selection` | `SR.md` |
| `contract` | `SR.md`, `kit-map.md` |
| `build` | `PilotPlan.md`, `relations.json`, `PRD.md`, `kit-map.md` |
| `qa` | `PRD.md`, `prd-status.md`, optional external evidence |

Use `node lib/pilot-readiness.js <req-dir> --phase <phase>` to check readiness.

## Relations

`relations.json` uses `veripilot.relations.v1`.

| Edge | Meaning | Blocks Entry |
|---|---|---|
| `contains` | milestone owns SR | yes, for scope |
| `requires` | hard dependency | yes |
| `sequenced_after` | preferred order | no |
| `validates_after` | validation order | no |
| `shares_component` | conflict/risk hint | no |
| `related_to` | semantic relation | no |

Validate with:

```powershell
node lib/pilot-relations.js validate workspace/<req-id> --write-state
```

## Contract

`PRD.md` must contain a machine-readable file mapping table. Validate with:

```powershell
node lib/contract-check.js workspace/<req-id>/PRD.md --sr workspace/<req-id>/SR.md
```

## Scope

Before a build-loop agent turn:

```powershell
node lib/pilot-flow.js enter-build workspace/<req-id> --milestone M1 --write
node lib/pilot-scope.js workspace/<req-id> --project <Project> --milestone M1 --write
```

`build_loop` means scoped implementation or implementation planning. Core
VeriPilot does not run a bundled build toolchain.

## Granularity Choice

`Granularity: coarse|normal|fine` means milestone grouping granularity: after
the SR list is known, it controls how all SRs are packed into milestones. It
does not mean "how fine should each SR/task be". Coarser means fewer milestones
with more SRs per milestone; finer means more milestones with fewer SRs per
milestone.

If `SR.md` or `PilotPlan.md` records `Granularity: coarse|normal|fine`, the
workspace must also record how that choice was made:

```powershell
node lib/pilot-evidence.js granularity-choice workspace/<req-id> --mode user --selected normal --recommended normal --reason "user chose normal"
```

Use `--mode auto` only for an explicit auto run that accepted the recommended
granularity. `pilot-readiness.js --phase selection` blocks when this artifact is
missing, malformed, or inconsistent with the recorded milestone granularity
metadata.

## Skill Trace

Actual Skill usage must be recorded:

```powershell
node lib/pilot-evidence.js skill-call workspace/<req-id> --milestone M1 --sr SR-1 --subtask "SR-1 selection" --turn-id "turn-1" --turn-index 1 --agent main --phase selection_loop --skill kit-selection --reason "..." --input "..." --output "arkui"
```

IR generation is a gate, not a plan milestone. Record it as `--milestone GATE-IR`;
only real relationship-graph milestones may use `M1`, `M2`, and so on.

A selected Kit in `kit-map.md` is not automatically a Skill invocation. Do not
write `verikit:arkui` or another Kit Skill call unless that Skill was actually
loaded or invoked.

## Agent Trace

Build-loop implementation turns are recorded separately:

```powershell
node lib/pilot-evidence.js agent-call workspace/<req-id> --milestone M1 --sr SR-1 --subtask "SR-1 build" --turn-id "turn-build-1" --turn-index 1 --agent harmony-app-builder --phase build_loop --reason "implemented scoped SR" --input "PRD rows" --output "files/status"
```

QA requires the current milestone SRs to have build-loop `agent-calls.jsonl`
coverage. This prevents implementation turns from being hidden inside
`skill-calls.jsonl`.

## External Evidence

External adapters can add evidence:

```powershell
node lib/pilot-evidence.js copy workspace/<req-id> --type build_log --source <file> --milestone M1
node lib/pilot-evidence.js copy workspace/<req-id> --type hap_artifact --source <file.hap> --milestone M1
node lib/pilot-evidence.js copy workspace/<req-id> --type verify_output --source <file> --milestone M1
node lib/pilot-evidence.js screenshot workspace/<req-id> --milestone M1 --source <image>
node lib/pilot-evidence.js test-result workspace/<req-id> --milestone M1 --source <log>
node lib/pilot-evidence.js visual-deferral workspace/<req-id> --milestone M1 --mode final --text "<reason>"
```

`capability-runner.js` writes `artifacts/capability-calls.jsonl` for actual
external invocations when `--req-dir` is provided. QA requires a successful
build capability call for build evidence, not just a copied build log.

Before a workspace report claims missing signing, emulator/device, screenshot,
or UI automation capability, it must include a recorded preflight call:

```powershell
node lib/capability-runner.js deveco.cli preflight --project <Project> --req-dir workspace/<req-id> --artifacts workspace/<req-id>/artifacts/external --milestone M1 --archive-evidence --json
```

If no preflight call exists, the status is `not_probed`. If preflight reports
`device_targets.status=no_targets`, no hdc target is currently connected; do not
call that a missing simulator capability. Debug signing is not required for
DevEco CLI debug build/run evidence.

The QA layer must distinguish static evidence, external build/run evidence,
screenshots, tests, and deferred visual validation. Missing external evidence is
a gap, not a reason to fabricate success.

## Trace

Print trace before/after user gates:

```powershell
node lib/pilot-trace.js workspace/<req-id> --milestone M1
```

Trace should expose loop status, milestone status, relation graph, Kit dispatch,
Skill calls, agent calls, capability calls, review status, QA status, and known
blockers.
