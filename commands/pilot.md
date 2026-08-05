---
name: pilot
skill_trace_rule: "Whenever /veripilot:pilot or delegated agents actually use a Skill, record node lib/pilot-evidence.js skill-call with --milestone GATE-IR or Mx, --sr, --subtask, --turn-id/turn-index, --agent, --phase, --skill, --reason, --input, --output. One record per actual Skill invocation; do not fabricate records for turns without Skills. PLAN/SELECTION/CONTRACT are phase/loop concepts, not milestone labels."
description: Collaborative VeriPilot workflow: IR, PilotPlan, relations.json, machine review, Kit dispatch trace, PRD contract, scoped implementation, QA/evidence status. Build/run is external.
---

用户输入: $ARGUMENTS

`/veripilot:pilot` 是协同工作流入口。它让用户审 `PilotPlan.md`，让机器使用
`relations.json`、`pilot-state.json`、review notes 和 trace 做一致性检查。

## Project 路径

- `-Project <path>` is optional. It is an explicit override for advanced users.
- If `-Project` is omitted, use `workspaceConfig.resolveProjectRoot()`, which
  defaults to the current Claude project directory.
- If the resolved directory is an existing HarmonyOS project, use it as the
  target project.
- If the resolved directory is empty, continue through the external project
  adapter path, such as `deveco.cli create`, instead of asking the user to pass
  `-Project`.
- For project creation, pass the resolved directory itself as `--project`.
  Do not append `<req-id>`, app name, feature name, or a slug such as
  `todolist` to make a child project directory. Use `VERIPILOT_APP_NAME` or
  adapter-specific metadata for the app name.
- If the resolved directory is non-empty but not a HarmonyOS project, ask the
  user to open Claude Code in the correct project directory or configure an
  explicit project root.

## 子命令

- `resume [<req-id>]`: 恢复当前 req；带 `<req-id>` 时恢复指定历史 req。
- `status [<req-id>]`: 展示当前 req 的 loop、milestone、review、trace 和缺口。
- `approve [<req-id>]`: 批准当前 gate；`<req-id>` 仅用于消歧或兼容旧提示。
- `feedback [<req-id>] <文本>`: 对当前 loop 产物给反馈。
- `back [<req-id>] <loop>`: 回到指定 loop。
- `pause [<req-id>]`: 暂停当前 req。

## User-facing command surface

When a gate is reached through `/veripilot:pilot`, show only fully qualified
`/veripilot:pilot ...` commands in the next allowed actions. Do not present
bare `/pilot`, bare `/ir`, or `/veripilot:ir` commands as the user-facing
continuation path.

Default user-facing commands omit `<req-id>` because `/veripilot:pilot` is a
single-current-request workflow. Show:

```text
/veripilot:pilot approve
/veripilot:pilot feedback <修改意见>
/veripilot:pilot status
```

Only show `<req-id>` when the user is explicitly operating on a non-current
history item or the current request cannot be resolved.

## Human gate protocol

In non-auto mode, never infer approval from a repeated base command, a repeated
natural-language request, silence, "continue", or "go on". Only the explicit
subcommand `/veripilot:pilot approve` approves the current user gate.
A legacy approve form with an explicit request id after `approve` remains
accepted only for compatibility or disambiguating non-current history.

For the IR gate, the approve subcommand must call:

```powershell
node lib/ir-lifecycle.js confirm VeriPilotWorkspace/<req-id> --approval-command "/veripilot:pilot approve"
```

If `/veripilot:pilot <original request>` is invoked again while the IR gate is
awaiting the user, redisplay the same IR gate and next allowed actions; do not
run `ir-lifecycle.js confirm` and do not advance `state.js` to `S2`.

When `/veripilot:pilot --auto <request>` is used, initialize IR state with
`--mode auto` before calling `ir-lifecycle.js confirm ... --auto`.

## Loops

1. `IR_generation_loop`: 生成或修订 `IR.md`，通过 `ir-lifecycle.js` 管理确认状态。
2. `plan_loop`: 生成 `SR.md`、`PilotPlan.md` 和 `relations.json`。
3. `selection_loop`: 对每个 SR 运行 VeriKit 召回并生成 `kit-map.md`。
4. `contract_loop`: 生成 `PRD.md`，运行 `contract-check.js` 和 `pilot-check.js`。
5. `build_loop`: 调用 `harmony-app-builder` 执行当前 milestone/SR 的 scoped edits。
6. `qa_loop`: 汇总静态门禁、外部 adapter 证据、测试结果、截图或视觉延期。

Build-loop executor turns must be recorded separately from Skill calls:

