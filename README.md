# VeriPilot

[中文](#中文) | [English Quick Start](#english-quick-start)

## 中文

VeriPilot 是一个 Claude Code 插件，帮助你把 ArkTS App 需求拆成可审阅、可验证的开发流程。

### 你可以用它做什么

- 从一句需求生成 IR / SR / PRD / PilotPlan。
- 让 Claude Code 按 milestone 逐步实现和验收。
- 记录 Kit 选型、证据和状态信息。

### 它不是什么

- 不替你安装 DevEco Studio。
- 不替你安装 DevEco CLI。
- 不替你安装 VeriKit。

### 适合谁

- 想用 Claude Code 辅助 HarmonyOS App 开发的人。
- 想要交互式完善需求、拆解需求，并逐里程碑完成 App 开发的人。

### 开始前准备

请先准备好这些工具：

1. Claude Code
2. Node.js 20+
3. DevEco Studio
4. DevEco CLI
5. VeriKit
6. 一个已经创建好的 HarmonyOS 项目目录

### 安装 DevEco Studio

从华为开发者网站安装 DevEco Studio，注册开发者账号并下载好模拟器。

安装后，后面的自检命令会尝试发现 DevEco Studio。

### 安装 DevEco CLI

在系统终端里运行：

```sh
# 查看原有的源，方便后面恢复源
npm config get registry
# 设置npm官方源
npm config set registry https://registry.npmjs.org/
npm install -g @deveco/deveco-cli@latest
devecocli --version
```

Windows PowerShell 如果提示 `npm.ps1` 找不到 `npm-cli.js`，请改用：

```powershell
# 查看原有的源，方便后面恢复源
npm.cmd config get registry
# 设置npm官方源
npm.cmd config set registry https://registry.npmjs.org/
npm.cmd install -g @deveco/deveco-cli@latest
devecocli --version
```

如果 `devecocli --version` 不能输出版本，请先修复 DevEco CLI 或 PATH。

### 安装 VeriKit

在 Claude Code 里运行：

```text
/plugin marketplace add rshu/VeriKit
/plugin marketplace list
/plugin install verikit@verikit-local
/plugin list
```

`/plugin list` 里应能看到已启用的 `verikit`；显示为 user scope 或当前项目的 project scope 都可以。

### 安装 VeriPilot

在 Claude Code 里运行：

```text
/plugin marketplace add SELab-Leibniz/VeriPilot
/plugin install veripilot@veripilot-local
/reload-plugins
/plugin list
```

`/plugin list` 里应能看到 `veripilot`。

### 第一次自检

在 Claude Code 里运行：

```text
/veripilot:veripilot-doctor
```

自检会检查：

- VeriKit 是否可用。
- DevEco Studio 是否可发现。
- DevEco CLI 是否可用。

如果结果是 `ok` 或某项显示 `available`，说明这一项已准备好。
如果结果是 `missing`、`blocked` 或某项没有路径，请先按输出里的 install hint 修复环境。

### 跑第一个需求

先用 DevEco Studio 或 DevEco CLI 创建好 HarmonyOS 项目。
然后在 Claude Code 中打开这个 HarmonyOS 项目目录。

然后运行：

```text
/veripilot:pilot "请实现一个待办功能，包含增加和删除任务"
```

默认情况下，VeriPilot 会把 Claude Code 当前打开的目录当作 HarmonyOS 项目目录。

DevEco CLI 创建项目要求目标目录为空，而 Claude Code 启动后会生成 `.claude`、`VeriPilotWorkspace` 等运行态目录，容易造成创建阻塞。
建议先自行创建 HarmonyOS 项目，再在该项目目录中打开 Claude Code；需求中也不要要求创建空项目或新 HarmonyOS 项目。

### 过程中怎么回复

常用命令只有这几个：

```text
/veripilot:pilot "一句话需求或者需求文档路径"
/veripilot:pilot approve
/veripilot:pilot feedback "用户反馈"
/veripilot:veripilot-doctor
```

- `approve`：同意当前阶段，继续下一步。
- `"用户反馈"`：告诉 VeriPilot 你想修改哪里。

示例：

```text
/veripilot:pilot "请根据 requirements.md 创建一个记账 App"
```

其他操作按 Agent 的交互提醒回复即可。

### 产物在哪里

VeriPilot 会把过程产物写到：

```text
VeriPilotWorkspace/<req-id>/
```

`<req-id>` 是每次需求的编号。

## English Quick Start

VeriPilot is a Claude Code plugin that helps turn ArkTS app requirements into a reviewable and verifiable development workflow.

### What You Can Do With It

- Generate IR / SR / PRD / PilotPlan from a short request.
- Let Claude Code implement and verify the app milestone by milestone.
- Record Kit selection, evidence, and workflow state.

### What It Does Not Do

- It does not install DevEco Studio for you.
- It does not install DevEco CLI for you.
- It does not install VeriKit for you.

### Who It Is For

- Developers who want to use Claude Code for HarmonyOS app development.
- Users who want an interactive workflow for refining requirements, splitting work, and completing an app milestone by milestone.

### Before You Start

Prepare these tools first:

1. Claude Code
2. Node.js 20+
3. DevEco Studio
4. DevEco CLI
5. VeriKit
6. An already-created HarmonyOS project directory

### Install DevEco Studio

Install DevEco Studio from Huawei Developer, and register your developer account and download the emulator first.

After installation, the doctor command below will try to discover DevEco Studio.

### Install DevEco CLI

Run this in your system terminal:

```sh
# 查看原有的源，方便后面恢复源
npm config get registry
# 设置npm官方源
npm config set registry https://registry.npmjs.org/
npm install -g @deveco/deveco-cli@latest
devecocli --version
```

If Windows PowerShell reports that `npm.ps1` cannot find `npm-cli.js`, use:

```powershell
# 查看原有的源，方便后面恢复源
npm.cmd config get registry
# 设置npm官方源
npm.cmd config set registry https://registry.npmjs.org/
npm.cmd install -g @deveco/deveco-cli@latest
devecocli --version
```

If `devecocli --version` does not print a version, fix DevEco CLI or PATH first.

### Install VeriKit

Run this inside Claude Code:

```text
/plugin marketplace add rshu/VeriKit
/plugin marketplace list
/plugin install verikit@verikit-local
/plugin list
```

`/plugin list` should show an enabled `verikit`; user scope or the current project scope is fine.

### Install VeriPilot

Run this inside Claude Code:

```text
/plugin marketplace add SELab-Leibniz/VeriPilot
/plugin install veripilot@veripilot-local
/reload-plugins
/plugin list
```

`/plugin list` should show `veripilot`.

### First Check

Run this inside Claude Code:

```text
/veripilot:veripilot-doctor
```

The doctor checks:

- VeriKit availability.
- DevEco Studio discovery.
- DevEco CLI availability.

If the overall status is `ok`, or an item says `available`, that part is ready.
If the status is `missing`, `blocked`, or a tool path is empty, follow the install hint in the output first.

### Run Your First Request

Create the HarmonyOS project first with DevEco Studio or DevEco CLI.
Then open that HarmonyOS project directory in Claude Code.

Then run:

```text
/veripilot:pilot "Implement a todo feature with add and delete task actions"
```

By default, VeriPilot uses the current Claude Code project directory as the HarmonyOS project directory.

DevEco CLI project creation requires an empty target directory, while starting Claude Code may create runtime directories such as `.claude` and `VeriPilotWorkspace`, which can block creation.
Create the HarmonyOS project yourself first, then open Claude Code in that project directory; do not ask VeriPilot to create an empty or new HarmonyOS project in the request.

### How To Reply During The Workflow

The beginner command surface is intentionally small:

```text
/veripilot:pilot "<one-sentence request or requirement file path>"
/veripilot:pilot approve
/veripilot:pilot feedback "<your feedback>"
/veripilot:veripilot-doctor
```

- `approve`: accept the current stage and continue.
- `"<your feedback>"`: tell VeriPilot what you want changed.

Example:

```text
/veripilot:pilot "Create a budgeting app from requirements.md"
```

For anything else, follow the Agent's interactive prompt.

### Where Outputs Go

VeriPilot writes workflow artifacts to:

```text
VeriPilotWorkspace/<req-id>/
```

`<req-id>` is the request id for each run.

## License

MIT. See [LICENSE](LICENSE).
