# PilotPlan — 20260807-todo-clear-completed

Target project: /Users/rshu/Documents/GitHub/ToDoListArkTS-Demo (branch veripilot-e2e, entry module, bundle com.huawei.todolist).

Scope: implement SR-1 and SR-2 from the current SR.md in a single milestone; both touch the same page and view model, are low-risk, and are verified together on device. Out of scope: persistence, undo, add-task UI, new permissions or Kits.

Granularity: coarse (one milestone). Both SRs share `viewmodel/DataModel.ets` and `pages/ToDoListPage.ets`; splitting them would create a shared-component conflict with no independent acceptance value.

Risks: ArkUI reactivity — per-item `done` flips inside `@Observed` TaskItem via `@ObjectLink` do not refresh page-level `@State`, so the counter needs an explicit refresh signal (mitigation planned in PRD); bulk removal must re-render the `ForEach` list (mitigation: view-model mutation + `@State` array reassignment).

### M1: Clear Completed with live counters

- 包含 SR: SR-1, SR-2
- 依赖: 无
- 优先级: high
- 验收摘要: On the running app: with done tasks present, Clear Completed removes exactly the done tasks and hides itself; with none, it is hidden/disabled and harmless; the header counter matches actual open/done totals after seed load, every toggle, and clear. Full acceptance text lives in SR.md (AC-1.1..AC-1.3, AC-2.1..AC-2.3), bound to this plan at approval.

## Implementation order

M1 only. Final combined acceptance equals M1 acceptance plus regression of existing toggle behavior.
