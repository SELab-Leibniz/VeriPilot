# {{MILESTONE_ID}} Stage Task Summary

Generated At: {{GENERATED_AT}}
Milestone: {{MILESTONE_ID}}
Related SRs: {{SR_ID}}
Loop: build_loop -> qa_loop

## Scope

- Planned scope: {{当前 milestone 通过 relations.json contains 拥有的 SR。}}
- Excluded scope: {{未来 milestone 或明确不做的范围。}}

## Modified Files

| File | SR | Change | Evidence |
|---|---|---|---|
| {{TARGET_FILE}} | {{SR_ID}} | {{新增/修改内容。}} | {{行号、PRDCHECK 标记或日志。}} |

## Kit Dispatch

- selected_kits: {{KIT_NAME}}
- reason: {{Kit 调用理由。}}
- verikit_basis: {{recipe、references、召回依据。}}
- new_recall_needed: no

## Build And Verify

- build_log: artifacts/{{MILESTONE_ID_LOWER}}-build.log
- verify_output: artifacts/{{MILESTONE_ID_LOWER}}-verify-output.log
- hap_artifact: artifacts/{{MILESTONE_ID_LOWER}}-entry-default-hap-artifact.hap

## Acceptance Notes

- PRDCHECK anchors: {{PRDCHECK_MARK}}
- Deviations from PRD: {{无 / 说明偏离和回滚计划。}}
- Next step: {{进入 QA / 补证据 / 回到 build_loop。}}
