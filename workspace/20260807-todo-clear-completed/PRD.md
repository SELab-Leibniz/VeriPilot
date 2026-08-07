# PRD — 20260807-todo-clear-completed / M1

## §1. 概述

Implementation contract for milestone M1 (Clear Completed with live counters) on target project `/Users/rshu/Documents/GitHub/ToDoListArkTS-Demo`, branch `veripilot-e2e`, entry module, bundle `com.huawei.todolist`. Upstream: confirmed IR (7bbb9178aa230b55), approved PilotPlan (v2 joint binding: plan c71fc4bc7a32652a, sr 12fa49c0a3d61cdd, relations 4b6209502c4a481b), kit-map (arkui only). This PRD inherits SR acceptance text verbatim and adds the executable check plan; it does not change acceptance meaning.

## §2. 功能与 Kit 映射表

| SR | 功能 | Kit(s) | 必须产出的文件（路径相对 ToDoListArkTS-Demo） |
|---|---|---|---|
| SR-1 | Clear Completed action（bulk removal + safe empty state） | arkui | entry/src/main/ets/viewmodel/DataModel.ets （新增 clearCompleted 批量删除与 doneCount/openCount 派生计数）； entry/src/main/ets/pages/ToDoListPage.ets （header 区 Clear Completed 控件，条件渲染 + 点击后重新赋值 @State totalTasks；锚点 SR1_CLEAR_OK、SR1_EMPTY_OK） |
| SR-2 | Open/done 计数器（live counter + toggle refresh） | arkui | entry/src/main/ets/pages/ToDoListPage.ets （header 计数 Text "N open · M done"，同时依赖 @State refreshTick 与 @State totalTasks 重新赋值；Clear Completed 处理器在重新赋值 totalTasks 后同步自增 refreshTick，保证清除后计数必然重渲染；锚点 SR2_COUNTER_OK）； entry/src/main/ets/view/ToDoItem.ets （新增可选 onChanged 回调，在 toggle 后通知页面刷新计数；锚点 SR2_REFRESH_OK） |

## §3. 数据结构与键名

| 关联 SR | 对象 | 字段/键 | 类型 | 生命周期 | 说明 |
|---|---|---|---|---|---|
| SR-1, SR-2 | TaskItem | id / content / done | number / string / boolean | 内存 | 既有结构，不变 |
| SR-1 | DataModel | tasks | Array\<TaskItem\> | 内存 | 既有；clearCompleted 以就地过滤 + 页面重新赋值刷新 |
| SR-2 | DataModel | doneCount / openCount | number | 派生 | 由 tasks 扫描派生，无缓存键 |
| SR-2 | ToDoListPage | refreshTick | number (@State) | 页面 | toggle 回调自增，且 Clear Completed 处理器在重新赋值 totalTasks 后自增，双通道驱动计数 Text 重渲染 |

无持久化键、无网络接口、无新资源键（计数文案用字面拼接，避免新增 string 资源影响范围）。

## §4. 权限矩阵

| 关联 SR | 权限 | 声明 | 运行时 | 说明 |
|---|---|---|---|---|
| SR-1 | 无 | 不新增任何权限 | 不适用 | module.json5 保持零权限；变更禁止触碰权限声明 |
| SR-2 | 无 | 不新增任何权限 | 不适用 | module.json5 保持零权限；变更禁止触碰权限声明 |

本里程碑权限结论：无（none）。

## §5. 允许修改范围

仅允许修改：`entry/src/main/ets/viewmodel/DataModel.ets`、`entry/src/main/ets/pages/ToDoListPage.ets`、`entry/src/main/ets/view/ToDoItem.ets`。禁止修改：`module.json5`、`oh-package.json5`、`build-profile.json5`、资源目录（本里程碑不新增资源键）及其他任何文件。

## §6. 验收清单

以下验收文字逐字继承自 SR.md；级别与锚点一致。

