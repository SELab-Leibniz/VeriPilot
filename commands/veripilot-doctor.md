---
description: VeriPilot post-install self-check for beginners. Checks VeriKit, DevEco Studio, and DevEco CLI, then writes doctor artifacts under the current Claude project.
---

用户输入: $ARGUMENTS

Command name: `/veripilot:veripilot-doctor`

This command is the beginner-facing VeriPilot self-check. Keep the output short.
Do not turn it into a full tool inventory report.

## Path Rule

Treat the directory where the user opened Claude Code as the Claude project
root. Doctor artifacts must be written under:

```text
<CLAUDE_PROJECT_DIR>/VeriPilotWorkspace/doctor/artifacts
```

Run helper scripts from the VeriPilot plugin/repository root. Before changing
directories or using plugin-cache paths, preserve the user's current project
directory and pass absolute artifact paths:

```powershell
$env:CLAUDE_PROJECT_DIR = (Get-Location).Path
$doctorArtifacts = Join-Path $env:CLAUDE_PROJECT_DIR "VeriPilotWorkspace/doctor/artifacts"
```

Never report a lowercase workspace-relative path or a plugin-cache relative path
as the output location.

## Required Checks

Run the core doctor:

```sh
node lib/veripilot-doctor.js --json
```

The core doctor must include:

```sh
node lib/verikit-command.js --doctor
node lib/capability-runner.js deveco.cli doctor --json
```

Run the safe DevEco preflight only when useful for confirming the current
machine. Use the absolute `$doctorArtifacts` path:

```sh
node lib/capability-runner.js deveco.cli preflight --project "$env:CLAUDE_PROJECT_DIR" --artifacts "$doctorArtifacts" --json
```

For VeriKit, accept any of these as available:

- `VERIKIT_CLI`
- sibling `../VeriKit`
- `verikit` on PATH
- an enabled Claude Code `verikit` plugin installed in user scope or in the
  current project scope, as visible through `/plugin list` (or equivalent
  `claude plugin list`)

When both an enabled Claude Code `verikit` plugin and a sibling `../VeriKit`
checkout are present, treat the plugin-list installation as the primary install
evidence and report the plugin scope in the VeriKit section.

## Pass Criteria

- VeriKit resolves to a runnable CLI and reports a version.
- DevEco Studio is discoverable.
- DevEco CLI is discoverable and can report its command surface.
- Preflight, if run, writes `preflight.json` under
  `<CLAUDE_PROJECT_DIR>/VeriPilotWorkspace/doctor/artifacts`.

Release signing is not checked here.

## Output

Write only these sections:

1. **总体结果**: `ok` or `blocked`, plus one plain sentence.
2. **VeriKit**: available/missing, version if known, and source. If it came from
   a Claude plugin, mention user scope or current project scope.
3. **DevEco**: DevEco Studio and DevEco CLI status, plus `devecocli` version if
   known.

Then add one short artifact line if preflight ran:

```text
工件: <CLAUDE_PROJECT_DIR>/VeriPilotWorkspace/doctor/artifacts/preflight.json
```

Do not include a separate remediation table. Do not list low-level tool paths or
versions that a beginner does not need to act on.
Do not add device/emulator connection advice to the doctor output; runtime
workflows handle emulator lifecycle through DevEco CLI when runtime evidence is
needed.
