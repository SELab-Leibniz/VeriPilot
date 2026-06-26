---
name: ir
skill_trace_rule: "Every real ir-generation Skill invocation must be recorded with node lib/pilot-evidence.js skill-call using --phase ir_generation_loop, --milestone GATE-IR, --subtask IR-generation, --skill ir-generation, --reason, --input, --output."
description: 意图需求生成与审阅：把模糊用户输入生成高技术就绪度 IR.md，支持 approve/feedback/auto/status，并在 Confirmed 后交给 /veripilot:pilot plan_loop。
---

用户输入: $ARGUMENTS

这是 `IR_generation_loop` 入口，位于 `/veripilot:pilot plan_loop` 之前。它只生成和维护
`workspace/<req-id>/IR.md`、`ir-state.json`、必要时 `assumptions.md`，不修改目标工程。

## 参数解析

- `status <req-id>` -> 运行 `node lib/ir-lifecycle.js status workspace/<req-id>`，展示 IR 是否可进入 plan_loop。
- `approve|confirm <req-id>` -> 运行 `node lib/ir-lifecycle.js confirm workspace/<req-id>`，成功后提示可进入 `/veripilot:pilot resume <req-id>`。
- `auto <req-id>` -> 运行 `node lib/ir-lifecycle.js confirm workspace/<req-id> --auto`。
- `feedback <req-id> <意见>` -> 记录反馈、局部修改 `IR.md`、重新展示 IR gate。
- `resume <req-id>` -> 读取 `IR.md` 与 `ir-state.json`，若漂移则回到 IR 审阅。
- `-Project <路径>` -> 只用于读工程上下文和目标平台，不获取工程锁，不改代码；工程现状不能缩小产品需求范围。
- `-Reference <路径>` -> 读取目标样本/交付标准，用作章节密度、验收粒度和技术就绪度的质量标尺，不硬抄无关业务。
- `--review-limit <k>` -> IR 机器复审轮数上限；默认 3，可用 `node lib/pilot-review.js config --workspace workspace --machine-review-limit <k>` 设置全局默认。
- `--auto` -> 第一版 IR 生成后自动确认，所有假设写入 `assumptions.md`。
- 其余文本 = 原始模糊需求。

## 新建流程

1. 生成 req-id（YYYYMMDD-slug），创建 `workspace/<req-id>/`。
2. 加载 `ir-generation` skill。若有 `-Project`，只读项目结构、已有页面/模块/权限，作为实现上下文；若有 `-Reference`，读取其结构作为质量标尺。
3. 选择 IR 文档格式 profile：默认 `delivery_prd`；存在同类 `-Reference` 时使用 `reference_parity`，必须保持章节顺序、编号层级、表格列名和验收清单形态。
4. 先识别 App 领域画像（如 commerce、location、account、iot、content、workflow），再按领域基线补齐端到端产品闭环。
5. 写 `IR.md.tmp`，内容使用高就绪度结构：产品概述、角色权限、用户旅程、信息架构、数据接口、权限矩阵、前置依赖、非功能、验收标准、技术实现说明、变更记录。
6. 执行 Format Parity Pass：第三章必须是旅程/子功能结构，不得用单张 `F-xx` 表代替；第四章必须有 `4.1 页面结构` 与 `4.2 页面跳转关系`；第八章优先表格化；第九章必须是按旅程分组的 checkbox 验收清单，不得用单张 `AC-xx` 表代替；第十章必须有 Kit 清单和关键技术点表。
7. 运行 Coverage Checklist：产品概述、隐私权限、旅程功能、页面跳转、数据/接口/降级、声明式/运行时权限、外部配置、性能/安全/无障碍/兼容性、验收标准、Kit 清单都必须可见。常规能力不纳入首版时，标为推荐纳入、功能预留或明确排除。
   对已识别领域可运行本地覆盖度检查，例如：
   ```powershell
   node lib/ir-coverage.js workspace/<req-id> --profile commerce-local
   ```
