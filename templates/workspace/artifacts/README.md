# Artifact Markdown Templates

这些模板用于手写 `workspace/<req-id>/artifacts/` 下的 Markdown 证据。优先使用 `node lib/pilot-evidence.js ...` 生成证据；只有脚本不便覆盖的补充说明才手写。

## 推荐目标文件名

| 模板 | 复制后的目标文件名 | QA evidence class |
|---|---|---|
| `milestone-summary.md` | `{{MILESTONE_ID_LOWER}}-milestone-summary.md` | `stage_task_summary` |
| `test-result.md` | `{{MILESTONE_ID_LOWER}}-test-result.md` | `test_results` |
| `human-confirmation.md` | `milestone-{{MILESTONE_ID_LOWER}}-human-confirmation.md`; IR gate: `gate-ir-human-confirmation.md` | `human_confirmation_answers` |
| `visual-deferral.md` | `{{MILESTONE_ID_LOWER}}-visual-deferral.md` | `visual_deferral` |
| `review-notes.md` | `{{MILESTONE_ID_LOWER}}-review-notes.md` | `veripilot_review_notes` |

文件名比正文更关键；`pilot-qa.js` 主要按文件名分类 evidence class。不要把 preview 截图当作 `app_screenshot`，也不要用 review notes 替代硬门禁结果。
