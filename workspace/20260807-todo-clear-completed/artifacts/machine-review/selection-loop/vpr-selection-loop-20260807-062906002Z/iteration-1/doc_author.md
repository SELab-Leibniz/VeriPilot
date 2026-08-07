# VeriPilot Machine Review Role: doc_author

Agent name: veripilot-doc-author
Agent id: veripilot-doc-author:vpr-selection-loop-20260807-062906002Z:i1
Loop: selection_loop
Run: vpr-selection-loop-20260807-062906002Z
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

- artifact_hash: e28a39d0ba631af0
- present: SR.md, PilotPlan.md, relations.json, kit-map.md
- missing: none

## Role Focus

- Produce or revise only the current loop document set; if the revision is complete, record approve and summarize what changed. Use iterate only when another machine revision pass is still required.
- Selection focus: actual VeriKit recall evidence, chosen/rejected Kit reasons, recipe conflicts, sensitive capability handling.

## Required Record Command

Run exactly one record command for this role after review:

```powershell
node lib/pilot-review.js record workspace/20260807-todo-clear-completed --loop selection_loop --role doc_author --agent "veripilot-doc-author:vpr-selection-loop-20260807-062906002Z:i1" --verdict <approve|iterate|ask_human|blocked> --text "<concise conclusion>" --findings "<specific findings or none>"
```
