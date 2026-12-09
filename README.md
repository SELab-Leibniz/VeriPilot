# VeriPilot

VeriPilot is a Claude Code plugin for turning a HarmonyOS or ArkTS app request into a reviewable, milestone-based, evidence-backed delivery workflow.

It coordinates requirement refinement, SR decomposition, Kit selection, implementation contracts, scoped code changes, machine review, build evidence, and milestone acceptance. It deliberately keeps project creation, compilation, installation, device control, and signing behind declared external adapters.

## What VeriPilot provides

- A collaborative workflow from a short request to `IR.md`, `SR.md`, `PilotPlan.md`, `kit-map.md`, and `PRD.md`.
- Explicit human approval gates for requirement and plan revisions.
- Four-role machine review before implementation.
- A normalized milestone/SR relationship graph with hard and soft dependency semantics.
- Per-milestone scope checks that prevent future work from leaking into the current slice.
- Build, install, runtime, screenshot, and test evidence tied to the current plan, PRD, project, and source revision.
- Append-only Skill, agent, capability, evidence, and runtime traces.
- Safe project locking for mutating adapter calls.
- Portable Node.js regression tests plus an optional PowerShell compatibility suite.

VeriPilot does not install DevEco Studio, DevEco CLI, or VeriKit. It also does not treat a copied artifact, a debug package, or a handwritten log as proof that a validated build or runtime check occurred.

## Delivery model

The workflow uses three human-facing sources of truth:

| File | Purpose |
| --- | --- |
| `IR.md` | Product intent, constraints, assumptions, and acceptance boundaries |
| `PilotPlan.md` | Milestone grouping and the user-reviewed delivery plan |
| `PRD.md` | Exact implementation contract, file mapping, permissions, data keys, and acceptance text |

Machine-readable state, relationship data, proofs, and evidence live beside those documents. Approvals are bound to exact artifact revisions. If an approved document or the project source changes, dependent evidence becomes stale and the corresponding gate must be run again.

The main workflow is:

1. `IR_generation_loop` — create, review, and explicitly confirm the intent requirement.
2. `plan_loop` — derive SRs, choose milestone granularity, create the plan, and validate relationships.
3. `selection_loop` — use VeriKit to recall and select the appropriate HarmonyOS Kits for each SR.
4. `contract_loop` — create and validate the implementation-ready PRD.
5. `build_loop` — implement only the SRs owned by the current milestone.
6. `qa_loop` — validate scope, static gates, build lineage, tests, runtime evidence, and visual acceptance.

Only `requires` is a hard dependency. `sequenced_after`, `validates_after`, `shares_component`, and `related_to` describe ordering or risk without blocking an independently implementable milestone.

## Requirements

- Claude Code with plugin support
- Node.js 20 or newer
- DevEco Studio 6.1 or newer
- DevEco CLI with the `create`, `build`, and `run` commands
- VeriKit
- An existing HarmonyOS project, or a separate empty target directory for adapter-driven project creation

A connected device or emulator is needed only when the workflow must collect installation, runtime, layout, or screenshot evidence.

## Install the prerequisites

### DevEco Studio

Install DevEco Studio from Huawei Developer, configure the HarmonyOS SDK, and create an emulator or connect a device when runtime verification is required. VeriPilot's doctor command attempts to discover the normal installation locations; alternatively, set `DEVECO_STUDIO_HOME`.

### DevEco CLI

Run the following in a system terminal:

```sh
# Save the current registry value if you may want to restore it later.
npm config get registry
npm config set registry https://registry.npmjs.org/
npm install -g @deveco/deveco-cli@latest
devecocli --version
```

If Windows PowerShell resolves a broken `npm.ps1`, use the command shim instead:

```powershell
npm.cmd config get registry
npm.cmd config set registry https://registry.npmjs.org/
npm.cmd install -g @deveco/deveco-cli@latest
devecocli --version
```

If `devecocli --version` does not print a version, repair the installation or `PATH` before continuing. You can also set `DEVECOCLI` to the executable path.

### VeriKit

Run these commands inside Claude Code:

```text
/plugin marketplace add rshu/VeriKit
/plugin marketplace list
/plugin install verikit@verikit-local
/plugin list
```

