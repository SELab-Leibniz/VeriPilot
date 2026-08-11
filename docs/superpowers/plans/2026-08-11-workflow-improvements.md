# Workflow Improvements from the E2E Run

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans. Steps use checkbox (`- [ ]`) syntax.

**Goal:** Fix the five workflow-design defects the 20260807 end-to-end run exposed, in priority order: determinism-before-review, atomic gate consumption, upfront approval plan, revision proportionality, journey contract.

**Architecture:** Five self-contained additions to `lib/`, each wired into an existing entry point (`pilot-review.js`, `pilot-flow.js`, `pilot-qa.js`). Shared rules that were duplicated or buried in one checker get extracted into small modules so both the early and late gates enforce the identical rule.

**Tech Stack:** Node.js ≥ 20 CommonJS, no new dependencies. Tests extend `tests/` with the existing assert + spawnSync convention.

## Global Constraints

- Every new check must be deterministic and reproducible: no model calls, no network, no clock-dependent results.
- Backward compatibility: existing request dirs without new artifacts must keep working (absent journey contract ⇒ old behavior; absent gate-result record ⇒ `pilot-qa --write` legacy path still functions).
- `npm test` green after every task; each task commits separately.
- Evidence from the E2E run (`workspace/20260807-todo-clear-completed`) is the regression fixture of record.

---

## Task 1 (#2): Determinism before review — `lib/loop-preflight.js`

**Problem observed:** the contract PRD earned a full four-role approval, then `static-gate` rejected it on anchor format — the expensive semantic gate ran before the cheap deterministic one, costing a revision + drift re-review.

**Files:** create `lib/loop-preflight.js`, `lib/evidence-anchors.js`, `lib/kit-map-integrity.js`; modify `lib/static-gate.js` (use shared anchors), `lib/pilot-qa.js` (use shared kit-map rule), `lib/pilot-review.js` (gate `start`/`next`); test `tests/loop-preflight-test.js`.

**Interfaces:**
- `evidenceAnchors.ANCHOR_PATTERN`, `.extract(text) -> string[]`, `.inspectPrd(prdText, milestone, srs) -> {ok, anchors, reason}`
- `kitMapIntegrity.coversSr(text, sr) -> boolean`
- `loopPreflight.inspect(reqDir, loop, options) -> {ok, checks:[{name, ok, detail}], failures:[string]}`

- [ ] Failing test: contract_loop preflight fails on a PRD whose anchors use `PRDCHECK-SR1-CLEAR`; passes with `SR1_CLEAR_OK`. plan_loop preflight fails when relations are invalid. `pilot-review start --loop contract_loop` exits non-zero with the failure list when preflight fails, and succeeds after the fix.
- [ ] Implement per-loop check sets: IR (ir-integrity `validateIr` + ir-coverage), plan (pilot-check consistency + pilot-relations validate), selection (kit-map covers every planned SR), contract (contract-check + anchor format).
- [ ] Wire into `startedReview` and `nextIteration`: refuse with `deterministic preflight failed for <loop>: …` listing each failure and its fix.
- [ ] `npm test`; commit `feat(review): deterministic preflight must pass before machine review starts`.

## Task 2 (#4): Atomic gate consumption — `lib/gate-consume.js`

**Problem observed:** QA printed `accepted` while the milestone stayed `pending`; advancement required a separate `enter-build --write` then `pilot-qa --write`. The human was the Runtime.

**Files:** create `lib/gate-consume.js`; modify `lib/pilot-qa.js` (emit gate-result record on every run); test `tests/gate-consume-test.js`.

**Interfaces:**
- record `veripilot.gate_result.v1`: `{schema_version, gate_run_id, milestone, decision, generated_at, bindings:{approved_plan_hash, prd_hash, project_source_hash, evidence_revision}, consumed:false}` appended to `artifacts/gate-results.jsonl`
- `gateConsume.consume(reqDir, {milestone, gateRunId, project}) -> {ok, applied, reason, transition}`

