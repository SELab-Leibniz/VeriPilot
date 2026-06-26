# IR_generation_loop 设计说明

## Repo 扫描结论

VeriPilot 不是传统服务端项目，而是一套 Claude/Codex 资产 + Node 确定性脚本：

- `commands/` 负责 `/veripilot:select`、`/veripilot:dev`、`/veripilot:pilot` 等入口编排。
- `skills/` 负责阶段方法论：`ir-generation`、`sr-decomposition`、`kit-selection`、`prd-synthesis`。
- `lib/` 负责状态机、IR 覆盖检查、契约检查、Pilot gate、QA 与 trace。
- `plan_loop` 存在于 `/veripilot:pilot` 协同协议中，核心产物是 `PilotPlan.md` + `relations.json` + `pilot-state.json`。

现有 `IR.md` 是 S1 登记产物，偏“原文记录”；用户感性输入到高技术就绪需求之间缺少一个可编辑、可确认、可回滚的意图对齐层。

## 范式选择

选择 **范式 C: Hybrid**。

理由：

- 仓库现有复杂语义判断都放在 Skill 中，IR 生成同样需要语义理解、假设标注和交互策略。
- 仓库现有可靠性依靠 `lib/*.js` 脚本，IR 确认、hash 锁定、直接编辑漂移检测应由确定性脚本完成。
- 单纯 Prompt-driven 会把状态、确认和漂移检测藏在对话里；单纯 Skill-driven 又缺少机器可校验的生命周期。

## 路由选择

选择 **方案一：前置级联**。

```
user fuzzy input
  -> IR_generation_loop
  -> IR.md confirmed / auto_confirmed
  -> plan_loop
  -> selection_loop
  -> contract_loop
  -> build_loop
  -> qa_loop
```

不选择“内聚兼容 Stage 0”的原因：

- 当前 `plan_loop` 已经承担 milestone、依赖关系、用户计划审阅、hash 锁定等职责。
- 把模糊需求澄清塞进 `plan_loop` 会扩大已有 gate 的语义，增加 drift 与 rollback 判断复杂度。
- 前置级联在 `pilot-readiness.js --phase plan` 上是硬门禁：如果存在 `IR.md` 或 `ir-state.json`，IR 必须已确认，且 `IR_generation_loop` 的 machine review 必须已 approved。

## 新增产物

- `IR.md`: 高技术就绪意图需求文档，用户可直接编辑。
- `ir-state.json`: `veripilot.ir_state.v1`，记录确认状态、当前 hash、已确认 hash、loop 转换。
- `assumptions.md`: `--auto` 或 derived 推断的留痕。

## 生成质量复盘：目标样本差异

历史复盘中，对一次花店电商 IR 草稿与目标样本 PRD 做差异分析后，发现主要问题不是格式差异，而是生成策略把用户短句和现有工程扫描当成了范围上限。

关键缺口：

- 产品完整度不足：缺少产品定位、目标用户、核心价值主张、角色权限边界和隐私权限触发说明。
- 电商领域闭环不足：缺少商品列表、首页刷新、浏览历史、商品详情、收藏、购买流程、订单通知、支付密码、生物认证预留。
- 找花/本地服务能力不足：缺少扫码、语音搜索、门店地图入口、配送日历、分享、通讯录、晒图评价、蓝牙智能花瓶等服务入口。
- 技术就绪度不足：缺少本地存储、网络接口、缓存/mock 降级、声明式权限与运行时权限拆分、无障碍、兼容性、Kit 使用清单和关键技术点。
- 交互策略过度阻塞：把 AGC Client ID、Map API Key、通知触发策略等配置项当成 `NeedsClarification` 阻塞问题；目标样本更合理的做法是放到“前置依赖配置”和“未配置时表现”。

优化后的策略：

- 引入 `Domain Archetype Playbook`：先识别 App 领域画像，再按领域基线补齐产品闭环。花店 App 命中 `commerce + local service + location + account`，所以必须检查电商、本地配送、地图、账号与提醒的常规能力。
- 明确 `Project context, not scope limiter`：`-Project` 只提供实现上下文和现状映射，不能让已有工程能力缩小产品需求。
- 引入 Coverage Checklist：生成后必须检查产品概述、角色权限、旅程功能、信息架构、数据接口、权限矩阵、外部配置、非功能、验收标准、技术清单和变更记录。
- 降低无效澄清：配置缺失不阻塞 IR；只有会改变首版范围、合规、安全或敏感权限边界的问题才进入 `NeedsClarification`。

本地差异复查可运行：

```powershell
node lib/ir-coverage.js workspace/<req-id> --profile commerce-local --style delivery --target <目标样本PRD.md>
```

