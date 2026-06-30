#!/usr/bin/env node
const assert = require("assert");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { spawnSync } = require("child_process");

const root = path.resolve(__dirname, "..");

function tempReqDir(name) {
  return fs.mkdtempSync(path.join(os.tmpdir(), `${name}-`));
}

function run(args, cwd = root) {
  return spawnSync(process.execPath, args, { cwd, encoding: "utf8" });
}

function writeReadyIr(reqDir) {
  const text = [
    "# Todo App",
    "",
    "## Product Overview",
    "Build a small todo app.",
    "",
    "## User Roles",
    "Single local user.",
    "",
    "## Functional Requirements",
    "Add and delete tasks.",
    "",
    "## Information Architecture",
    "One list page.",
    "",
    "## Data and Interfaces",
    "Local task list.",
    "",
    "## Permission Matrix",
    "No runtime permissions.",
    "",
    "## External Configuration",
    "None.",
    "",
    "## Non-Functional Requirements",
    "Fast local startup.",
    "",
    "## Acceptance Criteria",
    "User can add and delete tasks.",
    "",
    "## Technical Notes",
    "Use ArkUI state.",
    "",
    "## Change Log",
    "Initial draft."
  ].join("\n") + "\n";
  fs.writeFileSync(path.join(reqDir, "IR.md"), text);
}

function testIrLifecycleAcceptsCurrentReqApproveCommand() {
  const reqDir = tempReqDir("vp-ir-approve");
  try {
    writeReadyIr(reqDir);
    let result = run(["lib/ir-lifecycle.js", "init", reqDir, "--status", "draft"]);
    assert.strictEqual(result.status, 0, result.stderr || result.stdout);
    result = run(["lib/ir-lifecycle.js", "confirm", reqDir, "--approval-command", "/veripilot:pilot approve"]);
    assert.strictEqual(result.status, 0, result.stderr || result.stdout);
    const state = JSON.parse(fs.readFileSync(path.join(reqDir, "ir-state.json"), "utf8"));
    assert.strictEqual(state.confirmation_status, "confirmed");
    assert.strictEqual(state.approval_command, "/veripilot:pilot approve");
  } finally {
    fs.rmSync(reqDir, { recursive: true, force: true });
  }
}

function testPilotEvidenceRejectsPhaseLabelMilestone() {
  const reqDir = tempReqDir("vp-evidence-plan");
  try {
    const result = run([
      "lib/pilot-evidence.js", "skill-call", reqDir,
      "--milestone", "PLAN",
      "--phase", "plan_loop",
      "--skill", "sr-decomposition",
      "--reason", "test",
      "--input", "IR",
      "--output", "SR"
    ]);
    assert.notStrictEqual(result.status, 0, "PLAN milestone should be rejected");
    assert.match(`${result.stdout}\n${result.stderr}`, /phase\/loop label/i);
  } finally {
    fs.rmSync(reqDir, { recursive: true, force: true });
  }
}

function testPilotEvidenceRejectsLegacyM0Milestone() {
  const reqDir = tempReqDir("vp-evidence-m0");
  try {
    const result = run([
      "lib/pilot-evidence.js", "skill-call", reqDir,
      "--milestone", "M0",
      "--phase", "ir_generation_loop",
      "--skill", "ir-generation",
      "--reason", "test",
      "--input", "request",
      "--output", "IR"
    ]);
    assert.notStrictEqual(result.status, 0, "M0 milestone should be rejected");
    assert.match(`${result.stdout}\n${result.stderr}`, /GATE-IR/);
  } finally {
    fs.rmSync(reqDir, { recursive: true, force: true });
  }
}

const tests = [
  testIrLifecycleAcceptsCurrentReqApproveCommand,
  testPilotEvidenceRejectsPhaseLabelMilestone,
  testPilotEvidenceRejectsLegacyM0Milestone
];

for (const test of tests) {
  test();
  console.log(`PASS ${test.name}`);
}

console.log(`pilot-protocol-integration-test: ${tests.length} PASS`);
