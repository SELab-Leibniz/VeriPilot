# VeriPilot Machine Review Role: doc_author

Agent name: veripilot-doc-author
Agent id: veripilot-doc-author:vpr-ir-generation-loop-20260807-061036159Z:i1
Loop: IR_generation_loop
Run: vpr-ir-generation-loop-20260807-061036159Z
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

- artifact_hash: 538886abb09a654a
- present: IR.md
- missing: none

## Role Focus

- Produce or revise only the current loop document set; if the revision is complete, record approve and summarize what changed. Use iterate only when another machine revision pass is still required.
- IR focus: product closure, derived/open assumptions, sensitive permissions, Coverage Checklist, and format parity.

## Required Record Command

Run exactly one record command for this role after review:

```powershell
node lib/pilot-review.js record workspace/20260807-todo-clear-completed --loop IR_generation_loop --role doc_author --agent "veripilot-doc-author:vpr-ir-generation-loop-20260807-061036159Z:i1" --verdict <approve|iterate|ask_human|blocked> --text "<concise conclusion>" --findings "<specific findings or none>"
```
