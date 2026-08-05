# Workspace Markdown Templates

这些模板用于人工起草或修订 `workspace/<req-id>/` 下的 Markdown 产物。模板本身不是运行时状态文件，也不替代 `lib/` 中的确定性校验脚本。

## 设计边界

- Markdown 模板只覆盖人需要阅读和修改的协同产物：`IR.md`、`SR.md`、`PilotPlan.md`、`PRD.md`、`prd-status.md` 以及 `artifacts/` 下可手写的 Markdown 证据。
- 机器状态和关系图不做 Markdown 模板：`ir-state.json`、`state.json`、`pilot-state.json`、`relations.json` 继续由脚本初始化、写入和校验。
- 模板使用 `{{PLACEHOLDER}}` 占位符。未替换占位符的文件不应进入正式 gate；特别是 `{{TARGET_FILE}}` 和 `{{PRDCHECK_MARK}}` 不会被当成真实路径或取证锚点。
- 正式产物使用同目录随机命名、排他创建的临时文件，`fsync` 后 rename。不要使用可预测的固定 `.tmp` 路径；半写文件和模板草稿不能冒充已完成产物。

## 使用顺序

1. 从 `templates/workspace/` 复制需要的模板到 `workspace/<req-id>/` 的同名文件。
2. 替换所有 `{{...}}` 占位符；PRD 中的文件路径必须是真实项目相对路径。
3. 保留机器依赖的标题、表格列名、`SR-x`、`Mx`、`*_OK` 形态。
4. 为 `PilotPlan.md` 同步生成或修订 `relations.json`，再运行关系校验。
5. 进入下一阶段前运行对应校验命令。

## 模板清单

| 模板 | 目标文件 | 主要读者 | 必须保留的契约 |
|---|---|---|---|
| `request-readme.md` | `README.md` | 用户、status/resume 场景 | `veripilot.workspace_readme.v1`；只做导航索引，不替代 SSOT |
| `IR.md` | `IR.md` | 用户、`ir-lifecycle.js`、`plan_loop` | 十一章交付结构；状态字段；变更记录 |
| `SR.md` | `SR.md` | 用户、`selection_loop`、`contract-check.js` | `## SR-1` 形态；描述/验收/依赖/优先级/外部条件 |
| `PilotPlan.md` | `PilotPlan.md` | 用户、`pilot-check.js`、`pilot-flow.js` | `### M1: ...` 形态；milestone 中显式引用 `SR-x`；不写 hash |
| `PRD.md` | `PRD.md` | builder、`contract-check.js`、`static-gate.js` | `功能与 Kit 映射表`、`数据结构与键名`、`权限矩阵`、`验收清单`；§2 机器可读文件映射表；§6 PRDCHECK |
| `prd-status.md` | `prd-status.md` | verify、`pilot-qa.js`、用户 | 逐 SR 镜像 PRD §6；三级验收状态与证据 |
| `artifacts/*.md` | `artifacts/` 下证据文档 | `pilot-qa.js`、用户 | 文件名和内容类别匹配 evidence class；优先用 `pilot-evidence.js` 生成 |

## 关键占位符

| 占位符 | 含义 |
|---|---|
| `{{REQ_ID}}` | `YYYYMMDD-<slug>` 形式的需求编号 |
| `{{REQ_NAME}}` | 需求名或产品名 |
| `{{PROJECT_PATH}}` | 目标 HarmonyOS 工程路径 |
| `{{DATE}}` | `YYYY-MM-DD` |
| `{{GENERATED_AT}}` | ISO-8601 时间戳 |
| `{{GRANULARITY}}` | `coarse`、`normal` 或 `fine`；表示 milestone 打包粒度，不表示 SR 拆解粗细 |
| `{{GRANULARITY_SOURCE}}` | `user_provided_arg`、`user_selected_recommended`、`user_selected_non_recommended` 或 `auto_selected_recommended` |
| `{{MILESTONE_ID}}` | `M1`、`M2` 等 |
| `{{MILESTONE_ID_LOWER}}` | `m1`、`m2` 等，用于 non-human artifact 文件名；人工确认证据用 `milestone-m1-*`，IR gate 用 `gate-ir-*` |
| `{{SR_ID}}` | `SR-1`、`SR-2` 等 |
| `{{TARGET_FILE}}` | 真实项目相对路径，例如 `entry/src/main/ets/pages/Index.ets` |
| `{{PRDCHECK_MARK}}` | 形如 `FAVORITES_LIST_OK` 的源码取证锚点 |
| `{{KIT_NAME}}` | 选定 Kit 名称，例如 `arkui`、`arkdata` |
| `{{DEPENDENCY_MILESTONES_OR_NONE}}` | 真硬依赖 milestone；无硬依赖时写 `none` |
| `{{SOFT_SEQUENCE_MILESTONES_OR_NONE}}` | 软排序 milestone；无软顺序时写 `none` |
| `{{VALIDATION_ORDER_MILESTONES_OR_NONE}}` | 验收建议顺序 milestone；无则写 `none` |
| `{{SHARED_COMPONENT_MILESTONES_OR_NONE}}` | 共享组件/文件的 milestone；无则写 `none` |
| `{{RELATED_MILESTONES_OR_NONE}}` | 业务相关但不约束顺序的 milestone；无则写 `none` |

## 机器契约

### IR.md

- `ir-lifecycle.js` 只检查结构、状态和 hash，不理解业务正确性。
- 一级章节必须覆盖产品概述、用户角色/权限、用户旅程、信息架构、数据/接口、权限矩阵、前置依赖、非功能、验收、技术实现和变更记录。
- IR 不承诺最终文件路径；文件路径属于 PRD §2。

