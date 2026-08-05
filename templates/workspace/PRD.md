# PRD — {{REQ_NAME}}（{{REQ_ID}}）

## 1. 概述

- 目标工程: {{PROJECT_PATH}}
- 需求来源: `IR.md`、`SR.md`、`PilotPlan.md`、`kit-map.md`
- 当前 milestone: {{MILESTONE_ID}}
- 范围摘要: {{一段话说明本 PRD 固化的开发执行范围。}}

## 2. 功能与 Kit 映射表

| SR | Milestone | 功能 | Kit(s) | 必须产出的文件 | 实现说明 |
|---|---|---|---|---|---|
| SR-1 | M1 | {{功能名}} | {{KIT_NAME}} | {{TARGET_FILE}} | {{该文件要新增/修改什么；多文件可在同一单元格用 `<br>`、逗号或空格分隔。}} |
| SR-2 | M2 | {{功能名}} | {{KIT_NAME}} | {{TARGET_FILE}} | {{该文件要新增/修改什么。}} |

## 3. 数据结构与键名

### 3.1 本地状态 / 持久化数据

| SR | 数据对象 | 精确键名/字段 | 类型 | 生命周期 | 来源 |
|---|---|---|---|---|---|
| SR-1 | {{对象名 / 无}} | {{key_name / 无}} | {{类型 / 无}} | {{内存 / 本地持久化 / 会话 / 无}} | {{存量代码 / derived / explicit}} |

### 3.2 接口 / Mock / 降级

| SR | 场景 | 数据源 | 成功表现 | 失败或离线降级 |
|---|---|---|---|---|
| SR-1 | {{场景 / 无}} | {{接口、Mock、本地数据或“无”}} | {{成功表现}} | {{降级表现}} |

## 4. 权限矩阵

无

| SR | 权限 ID | 权限类型 | 触发时机 | 用途 | 用户拒绝后的处理 |
|---|---|---|---|---|---|
| SR-1 | 无 | 无新增权限 | 无 | 无 | 无 |

## 5. 页面/路由与模块落点

| SR | 页面/模块 | 入口或路由 | 挂接点 | 备注 |
|---|---|---|---|---|
| SR-1 | {{页面或模块}} | {{入口、路由或“无”}} | {{存量组件/新增组件}} | {{与项目现有风格对齐的写法。}} |

## 6. 验收清单

自动化 UI 断言使用的精确可见文本必须写在当前 milestone / SR 的对应行中；不要使用 `button`、`text`、`page` 等通用词作为断言。

| Milestone | SR | 验收标准（逐字镜像 SR.md） | 验收级别 | 取证方式 |
|---|---|---|---|---|
| M1 | SR-1 | {{验收标准}}；取证锚点: {{PRDCHECK_MARK}} | build-packaged / install-accepted / runtime-verified | static-gate 查找 `{{PRDCHECK_MARK}}`；构建日志；HAP；截图或人工确认 |
| M2 | SR-2 | {{验收标准}}；取证锚点: {{PRDCHECK_MARK}} | build-packaged / install-accepted / runtime-verified | static-gate 查找 `{{PRDCHECK_MARK}}`；构建日志；HAP；截图或人工确认 |

## 7. 写法红线

- 只实现当前 milestone 通过 `relations.json` `contains` 拥有的 SR。
- 不提前写入未来 milestone 的 `*_OK` 取证锚点。
- 对齐目标工程现有 ArkTS/ArkUI 写法；`getContext(this)`、`aboutToAppear`、`$r()` 等约束以项目现状和已批准 PRD 为准。
- 若发现 PRD/kit-map 未覆盖的新能力边界，停止当前 build slice，回到 `selection_loop` 重新召回和更新契约。
- 具体 `*_OK` 取证锚点只写在 §6 对应 SR 行；本节不要列出实际锚点名称，避免 scope gate 或人工复核误判跨 milestone 范围。

## 8. 外部配置占位

| 配置项 | 是否必需 | 缺失时表现 | 兜底策略 | 关联 SR |
|---|---|---|---|---|
| 无 | 否 | 无 | 无 | SR-1 |