The final command should show an enabled `verikit` plugin in user scope or the current project scope. For local development, VeriPilot can also resolve `VERIKIT_CLI`, a sibling `../VeriKit` checkout, or a `verikit` executable on `PATH`.

## Install VeriPilot

Run these commands inside Claude Code:

```text
/plugin marketplace add SELab-Leibniz/VeriPilot
/plugin install veripilot@veripilot-local
/reload-plugins
/plugin list
```

The plugin list should show `veripilot` as enabled.

## Verify the installation

From the HarmonyOS project opened in Claude Code, run:

```text
/veripilot:veripilot-doctor
```

The doctor checks:

- whether VeriKit resolves to a runnable CLI and reports a version;
- whether DevEco Studio is discoverable;
- whether DevEco CLI is available and exposes the required command surface.

An `ok` result means all required tools were found. A `missing`, `partial`, or `blocked` result includes an installation hint for the unresolved component.

For a machine-readable result from a repository checkout, run:

```sh
npm run doctor -- --json
```

## Quick start

The simplest setup is to create a HarmonyOS project in DevEco Studio first, then open that project directory in Claude Code.

Start a request:

```text
/veripilot:pilot "Implement a todo feature with add and delete actions"
```

At each human gate, use one of the actions shown by VeriPilot. The common commands are:

```text
/veripilot:pilot approve
/veripilot:pilot feedback "Change the requirement or plan in this way"
/veripilot:pilot status
/veripilot:pilot resume
/veripilot:pilot back contract_loop
/veripilot:pilot pause
```

Only an explicit `/veripilot:pilot approve` approves a human gate. Repeating the original request, saying “continue,” or providing no response does not count as approval.

To run with bounded automatic acceptance attempts and recorded assumptions:

```text
/veripilot:pilot --auto "Implement a todo feature with add and delete actions"
```

Automatic mode still uses revision-bound proofs, review gates, source binding, and a configurable acceptance-attempt limit. It does not convert a missing tool, device, or required user decision into success.

## Project and workspace paths

By default, the directory opened in Claude Code is both the target HarmonyOS project and the base for:

```text
VeriPilotWorkspace/<req-id>/
```

Each request directory contains its documents, machine state, relationship graph, trace files, evidence, QA report, and generated navigation README.

Advanced users can set separate paths in `.veripilotrc.json` at the Claude project root:

```json
{
  "projectRoot": "./MyHarmonyApp",
  "workspaceRoot": "./VeriPilotWorkspace"
}
```

Relative values are resolved from the Claude project root. The equivalent environment variables are `VERIPILOT_PROJECT_ROOT` and `VERIPILOT_WORKSPACE_ROOT`.

When using the `deveco.cli create` adapter, the project target must not exist or must be completely empty. Do not point creation at a directory that already contains `.claude`, `VeriPilotWorkspace`, or other runtime files. Project creation locks the target's parent first, then switches to a lock inside the new project.

## User commands

| Command | Purpose |
| --- | --- |
| `/veripilot:pilot <request>` | Start the complete collaborative delivery workflow |
| `/veripilot:pilot approve` | Explicitly approve the current human gate |
| `/veripilot:pilot feedback <text>` | Revise the current loop's artifact without approving it |
| `/veripilot:pilot status` | Show the current loop, milestone, review status, evidence, and blockers |
| `/veripilot:pilot resume` | Resume the current request from authoritative state |
| `/veripilot:pilot back <loop>` | Return to a named loop for revision |
| `/veripilot:pilot pause` | Stop automatic progress and preserve resumable state |
| `/veripilot:select <request>` | Produce a lightweight VeriKit selection report without changing code |
| `/veripilot:veripilot-status` | List registered requests and their current status |
| `/veripilot:veripilot-doctor` | Check VeriKit, DevEco Studio, and DevEco CLI |

`/veripilot:ir` and `/veripilot:verikit-route` are lower-level component and diagnostic commands. The user-facing continuation path for a collaborative run is always `/veripilot:pilot ...`.

## Evidence and acceptance

VeriPilot distinguishes three acceptance tiers rather than treating a successful compile as complete delivery:

| Tier | Meaning |
| --- | --- |
| `build-packaged` | A declared adapter produced a structurally valid HAP and successful build log for the current source revision |
| `install-accepted` | Validated installation or launch output is present for that build lineage |
| `runtime-verified` | Current runtime tests and visual evidence satisfy the milestone's acceptance contract |

