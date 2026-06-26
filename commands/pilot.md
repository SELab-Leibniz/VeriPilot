---
name: pilot
skill_trace_rule: "Whenever /pilot or delegated agents actually use a Skill, record node lib/pilot-evidence.js skill-call with --milestone, --sr, --subtask, --turn-id/turn-index, --agent, --phase, --skill, --reason, --input, --output. One record per actual Skill invocation; do not fabricate records for turns without Skills."
description: Collaborative VeriPilot workflow: IR, PilotPlan, relations.json, machine review, Kit dispatch trace, PRD contract, scoped implementation, QA/evidence status. Build/run is external.
---

用户输入: $ARGUMENTS

`/veripilot:pilot` 是协同工作流入口。它让用户审 `PilotPlan.md`，让机器使用
`relations.json`、`pilot-state.json`、review notes 和 trace 做一致性检查。

## 子命令

- `resume <req-id>`: 从 `workspace/<req-id>/pilot-state.json` 恢复。
- `status <req-id>`: 展示 loop、milestone、review、trace 和缺口。
- `approve <req-id>`: 批准当前 gate。
- `feedback <req-id> <文本>`: 对当前 loop 产物给反馈。
- `back <req-id> <loop>`: 回到指定 loop。
- `pause <req-id>`: 暂停。

## Loops

1. `IR_generation_loop`: 生成或修订 `IR.md`，通过 `ir-lifecycle.js` 管理确认状态。
2. `plan_loop`: 生成 `SR.md`、`PilotPlan.md` 和 `relations.json`。
3. `selection_loop`: 对每个 SR 运行 VeriKit 召回并生成 `kit-map.md`。
4. `contract_loop`: 生成 `PRD.md`，运行 `contract-check.js` 和 `pilot-check.js`。
5. `build_loop`: 调用 `harmony-app-builder` 执行当前 milestone/SR 的 scoped edits。
6. `qa_loop`: 汇总静态门禁、外部 adapter 证据、测试结果、截图或视觉延期。

Build-loop executor turns must be recorded separately from Skill calls:

```powershell
node lib/pilot-evidence.js agent-call workspace/<req-id> --milestone M1 --sr SR-1 --subtask "SR-1 build" --turn-id "<turn>" --turn-index 1 --agent harmony-app-builder --phase build_loop --reason "<scoped implementation summary>" --input "<SR/PRD rows>" --output "<files/status>"
```

## Required Deterministic Checks

Use these scripts instead of ad hoc reasoning:

```powershell
node lib/pilot-review.js start workspace/<req-id> --loop <loop> --trigger initial --limit 3
node lib/pilot-review.js check workspace/<req-id> --loop <loop>
node lib/pilot-relations.js validate workspace/<req-id> --write-state
node lib/pilot-readiness.js workspace/<req-id> --phase <plan|selection|contract|build|qa> --milestone <Mx> --project <Project>
node lib/pilot-flow.js enter-build workspace/<req-id> --milestone <Mx> --write
node lib/pilot-scope.js workspace/<req-id> --project <Project> --milestone <Mx> --write
node lib/static-gate.js workspace/<req-id> --project <Project> --milestone <Mx>
node lib/pilot-qa.js workspace/<req-id> --project <Project> --milestone <Mx> --write
node lib/pilot-trace.js workspace/<req-id> --milestone <Mx>
node lib/workspace-readme.js update workspace/<req-id> --milestone <Mx>
```

Only `requires` is a hard dependency. `sequenced_after`, `validates_after`,
`shares_component`, and `related_to` are soft planning/risk edges.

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
node lib/pilot-evidence.js granularity-choice workspace/<req-id> --mode user --selected normal --recommended normal --reason "<user choice or summary>"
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
node lib/capability-runner.js deveco.cli preflight --project <Project> --req-dir workspace/<req-id> --artifacts workspace/<req-id>/artifacts/external --milestone <Mx> --archive-evidence --json
node lib/capability-runner.js <capability-id> <command> --project <Project> --req-dir workspace/<req-id> --artifacts workspace/<req-id>/artifacts/external --milestone <Mx> --archive-evidence --json
```

With `--req-dir`, the runner records `artifacts/capability-calls.jsonl`; QA uses
that trace to distinguish real external build/run attempts from copied files.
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
API versions, and artifact paths. If no adapter is available, require an
external adapter to produce artifacts, then archive them manually:

```powershell
node lib/pilot-evidence.js copy workspace/<req-id> --type build_log --source <build.log> --milestone M1
node lib/pilot-evidence.js copy workspace/<req-id> --type hap_artifact --source <entry-default-unsigned.hap> --milestone M1
node lib/pilot-evidence.js copy workspace/<req-id> --type verify_output --source <verify.log> --milestone M1
node lib/pilot-evidence.js screenshot workspace/<req-id> --milestone M1 --source <screenshot.png>
node lib/pilot-evidence.js test-result workspace/<req-id> --milestone M1 --source <test.log>
node lib/pilot-evidence.js visual-deferral workspace/<req-id> --milestone M1 --mode final --text "<reason>"
```

If a project path is missing or empty, stop and ask for an existing project or
look for an installed project adapter. If none is available, ask the user for an
external project adapter. Do not generate project templates in this repo.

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
