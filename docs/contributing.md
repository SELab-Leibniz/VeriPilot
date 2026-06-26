# 贡献与维护约定

## 回归红线

改动 `agents/ commands/ skills/ lib/ docs/ tests/` 任何内容后，必须保持：

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File tests/framework-test.ps1
# → framework-test: ALL PASS
```

核心回归以 `framework-test` 为准。构建、签名和运行验收属于外部 adapter，不作为
当前核心仓库红线。

## Pilot 协议红线

- `relations.json` 是机器关系 SSOT：硬依赖只用 `requires`，共享文件/演示顺序/验收顺序只能写软边。
- PRD §2 文件映射必须是机器可读表格；每个 SR 行在文件列直接写真实项目相对路径，bullet list 不算。
- milestone QA 证据类别不能伪造：阶段总结、静态门禁、测试结果、真实 APP 截图或外部 adapter 产物都要按来源标注；`visual-deferral` 只表示视觉验收债务。
- 真实使用 Skill 时必须通过 `pilot-evidence.js skill-call` 留痕；没有使用 Skill 的回合不要伪造记录。
- 改 `docs/diagrams/build_workflow.py` 后重新生成 `workflow.drawio` 和 `workflow.svg`。

## 外部依赖边界

- VeriPilot 核心只发布自己的 `agents/ commands/ skills/ lib/ templates/ docs/`。
- VeriKit、DevEco Studio、HarmonyOS SDK 工具和示例工程均由用户独立安装或维护；
  本仓库的 setup 不下载、不 patch、不 vendor 它们。
- 对 VeriKit 的 Kit、reference、recipe 变更应回到 VeriKit 仓库维护；对示例工程的
  改动应留在对应外部工程，不以本仓库补丁形式分发。

## Claude 资产双份一致性

`agents/ commands/ skills/` 是发布源；`.claude/` 是本机注册态，不入库。插件安装或
外部注册器负责同步。

## PowerShell 5.1 三个坑（已踩过，勿再踩）

1. `.ps1` 文件内容 ASCII-only——5.1 把无 BOM UTF-8 当 ANSI，中文字符串会破坏解析
2. 读写 JSON 时显式使用 UTF-8，避免 Windows PowerShell 5.1 编码歧义
3. 行尾：`.gitattributes` 已设 `* -text`，发布资产和脚本不要做无意义换行改写

## 文档结构

- `docs/` 根 = 用户文档（getting-started/commands/architecture/workspace-spec/app-runtime-evidence/本文）
- `docs/history/`（本地目录，不入库）= 内部实施记录归档
- 机器特定路径（具体盘符/用户名）不得进入用户文档——一律表述为 doctor 动态检测