### SR.md

- SR 标题保持 `## SR-1 <标题>`。
- 每条 SR 必须有描述、验收标准、依赖、优先级和外部条件。
- 验收标准要能被 PRD §6 逐字镜像，并包含后续可落源码的 `*_OK` 取证锚点。
- `Milestone 粒度` 只记录后续 milestone 如何打包 SR；SR 清单本身仍按独立实现、独立验收原则生成。

### PilotPlan.md

- milestone 标题保持 `### M1: <标题>`。
- milestone 内用 `Contains SR:` 或 `包含 SR:` 明确列出 `SR-x`。
- `Granularity` 表示 milestone 打包粒度：`coarse` = milestone 少、每个 milestone 包更多 SR；`fine` = milestone 多、每个 milestone 包更少 SR。
- `Depends on:` 只写真正硬依赖；软顺序写 `Sequenced after:`、`Validates after:`、`Shares component:` 或 `Related:`。
- 不要写入 `approved_plan_hash`。hash 只进入 `pilot-state.json`。
- `relations.json` 是机器关系 SSOT；Markdown 里的自然语言关系不能替代它。

### PRD.md

- §2 必须是 Markdown 表格，且包含 `SR` 列和一个文件列。
- 文件列名必须是 `必须产出的文件`、`目标文件`、`映射文件`、`Must output files`、`Target file`、`Mapped files` 或 `Output files` 之一。
- 每个 SR 行都要在文件列直接写真实项目相对路径。bullet list、正文、总览里的路径不算机器可读映射。
- §4 无新增权限也必须显式写“无”。
- §6 必须包含 `*_OK` 取证锚点；`static-gate.js` 会限定当前 milestone 查找这些锚点。
- 具体 `*_OK` 只放在 §6 对应 SR 行；不要在 §7、摘要、风险或“全部锚点”说明中汇总列出，否则历史版本的 scope gate 或人工复核容易误判跨 milestone 范围。

### prd-status.md

- 逐 SR 镜像 PRD §6，不在状态文件里偷偷降低验收口径。
- 状态符号只使用：`✅` 自动验证、`🟢` 实现并达到 build-packaged、`⏸️` 外部阻塞且已说明、`❌` 未完成或失败。
- 三级验收不得互相冒充：`build-packaged`（仅证明 HAP 产出，不证明签名）、`install-accepted`、`runtime-verified` 必须分别说明证据。
- 当前 milestone 的所有 SR ID 必须出现在文档中，否则 `pilot-qa.js` 会阻塞。

### artifacts/*.md

优先用脚本生成证据，手写模板只做兜底：

```powershell
node lib/pilot-evidence.js summary workspace/<req-id> --milestone M1 --text "..."
node lib/pilot-evidence.js test-result workspace/<req-id> --milestone M1 --source <log-or-md>
node lib/pilot-evidence.js human-confirmation workspace/<req-id> --milestone M1 --action approve --text "..."
node lib/pilot-evidence.js visual-deferral workspace/<req-id> --milestone M1 --mode final --confirmed-by user --text "..."
node lib/pilot-evidence.js review-note workspace/<req-id> --milestone M1 --reviewer veripilot-review --text "..."
```

如果必须手写，目标文件名应匹配以下类别：

| 类别 | 推荐目标文件名 | 对应模板 |
|---|---|---|
| stage_task_summary | `artifacts/{{MILESTONE_ID_LOWER}}-milestone-summary.md` | `artifacts/milestone-summary.md` |
| test_results | `artifacts/{{MILESTONE_ID_LOWER}}-test-result.md` | `artifacts/test-result.md` |
| human_confirmation_answers | `artifacts/milestone-{{MILESTONE_ID_LOWER}}-human-confirmation.md`；IR gate 用 `artifacts/gate-ir-human-confirmation.md` | `artifacts/human-confirmation.md` |
| visual_deferral | `artifacts/{{MILESTONE_ID_LOWER}}-visual-deferral.md` | `artifacts/visual-deferral.md` |
| veripilot_review_notes | `artifacts/{{MILESTONE_ID_LOWER}}-review-notes.md` | `artifacts/review-notes.md` |

## 校验命令

按阶段运行：

```powershell
node lib/ir-lifecycle.js status workspace/<req-id>
node lib/pilot-relations.js validate workspace/<req-id> --write-state
node lib/pilot-check.js workspace/<req-id> --approve-plan --approval-command "/veripilot:pilot approve"
node lib/contract-check.js workspace/<req-id>
node lib/pilot-check.js workspace/<req-id> --state
node lib/static-gate.js workspace/<req-id> --project <Project> --milestone M1
node lib/pilot-qa.js workspace/<req-id> --project <Project> --milestone M1 --write
```

## 设计红线

- 不新增分散的 Markdown SSOT，例如 `milestone-plan.md`、`acceptance-spec.md`、`dispatch.md`；用户默认只审 `PilotPlan.md`，开发执行只读 `PRD.md`。
- 不把软顺序写成硬依赖。只有“不完成 A，B 无法实现或无法验收”才写 `requires` / `Depends on`。
- 不在模板里放能误通过门禁的假路径或假 `*_OK`；示例值必须被替换成真实值后才进入 gate。
- 不在验收清单外写具体 PRDCHECK 锚点清单；需要说明规则时只写 `*_OK` 形态。
- 不用 build 成功冒充安装或运行验证；没有真实设备/模拟器截图时，必须记录 `visual_deferral` 或停在人工确认点。
- 用户直接编辑正式产物后，必须重新跑对应校验；已批准的 IR/PilotPlan/PRD 发生漂移时回到相应 gate。
