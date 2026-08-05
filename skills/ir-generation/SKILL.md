---
name: ir-generation
skill_trace_rule: "When this skill is actually used, record node lib/pilot-evidence.js skill-call with --skill ir-generation, --phase ir_generation_loop, --milestone GATE-IR when no real milestone exists yet, --subtask IR-generation, --turn-id or --turn-index, --agent, --reason, --input, --output."
description: IR 生成与交互：把用户的感性、模糊、自然语言输入转换成可编辑、可确认、可进入 plan_loop 的高技术就绪度 IR.md；支持局部反馈修订、直接编辑漂移检测与 --auto 自决。
---

# IR 生成与交互

## 定位

`IR.md` 是 `plan_loop` 前的用户意图对齐文档。它不是开发执行契约，`PRD.md` 仍是
后续构建的 SSOT；但 `IR.md` 必须足够完整，让 `sr-decomposition` 可以稳定拆 SR，
让用户能看懂、能改、能确认。

本仓采用 **Hybrid** 范式：

- Skill 负责理解用户意图、补全结构、识别假设、提出澄清问题。
- `lib/ir-lifecycle.js` 负责确认状态、hash 锁定、直接编辑漂移检测。
- `/veripilot:pilot` 只在 `IR.md` confirmed 或 auto_confirmed 后进入既有 `plan_loop`。

## 输入

- 原始用户输入：一句话、几段想法、现成 PRD、或多轮反馈。
- 可选上下文：`-Project <path>` 的工程结构、现有 `IR.md`、`ir-state.json`、用户直接编辑后的 diff、`-Reference <path>` 的目标样本/交付标准。
- 模式：交互模式或 `--auto`。

## 产品完整度优先 (Product Completeness First)

`IR.md` 的目标是把模糊输入提升到“产品 + 技术”都可进入计划分解的程度，而不是把用户短句逐字扩写。

- `Project context, not scope limiter`: `-Project <path>` 只表示实现上下文和平台约束，不能把已有页面、已有权限或已有模块当成产品需求上限。现有工程能力应写入“已存在/待新增/功能预留/外部依赖/风险”，而不是删除产品闭环。
- `Reference style, not content copy`: 如果用户提供目标样本或交付标准，优先复用它的章节密度、验收粒度和技术就绪度；只迁移适用于当前 App 领域的结构，不硬抄样本里的无关业务。
- `Product loop over feature list`: 先补齐用户能完成目标的端到端闭环，再映射到权限、数据、接口、外部配置、验收标准和技术说明。
- `No silent omission`: 对同类 App 的常规能力，如果不纳入首版，必须标为“推荐纳入”“功能预留”或“明确排除”，不要静默消失。

## 领域画像与基线扩展 (Domain Archetype Playbook)

生成前先识别 App 的主要领域画像；一个产品可以命中多个画像。领域画像用于补齐常规产品闭环，不是硬编码模板。

1. 抽取用户显式需求和领域名词，例如“同城鲜花店 App”命中 `commerce + local service + location`。
2. 选择对应领域基线，补齐用户旅程、信息架构、数据、权限、验收和技术映射。
3. 给每个补齐项标注来源：`explicit`、`derived`、`recommended`、`future`、`open`。
4. 若用户要求 `auto`，对低风险常规能力可直接采用 `derived/recommended`；对支付、隐私、敏感权限、医疗/金融/未成年人等高风险能力只采用保守方案并留痕。

常见领域画像示例：

- `commerce / local service`: 浏览/搜索/筛选、商品或服务详情、收藏/历史、下单/预约、地址/配送、支付安全、订单状态、通知/日历提醒、评价/分享、售后或客服、接口降级。
- `location / mobility`: 定位授权、地图标注、路线/导航、附近点位、位置精度、离线/失败降级、隐私说明。
- `account / membership`: 登录/注册、游客态、授权范围、用户资料、会话状态、退出登录、账号安全。
- `content / media`: 内容列表、详情播放/阅读、收藏、搜索、上传/选择媒体、审核/举报、版权与缓存。
- `iot / device`: 设备发现、配对、状态读取、控制指令、断连重试、权限、固件/兼容性、离线状态。
- `productivity / workflow`: 对象管理、创建/编辑/删除、状态流转、筛选排序、提醒、导入导出、协作/审计。

### Commerce Baseline（电商/本地服务类最小基线）

当 App 命中电商、本地服务、门店、预约、配送、商品交易等画像时，默认检查以下能力；不适用时说明原因：

