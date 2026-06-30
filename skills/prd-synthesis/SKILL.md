---
name: prd-synthesis
skill_trace_rule: "When this skill is actually used, record node lib/pilot-evidence.js skill-call with --skill prd-synthesis, --phase contract_loop, --milestone if known, --sr/subtask if scoped, --turn-id or --turn-index, --agent, --reason, --input, --output."
description: PRD 合成与契约校验：把功能点清单（SR.md）和选型结果（kit-map.md）固化成结构化 PRD.md。PRD 是后续写代码和验收的唯一事实来源；四项必备要素由脚本机械校验，缺一不过。
---

# PRD 合成（功能点 + 选型 -> 开发契约）

## 目的

写代码的 agent 不应临场决定文件名、数据键、权限或验收口径。PRD.md 必须在改工程代码前把这些决定固化下来，build/verify 阶段只按 PRD 执行。

输出 `PRD.md` 时先写 `.tmp`，运行 `node lib/contract-check.js <PRD.md.tmp> --sr <SR.md>` 全 PASS 后才改名为正式文件。

## 固定结构

```markdown
# PRD — <需求名>（<需求编号>）

## 1. 概述
一段话 + 目标工程 + 需求来源。

## 2. 功能与 Kit 映射表
| SR | 功能 | Kit(s) | 必须产出的文件 |
|---|---|---|---|
| SR-1 | <功能> | <Kit> | entry/src/main/ets/pages/Index.ets |

## 3. 数据结构与键名
每个要持久化/传递的数据：结构定义 + 精确键名。

## 4. 权限矩阵
无

## 5. 页面/路由与模块落点
新增页面放在哪个模块、路由注册在哪、包依赖是否需要加。

## 6. 验收清单
| SR | 验收标准（逐字镜像 SR.md） | 验收级别 | 取证方式 |
|---|---|---|---|
| SR-1 | <标准 + PRDCHECK 标记> | static/build/runtime | <证据> |

## 7. 写法红线
本工程必须遵守的代码约定。

## 8. 外部配置占位
AGC / API Key / 真机能力等暂不可用项的兜底方案；没有就写“无”。
```

标题必须保留契约关键词：`功能与 Kit 映射表`、`数据结构与键名`、`权限矩阵`、`验收清单`。英文标题也可使用 `Feature Kit Mapping Table`、`Data Structures And Keys`、`Permission Matrix`、`Acceptance Checklist`。

## §2 文件映射表协议

§2 是 build/QA 的机器可读契约，不是给人看的自由文本。

- 必须是 Markdown 表格。
- 表头必须包含 `SR` 列。
- 表头必须包含一个文件列，允许的列名是：`必须产出的文件`、`目标文件`、`映射文件`、`Must output files`、`Target file`、`Mapped files`、`Output files`。
- 每个 SR 行必须在文件列中直接写真实项目相对路径，例如 `entry/src/main/ets/pages/Index.ets`。
- 可以在表格外补充说明，但 bullet list、段落、总览中的路径不算机器可读映射。
- 同一个 SR 涉及多个文件时，把多个真实路径写在同一文件列中，使用 `<br>`、逗号或空格分隔均可。

错误示例：

```markdown
## 2. 功能与 Kit 映射表
必须产出的文件：
- entry/src/main/ets/pages/Index.ets

| SR | Kit | 实现方式 |
|---|---|---|
| SR-1 | ArkUI | TextInput + Button |
```

正确示例：

```markdown
## 2. 功能与 Kit 映射表
| SR | Kit | 实现方式 | 目标文件 |
|---|---|---|---|
| SR-1 | ArkUI | TextInput + Button | entry/src/main/ets/pages/Index.ets |
```

`contract-check.js` 会在 contract_loop 机械校验该协议；`static-gate.js` 在 QA 只消费表格行中的路径。

## 契约校验

```powershell
node lib/contract-check.js <PRD.md.tmp 路径> --sr <SR.md 路径>
node lib/contract-check.js VeriPilotWorkspace/<req-id>
```

四项要素缺一即 fail：

1. §2 文件映射表：每个 SR 在表格行里有机器可读真实路径。
2. §3 数据结构与键名：有持久化/传递数据时必须给出精确键名。
3. §4 权限矩阵：无新增权限也必须显式写“无”。
4. §6 验收清单：SR 编号与 SR.md 对应，验收文案可追溯，PRDCHECK 标记可被 static gate 消费。

## 用户自带需求文档

对用户文档先做归一化，不改语义：

- 缺失的契约要素从上下文推导补齐，标记 `derived` 并记录到 `assumptions.md`。
- 已有内容不改写语义，只整理成上述结构，方便 build/QA 消费。
- 用户原文路径记录在 §1；有争议以原文为准。