```powershell
node lib/pilot-evidence.js agent-call VeriPilotWorkspace/<req-id> --milestone M1 --sr SR-1 --subtask "SR-1 build" --turn-id "<turn>" --turn-index 1 --agent harmony-app-builder --phase build_loop --reason "<scoped implementation summary>" --input "<SR/PRD rows>" --output "<files/status>"
```

## Required Deterministic Checks

Use these scripts instead of ad hoc reasoning:

```powershell
node lib/pilot-review.js start VeriPilotWorkspace/<req-id> --loop <loop> --trigger initial --limit 3
node lib/pilot-review.js check VeriPilotWorkspace/<req-id> --loop <loop>
node lib/pilot-relations.js validate VeriPilotWorkspace/<req-id> --write-state
node lib/lock.js acquire <Project> <req-id> --json
node lib/pilot-readiness.js VeriPilotWorkspace/<req-id> --phase <plan|selection|contract|build|qa> --milestone <Mx> --project <Project>
node lib/pilot-flow.js enter-build VeriPilotWorkspace/<req-id> --milestone <Mx> --write
node lib/pilot-scope.js VeriPilotWorkspace/<req-id> --project <Project> --milestone <Mx> --write
node lib/static-gate.js VeriPilotWorkspace/<req-id> --project <Project> --milestone <Mx>
node lib/pilot-qa.js VeriPilotWorkspace/<req-id> --project <Project> --milestone <Mx> --write
node lib/pilot-trace.js VeriPilotWorkspace/<req-id> --milestone <Mx>
node lib/workspace-readme.js update VeriPilotWorkspace/<req-id> --milestone <Mx>
node lib/lock.js release <Project> <req-id> --token <owner-token>
```

Acquire the project lock immediately before build readiness, not during the
read-only planning phases. Pass its `lock.owner_token` as `--lock-token` to
every `create`, `build`, `clean`, or `run` capability call. Keep the same req-id
lock through scoped project mutation and evidence collection. On resume, use `lock.js check <Project>
--json`; readiness verifies that a held v2 lock belongs to this request.
Capture `lock.owner_token` from the acquire JSON and use it to release after
milestone acceptance, pause, or abort; separate command invocations may not
share an owner process. The bounded lease permits recovery only after its
deadline when the recorded owner process is no longer alive; it never permits
a second mutation to overlap a live owner. Recheck and reacquire before later
build work. An invalid or
wrong-owner lock is blocking; never overwrite or remove `.veripilot.lock`
manually.

For `create`, the target must still be empty: acquire the target's parent
directory, invoke `create --project <empty-target> --lock-token <owner-token>`,
release the parent lock, then acquire a new lock inside the created project for
subsequent build work.

Only `requires` is a hard dependency. `sequenced_after`, `validates_after`,
`shares_component`, and `related_to` are soft planning/risk edges.

## Protocol Vocabulary

- req context: current request by default; `<req-id>` is optional compatibility.
- loop/phase: `IR_generation_loop`, `plan_loop`, `selection_loop`,
  `contract_loop`, `build_loop`, `qa_loop`.
- milestone: `GATE-IR` before real milestones exist, otherwise `M1`, `M2`, ...
- invalid milestone labels: `PLAN`, `SELECTION`, `CONTRACT`, `M0`, or loop
  names. Put loop concepts in `--phase`, never in `--milestone`.
- evidence class: artifact type such as `stage_task_summary`, `app_screenshot`,
  `test_results`, `human_confirmation_answers`, `skill_calls`, `agent_calls`.

## Granularity Gate

In non-auto mode, plan_loop must first derive a stable SR list from the IR using
the rule "one SR = one independently implementable and independently acceptable
functional requirement". After the SR list is known, present `coarse`, `normal`,
and `fine` milestone granularity choices. This choice controls how all SRs are
packed into milestones, not how finely each SR is decomposed:

- `coarse`: fewer milestones; each milestone contains more SRs. Use for tightly
  related, low-risk SRs where combined QA is acceptable.
- `normal`: balanced grouping by dependency, risk, shared components, and review
  cost.
- `fine`: more milestones; each milestone contains fewer SRs. Use for high-risk,
  external, sensitive, or frequently reviewed work.

The user-facing question must name milestone grouping explicitly, for example:

```text
请选择 milestone 粒度（决定已拆出的 SR 如何分组成 milestones，不改变 SR 清单本身）:
1. normal（推荐）: 按依赖/风险适中分组，每个 milestone 包含一组相关 SR
2. coarse: milestone 更少，每个 milestone 包含更多 SR，确认次数更少
3. fine: milestone 更多，每个 milestone 包含更少 SR，便于逐步验收
```

Record the decision:

```powershell
node lib/pilot-evidence.js granularity-choice VeriPilotWorkspace/<req-id> --mode user --selected normal --recommended normal --confirmed-by user --reason "<user choice or summary>"
```

