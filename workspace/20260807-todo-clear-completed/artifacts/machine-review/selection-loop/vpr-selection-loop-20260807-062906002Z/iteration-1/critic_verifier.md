# VeriPilot Machine Review Role: critic_verifier

Agent name: veripilot-critic-verifier
Agent id: veripilot-critic-verifier:vpr-selection-loop-20260807-062906002Z:i1
Loop: selection_loop
Run: vpr-selection-loop-20260807-062906002Z
Iteration: 1/3
Request dir: workspace/20260807-todo-clear-completed
Can edit current loop artifacts: no
Must run after roles: doc_author, domain_reviewer, contract_architect

## Isolation Contract

- Run this role in its own Task/subagent context.
- Do not reuse another review role's agent id.
- Read only repository/workspace context needed for this role.
- If this role cannot honestly approve, record iterate, ask_human, or blocked.
- Any non-approve record is unresolved until a later iteration; critic_verifier cannot override it in the same iteration.
- Deterministic checks still own hard gates; this review adds independent judgement.

## Current Artifacts

- artifact_hash: e28a39d0ba631af0
- present: SR.md, PilotPlan.md, relations.json, kit-map.md
- missing: none

## Role Focus

- Read the role records and artifacts, then verify the final rollup for this iteration. Do not approve over any unresolved non-approve role record.
- Selection focus: actual VeriKit recall evidence, chosen/rejected Kit reasons, recipe conflicts, sensitive capability handling.

## Required Record Command

Run exactly one record command for this role after review:

```powershell
node lib/pilot-review.js record workspace/20260807-todo-clear-completed --loop selection_loop --role critic_verifier --agent "veripilot-critic-verifier:vpr-selection-loop-20260807-062906002Z:i1" --verdict <approve|iterate|ask_human|blocked> --text "<concise conclusion>" --findings "<specific findings or none>"
```