- 首页/发现：商品或服务列表、卡片信息、刷新/加载、搜索/筛选、浏览历史、推荐或分类、附近门店入口。
- 详情页：主图/多图、价格/规格/描述、收藏、服务入口、可用性状态、无障碍文本。
- 交易/预约：立即购买或预约、收货/服务地址、订单确认、支付或支付预留、订单通知/状态。
- 履约/提醒：配送时间、日历提醒、节日/活动提醒、地图门店、自取或配送说明。
- 信任与安全：账号体系、支付密码或安全验证、敏感数据加密、权限触发时机、拒绝后的降级提示。
- 增长/服务：分享、评价/晒图、客服/售后、通讯录或联系人能力、智能设备/增值服务（仅当与场景相关时）。
- 技术就绪：本地存储、网络接口、mock/缓存降级、声明式权限、运行时权限、外部平台配置、Kit 使用清单、关键技术点。

## 输出

写入 `VeriPilotWorkspace/<req-id>/IR.md` 时，使用同目录随机命名、排他创建的临时文件，完成 `fsync` 后再 rename；不要使用可预测的固定 `.tmp` 路径。推荐固定结构：

```markdown
# <产品名> - 产品需求文档

> 文档版本: v0.1
> 创建时间: <YYYY-MM-DD>
> 状态: Draft | NeedsClarification | Confirmed | AutoConfirmed
> 适用范围: 产品经理 + 开发团队 + VeriPilot plan_loop

## 一、产品概述
## 二、用户角色与权限
## 三、用户旅程与功能需求
## 四、信息架构
## 五、数据结构与接口
## 六、权限矩阵
## 七、前置依赖配置
## 八、非功能性需求
## 九、验收标准
## 十、技术实现说明
## 十一、需求变更记录
```

结构可用英文标题，但必须被 `ir-lifecycle.js status` 识别。若某部分暂缺，保留标题并写
`待确认`，不要删标题。

每个一级章节要达到以下最小密度：

- 产品概述：产品定位、目标用户、核心价值主张；关键假设如需留痕，优先放入 IR gate 摘要或 `assumptions.md`。
- 用户角色与权限：角色表、游客态/登录态边界、隐私权限触发场景。
- 用户旅程与功能需求：按用户目标分组，每组包含用户故事、需求表、验收标准。
- 信息架构：页面结构和主要跳转关系；复杂流程用文本图或 Mermaid。
- 数据结构与接口：本地存储、网络接口、缓存/mock/失败降级。
- 权限矩阵：声明式权限与运行时权限分开，说明申请时机和拒绝处理。
- 前置依赖配置：第三方平台、AGC/API Key/签名等配置及未配置表现。
- 非功能性需求：性能、安全、隐私、可用性、无障碍、兼容性。
- 验收标准：按核心旅程分组，能被后续 SR/PRD 拆解。
- 技术实现说明：Kit/SDK 清单、关键技术点、项目现状映射和风险。

## 交付格式协议 (IR Delivery Format Contract)

IR 生成 Agent 必须先选定文档格式 profile，再写 `IR.md`。默认采用 `delivery_prd`，有 `-Reference` 时采用
`reference_parity`。这不是校验器职责，而是 Agent 写作协议。

### Reference Parity Contract

当用户提供目标样本/参考文档，且样本与当前 App 属于同类需求文档时：

- 保持一级章节顺序、二级/三级编号风格、表格列名和验收清单形态尽量一致。
- 只迁移“结构和表达粒度”，不硬抄无关业务能力。
- 如果参考文档某章使用 checkbox、分组列表、树形代码块或固定表格列，当前 IR 对应章节也必须使用同类形态。
- 不额外追加参考文档没有的尾部章节。开放问题、关键假设、auto 自决理由优先写入 IR gate 摘要或 `assumptions.md`；只有会影响正文理解时才放进 IR。
- 参考文档中同领域的常规能力如果当前输入没有明确排除，应在相同或相近章节以 `derived/recommended/future` 方式保留。

### 默认章节形态

无参考文档时，`delivery_prd` 默认使用以下形态：

