# Capability Adapter Specification

VeriPilot core is an agent workflow framework. It should not vendor VeriKit,
DevEco Studio, HarmonyOS SDK tools, signing material, emulators, or demo
projects. External capabilities are attached through small adapters.

## Shape

A capability package has three layers:

```text
veripilot-adapter-example/
  veripilot.capability.json      machine-readable contract
  skills/<name>/SKILL.md         agent-readable operating guide
  bin/<adapter>.js               executable adapter wrapper
  schemas/*.schema.json          optional input/output schemas
```

- `SKILL.md` tells the agent when to use the capability, what to read, when to
  stop and ask the user, and how to interpret results.
- `veripilot.capability.json` tells VeriPilot how to discover, validate, and run
  the adapter without guessing paths or tool versions.
- `bin/<adapter>.js` owns all tool-specific behavior, such as calling
  `devecocli`, hdc, signing tools, DevEco automation, or a future external
  VeriKit CLI.

Core VeriPilot only understands the manifest and the evidence that comes back.

The core repository includes `adapters/deveco-cli/` as the single built-in
HarmonyOS toolchain adapter. It calls `devecocli` for `create`, `build`,
`clean`, `run`, `device-list`, `hdc-targets`, `emulator-list`,
`emulator-start`, `emulator-stop`, `log`, and local `docs`
commands, and uses hdc directly only for UI evidence commands such as
`screenshot`, `dump-layout`, `click`, `click-by-layout`, `swipe`,
`input-text`, `key-event`, `unlock`, and `aa-start`.

## Manifest

Manifests use `schemas/veripilot.capability.v1.schema.json`.

```json
{
  "schema_version": "veripilot.capability.v1",
  "id": "deveco.cli",
  "name": "DevEco CLI Adapter",
  "kind": "toolchain-adapter",
  "version": "0.1.0",
  "compatibility": {
    "veripilot_core": "^1.0.0"
  },
  "discovery": [
    {
      "env": "DEVECOCLI",
      "expects": []
    }
  ],
  "commands": {
    "doctor": {
      "argv": ["node", "${capability_dir}/bin/deveco-cli-adapter.js", "doctor"],
      "output_schema": "veripilot.adapter_doctor.v1"
    },
    "build": {
      "argv": [
        "node",
        "${capability_dir}/bin/deveco-cli-adapter.js",
        "build",
        "--project",
        "${project}",
        "--artifacts",
        "${artifacts}"
      ],
      "side_effects": ["read_project", "write_artifacts"],
      "evidence": ["build_log", "hap_artifact"]
    }
  }
}
```

Supported template variables:

- `${veripilot_root}`: current VeriPilot repository root.
- `${capability_dir}`: directory containing the manifest.
- `${manifest_path}`: absolute manifest path.
- `${project}`: target HarmonyOS project path supplied by the caller.
- `${req_dir}`: current `workspace/<req-id>` directory.
- `${artifacts}`: adapter output directory supplied by the caller.
- `${env.NAME}`: environment variable `NAME`.
- `${custom}`: any value passed as `--var custom=value`.

The runner expands templates and executes `argv` without a shell. If a tool
requires shell-specific behavior or `.bat` orchestration, put that logic inside
the adapter script.

## Discovery

Use:

```sh
node lib/capability-registry.js list --json
node lib/capability-registry.js doctor deveco.cli --json
node lib/capability-registry.js validate path/to/veripilot.capability.json
```

Discovery order:

1. `VERIPILOT_CAPABILITY_PATHS` entries, separated by the platform path
   delimiter.
2. `<veripilot-root>/capabilities`.
3. `<veripilot-root>/adapters`.

The registry only checks manifest shape and expected local files. It does not
build projects or run SDK tools.

## Execution

Use:

```sh
node lib/capability-runner.js deveco.cli doctor --json
node lib/capability-runner.js deveco.cli preflight --project path/to/HarmonyProject --req-dir workspace/req --artifacts workspace/req/artifacts/external --json
node lib/capability-runner.js deveco.cli build --project path/to/HarmonyProject --req-dir workspace/req --artifacts workspace/req/artifacts/external --json
```

