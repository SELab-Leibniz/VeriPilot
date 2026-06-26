# VeriPilot

VeriPilot 是一个面向 HarmonyOS / ArkTS 开发的 Claude Code agent 工作流框架。

它的核心不是内置构建工具链，而是把一句话需求变成可追踪、可审阅、可续跑的工程协作协议：
IR、SR、Kit 选型、PRD 合约、PilotPlan、关系图、状态机、证据索引和 Skill 调用轨迹。

## 核心能力

| 能力 | 说明 |
|---|---|
| IR 生成 | 把模糊需求整理成高技术就绪度需求草案。 |
| SR 拆解 | 拆成可独立实现、独立验收的 SR 清单。 |
| Milestone 粒度 | 按 coarse/normal/fine 把已拆出的 SR 打包进 milestones。 |
| Kit 选型 | 通过外部 VeriKit 召回 HarmonyOS Kits，再由 agent 终选。 |
| PRD 合约 | 固化文件映射、数据键名、权限矩阵、验收清单。 |
| Pilot 编排 | 维护 PilotPlan、relations.json、pilot-state 和 QA trace。 |
| 确定性校验 | `lib/` 提供 contract/static/readiness/flow/scope/qa/evidence/trace 等脚本。 |
| 外部能力接入 | capability manifest + registry/runner 发现并调用外部 adapter。 |

构建、签名、安装、模拟器、DevEco Studio 自动化不属于当前核心仓库。需要这些能力时，
通过外部 project/build adapter 提供，再把产物和日志用 `pilot-evidence.js` 归档到 workspace。
已安装 adapter 可用以下命令发现和体检：

```sh
node lib/veripilot-doctor.js
node lib/capability-registry.js list --json
node lib/capability-registry.js doctor <capability-id> --json
```

adapter 的 `doctor` 输出应包含真实工具路径、版本和 API version；当 VeriKit 或鸿蒙工具升级时，
优先更新对应 adapter 的 manifest/doctor 解析逻辑，而不是修改 VeriPilot core。

当前唯一内置鸿蒙工具链 adapter 是 `deveco.cli` manifest/wrapper，用于识别本机 DevEco CLI、
`C:\Program Files\Huawei\command-line-tools`、SDK/API、hdc、Emulator 和 MCP check 能力；
它通过 `devecocli` 提供 doctor/preflight/create/build/clean/device-list/hdc-targets/emulator-list/emulator-start/emulator-stop/run/log/docs，
并通过 hdc 提供 screenshot/dump-layout/click/click-by-layout/swipe/input-text/key-event/unlock/aa-start 等 UI 证据命令。实际工具仍由用户本机安装和升级。

在报告“无模拟器/无设备/无法截图/缺签名材料”之前，工作区必须先记录
`deveco.cli preflight`。未探测时应显示 `not_probed`；`device_targets.status=no_targets`
只表示当前没有 hdc target；debug build/run 不要求签名材料，release 签名只在发布/分发目标中阻断。

## 仓库结构

```
.claude-plugin/     Claude Code 插件元数据
agents/             工作流执行和机器复审 agents
commands/           /veripilot:ir /veripilot:select /veripilot:dev /veripilot:pilot ...
skills/             IR、SR、Kit 选型、PRD 合成方法论
lib/                状态机、校验、门禁、证据、trace、VeriKit resolver、capability registry/runner
schemas/            capability/adapter 结构化协议
templates/          workspace 产物模板
docs/               架构、命令、workspace 和 adapter 协议
tests/              框架回归测试
hooks/              可选项目级 hook 片段
adapters/           可选外部能力 adapter（内置 deveco.cli）
```

## 前置条件

- 操作系统：macOS 或 Windows。
- Claude Code：用于安装和运行 VeriPilot 插件命令。
- Node.js 20+：用于 VeriPilot 的确定性 `lib/*.js` 检查脚本。
- VeriKit：选型阶段必需。可设置 `VERIKIT_CLI`，把 VeriKit 放在同级 `../VeriKit`，或让 `verikit` 出现在 PATH。
- DevEco Studio 6.1+ 与 HarmonyOS SDK/API：提供本机 command-line-tools、SDK、hdc、Emulator 等基础工具。
- DevEco CLI：通过 `npm install -g @deveco/deveco-cli@latest` 安装；安装后确认 `devecocli --version` 可运行。若不在 PATH，设置 `DEVECOCLI` 指向 `devecocli`/`devecocli.cmd`。
- 可选设备或模拟器：运行、截图、dump-layout、click、unlock、aa-start 等运行态证据需要 hdc 可连接设备。
- PowerShell：仅用于 Windows 上运行当前回归脚本 `tests/framework-test.ps1`；日常 doctor 命令可在 macOS shell/zsh/bash、Windows PowerShell/cmd/Git Bash 中执行。

VeriPilot 不安装 VeriKit、DevEco Studio、HarmonyOS SDK、示例工程或构建工具。

## 使用

安装方式以 Claude Code 插件为准：

```text
/plugin marketplace add <this-repo-or-path>
/plugin install veripilot@veripilot-local
/reload-plugins
```

常用命令：

| 目标 | 命令 |
|---|---|
| 生成 IR | `/veripilot:ir 做一个同城鲜花店 App，支持门店地图和华为登录` |
| 查询 Kit | `/veripilot:select 扫码并把结果保存到本地` |
| 安装后自检 | `/veripilot:veripilot-doctor` |
| 跑完整工作流 | `/veripilot:dev 给商品详情页加收藏夹 -Project path/to/HarmonyProject` |
| 协同计划和 QA trace | `/veripilot:pilot 给商品详情页加收藏夹 -Project path/to/HarmonyProject` |
| 查看状态 | `/veripilot:veripilot-status` |

Claude Code 会把插件命令显示为 `/veripilot:<command>`。如果你的本地版本也支持裸命令，
裸命令可用；文档优先使用带插件命名空间的形式，避免和内置命令或其他插件冲突。

## 验证

安装插件后，先在 Claude Code 里运行：

```text
/veripilot:veripilot-doctor
```

也可以在仓库根目录直接运行跨平台自检：

```sh
node lib/veripilot-doctor.js
node lib/veripilot-doctor.js --json
```

它会检查 VeriKit、`deveco.cli` adapter、DevEco CLI、鸿蒙 command-line-tools 版本、SDK API version、
hdc、Emulator、MCP check 等基础工具是否可发现。若缺少 `devecocli` 或 VeriKit，doctor 会返回非零退出码并给出安装/环境变量提示。插件安装过程本身不会自动执行这些脚本。

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File tests\framework-test.ps1
```

这只验证 agent workflow 框架，不构建 HarmonyOS 应用。

## 边界

- 本仓可以修改用户传入的目标工程文件，但不会创建、构建或签名工程。
- 空目录初始化、DevEco/SDK 探测、构建、运行和 UI 证据采集，应通过 `deveco.cli` 或外部 adapter 进入 capability runner；core 不现场拼工具链命令。
- 外部 adapter 使用 `veripilot.capability.v1` manifest 和 `veripilot.adapter_*` 结果协议接入。
- macOS/Windows 都可以运行核心 workflow；实际 HarmonyOS 构建能力取决于 `devecocli`、SDK、设备/模拟器和本机工具。

## License

MIT. See [LICENSE](LICENSE).