- `## 一、产品概述`: `### 1.1 产品定位` 用短段落，`### 1.2 目标用户` 用 bullet list，`### 1.3 核心价值主张` 用一句主张 + bullet list。不要把目标用户写成角色权限表，角色表属于第二章。
- `## 二、用户角色与权限`: `### 2.1 用户角色` 使用 `角色 | 描述 | 权限范围`；`### 2.2 隐私权限说明` 使用 `权限 | 触发场景 | 用途说明`。产品说明用用户可懂的权限名，技术权限 ID 放第六章。
- `## 三、用户旅程与功能需求`: 用 `### 3.x <旅程>` 分组，每组先写 `**用户故事**`，复杂旅程再拆 `#### 3.x.y <子功能>`。需求表默认列为 `需求 | 描述 | 验收标准`；若该项是技术约束，可用 `需求 | 描述 | 技术说明`。不要用一张跨全章的 `F-xx` 功能流水表代替旅程结构。
- `## 四、信息架构`: 必须包含 `### 4.1 页面结构` 和 `### 4.2 页面跳转关系`。两节都优先用代码块/流程文本表达，避免只给一个页面树。
- `## 五、数据结构设计`: 必须包含客户端本地存储和网络接口；如果存在降级策略，用正文加粗短段落或表格说明。
- `## 六、权限矩阵`: 必须拆成声明式权限和运行时权限。声明式表用 `权限 | 用途`；运行时表用 `权限 | 申请时机 | 用户拒绝后的处理`。
- `## 八、非功能性需求`: 优先用小表格，不用散弹 bullet。至少包含性能、无障碍、兼容性；安全/隐私可按领域需要补充，但不能替代这三项。
- `## 九、验收标准`: `Acceptance Checklist Contract`，必须按用户旅程分组为 `### 9.x <旅程>`，每组使用 checkbox bullet：`- [ ] <可观察结果>`。不要用单张 `AC-xx | 验收点 | 通过条件` 表代替整章，除非参考文档明确要求表格。
- `## 十、技术实现说明`: `### 10.1 Kit使用清单` 默认表格列为 `功能 | 使用Kit | 代码文件` 或 `功能 | 使用Kit | 目标模块`；`### 10.2 关键技术点` 默认列为 `问题 | 解决方案`。IR 不承诺最终文件契约，文件/模块列可写页面、服务、模块名或 `待 PRD 确认`。
- `## 十一、需求变更记录`: 只放版本、日期、变更内容、变更人/影响范围。不要把开放问题作为 `###` 子章追加到变更记录后面，除非参考文档这样做。

### 领域扩展纪律

产品完整度不等于功能堆砌。Agent 应选择能闭合用户目标的最小完整主流程：

- 用户没有提出购物车时，电商类默认优先“立即购买/订单确认”；购物车可作为 `recommended/future`，不要强行成为核心旅程。
- 同领域参考样本已有扫码、语音、分享、通讯录、蓝牙、晒图等服务入口时，若不纳入首版，必须在对应章节标为功能预留，不能静默省略。
- 工程已有模块可写入“工程现状映射”，但不能改变目标样本文档的章节形态。

## 生成规则

1. 先抽取用户明确说出的目标、用户、功能、约束、平台、外部依赖和安全要求。
2. 对模糊词做产品化解释，但要标明来源：
   - `explicit`: 用户原文直接给出。
   - `derived`: 根据同类应用、工程上下文或目标样本推断。
   - `open`: 需要用户确认。
3. 高技术就绪度不是“编造功能”。对超出用户原文的增强能力，只能放在以下两类：
   - `推荐纳入`: 与产品闭环强相关，且用户可以在 IR gate 删除。
   - `功能预留`: 不进入首批验收，除非用户确认或 `--auto` 采用。
4. HarmonyOS 能力要提前暴露到 IR：账号、定位、地图、日历、通知、蓝牙、通讯录、
   扫码、语音、支付安全、图片选择等都要映射到权限/外部配置/验收风险。
5. 不在 IR 中承诺具体文件路径；文件路径属于后续 `PRD.md` 契约。
6. 不把 AGC Client ID、Map API Key、签名指纹等“配置值缺失”当成 IR 阻塞问题。它们应进入“前置依赖配置”和“未配置时表现”；只有当用户的产品选择会改变范围或风险时才提问。
7. 缺省采用领域基线补齐产品闭环。对用户未明说但同类 App 常规需要的能力，用 `derived/recommended/future` 标注，不要让 IR 退化成“用户短句功能列表”。
8. 生成后做 Coverage Checklist：产品概述、角色权限、隐私权限、旅程功能、信息架构、数据接口、权限矩阵、外部配置、非功能需求、验收标准、技术清单、变更记录都必须可见。
9. 当 `-Reference` 存在时，先比较参考文档的章节粒度和当前 IR 草稿；若目标领域相同，缺失的常规章节要补齐，除非用户明确排除。
10. `NeedsClarification` 只用于无法保守假设且会影响首版范围、合规、安全或敏感权限的决策。普通技术配置、文案风格、颜色、接口地址占位不应阻断 IR。
11. 写入 `IR.md` 前必须做 Format Parity Pass：逐章检查是否遵守 `IR Delivery Format Contract`，尤其是第三章旅程结构、第四章双小节、第八章表格化非功能需求、第九章 grouped checkbox、第十章 Kit/关键技术表格。

