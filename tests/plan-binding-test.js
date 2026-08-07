#!/usr/bin/env node
const assert = require("assert");
const crypto = require("crypto");
const fs = require("fs");
const os = require("os");
const path = require("path");
const planBinding = require("../lib/plan-binding.js");

function tempDir(name) { return fs.mkdtempSync(path.join(os.tmpdir(), `${name}-`)); }
function refHash(text) {
  return crypto.createHash("sha256").update(String(text).replace(/^\uFEFF/, "")).digest("hex").slice(0, 16);
}

function testComputeBindingHashesAndNulls() {
  const dir = tempDir("plan-binding");
  fs.writeFileSync(path.join(dir, "PilotPlan.md"), "### M1: todo\n- 包含 SR: SR-1\n");
  fs.writeFileSync(path.join(dir, "SR.md"), "﻿## SR-1 todo item add\n");
  let binding = planBinding.computeBinding(dir);
  assert.strictEqual(binding.plan_hash, refHash("### M1: todo\n- 包含 SR: SR-1\n"));
  assert.strictEqual(binding.sr_hash, refHash("## SR-1 todo item add\n"), "BOM must be stripped");
  assert.strictEqual(binding.relations_hash, null, "absent relations.json hashes to null");
  fs.writeFileSync(path.join(dir, "relations.json"), "{\"schema\":\"veripilot.relations.v1\",\"nodes\":[],\"edges\":[]}");
  binding = planBinding.computeBinding(dir);
  assert.strictEqual(binding.relations_hash, refHash("{\"schema\":\"veripilot.relations.v1\",\"nodes\":[],\"edges\":[]}"));
  assert.strictEqual(planBinding.SCHEMA_V1, "veripilot.plan_approval.v1");
  assert.strictEqual(planBinding.SCHEMA_V2, "veripilot.plan_approval.v2");
  console.log("PASS testComputeBindingHashesAndNulls");
}

const { spawnSync } = require("child_process");
const root = path.resolve(__dirname, "..");
function run(args) { return spawnSync(process.execPath, args, { cwd: root, encoding: "utf8" }); }

function writeApprovableFixture(dir) {
  fs.writeFileSync(path.join(dir, "SR.md"), "## SR-1 add todo item\n## SR-2 list persists after restart\n");
  fs.writeFileSync(path.join(dir, "PilotPlan.md"), [
    "# PilotPlan", "", "### M1: todo list basics",
    "- 包含 SR: SR-1", "- 依赖: 无", "- 优先级: high", "- 验收摘要: add works", "",
    "### M2: todo persistence",
    "- 包含 SR: SR-2", "- 依赖: M1", "- 优先级: high", "- 验收摘要: restart keeps items", ""
  ].join("\n"));
}

function approve(dir) {
  const req = path.basename(dir);
  return run(["lib/pilot-check.js", dir, "--approve-plan",
    "--approval-command", `/veripilot:pilot approve ${req}`]);
}

function testApproveWritesV2AndProof() {
  const dir = tempDir("plan-binding-v2");
  writeApprovableFixture(dir);
  const result = approve(dir);
  assert.strictEqual(result.status, 0, result.stdout + result.stderr);
  const state = JSON.parse(fs.readFileSync(path.join(dir, "pilot-state.json"), "utf8"));
  const binding = planBinding.computeBinding(dir);
  assert.strictEqual(state.plan_approval.schema_version, "veripilot.plan_approval.v2");
  assert.strictEqual(state.plan_approval.plan_hash, binding.plan_hash);
  assert.strictEqual(state.plan_approval.sr_hash, binding.sr_hash);
  assert.strictEqual(state.plan_approval.relations_hash, binding.relations_hash);
  const proof = fs.readFileSync(path.join(dir, "artifacts", "gate-plan-human-confirmation.md"), "utf8");
  assert.ok(proof.includes(`SR Hash: ${binding.sr_hash}`), "proof must carry SR hash");
  assert.ok(proof.includes(`Relations Hash: ${binding.relations_hash === null ? "none" : binding.relations_hash}`),
    "proof must carry relations hash or none");
  console.log("PASS testApproveWritesV2AndProof");
}

