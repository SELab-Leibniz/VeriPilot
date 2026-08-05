---
name: sr-decomposition
skill_trace_rule: "When this skill is actually used, record node lib/pilot-evidence.js skill-call with --skill sr-decomposition plus --milestone, --sr/subtask if known, --turn-id or --turn-index, --agent, --phase plan_loop, --reason, --input, --output."
description: 需求分解：把一句话需求或一份现成需求文档，拆成一组"可以独立实现、独立验收"的功能点清单（SR 清单），每条带验收标准和依赖顺序。/dev 管线的需求分解阶段用它；这是后续选型、开发、验收的粒度基础。
---

# 需求分解（一句话 / 需求文档 → 功能点清单）

## 为什么要分解

"做一个商城"选不出 Kit、也没法验收；"扫码核销"才可以。分解的目的就是把输入
变成一组粒度合适的**功能点**——本仓库称为 **SR**（System Requirement）。每条
SR 必须可以单独实现、单独验收、失败不连坐。后面的 Kit 选型按 SR 逐条做，开发
按 SR 逐片做，验收按 SR 逐条回填。

两种输入走不同路径：

- **只有一句话**（新建工程，或给现有工程加功能）→ 走「路径一：分解」；
- **用户给了现成需求文档** → 走「路径二：抽取」——文档是唯一事实来源，只许
  从中抽取，不许替用户发明需求。

## 输入 / 输出

- 输入：`IR.md`（登记的需求原文），或用户需求文档的路径。
- 可选输入：milestone 打包粒度 `granularity=coarse|normal|fine`。它只决定已拆出的 SR 如何分组成 milestones，不决定 SR 本身拆多细。如果调用方未指定，SR 清单先按独立实现/独立验收原则稳定生成，再由 plan_loop 给出三选一 milestone 选项；`--auto` 时采用推荐项。
- 输出：`SR.md`；走文档抽取时另产 `assumptions.md`（推断留痕，见下）。
  写盘规则：先写 `.tmp`，校验后改名——半成品文件不许冒充成品。

## SR 拆解与 Milestone 粒度

SR 拆解和 milestone 粒度是两层不同决策：

- **SR 拆解**：从需求中识别可独立实现、独立验收的功能点。无论用户选择 coarse/normal/fine，都不能把两个无法独立验收的碎片拆成 SR，也不能把两个应该独立验收的能力强行合成一条 SR。
- **Milestone 粒度**：在 SR 清单确定之后，把所有 SR 分成多少个 milestones 来完成。粒度越粗，milestone 越少，每个 milestone 包含的 SR 越多；粒度越细，milestone 越多，每个 milestone 包含的 SR 越少。

如果调用方指定颗粒度，必须在 `SR.md` 文首或文末写出 `Milestone 粒度` 和 `选择理由`，让用户知道系统为什么这样打包 SR 到 milestones。

如果调用方未指定颗粒度，先完成 SR 清单草案，再基于 SR 数量、依赖关系、风险、外部依赖、跨模块影响、共享组件和用户打扰成本生成三个 milestone 打包选项，并给推荐项加“（推荐）”：

- `coarse`: milestone 数量更少，每个 milestone 包含更多 SR。适合低风险、强相关、共享页面/数据状态的 SR；风险是返工影响范围更大。
- `normal`: 默认；按依赖、风险、共享组件和验收成本适中分组。
- `fine`: milestone 数量更多，每个 milestone 包含更少 SR。适合高风险、外部依赖多、敏感权限、跨模块或用户希望频繁确认的需求；风险是 gate 和证据数量增加。

示例：

```text
请选择 milestone 粒度（决定已拆出的 SR 如何分组成 milestones，不改变 SR 清单本身）:
1. normal（推荐）: 按依赖/风险适中分组，每个 milestone 包含一组相关 SR
2. coarse: milestone 更少，每个 milestone 包含更多 SR，确认次数更少
3. fine: milestone 更多，每个 milestone 包含更少 SR，便于逐步验收

推荐理由:
- 当前 SR 清单低风险、无外部服务依赖；normal 能兼顾验收清晰和低打扰。
```

非 `--auto` 下先展示 SR 清单草案和 milestone 粒度选项，等待用户选择后再最终写入 `SR.md` 的 `建议 Milestone`/排序说明，并生成 `PilotPlan.md`/`relations.json`。`--auto` 下直接采用推荐项，并在 `assumptions.md` 记录：

```text
auto_selected_recommended_milestone_granularity: normal
reason: ...
```

Also write the machine-checkable choice artifact before selection_loop:

```powershell
node lib/pilot-evidence.js granularity-choice VeriPilotWorkspace/<req-id> --mode auto --selected normal --recommended normal --reason "..."
```

For non-auto mode, use `--mode user` after the user chooses one of the three
milestone granularity options. `pilot-readiness.js --phase selection` treats a missing or
mismatched artifact as a blocker.