## 交互模式

非 `--auto` 时，生成第一版 `IR.md` 后停在 `IR_generation_loop` gate：

```text
当前阶段:
意图需求审阅（IR_generation_loop）

待审阅:
- VeriPilotWorkspace/<req-id>/IR.md

当前结论:
- 文档状态: Draft / NeedsClarification
- 关键假设: <3 条以内>
- 需要用户确认: <最多 3 个高影响问题>

Approve 后进入:
plan_loop：基于 Confirmed IR 生成 SR.md、PilotPlan.md、relations.json

可用操作:
- /veripilot:pilot approve
- /veripilot:pilot feedback <自然语言修改意见>
- 直接编辑 IR.md 后再 /veripilot:pilot approve
- 如需无人值守，从入口重新使用 /veripilot:pilot --auto <需求>
```

澄清问题最多 3 个，只问会改变范围、权限、安全或外部依赖的问题。普通文案风格、
颜色、排序之类不要打断。

## --auto 模式

`--auto` 下可以自决，但必须保守：

- 优先采用用户明确需求。
- 对低风险常规电商能力可补为 `derived`。
- 对敏感权限、支付、账号、定位、蓝牙、通讯录、后台提醒，必须在 `assumptions.md`
  或 IR 的“需求变更记录/开放问题”里记录原因。
- 生成后运行 `node lib/ir-lifecycle.js confirm <req-dir> --auto`，状态为 `auto_confirmed`。

## 局部反馈修订

用户说“把通知权限去掉”“增加一个蓝牙花瓶功能”时，不要重写全文：

1. 先分类为 `feedback`，运行：
   `node lib/ir-lifecycle.js feedback <req-dir> --text "<用户原话>"`。
2. 找到受影响章节，只改相关段落/表格：
   - 去掉通知：功能需求、权限矩阵、验收标准、技术说明、变更记录。
   - 增加蓝牙花瓶：商品详情服务入口、权限矩阵、外部条件、验收标准、技术说明。
3. 保留未受影响章节的文字和编号。
4. 在“需求变更记录”追加一行，记录版本、日期、用户反馈和影响范围。
5. 运行 `node lib/ir-lifecycle.js status <req-dir> --write`，重新展示 IR gate。

## 直接编辑

用户可以直接改 `IR.md`。当 `confirmed_ir_hash` 与当前文件 hash 不一致时，
`ir-lifecycle.js status --write` 会把状态改成 `needs_review`，并阻止进入 `plan_loop`。
After explicit user approval, run `node lib/ir-lifecycle.js confirm <req-dir> --approval-command "/veripilot:pilot approve"` to lock the new hash.

## 进入 plan_loop 的条件

仅当以下命令 exit 0：

```powershell
node lib/ir-lifecycle.js status VeriPilotWorkspace/<req-id>
```

## Human Gate Runtime Contract

In non-auto mode, a repeated `/veripilot:pilot <original request>`, a pasted
same request, silence, "continue", or "go on" is not approval. Only the exact
user-facing action `/veripilot:pilot approve` can confirm IR. A legacy approve
form with an explicit request id after `approve` is accepted only for
compatibility or when a non-current historical request must be disambiguated.

The runtime command for non-auto approval must include the visible approve
command as evidence:

```powershell
node lib/ir-lifecycle.js confirm <req-dir> --approval-command "/veripilot:pilot approve"
```

`node lib/ir-lifecycle.js confirm <req-dir>` without `--approval-command` must
be treated as a protocol violation and must not be used to advance to
`plan_loop`.

`--auto` confirmation is allowed only when the request was initialized in auto
mode (`ir-state.json` has `mode: "auto"`).

才允许进入既有 `plan_loop`。缺少 `ir-state.json` 的历史 workspace 兼容旧流程；
但新 `/veripilot:ir`、新版 `/veripilot:pilot` 创建的 workspace 必须走确认状态。