In `--auto`, record the recommended choice with `--mode auto`. Selection
readiness blocks when `SR.md` or `PilotPlan.md` contains a granularity value but
this artifact is missing or mismatched. Do not present options such as "normal =
2 SRs"; that asks for SR task granularity and is the wrong gate.

## External Adapter Boundary

Core VeriPilot does not create projects, build, sign, install, launch apps, or
operate devices. If project/build/run evidence is needed, first discover and
doctor installed adapters:

```powershell
node lib/capability-registry.js list --json
node lib/capability-registry.js doctor <capability-id> --json
```

If a matching adapter is available, run it through the declared manifest command
instead of hand-written toolchain calls:

```powershell
node lib/capability-runner.js deveco.cli preflight --project <Project> --req-dir VeriPilotWorkspace/<req-id> --artifacts VeriPilotWorkspace/<req-id>/artifacts/external --milestone <Mx> --archive-evidence --json
node lib/capability-runner.js <capability-id> <command> --project <Project> --req-dir VeriPilotWorkspace/<req-id> --artifacts VeriPilotWorkspace/<req-id>/artifacts/external --milestone <Mx> --archive-evidence --lock-token <owner-token> --json
```

With `--req-dir`, the runner records `artifacts/capability-calls.jsonl`; QA
accepts an external build trace only when `record_source` is
`capability-runner`, `output_validation.ok` is true, and its milestone,
command, phase, status, and exit code all match the successful build. The
manual `pilot-evidence.js capability-call` command deliberately writes a
non-authoritative record.
Automated runtime acceptance additionally requires the current milestone's
validated runner sequence in append order: `build`, successful `run` (install/
launch smoke test), `dump-layout` with `VERIPILOT_UI_EXPECT` set to meaningful
literal text present in current PRD, then `screenshot`. A stale or unrelated
screenshot cannot satisfy this gate.
Before reporting signing, emulator/device, screenshot, or UI automation gaps,
record `deveco.cli preflight`. Missing preflight means `not_probed`.
`device_targets.status=no_targets` means no current hdc target is connected,
not that the machine lacks emulator capability. Debug signing is not required
for normal DevEco CLI debug build/run; release signing only blocks
release/distribution work.

Do not record `verikit:arkui` or any other Kit as a Skill unless that Skill was
actually loaded or invoked in the turn. A selected Kit in `kit-map.md` is Kit
dispatch evidence, not a Skill invocation by itself.

Adapters should emit `veripilot.adapter_doctor.v1` or
`veripilot.adapter_result.v1` JSON so the trace captures exact tool versions,
API versions, and artifact paths. If no adapter is available, manually archive
externally produced artifacts for diagnostics and review:

```powershell
node lib/pilot-evidence.js copy VeriPilotWorkspace/<req-id> --type build_log --source <build.log> --milestone M1
node lib/pilot-evidence.js copy VeriPilotWorkspace/<req-id> --type hap_artifact --source <entry-default-unsigned.hap> --milestone M1
node lib/pilot-evidence.js copy VeriPilotWorkspace/<req-id> --type verify_output --source <verify.log> --milestone M1
node lib/pilot-evidence.js screenshot VeriPilotWorkspace/<req-id> --milestone M1 --source <screenshot.png>
node lib/pilot-evidence.js test-result VeriPilotWorkspace/<req-id> --milestone M1 --source <test.log>
node lib/pilot-evidence.js visual-deferral VeriPilotWorkspace/<req-id> --milestone M1 --mode final --confirmed-by user --text "<explicit user-approved reason>"
```

Manual copies, screenshots, test results, and capability-call records cannot
satisfy the external-build capability gate by themselves. Keep QA blocked
until a declared adapter succeeds through `capability-runner.js` with validated
output.

`prd-status.md` must retain the canonical per-SR acceptance columns
`build-packaged`, `install-accepted`, `runtime-verified`, current conclusion,
and evidence. Every status tier and the conclusion must pass, and the evidence
cell must identify concrete proof; a generic one-column `build: PASS` row is not
final acceptance.

If a project path is missing, resolve it through `workspaceConfig.resolveProjectRoot()`.
If the resolved directory is empty, look for an installed project adapter such as
`deveco.cli` and use the declared adapter command to create the project. If no
project adapter is available, ask the user to install or provide one. Do not
generate project templates directly in this repo. The adapter `--project`
argument must be the resolved project root itself; never synthesize
`<project-root>/<req-id>`, `<project-root>/<app-name>`, or another child path
unless the user explicitly supplied that full path as `-Project`.

## Gate Output

Every gate should show:

- current loop and milestone
- machine review status
- relation/dependency status
- Kit dispatch summary
- Skill invocation trace status
- implementation agent trace status
- QA/evidence gaps
- next allowed actions
