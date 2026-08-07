# System Requirements — 20260807-todo-clear-completed

Derived from IR.md (confirmed hash 7bbb9178aa230b55). Each SR is single-responsibility, observable, and implementable within the existing entry module of ToDoListArkTS-Demo.

## SR-1 Clear Completed action

**Source**: IR §3.1 (Tidy the list). **Priority**: high. **Depends on**: none. **Suggested milestone**: M1.

The task list page offers a "Clear Completed" control that is visible (enabled) only while at least one task is done. Activating it removes every done task from the in-memory collection in one step via a single view-model bulk operation; unfinished tasks and their order are untouched. With zero done tasks the control is hidden or disabled and no destructive action is possible.

**Acceptance criteria (full text)**:
- AC-1.1: Given at least one task marked done, the Clear Completed control is visible and enabled; activating it leaves only unfinished tasks in the list, preserving their relative order.
- AC-1.2: Immediately after a successful clear, zero done tasks remain, so the control hides (or disables) with no further destructive action possible.
- AC-1.3: Given zero done tasks (including immediately after seed load), the control is hidden or disabled, and interacting with its area changes nothing.

**Acceptance level**: runtime-verified (user-visible behavior on device). **Evidence anchors**: PRDCHECK-SR1-CLEAR (control + bulk removal), PRDCHECK-SR1-EMPTY (safe empty state). **External conditions**: device or emulator with the current HAP.

## SR-2 Open/done counter

**Source**: IR §3.2 (Track progress). **Priority**: high. **Depends on**: none. **Suggested milestone**: M1.

The task list page header shows a live counter of open and done totals (format "N open · M done"). The counter equals the actual totals right after seed load and after every toggle or clear action, with no stale values. Counts derive from the same view-model collection that renders the list.

**Acceptance criteria (full text)**:
- AC-2.1: Right after seed data loads, the counter equals the seeded open/done totals.
- AC-2.2: After toggling any task's done state (in either direction), the counter updates immediately to the actual totals.
- AC-2.3: After Clear Completed, the counter shows the remaining open total and zero done.

**Acceptance level**: runtime-verified. **Evidence anchors**: PRDCHECK-SR2-COUNTER (live counter), PRDCHECK-SR2-REFRESH (toggle refresh path). **External conditions**: device or emulator with the current HAP.

## Non-goals

Persistence across restart, undo/confirmation dialogs, add-task UI, and any new permissions or Kits are out of scope for this request (IR §1.1, §3.1, §6).
