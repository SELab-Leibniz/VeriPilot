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
6. 一个已有或准备创建的 HarmonyOS 项目目录

### 安装 DevEco Studio

从华为开发者网站安装 DevEco Studio，注册开发者账号并下载好模拟器。

安装后，后面的自检命令会尝试发现 DevEco Studio。

### 安装 DevEco CLI

在系统终端里运行：

```sh
npm install -g @deveco/deveco-cli@latest
devecocli --version
```

Windows PowerShell 如果提示 `npm.ps1` 找不到 `npm-cli.js`，请改用：

```powershell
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

在 Claude Code 中打开你的 HarmonyOS 项目目录，或者打开一个准备用来创建项目的空目录。

然后运行：

```text
/veripilot:pilot "请从空文件夹创建一个待办 App，包含增加和删除任务功能"
```

默认情况下，VeriPilot 会把 Claude Code 当前打开的目录当作 HarmonyOS 项目目录。

如果当前目录是空目录，VeriPilot 会尝试通过已安装的 DevEco CLI adapter 进入项目创建流程。
如果当前目录已经是 HarmonyOS 项目，VeriPilot 会在这个项目里逐步完成需求。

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
6. An existing or empty HarmonyOS project directory

### Install DevEco Studio

Install DevEco Studio from Huawei Developer, and register your developer account and download the emulator first.

After installation, the doctor command below will try to discover DevEco Studio.

### Install DevEco CLI

Run this in your system terminal:

```sh
npm install -g @deveco/deveco-cli@latest
devecocli --version
```

If Windows PowerShell reports that `npm.ps1` cannot find `npm-cli.js`, use:

```powershell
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

Open your HarmonyOS project directory in Claude Code, or open an empty directory where you want a new project to be created.

Then run:

```text
/veripilot:pilot "Create a todo app from an empty folder, with add and delete task features"
```

By default, VeriPilot uses the current Claude Code project directory as the HarmonyOS project directory.

If the current directory is empty, VeriPilot will try to enter the project creation flow through the installed DevEco CLI adapter.
If the current directory is already a HarmonyOS project, VeriPilot will work in that project milestone by milestone.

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
