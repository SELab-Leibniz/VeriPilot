# {{MILESTONE_ID}} Visual Evidence Deferral

Generated At: {{GENERATED_AT}}
Mode: final_manual_runtime_acceptance

## Decision

{{记录用户明确选择将真实设备/DevEco Studio 运行截图和视觉验收延期到最终统一完成。}}

## Scope

- Milestone: {{MILESTONE_ID}}
- Related SRs: {{SR_ID}}
- Deferred evidence: app_screenshot, visual runtime acceptance

## Guardrails

- 当前 milestone 不得宣称 runtime-verified。
- 最终完成前必须补真实设备/模拟器运行截图。
- HTML preview 截图不算 `app_screenshot`。

## Final Required Action

运行：

```powershell
node lib/pilot-evidence.js screenshot workspace/{{REQ_ID}} --milestone {{MILESTONE_ID}} --source <runtime-screenshot.png>
```
