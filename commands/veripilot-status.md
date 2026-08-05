---
description: 列出 VeriPilotWorkspace 全部需求及其状态（注册表 + pilot-state.json，legacy state.json fallback + 三级验收摘要）。框架产品化 SR-1 的查询入口。
---

<!--
NAMING DECISION:

Command name: /veripilot:veripilot-status

Reasoning:
- /status is a common built-in or plugin command name.
- The VeriPilot prefix avoids collisions while keeping the action obvious.
-->

列出本仓库所有需求的当前状态。

全新安装时 `VeriPilotWorkspace/` 可以不存在；这应被视为 0 个需求，而不是故障。

执行步骤:

1. 刷新并读取注册表:
   ```
   node lib/registry.js init
   node lib/registry.js list
   ```
2. 对每个非 ephemeral 需求，补充细节（按需 Read，不要全量灌上下文）:
   - `VeriPilotWorkspace/<req-id>/README.md` → 首选入口：当前阶段、当前 milestone、下一步、关键文件导航
   - `VeriPilotWorkspace/<req-id>/pilot-state.json` → 首选活动状态：current_loop/stage/gate/current milestone/blocker
   - `VeriPilotWorkspace/<req-id>/state.json` → 仅作 legacy/pipeline fallback：phase/status/last_error/attempt
   - `VeriPilotWorkspace/<req-id>/prd-status.md`（存在时）→ 各 SR 三级验收摘要（✅/🟢/⏸️/❌ 计数）
   - `VeriPilotWorkspace/<req-id>/artifacts/` → 留档产物清单（hap 大小/日志）
   - 未完成的需求跑 `node lib/state.js resume VeriPilotWorkspace/<req-id>` 给出续跑定位
   - 尊重 registry 的 `state_source`；不得用陈旧 legacy state 覆盖活动 pilot 状态
3. 输出一张总表（req-id / 类型 / 标题 / 阶段状态 / 验收摘要 / 续跑提示），
   ephemeral 条目折叠成一行计数即可。
4. 若用户带了参数（$ARGUMENTS 非空），视为 req-id 或其子串，只展示匹配需求的
   完整详情（产物链清单 + assumptions 摘要 + prd-status 全文要点）。
