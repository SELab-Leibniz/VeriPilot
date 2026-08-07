# VeriPilot Machine Review Role: doc_author

Agent name: veripilot-doc-author
Agent id: veripilot-doc-author:vpr-contract-loop-20260807-063443221Z:i1
Loop: contract_loop
Run: vpr-contract-loop-20260807-063443221Z
Iteration: 1/3
Request dir: workspace/20260807-todo-clear-completed
Can edit current loop artifacts: yes
Must run after roles: none

## Isolation Contract

- Run this role in its own Task/subagent context.
- Do not reuse another review role's agent id.
- Read only repository/workspace context needed for this role.
- If this role cannot honestly approve, record iterate, ask_human, or blocked.
- Any non-approve record is unresolved until a later iteration; critic_verifier cannot override it in the same iteration.
- Deterministic checks still own hard gates; this review adds independent judgement.

## Current Artifacts

- artifact_hash: b1a1d9f6ee95d9c5
- present: SR.md, PilotPlan.md, relations.json, kit-map.md, PRD.md
- missing: none

## Role Focus

- Produce or revise only the current loop document set; if the revision is complete, record approve and summarize what changed. Use iterate only when another machine revision pass is still required.
- Contract focus: PRD four-part contract, machine-readable file mappings, PilotPlan/SR/kit-map/relations consistency.

## Required Record Command

Run exactly one record command for this role after review:

```powershell
node lib/pilot-review.js record workspace/20260807-todo-clear-completed --loop contract_loop --role doc_author --agent "veripilot-doc-author:vpr-contract-loop-20260807-063443221Z:i1" --verdict <approve|iterate|ask_human|blocked> --text "<concise conclusion>" --findings "<specific findings or none>"
```
