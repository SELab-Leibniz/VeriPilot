# VeriPilot Agent Notes

This repo is now a slim Claude Code agent workflow framework. It does not own
HarmonyOS project creation, build, signing, install, emulator, or DevEco Studio
automation.

## Core Layout

```
.claude-plugin/     plugin metadata
agents/             workflow executor and machine-review roles
commands/           /veripilot:ir /veripilot:select /veripilot:pilot ...
skills/             IR, SR, Kit selection, PRD synthesis
lib/                deterministic state/check/gate/evidence/trace scripts
templates/          request artifact templates
tests/              framework regression suite
hooks/              optional settings fragment
```

Runtime directories such as `.claude/`, `VeriPilotWorkspace/`, `.idea/`, `.venv/`,
`.uv-cache/`, `.hvigor/`, and external `examples/` are not core assets.

## Workflow

- `/veripilot:ir`: low-level IR generation/review component.
- `/veripilot:select`: low-level external VeriKit recall and LLM Kit selection component.
- `/veripilot:veripilot-doctor`: post-install self-check for VeriKit and external adapters.
- `/veripilot:pilot`: orchestrate IR -> SR -> kit-map -> PRD -> scoped implementation, PilotPlan, relations, machine review, QA trace, and evidence gates.
- `/veripilot:veripilot-status`: read the VeriPilotWorkspace registry, preferring
  active `pilot-state.json` state over legacy `state.json` / `ir-state.json`.
- `/veripilot:verikit-route`: debug external VeriKit routing.

For any user-facing gate reached from `/veripilot:pilot`, continue with
`/veripilot:pilot ...` commands such as `/veripilot:pilot approve`.
Do not present `/veripilot:ir ...` or bare `/pilot`/`/ir` commands as the next
allowed action in the collaborative flow. The current request is implicit;
include `<req-id>` only for compatibility or to disambiguate a non-current
history item.
In non-auto mode, never infer approval from a repeated base command, repeated
natural-language request, silence, "continue", or "go on"; only an explicit
`/veripilot:pilot approve` may call `ir-lifecycle.js confirm` with
`--approval-command`.

Trace protocol: `--milestone` is `GATE-IR` for the IR gate or `Mx` for real
milestones. `PLAN`, `SELECTION`, `CONTRACT`, and loop names belong in `--phase`,
not in `--milestone`.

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
  `VERIKIT_CLI`, an enabled Claude Code `verikit` plugin, sibling `../VeriKit`,
  then `verikit` on PATH.
- Build/sign/run is external. If a request needs hvigor/ohpm/hdc/hap-sign-tool,
  report that an external project/build adapter is required.
- External adapters are declared by `veripilot.capability.json`; discover them
  with `capability-registry.js` and run them with `capability-runner.js`.
- Before build readiness or any target-project write, acquire the v2
  `.veripilot.lock` for the current request with `lock.js` and pass its token to
  mutating capability calls. For `create`, lock the empty target's parent,
  create the project, release that lock, then acquire the new project's lock.
  Keep a lock only for its mutation/evidence cycle and release it on acceptance,
  pause, or abort. The lease deadline enables recovery only when the recorded
  owner process is no longer alive; recheck and reacquire on resume.
- QA-authoritative external build traces come only from `capability-runner.js`
  records with successful output validation. Manual `capability-call` records
  and copied artifacts remain useful diagnostics, but do not prove a build.
- Empty HarmonyOS project initialization is external. Do not recreate templates
  inside this repo.
- PRD remains the SSOT for file mappings, permissions, data keys, and acceptance
  text.

## Regression

```sh
npm test
npm run test:full
```

Keep it PASS after changing agents, commands, skills, lib, templates, or tests.
`npm test` always runs the portable JS suites and opportunistically runs
`tests/framework-test.ps1` when `pwsh` or `powershell` is available.
`npm run test:full` requires that PowerShell compatibility suite and fails when
no supported PowerShell executable is installed.
