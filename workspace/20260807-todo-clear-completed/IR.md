# ToDoListArkTS-Demo: Clear Completed Tasks — Intent Requirements (IR)

> Version: v0.2
> Date: 2026-08-07
> Status: Draft
> Request ID: 20260807-todo-clear-completed
> Target project: /Users/rshu/Documents/GitHub/ToDoListArkTS-Demo

## 1. Product Overview

### 1.1 Product Positioning

Extend the existing ToDoListArkTS-Demo HarmonyOS app (bundle `com.huawei.todolist`, single `entry` module) so its user can remove all completed tasks in one action and always see how many tasks are open versus done. The first version stays within the existing in-memory task list; persistence remains out of scope for this request.

### 1.2 Target Users

- Single local device owner managing a personal task list: wants a tidy list without removing items one by one.
- No accounts, no sharing, no multi-user scenarios.

### 1.3 Value Proposition

One tap removes every finished task, and the list always shows live progress.

- Bulk cleanup replaces repetitive per-item removal.
- An always-visible open/done counter gives progress feedback after every action.

## 2. User Roles and Permissions

### 2.1 User Roles

| Role | Description | Allowed Actions |
|---|---|---|
| Local user | The only role; the device owner using the task list page | View tasks, toggle done state, clear all completed tasks, see open/done counts |

### 2.2 Privacy Permission Notes

| Permission | Trigger Scenario | Purpose | If Denied |
|---|---|---|---|
| None | The feature never prompts; no Runtime Permissions and no privacy-sensitive data are involved | — | — |

## 3. User Journeys and Functional Requirements

### 3.1 Journey: Tidy the list (clear completed)

**User Story**: As the local user, I want to remove every completed task in one action so that the list only shows what is left to do.

| Requirement | Description | Acceptance Criteria | Source |
|---|---|---|---|
| Clear Completed control | Visible on the task list page only when at least one task is done | Control appears when a task is marked done and hides (or disables) when none are done | explicit |
| Bulk removal | Activating the control removes every done task from the list in one step | Only unfinished tasks remain after activation | explicit |
| Safe empty behavior | With zero done tasks the control is absent or disabled | Activating the area does nothing destructive | derived |
| Undo / confirm safeguard | Optional confirmation before, or undo after, bulk removal | Not in the first version unless requested at the IR gate | recommended (future) |

### 3.2 Journey: Track progress (open/done counter)

**User Story**: As the local user, I want to see how many tasks are open versus done so that I know my progress at a glance.

| Requirement | Description | Acceptance Criteria | Source |
|---|---|---|---|
| Live counter | The header area shows open and done totals (e.g. "3 open · 2 done") | Counter equals the actual totals at all times | explicit |
| Immediate refresh | Counter updates on toggle, clear, and any list mutation | No stale values after any action | derived |

## 4. Information Architecture

### 4.1 Page Structure

```text
ToDoListArkTS-Demo (entry)
└─ Task list page (existing, only page)
   ├─ Header: title + open/done counter
   ├─ Header-adjacent: Clear Completed control
   └─ Task list: per-item toggle rows (existing)
```

### 4.2 Navigation Flow

```text
Task list page -> Task list page: toggle / clear act in place
(no new pages, no new routes)
```

## 5. Data Structures and Interfaces

### 5.1 Local Data

| Object | Field/Key | Type | Lifecycle | Notes |
|---|---|---|---|---|
| TaskItem | id | number | in-memory | existing |
| TaskItem | content | string | in-memory | existing |
| TaskItem | done | boolean | in-memory | existing |
| Task collection | — | TaskItem[] | in-memory, seeded at page load | New: one bulk mutation removing all done items, plus derived open/done counts. Exact API naming and file contract are deferred to the PRD. |

### 5.2 Network API / Mock / Fallback

None. No network interfaces and no local database; persistence stays out of scope. Seed data continues to come from the existing string-array resource `app.strarray.todo_seed_tasks` (present in base, en_US, and zh_CN resources).

## 6. Permission Matrix

### 6.1 Declarative Permissions

| Permission ID | Purpose | Needed in first version |
|---|---|---|
| None | `module.json5` currently declares zero permissions; this change must not add any | No |

### 6.2 Runtime Permissions

