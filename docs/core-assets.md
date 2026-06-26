# VeriPilot Core Assets

This document defines the slim repository boundary.

## Keep In VeriPilot Core

| Area | Paths | Why |
|---|---|---|
| Plugin metadata | `.claude-plugin/` | Claude Code plugin entrypoint. |
| Optional adapters | `adapters/` | Capability manifests/wrappers that call user-installed tools without vendoring them. |
| Agents | `agents/` | VeriPilot execution and machine-review roles. |
| Commands | `commands/` | User-facing workflow entrypoints. |
| Skills | `skills/ir-generation/`, `skills/sr-decomposition/`, `skills/kit-selection/`, `skills/prd-synthesis/` | VeriPilot methodology and orchestration skills. `kit-selection` is a thin consumer of external VeriKit. |
| Deterministic runtime | `lib/` | State, contracts, readiness, QA, evidence, trace, locking, external VeriKit resolver, and capability adapter registry/runner. |
| Schemas | `schemas/` | Machine-readable protocol schemas such as `veripilot.capability.v1`, `veripilot.adapter_doctor.v1`, and `veripilot.adapter_result.v1`. |
| Workspace templates | `templates/` | IR/SR/PRD/PilotPlan/artifact templates. |
| Docs and tests | `docs/`, `tests/` | Core usage, contracts, and regression tests. |

## User-Managed External Prerequisites

| Dependency | Ownership | VeriPilot Behavior |
|---|---|---|
| VeriKit | User installs independently | Called through `node lib/verikit-command.js ...`; not installed or patched by VeriPilot. |
| DevEco Studio + HarmonyOS SDK/API | User installs independently | Discovered by the built-in `deveco.cli` adapter; not vendored or patched by VeriPilot. |
| DevEco CLI (`devecocli`) | User installs independently | Called through `deveco.cli` for create/build/run/device/emulator/log/docs. |
| hdc | User installs with SDK | Used by `deveco.cli` only for UI evidence primitives such as screenshot, dump-layout, click, unlock, and aa-start. |
| Claude Code | User installs independently | Plugin or local registration uses existing Claude Code. |
| Git and Node >= 20 | User installs independently | Required by `lib/` and tests. |

## Runtime Or Optional

| Path | Status |
|---|---|
| `.claude/` | Generated local registration state. Do not commit. |
| `workspace/` | User request artifacts. Do not commit. |
| `examples/` | External demo material; not stored in this repo. |
| `.idea/`, `.venv/`, `.uv-cache/`, `.hvigor/` | Local IDE/tool caches. Do not commit. |

## Removed From Core

| Former Path | Replacement |
|---|---|
| `.gitmodules`, `vendor/` | Install VeriKit independently or keep a sibling `../VeriKit` checkout. |
| `deps/lock.json`, `deps/patches/`, `deps/recipes-overlay.json` | Upstream changes and recipes belong in VeriKit or the external example project. |
| `docs/example-favorites.md` | Historical demo notes stay outside the slim core repo. |
| `setup.ps1`, `setup.sh` | Plugin installation or a future cross-platform installer can provide registration. |
| `toolchain/` | Move build/sign/run into an optional external adapter package. |
| `skills/harmony-project-init/` | Project creation belongs to an external project adapter. |

## Optional External Adapter Shape

External adapters are separate packages with a `veripilot.capability.json`
manifest, optional `skills/` instructions, and executable wrappers. The core
registry can discover and run them, but the adapter owns tool-specific versions
and side effects. See `docs/adapter-spec.md`.

The repository ships a single built-in `adapters/deveco-cli/` adapter so a
fresh install can discover local DevEco CLI, route project/build/run/device/log
and docs actions through `devecocli`, and capture UI evidence with hdc through
the same capability protocol. It still depends on user-installed local tools.

## Refactor Rule

When adding a file, ask whether it is:

1. A VeriPilot core asset.
2. A deterministic framework helper.
3. Runtime state.
4. Example/demo material.
5. Third-party content.

Only 1 and 2 belong in the core publish surface. Build adapters, generated
state, demo projects, and third-party content stay external.
