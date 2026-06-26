# VeriPilot Agent Notes

This repo is now a slim Claude Code agent workflow framework. It does not own
HarmonyOS project creation, build, signing, install, emulator, or DevEco Studio
automation.

## Core Layout

```
.claude-plugin/     plugin metadata
agents/             workflow executor and machine-review roles
commands/           /veripilot:ir /veripilot:select /veripilot:dev /veripilot:pilot ...
skills/             IR, SR, Kit selection, PRD synthesis
lib/                deterministic state/check/gate/evidence/trace scripts
templates/          workspace artifact templates
docs/               user and protocol docs
tests/              framework regression suite
hooks/              optional settings fragment
```

Runtime directories such as `.claude/`, `workspace/`, `.idea/`, `.venv/`,
`.uv-cache/`, `.hvigor/`, and external `examples/` are not core assets.

## Workflow

- `/veripilot:ir`: generate and review IR.
- `/veripilot:select`: run external VeriKit recall and LLM Kit selection.
- `/veripilot:veripilot-doctor`: post-install self-check for VeriKit and external adapters.
- `/veripilot:dev`: orchestrate IR -> SR -> kit-map -> PRD -> scoped implementation notes.
- `/veripilot:pilot`: add PilotPlan, relations, machine review, QA trace, and evidence gates.
- `/veripilot:veripilot-status`: read workspace registry/state.
- `/veripilot:verikit-route`: debug external VeriKit routing.

## Deterministic Scripts

Use `lib/*.js` for framework state and checks. Important helpers include:

- `state.js`, `registry.js`, `lock.js`
- `contract-check.js`, `static-gate.js`
- `pilot-check.js`, `pilot-flow.js`, `pilot-scope.js`, `pilot-readiness.js`
- `pilot-evidence.js`, `pilot-trace.js`, `pilot-metrics.js`, `pilot-qa.js`
- `pilot-review.js`, `pilot-relations.js`
- `ir-lifecycle.js`, `ir-coverage.js`
- `workspace-readme.js`
- `capability-registry.js`, `capability-runner.js`
- `verikit-command.js`, `golden-eval.js`

All support `--help`.

## Boundaries

- VeriKit is external. Use `node lib/verikit-command.js ...`; resolver checks
  `VERIKIT_CLI`, sibling `../VeriKit`, then `verikit` on PATH.
- Build/sign/run is external. If a request needs hvigor/ohpm/hdc/hap-sign-tool,
  report that an external project/build adapter is required.
- External adapters are declared by `veripilot.capability.json`; discover them
  with `capability-registry.js` and run them with `capability-runner.js`.
- Empty HarmonyOS project initialization is external. Do not recreate templates
  inside this repo.
- PRD remains the SSOT for file mappings, permissions, data keys, and acceptance
  text.

## Regression

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File tests\framework-test.ps1
```

Keep it ALL PASS after changing agents, commands, skills, lib, docs, or tests.
