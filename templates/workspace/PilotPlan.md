# Pilot Plan — {{REQ_NAME}}（{{REQ_ID}}）

## 1. 需求理解

{{用 2-5 条概括用户目标、首版闭环、关键假设和不做事项。}}

## 2. 范围

### 2.1 Milestone 粒度

Granularity: {{GRANULARITY}}
Recommended: {{true/false}}
Source: {{GRANULARITY_SOURCE}}
Granularity Reason: {{说明选择 coarse / normal / fine 作为 milestone 打包粒度的理由：coarse=更少 milestone、每个 milestone 包更多 SR；fine=更多 milestone、每个 milestone 包更少 SR。}}

### 2.2 本轮范围

- Included: {{本轮包含的能力。}}
- Excluded: {{本轮明确不做的能力。}}
- External Conditions: {{AGC / 真机 / 模拟器 / 外部服务 / 无。}}

## 3. Milestones

### M1: {{MILESTONE_TITLE}}

目标: {{当前 milestone 可独立交付和验收的目标。}}
优先级: P1
Depends on: none
Sequenced after: none
Validates after: none
Shares component: {{无 / Mx: <共享页面或组件>}}
Related: {{无 / Mx: <业务相关但不约束顺序>}}
Planning reason: {{为什么先做这个 milestone。}}

Contains SR:
- SR-1: {{SR 摘要}}

验收摘要:
- SR-1: {{镜像 SR.md 的可观察验收摘要}}；取证锚点: {{PRDCHECK_MARK}}

需要用户确认:
- {{无 / 需要用户确认的问题。}}

### M2: {{MILESTONE_TITLE}}

目标: {{当前 milestone 可独立交付和验收的目标。}}
优先级: P2
Depends on: {{DEPENDENCY_MILESTONES_OR_NONE}}
Sequenced after: {{SOFT_SEQUENCE_MILESTONES_OR_NONE}}
Validates after: {{VALIDATION_ORDER_MILESTONES_OR_NONE}}
Shares component: {{SHARED_COMPONENT_MILESTONES_OR_NONE}}
Related: {{RELATED_MILESTONES_OR_NONE}}
Planning reason: {{为什么排在当前位置；不要把软顺序写成硬依赖。}}

Contains SR:
- SR-2: {{SR 摘要}}

验收摘要:
- SR-2: {{镜像 SR.md 的可观察验收摘要}}；取证锚点: {{PRDCHECK_MARK}}

需要用户确认:
- {{无 / 需要用户确认的问题。}}

## 3.1 任务关系分析

- 依赖关系: {{仅列真正 requires，例如 M2 depends on M1 because ...；没有则写“无硬依赖”。}}
- 包含关系: {{M1 contains SR-1；M2 contains SR-2。}}
- 软顺序: {{sequenced_after / validates_after 的说明。}}
- 共享组件: {{shares_component 的说明；共享组件不允许跨 milestone 批量实现。}}
- 相关性: {{related_to 的说明。}}
- 优先级: {{P1/P2 排序理由。}}

## 3.2 规划顺序理由

- {{先做离线可验证或基础入口的理由。}}
- {{后置外部依赖、真机能力或高风险能力的理由。}}
- {{每个 milestone 如何独立生成 QA 证据。}}

## 4. 风险和外部条件

| 风险/条件 | 影响 | 处理策略 | 关联 SR/Milestone |
|---|---|---|---|
| {{风险或外部条件}} | {{影响范围}} | {{保守处理、降级、回到 selection_loop 或人工确认}} | {{SR_ID}} / {{MILESTONE_ID}} |

## 4.1 实现阶段 Kit Dispatch 留痕

- 每个 SR build 前必须列出来自 `kit-map.md` 的 Kit、理由、recipe/reference 依据。
- 若实现阶段发现新增能力边界，必须回到 `selection_loop` 重新 VeriKit 召回。

## 5. 确认记录

Status: awaiting
Decision:
Confirmed By:
Confirmed At:
Notes:

## 6. Loop 切换记录

- plan_loop -> selection_loop: 待批准。
