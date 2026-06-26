# {{REQ_ID}} Workspace

Protocol: veripilot.workspace_readme.v1
Generated At: {{GENERATED_AT}}

This file is the first place to look in a VeriPilot request workspace. It is
generated from the current workspace state; edit the source artifacts instead
of editing this file directly.

## Current Status

| Field | Value |
|---|---|
| Request | {{REQ_ID}} |
| Target Project | {{TARGET_PROJECT}} |
| Phase / Loop | {{CURRENT_PHASE}} |
| Gate | {{CURRENT_GATE}} |
| Milestone | {{CURRENT_MILESTONE}} |
| QA Decision | {{QA_DECISION}} |
| Blocking Gap | {{BLOCKING_GAP}} |
| Next Command | `{{NEXT_COMMAND}}` |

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

{{HUMAN_FILES_TABLE}}

## Machine State

These files are maintained by VeriPilot scripts. They are useful for debugging,
but users normally do not need to read them first.

{{MACHINE_FILES_TABLE}}

## Evidence Artifacts

{{EVIDENCE_TABLE}}

## Reading Rule

- Start with this `README.md`.
- Read `IR.md`, `SR.md`, `PilotPlan.md`, and `PRD.md` for intent and contract.
- Read `prd-status.md` and `qa-report.md` for acceptance status.
- Use `artifacts/` for proof: logs, screenshots, HAPs, tests, trace records.
- Treat `*.json` and `*.jsonl` as machine-maintained protocol files.
