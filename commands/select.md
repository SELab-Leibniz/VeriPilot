---
name: select
skill_trace_rule: "If a workspace req-dir exists, record actual kit-selection Skill use with node lib/pilot-evidence.js skill-call including --sr, --subtask, --turn-id/--turn-index, --agent, --phase selection_loop, --skill kit-selection, --reason, --input, --output. For pure R1 no-workspace consultation, state that no workspace skill trace was written."
description: 选型咨询（R1）：对一句话需求做轻量 SR 分解 + 两级 Kit 选型（VeriKit 召回 → LLM 终选），输出选型报告，不写任何代码。
---

用户需求: $ARGUMENTS

这是 R1 选型咨询流程（`docs/workflow-design.md` v3 §2）。**只出报告，不写代码。**

执行步骤:

1. **轻量分解**: 若需求含多个独立功能点，拆成 2-5 条 SR（每条一句话+隐含的
   验收口径）；单一功能即单条 SR。不落盘 workspace（R1 豁免），直接在回复中列出。
2. **逐条 SR 选型**: 加载 `kit-selection` skill，严格按其三步流程执行
   （①必跑 verikit CLI 召回 ②LLM 终选 ③recipe 交叉验证 + 置信度硬规则）。
3. **输出选型报告**，按 SR 分段，每段含: 选定 Kit + 用途一句话、优先阅读的
   references（来自已安装 VeriKit 插件/技能；本地开发可指向 `../VeriKit/skills/<kit>/references/`）、
   弃选理由、recipe 引用、置信度（触发因子或 auto-pass）。
4. 任一 SR 命中置信度硬规则 → 用 AskUserQuestion 问用户三选一（终选推荐 /
   召回或配方方案 / 自定），等待选择后更新报告。
5. 报告结尾注明: 「如需直接开发，用 `/veripilot:dev <同样的需求>`（可加 -Project <路径>）」。