该检查器是 deterministic guardrail：它只检查领域覆盖度，不替代 LLM 生成或人工审阅。新增 App 领域时应扩展 profile，而不是把花店样本写成固定模板。

## 生成质量复盘：交付格式差异

对 `workspace/20260620-flower-shop/IR.md` 与目标样本继续比较后，发现新版本已经补齐不少产品内容，但 Agent 协议仍缺少“交付形态”约定：

- 第三章使用 `F-xx` 功能流水表，目标样本使用“用户旅程 -> 子功能 -> 需求/描述/验收标准表”的层级结构。
- 第四章只有页面树，目标样本固定拆为 `4.1 页面结构` 和 `4.2 页面跳转关系`。
- 第八章大量使用 bullet，目标样本使用按性能、无障碍、兼容性分组的小表格。
- 第九章使用单张 `AC-xx | 验收点 | 通过条件` 表，目标样本使用 `9.1 首页浏览`、`9.2 商品详情` 等旅程分组 checkbox。
- 第十章 Kit 表使用 `Kit | 用途 | 优先级`，目标样本使用 `功能 | 使用Kit | 代码文件`，并另有 `关键技术点` 表。
- 第十一章后追加开放问题子章，目标样本在变更记录后结束；开放问题更适合放到 IR gate 摘要或 `assumptions.md`。

因此 IR 生成协议增加 `IR Delivery Format Contract`：

- 默认 `delivery_prd` profile：即使没有目标样本，也按交付级 PRD 的章节形态输出。
- `reference_parity` profile：有目标样本时，保持章节顺序、编号层级、表格列名和验收清单形态一致。
- `Acceptance Checklist Contract`：第九章必须按用户旅程分组，并使用 `- [ ]` checkbox 列表；不得用单张 AC 表代替，除非参考样本明确采用表格。
- `Format Parity Pass`：写入 `IR.md` 前由 Agent 自查第三、四、八、九、十、十一章的形态，不把这件事推给后置校验器。

## 状态语义

| 状态 | 含义 | 是否可进 plan_loop |
|------|------|------------------|
| `draft` | 初稿待审阅 | 否 |
| `needs_clarification` | 存在高影响开放问题 | 否 |
| `confirmed` | 用户确认 | 是 |
| `auto_confirmed` | `--auto` 自决确认 | 是 |
| `needs_review` | 确认后用户直接改了 IR.md | 否 |

## 花店电商 App 验证演示

原始输入：

```text
我想做一个同城鲜花店App，能送货上门，还能在地图上看到分店，快到节日的时候最好能提醒用户。另外，为了省事，支持华为一键登录。界面要好看，安全也有保障。
```

第一轮 `IR_generation_loop` 会生成 Draft，并只问高影响问题：

```text
当前阶段:
意图需求审阅（IR_generation_loop）

当前结论:
- explicit: 同城鲜花电商、送货上门、门店地图、节日提醒、华为一键登录、安全与美观
- derived: 商品列表/详情/下单、订单通知、支付安全、本地缓存、无障碍
- open: 扫码/语音找花、日历提醒、蓝牙智能花瓶是否进入首版

需要确认:
1. 节日提醒采用系统通知、日历，还是两者都保留？
2. 安全范围是否包含 6 位支付密码和生物认证预留？
3. 扫码/语音/蓝牙智能花瓶属于首版能力还是功能预留？
```

用户可以回复：

```text
auto，自主决定
```

系统记录假设后确认 IR：

```text
auto_selected:
- 节日提醒: notification-kit；配送日期: calendar-kit
- 安全: 支付密码 + 生物认证预留
- 扫码/语音纳入找花方式；蓝牙智能花瓶作为商品详情服务入口和外部条件

Loop: IR_generation_loop -> plan_loop
原因: IR.md 已 auto_confirmed，hash 已锁定
下一步: 基于 IR 生成 SR.md、PilotPlan.md、relations.json
```

生成的 `IR.md` 应覆盖目标样本中的交付级内容：产品定位、角色权限、商品浏览、找花方式、商品详情、收藏、购买通知、支付安全、华为登录、门店地图、配送日历、数据结构、权限矩阵、AGC 前置依赖、非功能、验收标准和技术实现说明。

局部反馈示例：

```text
/veripilot:ir feedback 20260620-flower-ir 把通知权限去掉，提醒只走日历
```

系统只修改相关局部：

- 删除订单通知/节日通知相关功能项。
- `权限矩阵` 删除通知权限，保留日历权限。
- `验收标准` 删除通知发送验收，保留添加日历验收。
- `技术实现说明` 删除 notification-kit，保留 calendar-kit。
- `需求变更记录` 追加一行。

直接编辑 `IR.md` 后，`ir-lifecycle.js status --write` 会检测 hash drift，状态变为 `needs_review`；再次 `/veripilot:ir approve` 后锁定新 hash。
