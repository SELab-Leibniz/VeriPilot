# PRD Status — {{REQ_NAME}}（{{REQ_ID}}）

> 当前 milestone: {{MILESTONE_ID}}
> 更新时间: {{GENERATED_AT}}
> 状态符号: ✅ 自动验证 / 🟢 实现并达到 build-packaged / ⏸️ 外部阻塞且已说明 / ❌ 未完成或失败

## {{MILESTONE_ID}} {{MILESTONE_TITLE}}

| SR | PRD §6 验收标准镜像 | build-packaged | install-accepted | runtime-verified | 当前结论 | 证据 |
|---|---|---|---|---|---|---|
| SR-1 | {{逐字镜像 PRD §6 验收标准}}；取证锚点: {{PRDCHECK_MARK}} | ❌ {{构建签名证据或缺口}} | ⏸️ {{安装证据或阻塞原因}} | ⏸️ {{运行截图/hilog/UI 证据或阻塞原因}} | ❌ 未完成 | {{artifacts 路径、源码行号、日志行号或“待补”。}} |
| SR-2 | {{逐字镜像 PRD §6 验收标准}}；取证锚点: {{PRDCHECK_MARK}} | ❌ {{构建签名证据或缺口}} | ⏸️ {{安装证据或阻塞原因}} | ⏸️ {{运行截图/hilog/UI 证据或阻塞原因}} | ❌ 未完成 | {{artifacts 路径、源码行号、日志行号或“待补”。}} |

## {{MILESTONE_ID}} Kit Dispatch

### SR-1 Kit Dispatch

- selected_kits: {{KIT_NAME}}
- reason: {{为什么当前 SR 需要这些 Kit。}}
- verikit_basis: {{召回 top 候选、recipe、references 和置信触发因子。}}
- new_recall_needed: no

### SR-2 Kit Dispatch

- selected_kits: {{KIT_NAME}}
- reason: {{为什么当前 SR 需要这些 Kit。}}
- verikit_basis: {{召回 top 候选、recipe、references 和置信触发因子。}}
- new_recall_needed: no

## 证据清单

| 类别 | 路径 | 状态 | 说明 |
|---|---|---|---|
| hap_artifact | `artifacts/{{MILESTONE_ID_LOWER}}-entry-default-hap-artifact.hap` | ❌ | {{缺失或已归档说明。}} |
| build_log | `artifacts/{{MILESTONE_ID_LOWER}}-build.log` | ❌ | {{BUILD SUCCESSFUL、HAP 路径、exit code 等。}} |
| verify_output | `artifacts/{{MILESTONE_ID_LOWER}}-verify-output.log` | ❌ | {{verify-app 或签名校验输出。}} |
| stage_task_summary | `artifacts/{{MILESTONE_ID_LOWER}}-milestone-summary.md` | ❌ | {{阶段任务总结。}} |
| app_screenshot | `artifacts/{{MILESTONE_ID_LOWER}}-app-screenshot.png` | ❌ | {{真实设备/模拟器截图；preview 截图不算。}} |
| test_results | `artifacts/{{MILESTONE_ID_LOWER}}-test-result.md` | ❌ | {{测试或 QA 结果。}} |
| human_confirmation_answers | `artifacts/milestone-{{MILESTONE_ID_LOWER}}-human-confirmation.md` | ❌ | {{非 --auto 模式需要；IR gate 使用 `artifacts/gate-ir-human-confirmation.md`。}} |
| veripilot_review_notes | `artifacts/{{MILESTONE_ID_LOWER}}-review-notes.md` | ⏸️ | 可选复审输入，不替代 `pilot-qa.js` 判定。 |

## 阻塞与下一步

- Blocking: {{无 / 外部设备 / 权限 / static-gate 缺口 / 证据缺口。}}
- Next Step: {{保持验收标准的最小返工、补证据、回到 contract_loop 或等待人工确认。}}
