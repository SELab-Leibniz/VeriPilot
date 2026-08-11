#!/usr/bin/env node
const assert = require("assert");
const crypto = require("crypto");
const fs = require("fs");
const os = require("os");
const path = require("path");

const gateConsume = require("../lib/gate-consume.js");

function tempDir(name) { return fs.mkdtempSync(path.join(os.tmpdir(), `${name}-`)); }
function write(file, text) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, text);
}
function writeJson(file, value) { write(file, JSON.stringify(value, null, 2) + "\n"); }
function readJson(file) { return JSON.parse(fs.readFileSync(file, "utf8")); }
function hashText(text) {
  return crypto.createHash("sha256").update(String(text).replace(/^﻿/, "")).digest("hex").slice(0, 16);
}

// A request with two milestones where M1 has just passed its gate.
function fixture(options = {}) {
  const dir = tempDir("gate-consume");
  const project = tempDir("gate-consume-project");
  write(path.join(project, "build-profile.json5"), "{}\n");
  write(path.join(dir, "SR.md"), "## SR-1 first\n## SR-2 second\n");
  const plan = [
    "# PilotPlan", "",
    "### M1: first", "- 包含 SR: SR-1", "- 依赖: 无", "- 优先级: high", "- 验收摘要: first works", "",
    "### M2: second", "- 包含 SR: SR-2", "- 依赖: M1", "- 优先级: high", "- 验收摘要: second works", ""
  ].join("\n");
  write(path.join(dir, "PilotPlan.md"), plan);
  write(path.join(dir, "PRD.md"), "# PRD\n\n## §6. 验收清单\n- AC-1.1: works // SR1_OK\n");
  const planHash = hashText(plan);
  const prdHash = crypto.createHash("sha256")
    .update(fs.readFileSync(path.join(dir, "PRD.md"))).digest("hex").slice(0, 16);
  writeJson(path.join(dir, "pilot-state.json"), {
    flow: "pilot-v1",
    stage: "qa_accepted",
    current_loop: "qa_loop",
    gate_status: "ready_to_advance",
    current_milestone: "M1",
    approved_plan_hash: planHash,
    current_plan_hash: planHash,
    milestones: {
      M1: { status: "in_progress", srs: ["SR-1"], depends_on: [] },
      M2: { status: "pending", srs: ["SR-2"], depends_on: ["M1"] }
    }
  });
  const record = {
    schema_version: "veripilot.gate_result.v1",
    gate_run_id: options.gateRunId || "qa-run-0001",
    milestone: "M1",
    decision: options.decision || "accepted",
    generated_at: new Date().toISOString(),
    project,
    bindings: {
      approved_plan_hash: options.planHash || planHash,
      prd_hash: options.prdHash || prdHash,
      project_source_hash: "unchecked",
      evidence_revision: "ev-0001"
    }
  };
  write(path.join(dir, "artifacts", "gate-results.jsonl"), JSON.stringify(record) + "\n");
  return { dir, project, planHash, prdHash, record };
}

function testConsumeAppliesTransitionAtomically() {
  const { dir } = fixture();
  const result = gateConsume.consume(dir, { milestone: "M1" });
  assert.strictEqual(result.ok, true, result.reason);
  assert.strictEqual(result.applied, true);
  const state = readJson(path.join(dir, "pilot-state.json"));
  assert.strictEqual(state.milestones.M1.status, "accepted", "gate acceptance must reach the milestone");
  assert.strictEqual(state.current_milestone, "M2", "the runtime advances to the next runnable milestone");
  assert.strictEqual(state.gate_status, "consumed");
  assert.ok(result.transition && /M1/.test(result.transition.reason), JSON.stringify(result.transition));
  console.log("PASS testConsumeAppliesTransitionAtomically");
}

function testDoubleConsumeIsRefused() {
  const { dir } = fixture();
  assert.strictEqual(gateConsume.consume(dir, { milestone: "M1" }).ok, true);
  const second = gateConsume.consume(dir, { milestone: "M1" });
  assert.strictEqual(second.ok, false, "a gate result must not be consumable twice");
  assert.ok(/consumed/i.test(second.reason), second.reason);
  const state = readJson(path.join(dir, "pilot-state.json"));
  assert.strictEqual(state.current_milestone, "M2", "state stays where the first consumption left it");
  console.log("PASS testDoubleConsumeIsRefused");
}

function testStaleBindingIsRefused() {
  const { dir } = fixture();
  // The PRD changes after the gate ran: the decision no longer describes reality.
  write(path.join(dir, "PRD.md"), "# PRD\n\n## §6. 验收清单\n- AC-1.1: different acceptance // SR1_OK\n");
  const result = gateConsume.consume(dir, { milestone: "M1" });
  assert.strictEqual(result.ok, false, "a gate result bound to older inputs must not be applied");
  assert.ok(/prd/i.test(result.reason), result.reason);
  const state = readJson(path.join(dir, "pilot-state.json"));
  assert.strictEqual(state.milestones.M1.status, "in_progress", "refused consumption changes nothing");
  console.log("PASS testStaleBindingIsRefused");
}

function testRejectedDecisionRoutesBackToBuild() {
  const { dir } = fixture({ decision: "rejected" });
  const result = gateConsume.consume(dir, { milestone: "M1" });
  assert.strictEqual(result.ok, true, result.reason);
  const state = readJson(path.join(dir, "pilot-state.json"));
  assert.strictEqual(state.milestones.M1.status, "qa_failed");
  assert.strictEqual(state.current_milestone, "M1", "a rejected gate keeps the milestone current");
  assert.strictEqual(state.current_loop, "build_loop");
  console.log("PASS testRejectedDecisionRoutesBackToBuild");
}

function testMissingGateResultIsRefused() {
  const { dir } = fixture();
  fs.unlinkSync(path.join(dir, "artifacts", "gate-results.jsonl"));
  const result = gateConsume.consume(dir, { milestone: "M1" });
  assert.strictEqual(result.ok, false);
  assert.ok(/no unconsumed gate result/i.test(result.reason), result.reason);
  console.log("PASS testMissingGateResultIsRefused");
}

testConsumeAppliesTransitionAtomically();
testDoubleConsumeIsRefused();
testStaleBindingIsRefused();
testRejectedDecisionRoutesBackToBuild();
testMissingGateResultIsRefused();
console.log("gate-consume-test: 5 PASS");
