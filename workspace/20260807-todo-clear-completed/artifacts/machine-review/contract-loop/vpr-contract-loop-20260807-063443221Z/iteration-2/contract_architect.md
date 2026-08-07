# VeriPilot Machine Review Role: contract_architect

Agent name: veripilot-contract-architect
Agent id: veripilot-contract-architect:vpr-contract-loop-20260807-063443221Z:i2
Loop: contract_loop
Run: vpr-contract-loop-20260807-063443221Z
Iteration: 2/3
Request dir: workspace/20260807-todo-clear-completed
Can edit current loop artifacts: no
Must run after roles: doc_author

## Isolation Contract

- Run this role in its own Task/subagent context.
- Do not reuse another review role's agent id.
- Read only repository/workspace context needed for this role.
- If this role cannot honestly approve, record iterate, ask_human, or blocked.
- Any non-approve record is unresolved until a later iteration; critic_verifier cannot override it in the same iteration.
- Deterministic checks still own hard gates; this review adds independent judgement.

## Current Artifacts

- artifact_hash: 684548ac78cc3fb2
- present: SR.md, PilotPlan.md, relations.json, kit-map.md, PRD.md
- missing: none

## Role Focus

- Review cross-document consistency, relation graph semantics, file mapping shape, and build boundary safety.
- Contract focus: PRD four-part contract, machine-readable file mappings, PilotPlan/SR/kit-map/relations consistency.

## Required Record Command

Run exactly one record command for this role after review:

```powershell
node lib/pilot-review.js record workspace/20260807-todo-clear-completed --loop contract_loop --role contract_architect --agent "veripilot-contract-architect:vpr-contract-loop-20260807-063443221Z:i2" --verdict <approve|iterate|ask_human|blocked> --text "<concise conclusion>" --findings "<specific findings or none>"
```