| Permission ID | Request Timing | If Denied |
|---|---|---|
| None | — | — |

## 7. Prerequisites and External Configuration

| Dependency | Required | Source | Behavior if absent |
|---|---|---|---|
| HarmonyOS SDK + hvigor toolchain | Yes (build only) | `build-profile.json5`: compileSdk `6.0.2(22)`, compatibleSdk `5.0.0(12)`, targetSdk `6.0.2(22)` | Build unavailable; document review still possible |
| Seed data resource | Yes | Existing `app.strarray.todo_seed_tasks` | List starts empty; feature still works |
| AGC / API keys / signing values | No | — | Not needed by this feature |

## 8. Non-Functional Requirements

| Type | Requirement | Verification |
|---|---|---|
| Performance | Bulk clear completes synchronously (< 100 ms for up to 200 tasks); the list re-renders without visible flicker | Manual run + code review |
| Accessibility | Clear Completed control and counter expose readable text; a disabled state is visually distinguishable | Screenshot / source check |
| Compatibility | Device types unchanged from `module.json5`; compatible SDK stays `5.0.0(12)` | Build check |
| Security / Privacy | No new permissions; all task data stays on device in memory | Permission matrix + code check |

## 9. Acceptance Criteria

### 9.1 Tidy the list (clear completed)

- [ ] With at least one done task, the Clear Completed control is visible; activating it leaves only unfinished tasks.
- [ ] Immediately after clearing, the control hides (or disables) because no done tasks remain.
- [ ] With zero done tasks the control is absent or disabled, and activating the area does nothing destructive.

### 9.2 Track progress (counter)

- [ ] The counter equals the actual open/done totals after any toggle or clear action.
- [ ] The counter is correct right after seed data loads.

## 10. Technical Implementation Notes

### 10.1 Kit Usage Checklist

| Feature | Kit | Target Module/Page | Notes |
|---|---|---|---|
| Clear control + counter UI | ArkUI (arkui) | entry / task list page | Already in use; no new Kits or dependencies |
| Bulk mutation + derived counts | ArkTS view-model (no Kit) | entry view-model layer | Follows the existing MVVM split |

### 10.2 Key Technical Points

| Problem | Solution | Risk |
|---|---|---|
| Bulk removal must refresh the `ForEach` list | Mutate the observed array in place (splice) or reassign the page `@State` array; keep the id-based key generator | Creating a new array without reassigning `@State` leaves stale rows |
| Counter reactivity on per-item toggle | `done` flips inside `@Observed` TaskItem via `@ObjectLink`, which does not refresh page-level `@State`; the counter needs an explicit refresh signal from toggles (exact approach in PRD) | Counter can go stale if derived only from the array reference |

### 10.3 Current-State Mapping

| Current | Impact | Follow-up |
|---|---|---|
| `viewmodel/DataModel.ets` owns `TaskItem{id, content, done}` with toggle/add/remove; no bulk operation exists | New bulk mutation and derived counts belong in this layer | PRD file contract |
| `pages/ToDoListPage.ets` renders header + `ForEach` list; there is no add-task UI today | Counter and control join the header area; add-task journeys stay future | PRD |
| `view/ToDoItem.ets` toggles `done` via `@ObjectLink` onClick | Toggle must also refresh the page counter | Key technical point above |
| `module.json5` declares zero permissions | Keep it at zero | Static permission check |
| Git: `main` is currently checked out; a local `veripilot-e2e` branch exists | Working branch is confirmed at implementation planning time | PilotPlan |

## 11. Change Log

| Version | Date | Change | Source | Impact |
|---|---|---|---|---|
| v0.1 | 2026-08-07 | Initial draft from the user request "complete and end to end test VeriPilot new workflow" with ToDoListArkTS-Demo as the target app | user request | full |
| v0.2 | 2026-08-07 | doc_author machine-review revision: restructured to the IR template chapters (positioning/users/value, journeys with user stories, privacy notes, declarative/runtime permission split, prerequisites, Kit checklist, current-state mapping); corrected SDK facts to `6.0.2(22)` / compatible `5.0.0(12)` (draft said 6.1.1(24)) and branch note (`main` checked out, `veripilot-e2e` exists locally) | doc_author i1 | format + facts |