QA accepts authoritative external build records only when they were written by `capability-runner.js`, the adapter output matches its declared schema, and the record is bound to the current milestone, approved plan, PRD, project path, and project-source hash.

Automated visual acceptance requires the current append-order sequence:

1. `build`
2. successful `run` with archived test results
3. `dump-layout` with `VERIPILOT_UI_EXPECT` set to meaningful literal text declared in the current milestone or SR row of the PRD acceptance section
4. `screenshot`

Generic values such as `button`, `text`, or `page` are not valid UI proof. A stale build, unrelated layout, old screenshot, manually forged capability record, or copied file cannot satisfy the gate.

When runtime capture is genuinely unavailable, an explicit user-confirmed visual deferral may produce `visual_deferred`. This preserves a milestone-scoped acceptance debt; it does not claim `runtime-verified` and must be resolved with current runtime evidence later.

## External adapter boundary

Core VeriPilot owns orchestration and verification. External capability manifests own project creation, build, clean, run, install, layout capture, screenshots, and toolchain discovery.

From a repository checkout, inspect the installed capabilities with:

```sh
node lib/capability-registry.js list --json
node lib/capability-registry.js doctor deveco.cli --json
node lib/capability-runner.js deveco.cli preflight --project <project> --req-dir <request-dir> --artifacts <request-dir>/artifacts/external --milestone M1 --archive-evidence --json
```

Mutating calls such as `create`, `build`, `clean`, and `run` require a live v2 project lock owned by the current request. The lock token returned by `lock.js acquire` must be passed to the capability runner. A bounded lease can be recovered only after its deadline and only when the recorded owner process is no longer alive; a live owner is never displaced.

Do not remove `.veripilot.lock` manually. Inspect, release, or recover it through `lib/lock.js`.

## Integrity guarantees

The deterministic checks are designed to fail closed:

- State files must be regular, single-link, non-symlink files containing JSON objects.
- State and evidence reads validate file identity around the read to detect path swaps.
- Authoritative state commits use revision checks plus a serialized, dead-owner-recoverable transaction lock to prevent lost updates.
- Artifact writes use randomized, exclusive temporary files and atomic replacement.
- Append-only traces reject symlink and hard-link destinations.
- Binary HAP, PNG, JPEG, and WebP evidence is checked semantically rather than by filename alone.
- Project source hashes include path and content, while excluding only recognized workflow, dependency, cache, and generated-build locations.
- Human and automatic approvals carry their exact provenance and allowed run interval.
- Review verdicts are tied to deterministic prompt bytes and the reviewed artifact revision.
- Final completion requires accepted milestone state plus current, source-bound QA evidence.

These controls make evidence auditable; they do not replace review of the generated application, its privacy behavior, security design, or release-signing configuration.

## Integrity contract foundation

This repository also includes dependency-free contract modules for the next runtime generation. They are deliberately pure: callers provide plain JSON-compatible snapshots containing already trusted local revisions and evidence digests, and the modules validate, normalize, bind, and seal those values without reading files, starting processes, or mutating workflow state.

The foundation covers:

- semantic capsules, request-bound claim dispositions, discrepancy closure, hash-bound transition artifacts, and authority-preserving transitions in `lib/semantic-integrity.js`; global closure is valid only for orchestrated roots, while standalone bootstrap is always local or partial;
- acceptance manifests that bind one request identity across a verified global semantic transition, the exact hashes of all six workflow artifacts, the frozen Milestone-plan bytes and digest, the planning-validation exchange, and a complete one-to-one active semantic claim projection in `lib/verification-commit.js`;
- sealed project and evidence entry manifests that reproduce the aggregate revisions and make file or evidence membership independently checkable in `lib/revision-manifest.js`;
- claim contracts whose mutation scope includes claim subjects and required-obligation subjects only, manifest-backed observations, deterministic oracle verdicts, and revision-bound release closure in `lib/verification-commit.js`;
- per-SR VeriKit selection, explicit no-Kit assessments, and receipts tied to a digest-bound pre-mutation log prefix in `lib/verikit-coverage.js`;
- narrow, additive scope-amendment proposals backed by typed reachability proofs and, for human-authorized widening, exact typed approval evidence in `lib/scope-amendment.js`; automated proposals cannot authorize changed files outside the original claim scope, while an exact typed human approval can;
- aggregate release seals over a ready verification commit, complete VeriKit coverage, a contiguous amendment chain, and an exhaustive baseline-to-final project change set in `lib/project-seal.js`; and
- experimental Gate and milestone-plan contracts in `lib/experimental-contracts/`, with portable strict schemas under `schemas/experimental/`.