推荐规则：

- 推荐 `coarse`: 多个 SR 强相关、低风险、同一页面/同一数据状态、无敏感权限，放进同一 milestone 不会降低验收清晰度。
- 推荐 `normal`: 默认推荐；SR 数量少到中等，风险中低，按依赖和共享组件自然分组。
- 推荐 `fine`: SR 高风险、跨模块、外部依赖、敏感权限、历史失败点、或用户明确希望频繁确认。

颗粒度不能覆盖基本原则：每条 SR 仍必须有清晰验收标准、依赖、优先级和外部条件。若用户要求 `coarse` 但某些 SR 有强依赖或高风险，应拆到不同 milestone 并说明理由；若用户要求 `fine` 但某些 SR 无法独立形成 milestone 证据，可合并到同一 milestone 并说明理由。

## SR 条目格式（SR.md）

```markdown
## SR-1 <标题>
- **描述**: <一句话，动词开头，单一职责>
- **验收标准**: <可观察、可取证的判定，逐条编号；写明预期验收级别:
    build-packaged（构建产出 HAP，不隐含签名）/ install-accepted（设备接受安装）/ runtime-verified（运行取证）>
- **依赖**: <SR-x 或 无>
- **优先级**: P1/P2（离线可验证的排前面，依赖外部服务/真机的排后面）
- **外部条件**: <AGC 配置 / 真机 / 模拟器 / 无>
（文档抽取时额外）- **来源**: ⇐ 文档 §x.y（原文直接给出）或 derived（推断，见 assumptions.md #n）
```

文末附两段：**非功能约束**（性能/离线/安全要求）、**范围外声明**（明确这次不做什么）。
文末还应附一段 **拆解与排序说明**，总结 SR 拆解原则、milestone 粒度选择、依赖关系、相关性、包含关系和优先级排序理由，供 `/veripilot:pilot` 生成 `PilotPlan.md` 和 `relations.json` 时直接继承。

关系术语必须精确：

- `contains`: milestone 包含 SR，属于范围归属。
- `requires`: 真硬依赖；不完成 A，B 无法实现或无法验收。
- `sequenced_after`: 为了审阅、演示、降低返工而建议排序，但不是硬依赖。
- `validates_after`: B 的验收最好覆盖 A 之后的状态，但 B 实现本身不依赖 A。
- `shares_component`: 两个 SR/milestone 影响同一文件、组件或状态，属于冲突风险。
- `related_to`: 业务相关但不约束顺序。

不要把“先做 A 再做 B 更顺手”“有测试数据后更好演示”“同改一个组件”写成 `requires`。

## 路径一：一句话分解

1. 切分独立功能点：太粗（"做个商城"）就拆，太细（"加个按钮"）就并入所属功能。
   典型一句话拆出 1–5 条 SR。
2. **给现有工程加功能时，先读工程再分解**：看 build-profile.json5 的模块结构、
   已有页面和路由，在 SR 描述里写明挂接点（落在哪个模块、哪个页面入口）。范围
   严格限定增量，不顺手重构存量代码。实际效果示例：花店收藏夹需求分解时发现
   数据层已是存量代码，SR 自动收窄成"列表页 + 入口"两件真正缺的事。
3. 验收标准写"用户可观察的行为 + 取证方式"（约定的日志标记、文件存在、构建
   通过），不写实现细节。
4. 按依赖排序：先做离线可验证的，外部依赖（AGC、真机能力）靠后并标明外部条件。
5. 输出关系留痕：写明哪些 SR 互相依赖、哪些 SR 只是相关但可并行、哪些 SR 建议合并到同一 milestone，以及为什么这样排序。

## 路径二：文档抽取（只抽取，不创造）

1. 逐章节映射：文档里的每个功能条目对应一条 SR，并标注章节引用（`⇐ 文档 §x.y`），
   方便回查。
2. 验收标准**逐字照搬**文档的验收清单；文档没写验收的功能，按其描述推导一个
   最小验收口径，并标 `derived`（见下）。
3. **derived 标注规则**（防止把推断包装成用户的原话）：以下信息只要不是文档
   原文直接给出、而是推断出来的，一律在 SR 条目标 `derived`，并在
   `assumptions.md` 逐条登记推断内容、依据、风险：
   - 文件落点 / 模块归属；权限串；Kit 倾向；验收口径；数据结构键名。
   交互模式下 derived 项必须请用户确认；`--auto`（全自动）模式下记录后继续，
   但绝不允许混进"逐字照搬"里不留痕。
4. 文档与工程现状冲突（比如文档要求的模块不存在）→ 记一条 derived 假设，按
   工程现状调整并写明理由。

## 人工确认点

SR.md 完成后**停下来等用户确认**（增删改条目）后再进入选型。`--auto` 模式跳过
等待，但要在 assumptions.md 记一条"SR 清单未经人工确认，按分解结果继续"。
