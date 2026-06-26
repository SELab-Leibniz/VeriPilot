# Architecture

VeriPilot is a Claude Code workflow framework for HarmonyOS/ArkTS development.
It coordinates agents, skills, deterministic checks, and workspace artifacts.

It does not include a build/sign/run toolchain.

## Pipeline

```text
user request
  -> IR_generation_loop
  -> plan_loop / SR decomposition
  -> selection_loop / VeriKit recall + Kit decisions
  -> contract_loop / PRD contract
  -> build_loop / scoped edits or implementation plan
  -> qa_loop / static gates + external evidence summary
```

## Core Artifacts

- `README.md` as the generated human navigation entrypoint for a request
  workspace
- `IR.md`, `ir-state.json`
- `SR.md`
- `PilotPlan.md`, `relations.json`, `pilot-state.json`
- `kit-map.md`
- `PRD.md`, `prd-status.md`
- `qa-report.md`
- `artifacts/*` for Skill traces, external evidence, screenshots, test logs, and metrics

## Two-Level Kit Selection

VeriKit does deterministic recall across HarmonyOS Kits. The agent then makes a
semantic final decision using the SR, project context, and confidence rules.
Low confidence, sensitive capability, missing references, or recipe conflict
must be surfaced instead of guessed.

## PRD Contract

The PRD is the implementation SSOT. It must include machine-readable file
mappings, data keys, permissions, and acceptance criteria. `contract-check.js`
guards that shape before implementation.

## Pilot Relations

`relations.json` is the machine relationship graph:

- `contains`: milestone owns SR
- `requires`: hard dependency
- `sequenced_after`, `validates_after`, `shares_component`, `related_to`: soft relations

Only `requires` blocks build entry.

## External Adapter Boundary

External adapters may create projects, build, sign, install, run, capture
screenshots, or talk to DevEco/SDK tools. Core VeriPilot only records their
outputs through `pilot-evidence.js` and summarizes them through QA/trace.

This boundary keeps the repo portable and prevents OS-specific toolchain logic
from leaking into the agent workflow core.

## Capability Adapter Layer

External tools are attached through capability manifests instead of hard-coded
paths or vendored scripts. A capability package can provide:

- `veripilot.capability.json` for machine discovery and command contracts.
- `skills/<name>/SKILL.md` for agent-readable operating guidance.
- `bin/<adapter>.js` for tool-specific calls such as VeriKit routing,
  `devecocli`, hdc, signing, emulator control, or screenshot capture.

Core helper scripts:

- `node lib/capability-registry.js list|validate|doctor`
- `node lib/capability-runner.js <capability> <command>`

The adapter protocol is documented in `docs/adapter-spec.md`. Adapter outputs
still flow back through `pilot-evidence.js`; `pilot-qa.js` remains the final
evidence gate.
