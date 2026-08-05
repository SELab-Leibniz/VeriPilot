# SR 清单 — {{REQ_NAME}}（{{REQ_ID}}）

> 输入: `IR.md`
> 目标工程: {{PROJECT_PATH}}
> Milestone 粒度: {{GRANULARITY}}
> 推荐项: {{true/false}}
> 选择来源: {{GRANULARITY_SOURCE}}
> 选择理由: {{用 1-3 句话说明为什么采用该颗粒度。}}

## SR-1 {{SR_TITLE}}

- **描述**: {{动词开头，一句话描述单一职责；写明挂接点或用户可见入口。}}
- **验收标准**:
  1. {{可观察验收结果}}；预期验收级别: build-packaged / install-accepted / runtime-verified；取证锚点: {{PRDCHECK_MARK}}
  2. {{必要时补充第二条；不需要则删除本行。}}
- **依赖**: 无
- **优先级**: P1
- **外部条件**: 无
- **来源**: explicit / derived / recommended / future / open
- **建议 Milestone**: {{MILESTONE_ID}}
- **影响范围**: {{页面、模块、数据或权限边界；不写最终文件路径时可写“待 PRD 确认”。}}

## SR-2 {{SR_TITLE}}

- **描述**: {{动词开头，一句话描述单一职责。}}
- **验收标准**:
  1. {{可观察验收结果}}；预期验收级别: build-packaged / install-accepted / runtime-verified；取证锚点: {{PRDCHECK_MARK}}
- **依赖**: SR-1 / 无
- **优先级**: P2
- **外部条件**: {{AGC 配置 / 真机 / 模拟器 / 外部服务 / 无}}
- **来源**: explicit / derived / recommended / future / open
- **建议 Milestone**: {{MILESTONE_ID}}
- **影响范围**: {{页面、模块、数据或权限边界。}}

## 非功能约束

| 类型 | 约束 | 验收方式 | 关联 SR |
|---|---|---|---|
| 性能 | {{启动、列表、交互或构建性能要求。}} | {{build-packaged / runtime-verified / 人工验收}} | {{SR_ID}} |
| 无障碍 | {{可访问名称、焦点、朗读、触控区域等。}} | {{源码检查 / 截图 / 运行验收}} | {{SR_ID}} |
| 安全/隐私 | {{敏感数据、权限触发、拒绝降级。}} | {{权限矩阵 / 静态检查 / 人工确认}} | {{SR_ID}} |
| 兼容性 | {{设备、横竖屏、系统版本、离线状态。}} | {{构建 / 安装 / 运行验收}} | {{SR_ID}} |

## 范围外声明

- {{本轮明确不做的能力，例如支付闭环、后台推送、服务端真实接口等。}}
- {{未来预留但不进入当前验收的能力。}}

## 拆解与排序说明

- SR 拆解原则: {{说明 SR 如何保持独立实现、独立验收；不要把 milestone 粒度解释为 SR 粗细。}}
- Milestone 粒度: {{GRANULARITY}}
- 选择理由: {{与 SR 数量、依赖关系、风险、外部依赖、跨模块影响、共享组件和用户打扰成本相关的 milestone 打包理由。}}
- 依赖关系: {{只有真硬依赖才写 SR-x requires SR-y；否则写“无硬依赖”。}}
- 包含关系: {{建议 M1 contains SR-1；M2 contains SR-2。}}
- 相关性: {{related_to / shares_component / validates_after / sequenced_after 的自然语言说明。}}
- 优先级: {{P1/P2 排序理由；离线可验证、低外部依赖的 SR 通常靠前。}}
- 规划顺序: {{供 PilotPlan.md 和 relations.json 继承的 milestone 顺序理由。}}
