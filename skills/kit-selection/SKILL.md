---
name: kit-selection
description: HarmonyOS Kit 两级选型：先用 VeriKit 检索器从 100 个 Kit 召回候选，再由 LLM 结合需求语义终选；五条硬规则决定何时必须停下来问用户。当需要为某个功能点决定"该用哪些 Kit、读哪些参考文档"时加载本技能（/select 命令与 /dev 管线的选型阶段都用它）。
---

# Kit 选型（两级：检索召回 + 语义终选）

## 为什么要两级

HarmonyOS SDK 有 100 个 Kit。一个功能描述往往同时命中好几个——"本地通知"会
命中 notification / ringtone / push / live-view，纯关键词检索分不开；纯靠模型
记忆又容易编造 API。所以拆成两级：

1. **召回**（确定性、毫秒级）：VeriKit 的 BM25 排序器对全部 Kit 打分，给出
   top-10 候选和命中的**组合配方**（recipe——经过实际工程验证的多 Kit 搭配，
   例如"带跳转的本地通知 = notification-kit + ability-kit"）。
2. **终选**（语义判断）：读候选 Kit 的功能描述，结合需求原文和工程上下文挑出
   真正需要的最小集合。拿不准时由五条硬规则兜底——命中任何一条就停下来问
   用户，而不是猜。

已知事实：BM25 第一名经常是错的（词面巧合），所以终选以语义为准，但每个弃选
都要给理由，便于日后复盘检索质量。

## 输入 / 输出

- 输入：**一个**功能点的描述与验收标准。多个功能点逐个独立跑，不要混在一起选。
- 输出：`kit-map.md` 中该功能点的一段（格式见文末）。

## 第一步：召回（必跑，禁止跳过或凭记忆选 Kit）

```
node lib/verikit-command.js route --task "<功能一句话>" --top 10 --compose --deep --refs 5
```

VeriKit 是外部前置，不由 VeriPilot 安装。`lib/verikit-command.js` 会按顺序查找：
`VERIKIT_CLI`、同级 `../VeriKit/dist/verikit-cli.js`、以及 PATH 中的 `verikit` 命令。

返回 JSON 用到四个字段：

| 字段 | 含义 |
|------|------|
| `top` | 候选 Kit（分数 + 命中触发词，可看出"为什么被召回"） |
| `compositions` | 命中的组合配方；`lifecycle=validated` 表示有真实工程验证 |
| `routing.status` | 检索器自评：`agree` 候选与配方一致 / `conflict` 不一致 / `uncertain` 没把握 |
| `deep_references` | 每个候选 Kit 下与本任务最相关的参考文档（相对路径） |

命令不可用时退回人工查已安装的 VeriKit 插件/技能索引，但必须在输出标注
`recall=unavailable`——不许装作召回过。

## 第二步：语义终选

读召回候选各自的功能描述（优先用已安装 VeriKit 插件里的 `verikit:<kit>` Skill；
本地开发时也可读 `../VeriKit/skills/<kit>/SKILL.md`），
结合需求原文、目标工程已有技术栈、本需求其他功能点已选的 Kit，判定：

- **选定 Kit**：完成该功能实际需要的最小集合；arkui / arkts 这类基础 Kit 入选时
  写明具体用途，不凑数。
- **优先阅读的参考文档**：从 `deep_references` 挑不超过 3 篇直接相关的；文档实体
  由 VeriKit 插件/技能提供，引用前确认存在或在报告里标注 `reference=unavailable`。
- **弃选理由**：召回前三名里没选的，各一句话说明为什么。

## 第三步：配方交叉验证

- 命中 **validated** 配方且与终选一致 → 置信度提升，引用配方 id；
- 与 validated 配方**不一致** → 触发下面的硬规则 3；
- draft（未验证）配方仅作参考，不构成硬规则触发。

## 置信度硬规则（命中任意一条就问用户）

1. `routing.status = uncertain`；
2. 召回第一、二名分数差 < 0.1，且没有配方佐证；
3. 终选结论与某条 **validated** 配方冲突；
4. 涉及敏感能力：支付 / 账号 / 定位 / 蓝牙 / 通讯录 / 推送 / 后台常驻 / 签名证书；
5. 选定 Kit 的本地参考文档缺失、API 版本与工程 SDK 不匹配、或所需权限无法确认。

问用户时给三个选项：① 终选结果（默认推荐）② 召回/配方给出的不同方案 ③ 用户
自定。若调用方声明了 `--auto`（全自动模式）：按"validated 配方 > 终选 > 召回
第一名"的优先级自决，并把决策与理由逐条写入该需求目录的 `assumptions.md` 留痕。
没有命中任何规则 → 自动通过（auto-pass）。

## 输出格式（kit-map.md 中的一段）

```markdown
## SR-2 商品收藏本地持久化
- **选定**: arkdata（preferences 持久化收藏ID集合）, arkui（收藏按钮/列表页状态）
- **references**:
  - arkdata: 通过用户首选项实现数据持久化(ArkTS).md
- **弃选**: core-file-kit（无需文件级IO）, asset-store-kit（非敏感数据）
- **recipe**: local-persistence (validated, 一致)
- **置信度**: auto-pass（无硬规则触发）
  <!-- 或: ask-human: rule-3 与 validated 配方 X 冲突，--auto 自决采终选 -->
```

置信度一栏**必须写明触发因子或 auto-pass**，禁止裸写 high / medium / low。

落盘后推进状态机（用固化脚本，不要现场手写）：
`node lib/state.js advance <需求目录> S3 done --input <需求目录>/kit-map.md`