### SR-1（runtime-verified）
- AC-1.1: Given at least one task marked done, the Clear Completed control is visible and enabled; activating it leaves only unfinished tasks in the list, preserving their relative order. // SR1_CLEAR_OK
- AC-1.2: Immediately after a successful clear, zero done tasks remain, so the control hides (or disables) with no further destructive action possible. // SR1_EMPTY_OK
- AC-1.3: Given zero done tasks (including immediately after seed load), the control is hidden or disabled, and interacting with its area changes nothing. // SR1_EMPTY_OK

### SR-2（runtime-verified）
- AC-2.1: Right after seed data loads, the counter equals the seeded open/done totals. // SR2_COUNTER_OK
- AC-2.2: After toggling any task's done state (in either direction), the counter updates immediately to the actual totals. // SR2_REFRESH_OK
- AC-2.3: After Clear Completed, the counter shows the remaining open total and zero done. // SR2_COUNTER_OK（SR-2 设备界面断言: 3 open · 0 done）

## §7. 工程检查方案

1. **可隔离自动测试 — 不适用（记录理由与替代检查）**：目标工程无任何测试脚手架（无 ohosTest/test 目录）；为本小里程碑引入完整测试基建超出批准范围（§5 允许范围不含测试目录与构建配置）。替代检查：§7.3 设备旅程用同一组数据基准逐步断言 clearCompleted 与计数派生的全部可观察行为（AC-1.1..AC-2.3 全覆盖）。批准来源：本次 E2E 目标指令（/goal complete and end to end test VeriPilot new workflow）+ 计划批准 c71fc4bc7a32652a。后续任务应补测试脚手架（评估缺口已记录）。
2. **构建**：capability-runner 执行 `deveco.cli build`（hvigorw 回退路径），要求新 HAP 产物 + 构建日志，绑定当前源码修订。
3. **设备旅程（runtime-verified，模拟器 Pura 90 / 127.0.0.1:5555，zh-CN，竖屏）**：
   - 前置：安装步骤 2 的精确 HAP（`install`，绑定 sha256），`aa-start` 冷启动 EntryAbility 进入任务列表；种子数据 5 条全部未完成（resources/base/element/strarray.json `todo_seed_tasks`，§5 禁改资源，数量以目标工程实际为准）。
   - 实现约定（AC-1.2/AC-1.3 强保证）：Clear Completed 控件采用条件渲染 —— 0 done 时不在组件树中，交互在结构上不可能；dump-layout 断言其文本节点缺失即证明"interacting changes nothing"。
   - J-1（AC-2.1/AC-1.3）：dump-layout 断言计数文本 `5 open · 0 done`；断言 Clear Completed 文本节点在布局树中缺失（条件渲染未挂载）。
   - J-2（AC-2.2 双向）：click-by-layout 点击第 1 条任务行 → dump-layout 断言 `4 open · 1 done`；再次点击同一行（done→open 反向）→ 断言恢复 `5 open · 0 done` 且 Clear Completed 仍缺失；再依次点击第 1、2 条 → 断言 `3 open · 2 done`。
   - J-3（AC-1.1）：断言 Clear Completed 出现在布局树 → 点击 → dump-layout 断言列表仅剩 3 条未完成任务、原顺序保留。
   - J-4（AC-1.2/AC-2.3）：断言计数 `3 open · 0 done` 且 Clear Completed 文本节点再次缺失（清除后即时隐藏）；screenshot 留档。
   - 自动断言文本（VERIPILOT_UI_EXPECT 候选）：`open · ` 计数片段与种子任务文本；选择器仅用于定位，不作为通过断言。
4. **人工视觉复核**：不适用。理由：无新视觉语义风险（复用既有样式常量）。替代检查：遮挡/截断风险由 J-4 screenshot 覆盖，若 QA 判定需要则按 visual 流程补。批准来源：本次 E2E 目标指令 + 计划批准 c71fc4bc7a32652a。
5. **失败返回**：J-* 任一失败 → 返回当前里程碑实现步骤修复后从最早失败步骤重跑；构建失败 → 返回实现；设备不可用 → 记录外部条件并等待。
