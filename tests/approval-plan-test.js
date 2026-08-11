#!/usr/bin/env node
const assert = require("assert");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { spawnSync } = require("child_process");

const approvalPlan = require("../lib/approval-plan.js");

const root = path.resolve(__dirname, "..");
function tempDir(name) { return fs.mkdtempSync(path.join(os.tmpdir(), `${name}-`)); }
function run(args) { return spawnSync(process.execPath, args, { cwd: root, encoding: "utf8" }); }
function write(dir, name, text) { fs.writeFileSync(path.join(dir, name), text); }
function writeArtifact(dir, name, text) {
  fs.mkdirSync(path.join(dir, "artifacts"), { recursive: true });
  fs.writeFileSync(path.join(dir, "artifacts", name), text);
}
function decision(plan, id) {
  const found = plan.decisions.find(item => item.id === id);
  assert.ok(found, `decision ${id} must exist; got ${plan.decisions.map(d => d.id).join(", ")}`);
  return found;
}

function writeApprovedPlanFixture(dir) {
  write(dir, "SR.md", "## SR-1 add todo item\n## SR-2 clear completed items\n");
  write(dir, "PilotPlan.md", [
    "# PilotPlan", "",
    "### M1: todo list basics",
    "- 包含 SR: SR-1, SR-2", "- 依赖: 无", "- 优先级: high", "- 验收摘要: add and clear work on device", ""
  ].join("\n"));
  assert.strictEqual(run(["lib/pilot-relations.js", "derive", dir, "--write"]).status, 0);
  const approved = run(["lib/pilot-check.js", dir, "--approve-plan",
    "--approval-command", `/veripilot:pilot approve ${path.basename(dir)}`]);
  assert.strictEqual(approved.status, 0, approved.stdout + approved.stderr);
}

function testFreshRequestListsEveryDecisionAsPending() {
  const dir = tempDir("approval-plan-fresh");
  write(dir, "IR.md", "# IR\nClear completed todo items.\n");

  const plan = approvalPlan.build(dir);
  assert.strictEqual(plan.schema_version, approvalPlan.SCHEMA);
  assert.deepStrictEqual(
    plan.decisions.map(item => item.id),
    ["ir-confirmation", "milestone-granularity", "plan-approval", "milestone-acceptance"],
    "a fresh request enumerates every upfront human decision"
  );
  for (const item of plan.decisions) {
    assert.strictEqual(item.status, "pending", `${item.id} must be pending on a fresh request`);
    assert.strictEqual(item.evidence, null, `${item.id} has no evidence yet`);
    assert.ok(item.question && item.question.length > 5, `${item.id} needs a user-facing question`);
    assert.ok(item.command && item.command.length > 5, `${item.id} needs the exact command to run`);
    assert.ok(Array.isArray(item.binds) && item.binds.length, `${item.id} must declare what it binds`);
  }
  assert.deepStrictEqual(decision(plan, "plan-approval").binds,
    ["PilotPlan.md", "SR.md", "relations.json"],
    "plan approval is the joint v2 binding");
  assert.strictEqual(decision(plan, "ir-confirmation").gate, "IR_generation_loop");
  assert.strictEqual(decision(plan, "milestone-acceptance").gate, "qa_loop");
  assert.strictEqual(plan.counts.pending, 4);
  assert.strictEqual(plan.next_decision, "ir-confirmation");

  const cli = run(["lib/approval-plan.js", dir, "--json"]);
  assert.strictEqual(cli.status, 0, cli.stdout + cli.stderr);
  assert.strictEqual(JSON.parse(cli.stdout).decisions.length, 4);
  const text = run(["lib/approval-plan.js", dir]);
  assert.strictEqual(text.status, 0, text.stdout + text.stderr);
  assert.ok(/plan-approval/.test(text.stdout), text.stdout);
  console.log("PASS testFreshRequestListsEveryDecisionAsPending");
}

function testSatisfiedRequestReportsEvidencePaths() {
  const dir = tempDir("approval-plan-satisfied");
  write(dir, "IR.md", "# IR\nClear completed todo items.\n");
  write(dir, "ir-state.json", JSON.stringify({
    schema_version: "veripilot.ir_state.v1",
    confirmation_status: "confirmed",
    confirmed_by: "user",
    approval_command: `/veripilot:pilot approve ${path.basename(dir)}`
  }, null, 2));
  writeArtifact(dir, "gate-ir-human-confirmation.md", "# IR Gate\nAction: approve\nActor: user\n");
  writeApprovedPlanFixture(dir);
  writeArtifact(dir, "granularity-choice.json", JSON.stringify({
    schema_version: "veripilot.granularity_choice.v1",
    mode: "user",
    selected: "coarse",
    recommended: "coarse",
    source: "explicit_user_selection",
    confirmed_by: "user",
    reason: "one page, one shared view model"
  }, null, 2));
  writeArtifact(dir, "milestone-m1-human-confirmation.md",
    "# M1 Human Confirmation\nAction: approve\nConfirmed By: user\n");

  const plan = approvalPlan.build(dir);
  assert.deepStrictEqual(
    plan.decisions.map(item => item.id),
    ["ir-confirmation", "milestone-granularity", "plan-approval", "milestone-acceptance-M1"],
    "milestone acceptance becomes one entry per planned milestone"
  );
  assert.strictEqual(plan.counts.pending, 0, JSON.stringify(plan.decisions, null, 2));
  assert.strictEqual(plan.next_decision, null);
  assert.strictEqual(decision(plan, "ir-confirmation").evidence, "artifacts/gate-ir-human-confirmation.md");
  assert.strictEqual(decision(plan, "milestone-granularity").evidence, "artifacts/granularity-choice.json");
  assert.strictEqual(decision(plan, "plan-approval").evidence, "artifacts/gate-plan-human-confirmation.md");
  assert.strictEqual(decision(plan, "milestone-acceptance-M1").evidence,
    "artifacts/milestone-m1-human-confirmation.md");
  for (const item of plan.decisions) assert.strictEqual(item.status, "satisfied", item.id);

  // The joint v2 binding is real: SR.md drift reopens the plan approval decision.
  fs.appendFileSync(path.join(dir, "SR.md"), "## SR-3 delete todo item\n");
  const drifted = approvalPlan.build(dir);
  assert.strictEqual(decision(drifted, "plan-approval").status, "pending",
    "SR.md drift must reopen the joint plan approval decision");
  assert.strictEqual(decision(drifted, "plan-approval").evidence, null);
  assert.strictEqual(decision(drifted, "ir-confirmation").status, "satisfied",
    "unrelated decisions stay satisfied");
  console.log("PASS testSatisfiedRequestReportsEvidencePaths");
}

