# Getting Started

VeriPilot is a Claude Code agent workflow plugin. It does not install build
tools or create HarmonyOS projects.

## Install

Use Claude Code plugin installation:

```text
/plugin marketplace add <this-repo-or-path>
/plugin install veripilot@veripilot-local
```

Restart Claude Code in this repository.

## External Prerequisites

- Operating system: macOS or Windows.
- Node.js 20+ for deterministic `lib/*.js` helpers.
- Claude Code for plugin installation and slash commands.
- VeriKit for Kit recall. The resolver checks:
  1. `VERIKIT_CLI`
  2. sibling `../VeriKit/dist/verikit-cli.js`
  3. `verikit` on PATH
- DevEco Studio 6.1+ with HarmonyOS SDK/API installed.
- DevEco CLI installed with `npm install -g @deveco/deveco-cli@latest`.
  Verify with `devecocli --version`; set `DEVECOCLI` if the executable is not
  on PATH.
- Device or emulator access is optional, but hdc must be available for
  screenshot, dump-layout, click, unlock, and aa-start evidence commands.
- PowerShell is only needed for the current regression script on Windows; the
  normal doctor commands run in macOS zsh/bash, Windows PowerShell/cmd, and Git
  Bash.

VeriPilot does not install VeriKit, DevEco Studio, HarmonyOS SDK, DevEco CLI,
devices, emulators, or signing material. The built-in `deveco.cli` adapter
discovers user-installed DevEco CLI and SDK tools, routes build/run/docs through
`devecocli`, and uses hdc directly only for UI evidence primitives.

Run the post-install doctor first:

```sh
node lib/veripilot-doctor.js
node lib/veripilot-doctor.js --json
```

Adapter manifests can be discovered with:

```sh
node lib/capability-registry.js list
node lib/capability-registry.js doctor <capability-id>
node lib/capability-runner.js <capability-id> doctor --json
```

See `docs/adapter-spec.md` for the manifest contract, version-detection output
schemas, and runner commands.

## Try It

```text
/veripilot:ir 做一个同城鲜花店 App，支持门店地图和华为登录
/veripilot:select 扫码并把结果保存到本地
/veripilot:dev 给商品详情页加收藏夹 -Project path/to/HarmonyProject
/veripilot:pilot 给商品详情页加收藏夹 -Project path/to/HarmonyProject
```

All process artifacts are written under `workspace/<req-id>/`.

## Verify The Framework

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File tests\framework-test.ps1
```

This verifies the workflow framework only. It does not build a HarmonyOS app.