The matching Draft 2020-12 schemas under `schemas/` reject unknown fields and define the portable structural surface. The JavaScript validators additionally recompute hashes, exact manifest differences, canonical ordering, lineage, timestamps, and cross-document identity. Semantic protocol 1.1 preserves the request ID through capsule, transition, report, and acceptance artifacts; acceptance also requires exact workflow-source and plan-digest bindings, so a certificate from another request or revision cannot be replayed. Deferred semantic claims keep closure partial and cannot enter an acceptance projection. Verification claims must preserve one authoritative output claim statement exactly; richer split or merge projections fail closed until a separately evidence-bound projection protocol exists. Project sealing rejects deletions, paths outside the final recorded scope, and changes outside the original claim scope unless the exact added path has typed human approval. Hard milestone ordering is represented only by `depends_on`; softer sequencing and relationship metadata must remain separate and cannot silently become blockers.

These modules are not yet the authoritative `/veripilot:pilot` persistence or execution path. They validate supplied snapshots and certificates; they do not make an untrusted producer authoritative merely by hashing its output. The current hardened state, lock, adapter, and evidence pipeline remain authoritative until a later migration wires the new contracts through the same atomic artifact and project-lock boundaries. In particular, no experimental contract directly adopts another branch's storage implementation.

## Repository layout

```text
.claude-plugin/       Claude Code plugin and marketplace metadata
adapters/             Bundled external capability adapters
agents/               Implementation and machine-review agent definitions
commands/             Claude Code slash-command instructions
hooks/                Optional Claude Code settings fragment
lib/                  Deterministic workflow, integrity, state, evidence, and next-generation contract tools
schemas/              Strict semantic, verification, runtime-contract, adapter, and capability JSON schemas
skills/               VeriPilot workflow skills
templates/            Request, contract, state, and evidence templates
tests/                Portable and PowerShell regression suites
```

Executable command-line helpers in `lib/` support `--help`; pure contract modules expose CommonJS APIs instead.

## Development and tests

Install no runtime dependencies; the core uses Node.js built-ins. Run the portable suite with:

```sh
npm test
```

This always runs the JavaScript regression suites and also runs `tests/framework-test.ps1` when `pwsh` or `powershell` is available.

To require the PowerShell compatibility suite:

```sh
npm run test:full
```

`test:full` intentionally fails when no supported PowerShell executable is installed. Before publishing, also verify package contents:

```sh
npm pack --dry-run
```

## Troubleshooting

### The doctor cannot find VeriKit

Confirm that `/plugin list` shows an enabled `verikit`, or set `VERIKIT_CLI` to its CLI entry point. A sibling `../VeriKit` checkout and a `verikit` executable on `PATH` are also supported for development.

### DevEco CLI is installed but unavailable

Run `devecocli --version` in the same environment that launches Claude Code. If necessary, set `DEVECOCLI` to the executable path. On Windows, use `npm.cmd` if PowerShell selects a broken `npm.ps1`.

### Project creation is rejected

Use a separate nonexistent or completely empty target. A current Claude project that already contains plugin or workspace files is intentionally not considered an empty project target.

### Build or run reports a lock error

Check the lock with `node lib/lock.js check <project> --json`. Resume or release it with the recorded request and owner token. Do not overwrite the lock file.

### QA reports stale evidence

Re-run the declared adapter sequence after the latest change to `PilotPlan.md`, `PRD.md`, or project source. Then collect current test, layout, screenshot, and human confirmation evidence as required.

### No device target is available

A `no_targets` preflight result means that `hdc` currently sees no device or emulator. It does not mean the host lacks emulator support. Start or connect a target, then repeat the runtime evidence sequence.

## License

VeriPilot is released under the [MIT License](LICENSE).
