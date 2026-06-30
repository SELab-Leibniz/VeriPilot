#!/usr/bin/env node
const assert = require("assert");

const protocol = require("../lib/pilot-protocol.js");

function testUserOptionsOmitReqIdByDefault() {
  assert.strictEqual(
    protocol.formatUserOptions({
      feedbackText: "<change>",
      backLoop: "build_loop"
    }),
    "/veripilot:pilot approve | /veripilot:pilot feedback <change> | /veripilot:pilot back build_loop | /veripilot:pilot pause"
  );
}

function testNextCommandsOmitReqIdByDefault() {
  assert.strictEqual(protocol.formatPilotCommand("approve"), "/veripilot:pilot approve");
  assert.strictEqual(protocol.formatPilotCommand("resume"), "/veripilot:pilot resume");
  assert.strictEqual(protocol.formatPilotCommand("back", { backLoop: "build_loop" }), "/veripilot:pilot back build_loop");
}

function testExplicitApprovalAcceptsCurrentReqCommand() {
  assert.strictEqual(protocol.isExplicitPilotApprove("/veripilot:pilot approve", "20260630-todolist"), true);
  assert.strictEqual(protocol.isExplicitPilotApprove("/veripilot:pilot approve 20260630-todolist", "20260630-todolist"), true);
  assert.strictEqual(protocol.isExplicitPilotApprove("/veripilot:pilot approve 20260629-other", "20260630-todolist"), false);
  assert.strictEqual(protocol.isExplicitPilotApprove("/veripilot:pilot \"todo app\"", "20260630-todolist"), false);
}

function testMilestoneProtocolRejectsPhaseLabels() {
  assert.deepStrictEqual(protocol.validateTraceMilestone("GATE-IR", ["M1"]).ok, true);
  assert.deepStrictEqual(protocol.validateTraceMilestone("M1", ["M1"]).ok, true);

  const plan = protocol.validateTraceMilestone("PLAN", ["M1"]);
  assert.strictEqual(plan.ok, false);
  assert.match(plan.reason, /phase\/loop label/i);

  const legacy = protocol.validateTraceMilestone("M0", ["M1"]);
  assert.strictEqual(legacy.ok, false);
  assert.match(legacy.reason, /GATE-IR/);
}

const tests = [
  testUserOptionsOmitReqIdByDefault,
  testNextCommandsOmitReqIdByDefault,
  testExplicitApprovalAcceptsCurrentReqCommand,
  testMilestoneProtocolRejectsPhaseLabels
];

for (const test of tests) {
  test();
  console.log(`PASS ${test.name}`);
}

console.log(`pilot-protocol-test: ${tests.length} PASS`);