const approvalIntegrity = require("../lib/approval-integrity.js");

function testInspectRejectsSrAndRelationsDrift() {
  const dir = tempDir("plan-binding-drift");
  writeApprovableFixture(dir);
  assert.strictEqual(approve(dir).status, 0);
  const state = JSON.parse(fs.readFileSync(path.join(dir, "pilot-state.json"), "utf8"));
  const planHash = planBinding.computeBinding(dir).plan_hash;
  let inspect = approvalIntegrity.inspectPlanApproval(dir, state, planHash);
  assert.strictEqual(inspect.ok, true, inspect.reason);
  assert.strictEqual(inspect.joint_binding, "verified");

  fs.appendFileSync(path.join(dir, "SR.md"), "## SR-3 delete todo item\n");
  inspect = approvalIntegrity.inspectPlanApproval(dir, state, planHash);
  assert.strictEqual(inspect.ok, false, "SR.md drift must invalidate approval");
  assert.ok(/SR\.md/.test(inspect.reason), `reason names SR.md: ${inspect.reason}`);

  const dir2 = tempDir("plan-binding-rel");
  writeApprovableFixture(dir2);
  assert.strictEqual(approve(dir2).status, 0);
  const state2 = JSON.parse(fs.readFileSync(path.join(dir2, "pilot-state.json"), "utf8"));
  const planHash2 = planBinding.computeBinding(dir2).plan_hash;
  fs.writeFileSync(path.join(dir2, "relations.json"), JSON.stringify({
    schema: "veripilot.relations.v1", nodes: [], edges: []
  }));
  const inspect2 = approvalIntegrity.inspectPlanApproval(dir2, state2, planHash2);
  assert.strictEqual(inspect2.ok, false, "relations.json appearing after approval is drift");
  assert.ok(/relations\.json/.test(inspect2.reason), `reason names relations.json: ${inspect2.reason}`);
  console.log("PASS testInspectRejectsSrAndRelationsDrift");
}

function testLegacyV1ApprovalStaysValidButUnverified() {
  const dir = tempDir("plan-binding-legacy");
  writeApprovableFixture(dir);
  assert.strictEqual(approve(dir).status, 0);
  const statePath = path.join(dir, "pilot-state.json");
  const state = JSON.parse(fs.readFileSync(statePath, "utf8"));
  // Downgrade to a legacy v1 record + matching v1 proof (as an existing workspace would have).
  state.plan_approval = {
    schema_version: "veripilot.plan_approval.v1",
    plan_hash: state.plan_approval.plan_hash,
    mode: "human",
    approved_at: state.plan_approval.approved_at,
    approved_by: "user",
    approval_command: state.plan_approval.approval_command,
    auto_run_id: null
  };
  fs.writeFileSync(statePath, JSON.stringify(state, null, 2));
  const proofPath = path.join(dir, "artifacts", "gate-plan-human-confirmation.md");
  const proof = fs.readFileSync(proofPath, "utf8").split(/\r?\n/)
    .filter(line => !/^(SR Hash|Relations Hash):/.test(line)).join("\n");
  fs.writeFileSync(proofPath, proof);
  const inspect = approvalIntegrity.inspectPlanApproval(dir, state, state.plan_approval.plan_hash);
  assert.strictEqual(inspect.ok, true, inspect.reason);
  assert.strictEqual(inspect.joint_binding, "unverified");
  console.log("PASS testLegacyV1ApprovalStaysValidButUnverified");
}

function writePrd(dir, srs) {
  fs.writeFileSync(path.join(dir, "PRD.md"), [
    "# PRD", "",
    ...srs.map(sr => `- ${sr}: implemented in entry module`),
    "", "## 验收清单", ...srs.map(sr => `- ${sr}: on-device check`), ""
  ].join("\n"));
}

