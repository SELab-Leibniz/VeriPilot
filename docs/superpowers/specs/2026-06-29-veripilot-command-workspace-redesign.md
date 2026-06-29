# VeriPilot Command And Workspace Redesign

Date: 2026-06-29
Status: Draft for user review

## Objective

Refactor VeriPilot from a repository-centered command workflow into a
project-centered Claude Code plugin workflow for HarmonyOS application
development.

After installation, the user opens Claude Code in the HarmonyOS project
directory and runs VeriPilot plugin commands there. VeriPilot runtime artifacts
must be isolated under `VeriPilotWorkspace/` in that opened directory by
default, while business code changes stay in the HarmonyOS project root.

The redesign removes the `/veripilot:dev` workflow entrypoint and makes
`/veripilot:pilot` the only full workflow command.

## Current Findings

- Plugin metadata relies on Claude Code component auto-discovery. Removing a
  command means deleting its file and updating docs/tests that reference it.
- `workspace/` is currently a convention spread across commands, skills, docs,
  hooks, tests, and some helper defaults.
- `pilot-scope.js` already excludes `VeriPilotWorkspace`, but `static-gate.js`
  does not. Project scanners must share the same exclusion contract.
- `hooks/context-metrics.cjs` hard-codes `workspace` when resolving request
  directories. This must become configurable.
- `pilot-readiness.js` treats missing or empty projects as adapter work. That
  should remain, but the default project path should become the Claude-opened
  directory.

## Command Protocol

### Supported User Commands

The canonical command surface is:

- `/veripilot:ir`
- `/veripilot:pilot`
- `/veripilot:select`
- `/veripilot:veripilot-status`
- `/veripilot:veripilot-doctor`
- `/veripilot:verikit-route`

The `/veripilot:dev` command is removed from the publish surface.

### Full Workflow

`/veripilot:pilot <request>` is the full collaborative workflow. It owns:

- IR generation and confirmation
- SR decomposition
- milestone grouping
- Kit selection
- PRD contract synthesis
- scoped implementation
- external adapter evidence
- QA and status trace

`/veripilot:pilot` may be used with no `-Project` argument. In that case, the
target HarmonyOS project is the current Claude project directory.

### Compatibility

`-Project <path>` remains accepted as an explicit override for existing docs,
scripts, and user habits. It no longer needs to be mandatory.

`/veripilot:select` remains a no-workspace consultation command unless a
request directory is explicitly provided by the workflow. Its end-of-report
guidance must point users to `/veripilot:pilot`, not `/veripilot:dev`.

## Workspace And Project Resolution

### Names

The runtime workspace directory name is exactly:

```text
VeriPilotWorkspace
```

The old user-facing path form:

```text
workspace/<req-id>/IR.md
```

is replaced by:

```text
VeriPilotWorkspace/<req-id>/IR.md
```

### Defaults

When no override is configured:

- Claude project root: `CLAUDE_PROJECT_DIR`, payload project dir/cwd, or
  `process.cwd()`.
- VeriPilot workspace root: `<project-root>/VeriPilotWorkspace`.
- HarmonyOS project root: `<project-root>`.

This supports both empty project directories and existing incremental
HarmonyOS projects.

### Override Priority

Resolution must be deterministic. The priority is:

1. Explicit VeriPilot config file
2. Environment variables
3. Command arguments such as `-Project` or `--workspace`
4. Claude project root default

Explicit config wins because the user requested that configured rules be
strictly followed.

### Configuration Files

The implementation must support a small project-level JSON config. The primary
location is:

```text
VeriPilotWorkspace/veripilot-config.json
```

The resolver must also read `.veripilotrc.json` from the project root for
bootstrap cases before `VeriPilotWorkspace/` exists. If both config files
exist, `VeriPilotWorkspace/veripilot-config.json` wins.

Fields:

```json
{
  "workspaceRoot": "VeriPilotWorkspace",
  "projectRoot": "."
}
```

Both fields may be relative to the Claude project root or absolute. Relative
paths are resolved against the Claude project root.

Environment variables:

- `VERIPILOT_WORKSPACE_ROOT`
- `VERIPILOT_PROJECT_ROOT`
- `VERIPILOT_REQ_DIR`

