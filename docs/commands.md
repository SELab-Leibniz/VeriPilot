# Command Reference

These commands are used inside Claude Code after installing the plugin. Claude
Code exposes plugin commands as `/veripilot:<command>`; use that qualified form
to avoid collisions with built-ins or other plugins.

## `/veripilot:ir <需求>`

Generate or revise an intent record under `workspace/<req-id>/IR.md`.

Common forms:

```text
/veripilot:ir 我想做一个同城鲜花店 App，能送货上门，还能在地图上看到分店
/veripilot:ir feedback 20260620-flower-ir 把通知权限去掉
/veripilot:ir approve 20260620-flower-ir
/veripilot:ir status 20260620-flower-ir
```

## `/veripilot:select <需求>`

Run lightweight SR decomposition and VeriKit-backed Kit selection. It writes no
project code.

```text
/veripilot:select 扫描二维码并把结果保存到本地
```

## `/veripilot:veripilot-doctor`

Run post-install self-checks. It verifies external VeriKit, discovers
`deveco.cli`, reports DevEco CLI, HarmonyOS command-line-tools versions and SDK
API version, and checks safe command availability without building an app.

```text
/veripilot:veripilot-doctor
```

## `/veripilot:dev <需求> [-Project <路径>] [-PRD <路径>] [--granularity ...] [--auto]`

Run the workflow pipeline:

```text
IR -> SR -> kit-map -> PRD -> scoped implementation notes -> static/evidence status
```

Build/sign/run is external. If a target project is missing or empty, `/veripilot:dev`
first checks for an installed capability adapter; if none is available it
reports that an external project adapter is required.

`--granularity coarse|normal|fine` controls milestone grouping after SR
decomposition. Coarse uses fewer milestones with more SRs per milestone; fine
uses more milestones with fewer SRs per milestone.

## `/veripilot:pilot <需求>`

Collaborative workflow with:

- `PilotPlan.md`
- `relations.json`
- `pilot-state.json`
- machine review loops
- milestone trace
- QA/evidence status

When `/veripilot:pilot` asks for granularity, it is asking how to group the
already-derived SR list into milestones, not how finely to split SR tasks.

Common forms:

```text
/veripilot:pilot 给商品详情页加收藏夹 -Project path/to/HarmonyProject
/veripilot:pilot resume 20260617-favorites
/veripilot:pilot status 20260617-favorites
/veripilot:pilot approve 20260617-favorites
/veripilot:pilot feedback 20260617-favorites 按钮文案改成“添加 +”
```

## `/veripilot:veripilot-status`

List workspace registry and request states.

## `/veripilot:verikit-route <需求>`

Debug external VeriKit routing:

```text
/veripilot:verikit-route 待办事项重启后保留
```

## Deterministic Helpers

Useful `lib/` helpers:

| Helper | Purpose |
|---|---|
| `node lib/veripilot-doctor.js` | Post-install VeriPilot dependency doctor for VeriKit and DevEco CLI |
| `node lib/verikit-command.js --doctor` | External VeriKit resolver/runner and version doctor |
| `node lib/capability-registry.js` | External adapter discovery, manifest validation, and local doctor checks |
| `node lib/capability-runner.js` | Run declared adapter commands and optionally archive standard evidence |
| `node lib/contract-check.js` | PRD contract validation |
| `node lib/static-gate.js` | Source/evidence static gate |
| `node lib/pilot-readiness.js` | Phase readiness check |
| `node lib/pilot-flow.js` | Milestone dependency gate |
| `node lib/pilot-scope.js` | Milestone scope gate |
| `node lib/pilot-evidence.js` | Evidence and Skill trace archive |
| `node lib/workspace-readme.js` | Generate or refresh the request workspace `README.md` navigation entrypoint |
| `node lib/pilot-auto.js` | Finite auto-run state, loop policy, and QA acceptance attempt budget |
| `node lib/pilot-trace.js` | User-visible execution trace |
| `node lib/pilot-qa.js` | QA/evidence summary |

## External Capability Commands

Current VeriPilot workflows only need a small baseline tool surface from
HarmonyOS tooling:

| Capability command | Why VeriPilot needs it | Typical provider |
|---|---|---|
| `doctor` | Detect installed tool paths, versions, SDK/API version, MCP check availability, and supported commands before any action. | `deveco.cli`, `verikit-command.js --doctor` |
| `preflight` | Probe toolchain, hdc targets, emulator availability, and debug/release signing state before reporting external QA gaps. | `deveco.cli` |
| `create` | Initialize a missing/empty HarmonyOS project when the user chooses an external project adapter path. | DevEco CLI (`devecocli create --app-name ... --project-path ... --bundle-name ... --api-level ...`) |
| `build` | Compile HAP/app artifacts and archive build logs and `hap_artifact` outputs. | `devecocli build` |
| `clean` | Clear project build state when a reproducible rebuild is needed. | `devecocli build clean` |
| `device-list`, `hdc-targets` | Show connected devices/emulators before install/run; empty hdc targets are `no_targets`, not a tool capability failure. | DevEco CLI / hdc via `deveco.cli` |
| `emulator-list`, `emulator-start`, `emulator-stop` | Show or control available emulators before runtime validation. | `devecocli emulator ...` |
| `run` | Build, install, and launch the app. | `devecocli run --uninstall` |
| `log` | Capture runtime logs as QA evidence. | `devecocli log` |
| `docs-catalog`, `docs-search`, `docs-read` | Search/read local HarmonyOS docs. | `devecocli docs ...` |
| `screenshot`, `dump-layout`, `click`, `click-by-layout`, `swipe`, `input-text`, `key-event`, `unlock`, `aa-start` | Capture UI evidence and perform element-level automation primitives. | hdc via `deveco.cli` |

Use `node lib/capability-registry.js list --json` to discover adapters and
`node lib/capability-runner.js deveco.cli <command> ... --json` to run the
declared command. If a command reports `blocked`, surface the missing tool or
version requirement instead of inventing success.

`deveco.cli doctor` also reports the top-level command surface parsed from
`devecocli --help`. Agents should trust that current doctor output over memory:
if a future DevEco CLI changes flags or command names, use the
`VERIPILOT_DEVECO_*_ARGS` overrides or report the exact gap instead of assuming
the old mapping still works.

Before saying "no simulator", "no screenshot", or "missing signing", run and
record `deveco.cli preflight` for the workspace. If it has not been run, show
`not_probed`. Debug signing is not required for DevEco CLI debug build/run;
release signing only blocks release/distribution acceptance.
