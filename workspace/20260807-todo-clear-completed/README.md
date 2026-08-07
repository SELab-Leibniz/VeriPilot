# 20260807-todo-clear-completed Workspace

Protocol: veripilot.workspace_readme.v1
Generated At: 2026-08-07T07:29:49.142Z

This file is the first place to look in a VeriPilot request workspace. It is
generated from the current workspace state; edit the source artifacts instead
of editing this file directly.

## Current Status

| Field | Value |
|---|---|
| Request | 20260807-todo-clear-completed |
| Target Project | /Users/rshu/Documents/GitHub/ToDoListArkTS-Demo |
| Phase / Loop | qa_loop / qa_accepted |
| Gate | ready_to_advance |
| Milestone | M1 |
| QA Decision | accepted |
| Blocking Gap | none |
| Next Command | `/veripilot:pilot approve` |

## Start Here

| I want to know... | Open |
|---|---|
| What this request is trying to build | `IR.md` |
| Which functional requirements were derived | `SR.md` |
| Which milestone is current and what it contains | `PilotPlan.md` |
| What implementation contract the builder must follow | `PRD.md` |
| Which acceptance checks passed or are blocked | `prd-status.md` |
| What QA decided for the current milestone | `qa-report.md` |
| Which logs, screenshots, HAPs, and traces exist | `artifacts/` |

## Human-Facing Files

| File | Purpose | Status |
| --- | --- | --- |
| README.md | Navigation entrypoint | generated |
| IR.md | User intent and product/technical readiness | present |
| SR.md | Functional requirement decomposition | present |
| PilotPlan.md | Milestone plan and user-reviewed planning SSOT | present |
| kit-map.md | Kit selection and dispatch notes | present |
| PRD.md | Implementation contract SSOT | present |
| prd-status.md | Per-SR acceptance status | present |
| qa-report.md | Milestone QA decision and evidence summary | present |
| assumptions.md | Assumptions and inference notes | missing |

## Machine State

These files are maintained by VeriPilot scripts. They are useful for debugging,
but users normally do not need to read them first.

| File | Contract | Status |
| --- | --- | --- |
| ir-state.json | IR confirmation, hash, review gate state | present |
| state.json | Legacy pipeline phase/status state | missing |
| pilot-state.json | Pilot loop, milestone, gate, and blocker state | present |
| relations.json | Machine-readable milestone/SR relation graph | present |
| artifacts/granularity-choice.json | Milestone granularity decision record | present |
| artifacts/skill-calls.jsonl | Actual Skill invocation trace | present |
| artifacts/agent-calls.jsonl | Build/QA agent work trace | present |
| artifacts/capability-calls.jsonl | External adapter invocation trace | present |

## Evidence Artifacts

| Evidence Class | Path | Status |
| --- | --- | --- |
| trace_jsonl | artifacts/agent-calls.jsonl | present |
| trace_jsonl | artifacts/capability-calls.jsonl | present |
| review_notes | artifacts/contract-loop-review-notes.md | present |
| trace_jsonl | artifacts/evidence-provenance.jsonl | present |
| human_confirmation_answers | artifacts/gate-ir-human-confirmation.md | present |
| human_confirmation_answers | artifacts/gate-plan-human-confirmation.md | present |
| state_json | artifacts/granularity-choice.json | present |
| review_notes | artifacts/ir-generation-loop-review-notes.md | present |
| app_screenshot | artifacts/m1-app-screenshot-4f76696655c1.jpeg | present |
| app_screenshot | artifacts/m1-app-screenshot-bb0265a9a021.jpeg | present |
| app_screenshot | artifacts/m1-app-screenshot-e36883eb15d9.jpeg | present |
| build_log | artifacts/m1-build-build-6a0728f29717.log | present |
| build_log | artifacts/m1-build-build-a7352bcead3e.log | present |
| build_log | artifacts/m1-build-build-fa8359e9b33d.log | present |
| build_log | artifacts/m1-build-clean-306ddb8c3263.log | present |
| hap_artifact | artifacts/m1-hap-entry-default-unsigned-3a91c1e19225.hap | present |
| hap_artifact | artifacts/m1-hap-entry-default-unsigned-41dfe477528b.hap | present |
| hap_artifact | artifacts/m1-hap-entry-default-unsigned-f44946dc90d5.hap | present |
| stage_task_summary | artifacts/m1-milestone-summary.md | present |
| test_results | artifacts/m1-test-result.log | present |
| verify_output | artifacts/m1-verify-output-aa-start-927f0f57d222.log | present |
| verify_output | artifacts/m1-verify-output-aa-start-b00ab849d646.log | present |
| verify_output | artifacts/m1-verify-output-aa-start-b48953134af9.log | present |
| verify_output | artifacts/m1-verify-output-aa-start-fab06dcf506f.log | present |
| verify_output | artifacts/m1-verify-output-aa-stop-0c45a7e67054.log | present |
| verify_output | artifacts/m1-verify-output-aa-stop-309ddee436e2.log | present |
| verify_output | artifacts/m1-verify-output-aa-stop-81fc06497c95.log | present |
| verify_output | artifacts/m1-verify-output-click-by-layout-0c2634354287.log | present |
| verify_output | artifacts/m1-verify-output-click-by-layout-61a60ac4e52f.log | present |
| verify_output | artifacts/m1-verify-output-click-by-layout-6d828349f7ae.log | present |
| verify_output | artifacts/m1-verify-output-click-by-layout-6e0162ccbfaf.log | present |
| verify_output | artifacts/m1-verify-output-click-by-layout-7b6fead7abe9.log | present |
| verify_output | artifacts/m1-verify-output-click-by-layout-7fc69bc85289.log | present |
| verify_output | artifacts/m1-verify-output-click-by-layout-9109c2f9a7dd.log | present |
| verify_output | artifacts/m1-verify-output-click-by-layout-9b038d5b7b6e.log | present |
| verify_output | artifacts/m1-verify-output-click-by-layout-d1b0f868065b.log | present |
| verify_output | artifacts/m1-verify-output-click-by-layout-e68bbf19692e.log | present |
| verify_output | artifacts/m1-verify-output-click-by-layout-e74d652c37f5.log | present |
| verify_output | artifacts/m1-verify-output-dump-layout-300f7a3f663c.log | present |
| verify_output | artifacts/m1-verify-output-dump-layout-630ef7b6e35d.log | present |
| more | artifacts/ | 30 more item(s) |

## Reading Rule

- Start with this `README.md`.
- Read `IR.md`, `SR.md`, `PilotPlan.md`, and `PRD.md` for intent and contract.
- Read `prd-status.md` and `qa-report.md` for acceptance status.
- Use `artifacts/` for proof: logs, screenshots, HAPs, tests, trace records.
- Treat `*.json` and `*.jsonl` as machine-maintained protocol files.