- [ ] Failing test: after a passing QA run, `gate-consume` moves the milestone to `accepted` and selects the next milestone atomically; a second consume of the same record is refused as already consumed; a record whose bindings no longer match the current plan/PRD/source is refused as stale.
- [ ] Implement: `pilot-qa` always appends the record (with or without `--write`); `gate-consume` re-verifies bindings, applies milestone status + `current_milestone` advance + loop transition in one atomic state write, marks `consumed` with `consumed_at`.
- [ ] `npm test`; commit `feat(flow): atomic gate-result consumption so gates cannot be half-applied`.

## Task 3 (#5): Upfront approval plan — `lib/approval-plan.js`

**Problem observed:** every human decision (IR confirm, granularity, plan approve, waivers, milestone confirmation) surfaced one surprise at a time.

**Files:** create `lib/approval-plan.js`; test `tests/approval-plan-test.js`.

**Interface:** `approvalPlan.build(reqDir) -> {decisions:[{id, gate, question, binds[], status:"pending"|"satisfied"|"not_applicable", evidence, command}]}`; CLI `node lib/approval-plan.js <req-dir> [--json]`.

- [ ] Failing test: a fresh request lists IR confirmation, granularity choice, plan approval, and per-milestone acceptance as `pending`; after the E2E-style fixtures exist, those become `satisfied` with their evidence paths; PRD §7 不适用 waivers appear with their approval source.
- [ ] Implement by reading `ir-state.json`, `artifacts/granularity-choice.json`, `pilot-state.json.plan_approval`, `artifacts/milestone-*-human-confirmation.md`, `artifacts/*visual-deferral*`, and PRD §7 waiver lines.
- [ ] `npm test`; commit `feat: approval plan enumerates every human decision upfront`.

## Task 4 (#1): Revision proportionality — `lib/artifact-change-class.js`

**Problem observed:** two of three contract-review rounds re-reviewed anchor renames and a parenthetical label; one such edit also invalidated the whole runtime evidence chain.

**Files:** create `lib/artifact-change-class.js`; modify `lib/pilot-review.js` (add `revalidate`); test `tests/artifact-change-class-test.js`.

**Interfaces:**
- `changeClass.meaningDigest(text, kind) -> string` — normalizes away anchor comments, trailing scoping parentheticals, table pipe padding, heading numbering, and whitespace.
- `changeClass.classify(previousText, currentText, kind) -> {class:"mechanical"|"semantic", reason}`
- `pilot-review.js revalidate <req-dir> --loop <loop>` — when every changed loop artifact classifies mechanical AND `loop-preflight` passes, re-bind the existing approval to the new artifact hash with `revalidated_from` provenance; otherwise refuse and direct to `start --trigger drift`.

- [ ] Failing test: anchor rename + parenthetical addition classify `mechanical` and `revalidate` re-binds approval without new role records; changing an acceptance sentence classifies `semantic` and `revalidate` refuses.
- [ ] `npm test`; commit `feat(review): mechanical revisions revalidate deterministically instead of re-reviewing`.

## Task 5 (#3): Journey contract — `lib/journey-runner.js`

**Problem observed:** the device journey caught the only real bug, yet it existed as PRD prose executed by hand, with only the final assertion contract-bound.

**Files:** create `schemas/veripilot.journey.v1.schema.json`, `lib/journey-runner.js`; modify `lib/pilot-qa.js` (consume journey runs); test `tests/journey-runner-test.js`.

**Interfaces:**
- journey contract `<req-dir>/journeys/<milestone>.journey.json`: `{schema_version, milestone, steps:[{id, action, target?, expect?, ac_refs:[...]}]}`
- run record `artifacts/journey-runs/<journey_run_id>.json`: per-step `{step_id, status, expected, observed, evidence}` plus `bindings` to build HAP sha256, installed HAP sha256, plan/PRD/source hashes
- `journeyRunner.run(reqDir, {milestone, project, lockToken}) -> {ok, journeyRunId, steps}`
- QA: ACs covered by passing steps of a current journey run count as runtime-verified; a stale or partial run does not.

- [ ] Failing test (fake adapter): a journey whose steps all match produces a run record with every step `passed` and QA accepts the referenced ACs; a mismatched `expect` marks that step `failed`, the run `ok:false`, and QA does not credit its ACs; a run bound to an older HAP hash is rejected as stale.
- [ ] `npm test`; commit `feat(qa): contract-driven device journeys with per-step bound assertions`.
