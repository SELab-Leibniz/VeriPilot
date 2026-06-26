---
name: dev
skill_trace_rule: "Whenever /dev or delegated harmony-app-builder actually uses a Skill, record node lib/pilot-evidence.js skill-call with --milestone, --sr, --subtask, --turn-id/turn-index, --agent, --phase, --skill, --reason, --input, --output. One record per actual Skill invocation; do not fabricate records for turns without Skills."
description: Agent workflow pipeline: IR/SR decomposition, VeriKit-backed Kit selection, PRD contract synthesis, scoped implementation briefing, static/evidence status. Build/sign/run is external.
---

用户输入: $ARGUMENTS

`/veripilot:dev` 是 VeriPilot 的轻量 agent 工作流入口。它负责把需求整理成可执行的
workspace 协议，不再内置 HarmonyOS 工程初始化、构建、签名或设备运行。

## 参数

- `-Project <路径>`: 目标工程上下文。必须是用户已有工程；空目录初始化交给外部 adapter。
- `-PRD <路径>`: 用户已有需求文档。
- `--granularity coarse|normal|fine`: milestone 打包粒度，决定已拆出的 SR 如何分组成 milestones。
- `--auto`: 可自决 gate 自动采用推荐项，并写入 `assumptions.md`。

When `--granularity` is not provided, non-auto mode must first produce a stable
SR list, then ask the user to choose `coarse`, `normal`, or `fine` milestone
grouping before finalizing `PilotPlan.md`/`relations.json`. The choice controls
how many milestones are used and how many SRs each milestone contains; it must
not change the SR decomposition itself. Record the choice:

```sh
node lib/pilot-evidence.js granularity-choice workspace/<req-id> --mode user --selected normal --recommended normal --reason "<user choice or summary>"
```

In `--auto`, record the recommended choice with `--mode auto`.

## 阶段

1. **IR**: 生成/登记 `workspace/<req-id>/IR.md` 和 `ir-state.json`。
2. **SR**: 调用 `harmony-app-builder` MODE=`sr`，使用 `sr-decomposition` skill 生成 `SR.md`。
3. **Kit 选择**: 调用 MODE=`select`，使用 `kit-selection` skill；每个 SR 必跑：
   ```sh
   node lib/verikit-command.js route --task "<SR>" --top 10 --compose --deep --refs 5
   ```
   输出 `kit-map.md`。
4. **PRD 合约**: 调用 MODE=`prd`，使用 `prd-synthesis` skill 生成 `PRD.md`，并运行：
   ```sh
   node lib/contract-check.js workspace/<req-id>/PRD.md --sr workspace/<req-id>/SR.md
   ```
5. **实现切片**: 调用 MODE=`build` 只处理当前 SR/milestone 的文件映射。可改用户传入的
   `PROJECT_PATH`，但不运行内置构建。
6. **外部能力探测**: 如果需要项目初始化、build/sign/run、截图或设备证据，先探测已安装 adapter：
   ```sh
   node lib/capability-registry.js list --json
   node lib/capability-registry.js doctor <capability-id> --json
   ```
   可用时通过 runner 调用，而不是现场拼本机工具链命令：
   ```sh
   node lib/capability-runner.js deveco.cli preflight --project <PROJECT_PATH> --req-dir workspace/<req-id> --artifacts workspace/<req-id>/artifacts/external --milestone <Mx> --archive-evidence --json
   node lib/capability-runner.js deveco.cli <command> --project <PROJECT_PATH> --req-dir workspace/<req-id> --artifacts workspace/<req-id>/artifacts/external --milestone <Mx> --archive-evidence --json
   ```

实际外部 adapter 调用会自动写入 `artifacts/capability-calls.jsonl`；不要只复制
build log/HAP 而漏掉 capability 调用轨迹。
   Before reporting signing, simulator/device, screenshot, or UI automation
   gaps, record `deveco.cli preflight`. Missing preflight means `not_probed`;
   `device_targets.status=no_targets` means no current hdc target. Debug signing
   is not required for DevEco CLI debug build/run; release signing only matters
   for release/distribution.
   adapter stdout 应优先使用 `veripilot.adapter_doctor.v1` 或 `veripilot.adapter_result.v1`，
   以便记录工具版本、API version、产物路径和证据归档结果。若没有可用 adapter，明确报告缺口。
Build-loop agent execution is not a Skill call by itself. Record it separately:

```sh
node lib/pilot-evidence.js agent-call workspace/<req-id> --milestone <Mx> --sr <SR-x> --subtask "<subtask>" --agent harmony-app-builder --phase build_loop --reason "<scoped implementation summary>" --input "<SR/PRD rows>" --output "<files/status>"
```

Only write `skill-calls.jsonl` for Skills actually loaded or invoked. A selected
Kit such as `arkui` in `kit-map.md` is Kit dispatch evidence, not a
`verikit:arkui` Skill invocation unless the Skill was actually used.
7. **静态/证据状态**: 运行：
   ```sh
   node lib/static-gate.js workspace/<req-id> --project <PROJECT_PATH> --milestone <Mx>
   ```
   外部 build/sign/run adapter 产出的日志、HAP、截图、测试结果可通过
   `pilot-evidence.js` 归档。

## 红线

- 本仓不创建 HarmonyOS 工程，不直接调用 DevEco Studio、SDK 工具、hdc 或签名工具；需要时必须经 `deveco.cli`/capability runner。
- 空目录或缺失工程必须先查找可用 project adapter；找不到时报告需要外部 project adapter。
- 业务代码只落 `PROJECT_PATH`；workspace 只放决策、合约、状态、证据索引。
- S3 必跑 VeriKit 召回；禁止凭记忆选 Kit。