function testStateRunFlagsBindingDriftAndReapprovalClears() {
  const dir = tempDir("plan-binding-state");
  writeApprovableFixture(dir);
  assert.strictEqual(approve(dir).status, 0);
  writePrd(dir, ["SR-1", "SR-2"]);
  const clean = run(["lib/pilot-check.js", dir, "--state", "--write"]);
  assert.strictEqual(clean.status, 0, `pre-drift state run must pass: ${clean.stdout}`);
  fs.appendFileSync(path.join(dir, "SR.md"), "## SR-3 delete todo item\n");
  const drifted = run(["lib/pilot-check.js", dir, "--state", "--write"]);
  assert.strictEqual(drifted.status, 1, `binding drift must fail the state check: ${drifted.stdout}`);
  assert.ok(/binding matches SR\.md and relations\.json/.test(drifted.stdout), drifted.stdout);
  const state = JSON.parse(fs.readFileSync(path.join(dir, "pilot-state.json"), "utf8"));
  assert.strictEqual(state.plan_drift, true);
  assert.strictEqual(state.last_blocker.type, "plan_binding_drift");

  // SR-3 is unplanned, so re-approval first requires the plan to cover it — extend plan and PRD, then approve.
  fs.appendFileSync(path.join(dir, "PilotPlan.md"),
    "### M3: todo delete\n- 包含 SR: SR-3\n- 依赖: M1\n- 优先级: low\n- 验收摘要: delete works\n");
  writePrd(dir, ["SR-1", "SR-2", "SR-3"]);
  assert.strictEqual(approve(dir).status, 0, "re-approval after drift must succeed");
  const recovered = run(["lib/pilot-check.js", dir, "--state", "--write"]);
  assert.strictEqual(recovered.status, 0, recovered.stdout);
  console.log("PASS testStateRunFlagsBindingDriftAndReapprovalClears");
}

function testTodoDemoEndToEnd() {
  const dir = tempDir("todo-demo-req");
  fs.writeFileSync(path.join(dir, "IR.md"),
    "# ToDoListArkTS-Demo enhancement request\nAdd, complete, and persist todo items in the entry module of the ToDoListArkTS-Demo HarmonyOS app.\n");
  fs.writeFileSync(path.join(dir, "SR.md"), [
    "## SR-1 add todo item", "User can add a todo item on the list page.",
    "## SR-2 complete todo item", "User can mark an item completed.",
    "## SR-3 todos persist after restart", "Items survive process restart without reinstall.", ""
  ].join("\n"));
  fs.writeFileSync(path.join(dir, "PilotPlan.md"), [
    "# PilotPlan - ToDoListArkTS-Demo", "",
    "### M1: add and complete",
    "- 包含 SR: SR-1, SR-2", "- 依赖: 无", "- 优先级: high", "- 验收摘要: add/complete on device", "",
    "### M2: persistence",
    "- 包含 SR: SR-3", "- 依赖: M1", "- 优先级: high", "- 验收摘要: restart keeps items", ""
  ].join("\n"));
  const derived = run(["lib/pilot-relations.js", "derive", dir, "--write"]);
  assert.strictEqual(derived.status, 0, derived.stdout + derived.stderr);
  assert.ok(fs.existsSync(path.join(dir, "relations.json")), "derive must write relations.json");

  assert.strictEqual(approve(dir).status, 0);
  const approved = JSON.parse(fs.readFileSync(path.join(dir, "pilot-state.json"), "utf8"));
  assert.strictEqual(approved.plan_approval.schema_version, "veripilot.plan_approval.v2");
  assert.ok(approved.plan_approval.relations_hash, "relations.json must be bound");
  writePrd(dir, ["SR-1", "SR-2", "SR-3"]);
  assert.strictEqual(run(["lib/pilot-check.js", dir, "--state", "--write"]).status, 0);

  const relations = JSON.parse(fs.readFileSync(path.join(dir, "relations.json"), "utf8"));
  relations.edges.push({
    from: "M2", to: "SR-1", type: "related_to", strength: "soft",
    reason: "persistence touches add flow", source: "manual"
  });
  fs.writeFileSync(path.join(dir, "relations.json"), JSON.stringify(relations, null, 2));
  const drifted = run(["lib/pilot-check.js", dir, "--state", "--write"]);
  assert.strictEqual(drifted.status, 1, `relations drift must block: ${drifted.stdout}`);
  const driftState = JSON.parse(fs.readFileSync(path.join(dir, "pilot-state.json"), "utf8"));
  assert.strictEqual(driftState.last_blocker.type, "plan_binding_drift");

  assert.strictEqual(approve(dir).status, 0, "re-approval binds the new relations revision");
  assert.strictEqual(run(["lib/pilot-check.js", dir, "--state", "--write"]).status, 0);
  console.log("PASS testTodoDemoEndToEnd");
}