Execution results use `veripilot.capability_run.v1` when `--json` is present.
The adapter's exit code remains the source of truth. Adapter stdout should be a
single JSON object when possible:

- `veripilot.adapter_doctor.v1` for `doctor`: status, adapter version, detected
  tool paths, tool versions, API versions, parsed command surface, and warnings.
- `veripilot.adapter_result.v1` for build/run/test commands: status, detected
  tool versions, and artifact paths.
- `deveco.cli preflight` for capability probes before reporting signing,
  device/emulator, screenshot, or UI automation gaps. Missing preflight means
  `not_probed`; `device_targets.status=no_targets` means no current hdc target;
  `signing.debug.required=false` means debug signing is not a blocker.

This keeps VeriPilot stable when VeriKit, DevEco Studio, command-line-tools,
SDK API versions, or signing tools change. The adapter updates its detection
logic; core VeriPilot only reads the standard result shape.

## Evidence Contract

Adapters should archive outputs through the existing evidence helper:

```sh
node lib/pilot-evidence.js copy workspace/req --type build_log --source build.log --milestone M1
node lib/pilot-evidence.js copy workspace/req --type hap_artifact --source entry-default-unsigned.hap --milestone M1
node lib/pilot-evidence.js screenshot workspace/req --source screen.png --milestone M1
node lib/pilot-evidence.js test-result workspace/req --source test.log --milestone M1
```

Or return standard artifact entries and let the runner archive supported types:

```json
{
  "schema_version": "veripilot.adapter_result.v1",
  "status": "ok",
  "tools": [
    { "name": "devecocli", "version": "<detected>", "path": "C:/Users/user/AppData/Roaming/npm/devecocli.cmd" },
    { "name": "HarmonyOS SDK", "api_version": 24, "version": "6.1.1" }
  ],
  "artifacts": [
    { "type": "build_log", "path": "out/build.log", "milestone": "M1" },
    { "type": "hap_artifact", "path": "out/entry-default-unsigned.hap", "milestone": "M1" }
  ]
}
```

```sh
node lib/capability-runner.js deveco.cli build --project path/to/HarmonyProject --req-dir workspace/req --artifacts workspace/req/artifacts/external --milestone M1 --archive-evidence --json
```

`--archive-evidence` supports `hap_artifact`, legacy `signed_hap`,
`build_log`, `verify_output`, `app_screenshot`, and `test_results`. Other
evidence classes should still be written directly through `pilot-evidence.js`.

Debug build/run HAPs may be unsigned. Treat them as `hap_artifact` unless the
release/distribution acceptance explicitly requires signing. Release signing
must be reported from adapter preflight or a release build result, not inferred
from the presence of an unsigned debug HAP.

The runner archives adapter evidence only when the adapter exits successfully
and reports an `ok` result. Failed adapters may still report diagnostic artifact
paths, but those paths are not promoted into milestone QA evidence; this avoids
stale HAPs or failed build logs satisfying acceptance gates.

`pilot-qa.js` then evaluates static checks, adapter evidence, screenshots,
tests, and human confirmations consistently. Missing external evidence remains
a visible gap; VeriPilot must not fabricate build or runtime success.

## Versioning Rule

When VeriKit or HarmonyOS tools change, trust live doctor output over remembered
tool behavior. The built-in `deveco.cli` adapter runs `devecocli --help`,
returns `cli_commands`, and only exposes default mappings for commands that are
present or whose surface could not be parsed. If a DevEco CLI version changes
flags, agents should use `VERIPILOT_DEVECO_CREATE_ARGS`,
`VERIPILOT_DEVECO_BUILD_ARGS`, `VERIPILOT_DEVECO_RUN_ARGS`,
`VERIPILOT_DEVECO_LOG_ARGS`, or the matching command-specific override before
declaring success.

Only change VeriPilot core when the manifest schema or evidence protocol itself
needs to evolve. Tool-version adaptation belongs in the adapter and its Skill
instructions.