function testPrdSectionSevenWaiversAreEnumerated() {
  const dir = tempDir("approval-plan-waiver");
  write(dir, "PRD.md", [
    "# PRD — demo / M1", "",
    "## §4. 权限矩阵", "",
    "| SR | 权限 | 说明 | 用户提示 | 备注 |",
    "| --- | --- | --- | --- | --- |",
    "| SR-1 | 无 | 不新增任何权限 | 不适用 | module.json5 保持零权限 |", "",
    "## §7. 工程检查方案", "",
    "1. **可隔离自动测试 — 不适用（记录理由与替代检查）**：目标工程无任何测试脚手架。替代检查：设备旅程逐步断言全部可观察行为。批准来源：本次 E2E 目标指令 + 计划批准 c71fc4bc7a32652a。后续任务应补测试脚手架。",
    "2. **构建**：capability-runner 执行 `deveco.cli build`，要求新 HAP 产物 + 构建日志。",
    "3. **人工视觉复核**：不适用。理由：无新视觉语义风险（复用既有样式常量）。",
    "", "## §8. 失败返回", "", "任一失败返回实现步骤。", ""
  ].join("\n"));

  const plan = approvalPlan.build(dir);
  const waivers = plan.decisions.filter(item => item.id.startsWith("prd-waiver-"));
  assert.deepStrictEqual(waivers.map(item => item.id), ["prd-waiver-7-1", "prd-waiver-7-3"],
    "only §7 不适用 items are waivers; the §4 permission table row is not one");

  const approved = decision(plan, "prd-waiver-7-1");
  assert.strictEqual(approved.status, "not_applicable");
  assert.strictEqual(approved.gate, "contract_loop");
  assert.deepStrictEqual(approved.binds, ["PRD.md"]);
  assert.strictEqual(approved.evidence,
    "本次 E2E 目标指令 + 计划批准 c71fc4bc7a32652a",
    "批准来源 is the waiver's evidence");
  assert.ok(/可隔离自动测试/.test(approved.question), approved.question);

  const unapproved = decision(plan, "prd-waiver-7-3");
  assert.strictEqual(unapproved.status, "pending", "a 不适用 without 批准来源 is still an open decision");
  assert.strictEqual(unapproved.evidence, null);
  assert.ok(/人工视觉复核/.test(unapproved.question), unapproved.question);

  const direct = approvalPlan.parseWaivers(fs.readFileSync(path.join(dir, "PRD.md"), "utf8"));
  assert.strictEqual(direct.length, 2);
  assert.strictEqual(direct[0].approval_source, "本次 E2E 目标指令 + 计划批准 c71fc4bc7a32652a");
  assert.strictEqual(direct[1].approval_source, null);
  console.log("PASS testPrdSectionSevenWaiversAreEnumerated");
}

function testVisualDeferralAppearsOnlyWhenDebtOrArtifactExists() {
  const dir = tempDir("approval-plan-visual");
  writeApprovedPlanFixture(dir);
  const statePath = path.join(dir, "pilot-state.json");

  const clean = approvalPlan.build(dir);
  assert.ok(!clean.decisions.some(item => item.id.startsWith("visual-deferral")),
    "no visual debt means no visual deferral decision");

  const state = JSON.parse(fs.readFileSync(statePath, "utf8"));
  state.visual_acceptance_debts = {
    M1: { milestone: "M1", status: "open", reason: "no device screenshot captured yet" }
  };
  fs.writeFileSync(statePath, JSON.stringify(state, null, 2));
  const owed = approvalPlan.build(dir);
  const pending = decision(owed, "visual-deferral-M1");
  assert.strictEqual(pending.status, "pending");
  assert.strictEqual(pending.gate, "qa_loop");
  assert.strictEqual(pending.evidence, null);
  assert.ok(/visual-deferral/.test(pending.command), pending.command);

  writeArtifact(dir, "m1-visual-deferral.md",
    "# M1 Visual Evidence Deferral\nAction: approve\nConfirmed By: user\n");
  const deferred = approvalPlan.build(dir);
  const satisfied = decision(deferred, "visual-deferral-M1");
  assert.strictEqual(satisfied.status, "satisfied");
  assert.strictEqual(satisfied.evidence, "artifacts/m1-visual-deferral.md");
  console.log("PASS testVisualDeferralAppearsOnlyWhenDebtOrArtifactExists");
}

testFreshRequestListsEveryDecisionAsPending();
testSatisfiedRequestReportsEvidencePaths();
testPrdSectionSevenWaiversAreEnumerated();
testVisualDeferralAppearsOnlyWhenDebtOrArtifactExists();
console.log("approval-plan-test: 4 PASS");