`VERIPILOT_REQ_DIR` is a request-level override and should point to a specific
request directory.

## Runtime Isolation

Business code edits must stay inside the resolved project root and outside
`VeriPilotWorkspace/`.

Project scanners must ignore:

- `VeriPilotWorkspace`
- `.git`
- `.claude`
- `.idea`
- `.hvigor`
- `.venv`
- `.uv-cache`
- `oh_modules`
- `build`
- generated `artifacts`

This exclusion is required for `pilot-scope.js`, `static-gate.js`, and any
future helper that walks the project tree.

`VeriPilotWorkspace` may contain JSON, Markdown, screenshots, HAP copies, logs,
and trace files. None of those files should be interpreted as application
source or acceptance anchors.

## Empty And Incremental Project Handling

If the resolved project root contains `build-profile.json5`, treat it as an
existing HarmonyOS project.

If the resolved project root is empty or contains only metadata such as `.git`
and `VeriPilotWorkspace`, treat it as an initialization candidate. Do not fail
the VeriPilot workflow immediately. Route project creation through an external
adapter such as `deveco.cli create`.

If the resolved project root is non-empty but lacks `build-profile.json5`, treat
it as `invalid_non_harmony` and ask for a corrected project root or config
override.

## Implementation Shape

Add a centralized resolver module:

```text
lib/workspace-config.js
```

Responsibilities:

- expose `WORKSPACE_DIR_NAME = "VeriPilotWorkspace"`
- resolve Claude project root
- resolve workspace root
- resolve request directory
- resolve project root
- normalize relative config paths
- identify whether a path is inside the workspace root
- provide shared project-walk ignore rules

Scripts that currently default to `workspace` should call this module instead
of hard-coding the old directory name.

## Migration Surface

Update these areas:

- Delete `commands/dev.md`.
- Remove `/veripilot:dev` from `CLAUDE.md`, README, docs, diagrams, tests, and
  command guidance.
- Update command docs and skills from `workspace/<req-id>` to
  `VeriPilotWorkspace/<req-id>` where they describe runtime artifacts.
- Update `registry.js`, `pilot-auto.js`, `pilot-review.js`, `pilot-metrics.js`,
  and `context-metrics.cjs` defaults.
- Update `static-gate.js` to ignore `VeriPilotWorkspace`.
- Update `.gitignore` to ignore `/VeriPilotWorkspace/` instead of `/workspace/`.
- Keep template source paths under `templates/workspace/`; that directory is a
  repository source folder, not a runtime workspace.

## Testing Strategy

Regression coverage should include:

- resolver default: project root resolves to current directory and workspace to
  `<cwd>/VeriPilotWorkspace`
- config override: explicit config wins over command arguments
- env override: works when config is absent
- registry default creates/reads `VeriPilotWorkspace/registry.json`
- context metrics hook writes workspace-level metrics under `VeriPilotWorkspace`
- `pilot-metrics` recognizes request directories whose parent is
  `VeriPilotWorkspace`
- `static-gate` ignores files inside `VeriPilotWorkspace`
- `pilot-scope` keeps ignoring `VeriPilotWorkspace`
- deleted `/veripilot:dev` is no longer required by tests
- `/veripilot:select` guidance points to `/veripilot:pilot`

The full `tests/framework-test.ps1` suite must pass after the refactor.

## Non-Goals

- Do not vendor DevEco Studio, HarmonyOS SDK, VeriKit, or sample projects.
- Do not make VeriPilot generate HarmonyOS project templates directly in core.
- Do not remove external adapter boundaries.
- Do not treat `templates/workspace/` as runtime state; it remains source.

## Acceptance Criteria

- A user can open Claude Code in a HarmonyOS project root, install the plugin,
  and run `/veripilot:pilot <request>` without passing `-Project`.
- New workflow artifacts are written under `VeriPilotWorkspace/<req-id>/`.
- Existing incremental project files are not overwritten except through scoped
  PRD-backed implementation steps.
- Empty project roots can proceed to the external project adapter path.
- Runtime evidence inside `VeriPilotWorkspace` cannot contaminate static gates,
  scope gates, or project source scans.
- `/veripilot:dev` is absent from the command surface and docs.
- Regression tests pass.
