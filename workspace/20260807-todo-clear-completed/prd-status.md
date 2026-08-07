# PRD Status — 20260807-todo-clear-completed

| SR | build-packaged | install-accepted | runtime-verified | Current Result | Evidence |
|---|---|---|---|---|---|
| SR-1 | PASS | PASS | PASS | PASS | runner build m1-hap-entry-default-unsigned-f44946dc90d5.hap; runner install (AppMod finish, sha256-bound); journeys J-1..J-4: Clear Completed appears only with done tasks, removes exactly the done tasks preserving order, absent at 0 done |
| SR-2 | PASS | PASS | PASS | PASS | same build/install chain; journeys: counter 5·0 after seed, 4·1 after toggle, 5·0 after reverse toggle, 3·2 after two toggles, 3·0 after clear; bound ui_assertion "3 open · 0 done" matched |
