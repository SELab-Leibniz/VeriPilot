---
description: Post-install VeriPilot self-check. Verifies core helper health, external VeriKit availability, deveco.cli adapter discovery, local HarmonyOS tool versions, and safe command availability without building apps.
---

用户输入: $ARGUMENTS

<!--
NAMING DECISION:

Command name: /veripilot:veripilot-doctor

Reasoning:
- /doctor is a Claude Code built-in command and will be intercepted before this
  plugin command can run.
- Keeping the VeriPilot prefix makes ownership clear and avoids collisions with
  other plugins.
- Adapter protocol command names such as deveco.cli doctor stay unchanged.
-->

`/veripilot:veripilot-doctor` 是 VeriPilot 安装后的自检入口。插件安装本身不自动执行脚本；安装后请运行
`/veripilot:veripilot-doctor` 来确认当前机器是否具备选型和鸿蒙工具能力。

## Required Checks

Run from the VeriPilot repository root:

```sh
node lib/veripilot-doctor.js
```

For detailed JSON:

```sh
node lib/veripilot-doctor.js --json
```

The lower-level checks used by the doctor are:

```sh
node lib/verikit-command.js --doctor
node lib/capability-registry.js list --json
node lib/capability-registry.js doctor deveco.cli --json
node lib/capability-runner.js deveco.cli doctor --json
node lib/capability-runner.js deveco.cli preflight --project <PROJECT_PATH_IF_AVAILABLE> --artifacts workspace/doctor/artifacts --json
```

If `devecocli` or VeriKit is missing, the doctor should exit non-zero and print
the exact install hint. Do not hide that gap behind optional SDK or emulator
status.

## Safe Smoke Checks

These checks are read-only and should not create, build, install, or run an app:

```sh
node lib/capability-runner.js deveco.cli device-list --json
node lib/capability-runner.js deveco.cli hdc-targets --artifacts workspace/doctor/artifacts --json
node lib/capability-runner.js deveco.cli emulator-list --dry-run --json
node lib/capability-runner.js deveco.cli emulator-start --dry-run --artifacts workspace/doctor/artifacts --json
node lib/capability-runner.js deveco.cli emulator-stop --dry-run --artifacts workspace/doctor/artifacts --json
node lib/capability-runner.js deveco.cli build --dry-run --project <PROJECT_PATH_IF_AVAILABLE> --artifacts workspace/doctor/artifacts --json
node lib/capability-runner.js deveco.cli create --dry-run --project <EMPTY_PROJECT_PATH_IF_AVAILABLE> --artifacts workspace/doctor/artifacts --json
node lib/capability-runner.js deveco.cli run --dry-run --project <PROJECT_PATH_IF_AVAILABLE> --artifacts workspace/doctor/artifacts --json
node lib/capability-runner.js deveco.cli log --dry-run --artifacts workspace/doctor/artifacts --json
node lib/capability-runner.js deveco.cli docs-catalog --dry-run --artifacts workspace/doctor/artifacts --json
node lib/capability-runner.js deveco.cli screenshot --dry-run --artifacts workspace/doctor/artifacts --json
node lib/capability-runner.js deveco.cli dump-layout --dry-run --artifacts workspace/doctor/artifacts --json
node lib/capability-runner.js deveco.cli click-by-layout --dry-run --artifacts workspace/doctor/artifacts --json
node lib/capability-runner.js deveco.cli swipe --dry-run --artifacts workspace/doctor/artifacts --json
node lib/capability-runner.js deveco.cli input-text --dry-run --artifacts workspace/doctor/artifacts --json
node lib/capability-runner.js deveco.cli key-event --dry-run --artifacts workspace/doctor/artifacts --json
```

If no project path is provided, skip project-specific dry runs or use a harmless
placeholder path for argv resolution only.

## Pass Criteria

- VeriKit doctor returns `status=available` and reports a version.
- `deveco.cli` is discoverable by `capability-registry.js`.
- `deveco.cli doctor` reports `devecocli`, command-line-tools version,
  SDK/API version, hdc, Emulator, MCP check availability, and `cli_commands`.
  `devecocli` must be available for build/run/docs commands; hdc must be
  available for UI evidence commands.
- `deveco.cli preflight` reports `probe_status=probed`; an empty hdc target
  list is `device_targets.status=no_targets`, not a machine capability failure.
- `preflight.signing.debug.required=false`; debug signing is not a QA blocker.
  Release signing is reported separately and only blocks release/distribution.
- DevEco CLI is the only built-in HarmonyOS toolchain adapter.

## Output

Summarize in four sections:

1. **Core**: Node/helper availability.
2. **VeriKit**: status, path, version, and source.
3. **DevEco CLI**: detected tools, versions, API version, MCP check availability, and supported adapter commands.
4. **Gaps**: blocked optional capabilities and exact remediation.

Do not fabricate success. If a tool is missing, report which env var or local
adapter path should be adjusted, such as `VERIKIT_CLI`, `DEVECOCLI`,
or installing DevEco CLI for `create/build/run`.