function testUnresolvedConflictBlocksBuildReadiness() {
  const dir = tempDir("conflict-readiness");
  writeApprovableFixture(dir);
  assert.strictEqual(run(["lib/pilot-relations.js", "derive", dir, "--write"]).status, 0);
  const relPath = path.join(dir, "relations.json");
  const relations = JSON.parse(fs.readFileSync(relPath, "utf8"));
  relations.edges.push({
    from: "M2", to: "M1", type: "conflicts_with", strength: "hard",
    reason: "both milestones edit the shared list store", source: "manual"
  });
  fs.writeFileSync(relPath, JSON.stringify(relations, null, 2));
  assert.strictEqual(approve(dir).status, 0);
  writePrd(dir, ["SR-1", "SR-2"]);

  const readiness = run(["lib/pilot-readiness.js", dir, "--phase", "build", "--milestone", "M1", "--json"]);
  const blocked = JSON.parse(String(readiness.stdout || "").trim());
  assert.ok(blocked.missing.some(item => item.item === "relations conflicts_with"),
    `unresolved conflict must block build readiness: ${JSON.stringify(blocked.missing.map(i => i.item))}`);

  const resolved = JSON.parse(fs.readFileSync(relPath, "utf8"));
  const edge = resolved.edges.find(e => e.type === "conflicts_with");
  edge.resolution = "user approved sequential edits: M1 lands before M2 touches the store";
  fs.writeFileSync(relPath, JSON.stringify(resolved, null, 2));
  assert.strictEqual(approve(dir).status, 0, "re-approval binds the resolved relations revision");

  const readiness2 = run(["lib/pilot-readiness.js", dir, "--phase", "build", "--milestone", "M1", "--json"]);
  const cleared = JSON.parse(String(readiness2.stdout || "").trim());
  assert.ok(!cleared.missing.some(item => item.item === "relations conflicts_with"),
    `resolved conflict must not block: ${JSON.stringify(cleared.missing.map(i => i.item))}`);
  console.log("PASS testUnresolvedConflictBlocksBuildReadiness");
}

function testIrIntegrityAcceptsNumberedChapterHeadings() {
  const irIntegrity = require("../lib/ir-integrity.js");
  const numbered = [
    "# Demo Feature IR", "",
    "## 1. Product Overview", "A real overview.",
    "## 2. User Roles", "One local user.",
    "## 3. Functional Requirements", "Behavior list.",
    "## 4. Information Architecture", "One page.",
    "## 5. Data and Interfaces", "Local data.",
    "## 6. Permission Matrix", "None needed.",
    "## 7. External Configuration", "None.",
    "## 8. Non-Functional Requirements", "Fast.",
    "## 9. Acceptance Criteria", "Observable results.",
    "## 10. Technical Notes", "MVVM.",
    "## 11. Change Log", "Initial.", ""
  ].join("\n");
  const result = irIntegrity.validateIr(numbered);
  assert.strictEqual(result.ok, true,
    `numbered chapter headings must validate like plain ones: missing=${result.missing.join(", ")}`);
  console.log("PASS testIrIntegrityAcceptsNumberedChapterHeadings");
}

testIrIntegrityAcceptsNumberedChapterHeadings();
testComputeBindingHashesAndNulls();
testApproveWritesV2AndProof();
testInspectRejectsSrAndRelationsDrift();
testLegacyV1ApprovalStaysValidButUnverified();
testStateRunFlagsBindingDriftAndReapprovalClears();
testTodoDemoEndToEnd();
testUnresolvedConflictBlocksBuildReadiness();
console.log("plan-binding-test: 8 PASS");
