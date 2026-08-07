# Kit Map — 20260807-todo-clear-completed

Raw VeriKit recall archived at `artifacts/verikit-recall-sr1-sr2.json` (verikit sibling checkout, 101 skills discovered, top-6 recall for the combined SR-1/SR-2 task description). Selection below is per SR with explicit exclusions.

## SR-1 Clear Completed action

- **Selected**: arkui
- **Confidence**: high — the feature is pure declarative UI + gesture handling on the existing task list page; arkui's matched clauses ("用 ArkUI 声明式方式搭建列表…", "给按钮…添加点击…手势交互", List/ForEach containers) are exactly this work, and the app already uses ArkUI exclusively.
- **References**: artifacts/verikit-recall-sr1-sr2.json (arkui combinedScore 0.4808, positiveHits 8/38); existing usage in entry/src/main/ets/pages/ToDoListPage.ets and view/ToDoItem.ets.
- **Excluded**: form-kit (top-1, 0.5968) — service-widget/desktop-card clauses; no home-screen widget is in scope. preview-kit (0.5691) — file preview; irrelevant. arkweb (0.4610) — no web content. live-view-kit (0.4595) — lock-screen live views; out of scope. scenario-fusion-kit (0.4369) — phone/address form buttons; irrelevant. No new Kit, dependency, or permission is introduced (IR §6, §10.1).

## SR-2 Open/done counter

- **Selected**: arkui
- **Confidence**: high — a header Text bound to view-model derived counts plus an explicit refresh signal; state management (`@State`/`@Observed`/`@ObjectLink`) is ArkUI core, already in use.
- **References**: artifacts/verikit-recall-sr1-sr2.json (same recall run); ArkUI state-management usage in pages/ToDoListPage.ets (@State totalTasks) and view/ToDoItem.ets (@ObjectLink task).
- **Excluded**: same exclusion set as SR-1 (form-kit/preview-kit/arkweb/live-view-kit/scenario-fusion-kit — none matches an in-app list counter); no data or network Kits needed because counts derive from the in-memory collection (IR §5).

## Recall-quality note (evaluation)

The correct kit (arkui) ranked #3 behind form-kit and preview-kit for this task phrasing; both higher hits are domain-irrelevant (widget cards / file preview). Logged as a VeriKit ranking observation for the evaluation phase.