8. rename 为 `IR.md`，运行：
   ```powershell
   node lib/ir-lifecycle.js init workspace/<req-id> --status draft --source "<原始需求>" --project <Project>
   node lib/ir-lifecycle.js status workspace/<req-id> --write
   ```
9. 运行 build 前文档机器复审子循环，默认 3 轮，可由 `--review-limit` 覆盖：
   ```powershell
   node lib/pilot-review.js start workspace/<req-id> --loop IR_generation_loop --trigger initial --limit <review-limit-or-3>
   node lib/pilot-review.js prompts workspace/<req-id> --loop IR_generation_loop
   # 用 Task/subagent 分别启动 prompt 指定的 veripilot-doc-author、
   # veripilot-domain-reviewer、veripilot-contract-architect、veripilot-critic-verifier；
   # 每个 agent 用 prompt 中的 --agent id 记录自己的 verdict。
   node lib/pilot-review.js check workspace/<req-id> --loop IR_generation_loop
   ```
   若 `critic_verifier` 返回 `iterate`，只局部修订 `IR.md`，运行 `node lib/pilot-review.js next ...` 后继续下一轮；达到上限仍未通过时，展示最佳版本和未解决问题，不得自动进入 plan_loop。
10. 非 `--auto`：展示 IR gate，等待 approve/feedback/直接编辑。
11. `--auto`：把自决项写入 `assumptions.md`，运行：
   ```powershell
   node lib/ir-lifecycle.js confirm workspace/<req-id> --auto
   ```
   然后显示 `Loop: IR_generation_loop -> plan_loop`，下一步可 `/veripilot:pilot resume <req-id>`。

## Feedback 流程

自由文本修改意见一律视为 feedback，不得当成 approve。

1. 运行：
   ```powershell
   node lib/ir-lifecycle.js feedback workspace/<req-id> --text "<用户意见>"
   ```
2. 只修改受影响章节，避免全盘重写。
3. 在 `IR.md` 的“需求变更记录”追加一行。
4. 运行 `node lib/ir-lifecycle.js status workspace/<req-id> --write`。
5. 以 feedback 触发重新运行机器复审：
   ```powershell
   node lib/pilot-review.js start workspace/<req-id> --loop IR_generation_loop --trigger feedback --limit <review-limit-or-3>
   node lib/pilot-review.js prompts workspace/<req-id> --loop IR_generation_loop
   # 用四个独立 reviewer agents 执行，并由各自 prompt 中的 --agent id 记录 verdict
   node lib/pilot-review.js check workspace/<req-id> --loop IR_generation_loop
   ```
6. 重新展示同一个 IR gate。

## Gate 文案

```text
当前阶段:
意图需求审阅（IR_generation_loop）

待审阅:
- workspace/<req-id>/IR.md

当前结论:
- ir-lifecycle: <ready / blocked>
- 关键假设: <最多 3 条>
- 需要确认: <最多 3 个高影响问题；无则写“无”>

Approve 后进入:
plan_loop：生成 SR.md、PilotPlan.md、relations.json

可用操作:
- `/veripilot:ir approve <req-id>`
- `/veripilot:ir feedback <req-id> <修改意见>`
- 直接编辑 IR.md 后再 `/veripilot:ir approve <req-id>`
- `/veripilot:ir auto <req-id>`
```

## 设计边界

- `IR.md` 是用户意图协同 SSOT；`PilotPlan.md` 是计划协同 SSOT；`PRD.md` 是开发执行 SSOT。
- `/veripilot:ir` 不运行 VeriKit 召回，不选最终 Kit，不生成 PRD 文件映射。
- 对敏感权限、账号、定位、支付、蓝牙、通讯录、后台提醒的推断必须显式标注 derived/open。
- AGC Client ID、API Key、签名指纹等配置缺失写入“前置依赖配置”，不应单独把 IR 置为 NeedsClarification。
- `-Project` 是实现上下文，不是 scope limiter；已有工程能力只影响“已存在/待新增/风险”，不能让电商、地图、账号、IoT 等领域常规闭环静默缺失。
- 进入 plan_loop 前必须通过 `node lib/ir-lifecycle.js status <req-dir>`。
