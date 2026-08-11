#!/usr/bin/env node
const assert = require("assert");
const crypto = require("crypto");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { spawnSync } = require("child_process");

const root = path.resolve(__dirname, "..");
const pilotReview = require("../lib/pilot-review.js");
const projectLock = require("../lib/lock.js");
const projectRevision = require("../lib/project-revision.js");
const qaBinding = require("../lib/qa-binding.js");
const visualIntegrity = require("../lib/visual-integrity.js");
const granularityIntegrity = require("../lib/granularity-integrity.js");
const approvalIntegrity = require("../lib/approval-integrity.js");
const irIntegrity = require("../lib/ir-integrity.js");

function tempDir(name) {
  return fs.mkdtempSync(path.join(os.tmpdir(), `${name}-`));
}

function run(args) {
  return spawnSync(process.execPath, args, { cwd: root, encoding: "utf8" });
}

function write(file, content) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, content);
}

function writeJson(file, value) {
  write(file, JSON.stringify(value, null, 2) + "\n");
}

function sha256File(file) {
  return crypto.createHash("sha256").update(fs.readFileSync(file)).digest("hex");
}
function passingStatusTable(srs) {
  return [
    "| SR | build-packaged | install-accepted | runtime-verified | Current Result | Evidence |",
    "|---|---|---|---|---|---|",
    ...srs.map(sr => `| ${sr} | PASS | PASS | PASS | PASS | build, install, and runtime evidence |`),
    ""
  ].join("\n");
}

function pngFixture() {
  return Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=", "base64");
}
function hapFixture() {
  return Buffer.from("UEsDBBQAAAAAAAAAAAAbPY3GlQAAAJUAAAALAAAAbW9kdWxlLmpzb257ImFwcCI6eyJidW5kbGVOYW1lIjoiY29tLmV4YW1wbGUudmVyaXBpbG90IiwidmVyc2lvbkNvZGUiOjEsInZlcnNpb25OYW1lIjoiMS4wLjAifSwibW9kdWxlIjp7Im5hbWUiOiJlbnRyeSIsInR5cGUiOiJlbnRyeSIsImRldmljZVR5cGVzIjpbInBob25lIl19fVBLAwQUAAAAAAAAAAAAIwQoXBEAAAARAAAADwAAAGV0cy9tb2R1bGVzLmFiY1BBTkRBAAAAVkVSSVBJTE9UUEsBAhQAFAAAAAAAAAAAABs9jcaVAAAAlQAAAAsAAAAAAAAAAAAAAAAAAAAAAG1vZHVsZS5qc29uUEsBAhQAFAAAAAAAAAAAACMEKFwRAAAAEQAAAA8AAAAAAAAAAAAAAAAAvgAAAGV0cy9tb2R1bGVzLmFiY1BLBQYAAAAAAgACAHYAAAD8AAAAAAA=", "base64");
}

function readyIrText() {
  return [
    "# Test Requirement",
    "", "## Product Overview", "Test product.",
    "", "## User Roles", "One local user.",
    "", "## Functional Requirements", "Provide the planned behavior.",
    "", "## Information Architecture", "One application page.",
    "", "## Data and Interfaces", "Local data only.",
    "", "## Permission Matrix", "No permissions.",
    "", "## External Configuration", "None.",
    "", "## Non-Functional Requirements", "Reliable local operation.",
    "", "## Acceptance Criteria", "All planned behavior passes.",
    "", "## Technical Notes", "Use the project framework.",
    "", "## Change Log", "Initial draft.", ""
  ].join("\n");
}

function writeConfirmedIrFixture(reqDir) {
  write(path.join(reqDir, "IR.md"), readyIrText());
  let result = run(["lib/ir-lifecycle.js", "init", reqDir, "--status", "draft"]);
  assert.strictEqual(result.status, 0, result.stderr || result.stdout);
  result = run(["lib/ir-lifecycle.js", "confirm", reqDir, "--approval-command", "/veripilot:pilot approve"]);
  assert.strictEqual(result.status, 0, result.stderr || result.stdout);
}

function planText(ids = ["M1", "M2"]) {
  const blocks = ids.map((id, index) => [
    `### ${id}: Milestone ${index + 1}`,
    "Contains SR:",
    `- SR-${index + 1}: Feature ${index + 1}`
  ].join("\n"));
  return [
    "# Pilot Plan",
    "",
    "Milestone Granularity: normal",
    "Granularity Reason: Each independently verifiable feature is one milestone.",
    "Recommended: normal",
    "Granularity Source: explicit user selection",
    "",
    "## Milestones",
    "",
    ...blocks
  ].join("\n\n") + "\n";
}

function relations(ids = ["M1", "M2"]) {
  const nodes = [];
  const edges = [];
  ids.forEach((id, index) => {
    const sr = `SR-${index + 1}`;
    nodes.push({ id, type: "milestone" }, { id: sr, type: "sr" });
    edges.push({
      from: id,
      to: sr,
      type: "contains",
      strength: "hard",
      reason: `${id} owns ${sr}`
    });
  });
  return { schema_version: "veripilot.relations.v1", nodes, edges };
}

function writePlanFixture(reqDir, ids = ["M1", "M2"]) {
  write(path.join(reqDir, "PilotPlan.md"), planText(ids));
  write(path.join(reqDir, "SR.md"), ["# Software Requirements", "", ...ids.flatMap((id, index) => [
    `## SR-${index + 1}`,
    `Feature ${index + 1}`,
    ""
  ])].join("\n"));
  writeJson(path.join(reqDir, "relations.json"), relations(ids));
}

function writeContractFixture(reqDir, ids = ["M1", "M2"]) {
  write(path.join(reqDir, "kit-map.md"), [
    "# Kit Map",
    "",
    ...ids.flatMap((id, index) => [
      `## SR-${index + 1}`,
      "- **Selected**: arkui",
      "- **Confidence**: high — local ArkUI feature with no new capability",
      "- **References**: ArkUI page and state patterns",
      `- Reason: ${id} is implemented as a local ArkUI feature.`,
      ""
    ])
  ].join("\n"));
  write(path.join(reqDir, "PRD.md"), [
    "# PRD",
    "",
    "## Feature Kit Mapping Table",
    "| Milestone | SR | Kit | Must output files |",
    "| --- | --- | --- | --- |",
    ...ids.map((id, index) => `| ${id} | SR-${index + 1} | arkui | entry/src/main/ets/pages/Index.ets |`),
    "",
    "## Data Structures And Keys",
    "None",
    "",
    "## Permission Matrix",
    "None",
    "",
    "## Acceptance Checklist",
    "| Milestone | SR | Acceptance |",
    "| --- | --- | --- |",
    ...ids.map((id, index) => `| ${id} | SR-${index + 1} | ${id}_ACCEPTED_OK |`),
    ""
  ].join("\n"));
}

function writeGranularityChoice(reqDir) {
  const result = run([
    "lib/pilot-evidence.js", "granularity-choice", reqDir,
    "--mode", "user",
    "--selected", "normal",
    "--recommended", "normal",
    "--reason", "The user selected independently verifiable feature milestones.",
    "--confirmed-by", "user"
  ]);
  assert.strictEqual(result.status, 0, result.stderr || result.stdout);
}

function approveAllMachineReviews(reqDir) {
  for (const loop of ["IR_generation_loop", "plan_loop", "selection_loop", "contract_loop"]) {
    const started = pilotReview.startedReview(reqDir, loop, { limit: 1, trigger: "initial" });
    const iteration = started.review.iterations[0];
    for (const role of pilotReview.REVIEW_ROLES) {
      pilotReview.applyRecord(reqDir, loop, {
        role,
        agent: iteration.agent_tasks[role].agent_id,
        verdict: "approve",
        text: `${role} verified the current artifact revision`
      });
    }
    assert.strictEqual(pilotReview.checkApproved(reqDir, loop).ok, true, `${loop} review must approve`);
  }
}

function writePreBuildIntegrityFixture(reqDir, ids = ["M1", "M2"]) {
  writeConfirmedIrFixture(reqDir);
  writeContractFixture(reqDir, ids);
  writeGranularityChoice(reqDir);
  approveAllMachineReviews(reqDir);
}

function planHash(reqDir) {
  return crypto.createHash("sha256")
    .update(fs.readFileSync(path.join(reqDir, "PilotPlan.md"), "utf8"))
    .digest("hex")
    .slice(0, 16);
}

function parseJsonOutput(result) {
  assert(result.stdout.trim(), result.stderr || "expected JSON output");
  return JSON.parse(result.stdout);
}

function testFailedValidationCannotPersistApproval() {
  const reqDir = tempDir("vp-approval-failure");
  try {
    writePlanFixture(reqDir, ["M1"]);
    let result = run(["lib/pilot-check.js", reqDir, "--approve-plan", "--approval-command", "/veripilot:pilot approve"]);
    assert.strictEqual(result.status, 0, result.stderr || result.stdout);
    let state = JSON.parse(fs.readFileSync(path.join(reqDir, "pilot-state.json"), "utf8"));
    assert.strictEqual(state.approved_plan_hash, state.current_plan_hash);
    const approvalProof = path.join(reqDir, "artifacts", "gate-plan-human-confirmation.md");
    assert(fs.existsSync(approvalProof));

    write(path.join(reqDir, "SR.md"), "# Software Requirements\n\n## SR-99\nWrong requirement\n");
    result = run(["lib/pilot-check.js", reqDir, "--approve-plan", "--approval-command", "/veripilot:pilot approve"]);
    assert.notStrictEqual(result.status, 0, "invalid SR references must reject approval");
    state = JSON.parse(fs.readFileSync(path.join(reqDir, "pilot-state.json"), "utf8"));
    assert.strictEqual(state.approved_plan_hash, null);
    assert.strictEqual(state.gate_status, "blocked");
    assert.strictEqual(state.last_blocker.type, "plan_validation");
    assert.strictEqual(state.last_transition.approved_by_user, false);
    assert(!fs.existsSync(approvalProof), "rejected approval must remove stale human proof");

    writePlanFixture(reqDir, ["M1"]);
    result = run(["lib/pilot-check.js", reqDir, "--approve-plan", "--approval-command", "/veripilot:pilot approve"]);
    assert.strictEqual(result.status, 0, result.stderr || result.stdout);
    write(path.join(reqDir, "relations.json"), "{ invalid json\n");
    result = run(["lib/pilot-check.js", reqDir, "--approve-plan", "--approval-command", "/veripilot:pilot approve"]);
    assert.notStrictEqual(result.status, 0, "fatal validation errors must reject approval");
    state = JSON.parse(fs.readFileSync(path.join(reqDir, "pilot-state.json"), "utf8"));
    assert.strictEqual(state.approved_plan_hash, null);
    assert.strictEqual(state.last_blocker.type, "plan_validation");
    assert.deepStrictEqual(state.last_blocker.failed_checks, ["fatal validation error"]);
    assert(!fs.existsSync(approvalProof), "fatal approval rejection must remove stale human proof");
  } finally {
    fs.rmSync(reqDir, { recursive: true, force: true });
  }
}

function testIrConfirmationCannotBeInitializedOrForged() {
  const reqDir = tempDir("vp-ir-confirmation-integrity");
  try {
    const markdownNoneIr = readyIrText()
      .replace("No permissions.", "- None")
      .replace("None.", "- None");
    assert.strictEqual(irIntegrity.validateIr(markdownNoneIr).ok, true,
      "Markdown list-form None must be valid in permission and external-configuration sections");
    const emptyIr = ["# Placeholder Requirement", ...[
      "Product Overview", "User Roles", "Functional Requirements", "Information Architecture",
      "Data and Interfaces", "Permission Matrix", "External Configuration", "Non-Functional Requirements",
      "Acceptance Criteria", "Technical Notes", "Change Log"
    ].flatMap(name => [`## ${name}`, "`{{TBD}}`"])].join("\n");
    write(path.join(reqDir, "IR.md"), emptyIr);
    let result = run(["lib/ir-lifecycle.js", "init", reqDir, "--status", "draft"]);
    assert.strictEqual(result.status, 0, result.stderr || result.stdout);
    result = run(["lib/ir-lifecycle.js", "confirm", reqDir, "--approval-command", "/veripilot:pilot approve"]);
    assert.notStrictEqual(result.status, 0, "empty placeholder IR sections must not be confirmable");

    write(path.join(reqDir, "IR.md"), "# Combined\n## Product Overview User Roles Functional Requirements Information Architecture Data Permission Matrix External Configuration Non-Functional Acceptance Technical Change Log\nOne body.\n");
    result = run(["lib/ir-lifecycle.js", "init", reqDir, "--status", "draft"]);
    assert.strictEqual(result.status, 0, result.stderr || result.stdout);
    result = run(["lib/ir-lifecycle.js", "confirm", reqDir, "--approval-command", "/veripilot:pilot approve"]);
    assert.notStrictEqual(result.status, 0, "one combined heading must not satisfy distinct IR sections");

    write(path.join(reqDir, "IR.md"), readyIrText());
    result = run(["lib/ir-lifecycle.js", "init", reqDir, "--status", "confirmed"]);
    assert.notStrictEqual(result.status, 0, "init must not mint a confirmed IR gate");
    assert.match(`${result.stdout}\n${result.stderr}`, /init cannot create a confirmed IR gate/);

    result = run(["lib/ir-lifecycle.js", "init", reqDir, "--status", "draft"]);
    assert.strictEqual(result.status, 0, result.stderr || result.stdout);
    result = run(["lib/ir-lifecycle.js", "confirm", reqDir]);
    assert.notStrictEqual(result.status, 0, "interactive confirmation requires an explicit approve command");

    const irStateFile = path.join(reqDir, "ir-state.json");
    const forged = JSON.parse(fs.readFileSync(irStateFile, "utf8"));
    const irHash = crypto.createHash("sha256")
      .update(fs.readFileSync(path.join(reqDir, "IR.md"), "utf8"))
      .digest("hex").slice(0, 16);
    Object.assign(forged, {
      confirmation_status: "confirmed",
      current_ir_hash: irHash,
      confirmed_ir_hash: irHash,
      current_loop: "plan_loop",
      gate_status: "approved",
      confirmed_at: new Date().toISOString(),
      confirmed_by: "user",
      approval_mode: "human",
      approval_command: "/veripilot:pilot approve"
    });
    writeJson(irStateFile, forged);
    result = run(["lib/ir-lifecycle.js", "status", reqDir, "--json"]);
    assert.notStrictEqual(result.status, 0, "forged state without the exact confirmation artifact must fail closed");
    assert(parseJsonOutput(result).missing.some(item => /confirmation artifact/.test(item)));

    result = run(["lib/ir-lifecycle.js", "init", reqDir, "--status", "draft"]);
    assert.strictEqual(result.status, 0, result.stderr || result.stdout);
    result = run(["lib/ir-lifecycle.js", "confirm", reqDir, "--approval-command", "/veripilot:pilot approve"]);
    assert.strictEqual(result.status, 0, result.stderr || result.stdout);
    result = run(["lib/ir-lifecycle.js", "status", reqDir, "--json"]);
    assert.strictEqual(result.status, 0, result.stderr || result.stdout);

    const proofFile = path.join(reqDir, "artifacts", "gate-ir-human-confirmation.md");
    write(proofFile, fs.readFileSync(proofFile, "utf8").replace("Action: approve", "Action: reject"));
    result = run(["lib/ir-lifecycle.js", "status", reqDir, "--json"]);
    assert.notStrictEqual(result.status, 0, "tampered human confirmation content must invalidate the IR gate");
    assert(parseJsonOutput(result).missing.some(item => /does not match ir-state/.test(item)));

    fs.unlinkSync(proofFile);
    result = run(["lib/ir-lifecycle.js", "confirm", reqDir, "--approval-command", "/veripilot:pilot approve"]);
    assert.strictEqual(result.status, 0, "an explicit re-approval must regenerate a lost IR proof");
    assert.match(fs.readFileSync(proofFile, "utf8"), /Action: approve/);
    result = run(["lib/ir-lifecycle.js", "status", reqDir, "--json"]);
    assert.strictEqual(result.status, 0, result.stderr || result.stdout);
  } finally {
    fs.rmSync(reqDir, { recursive: true, force: true });
  }
}

function testAutoProofsAreBoundToTheirRunInterval() {
  const reqDir = tempDir("vp-auto-proof-interval");
  const staleReqDir = tempDir("vp-auto-confirm-stale-run");
  try {
    write(path.join(reqDir, "IR.md"), readyIrText());
    writePlanFixture(reqDir, ["M1"]);
    const planFile = path.join(reqDir, "PilotPlan.md");
    write(planFile, fs.readFileSync(planFile, "utf8")
      .replace("explicit user selection", "auto_selected_recommended"));

    let result = run(["lib/pilot-auto.js", "start", reqDir, "--run-id", "auto-proof-run", "--current-loop", "IR_generation_loop"]);
    assert.strictEqual(result.status, 0, result.stderr || result.stdout);
    result = run(["lib/ir-lifecycle.js", "init", reqDir, "--status", "draft", "--mode", "auto"]);
    assert.strictEqual(result.status, 0, result.stderr || result.stdout);
    result = run(["lib/ir-lifecycle.js", "confirm", reqDir, "--auto"]);
    assert.strictEqual(result.status, 0, result.stderr || result.stdout);
    let irState = JSON.parse(fs.readFileSync(path.join(reqDir, "ir-state.json"), "utf8"));
    assert.strictEqual(irState.last_transition.approved_by_user, false, "auto IR confirmation must not claim user approval");

    result = run(["lib/pilot-check.js", reqDir, "--approve-plan", "--auto"]);
    assert.strictEqual(result.status, 0, result.stderr || result.stdout);
    let pilotState = JSON.parse(fs.readFileSync(path.join(reqDir, "pilot-state.json"), "utf8"));
    assert.strictEqual(pilotState.last_transition.approved_by_user, false, "auto plan approval must not claim user approval");
    result = run([
      "lib/pilot-evidence.js", "granularity-choice", reqDir,
      "--mode", "auto", "--selected", "normal", "--recommended", "normal",
      "--reason", "The recommended independently verifiable feature milestone is selected."
    ]);
    assert.strictEqual(result.status, 0, result.stderr || result.stdout);
    result = run(["lib/pilot-auto.js", "stop", reqDir, "--reason", "completed"]);
    assert.strictEqual(result.status, 0, result.stderr || result.stdout);

    pilotState = JSON.parse(fs.readFileSync(path.join(reqDir, "pilot-state.json"), "utf8"));
    const runState = pilotState.veripilot_auto;
    const originalIrAt = irState.confirmed_at;
    const originalApprovalAt = pilotState.plan_approval.approved_at;
    const choiceFile = path.join(reqDir, "artifacts", "granularity-choice.json");
    let choice = JSON.parse(fs.readFileSync(choiceFile, "utf8"));
    const originalChoiceAt = choice.generated_at;
    const beforeRun = new Date(Date.parse(runState.started_at) - 1).toISOString();
    const afterRun = new Date(Date.parse(runState.ended_at) + 1).toISOString();

    assert.strictEqual(irIntegrity.inspectGate(reqDir).ok, true, "IR proof made during a run must remain valid after that run ends");
    assert.strictEqual(approvalIntegrity.inspectPlanApproval(reqDir, pilotState, planHash(reqDir)).ok, true,
      "plan proof made during a run must remain valid after that run ends");
    assert.strictEqual(granularityIntegrity.inspect(reqDir).ok, true,
      "granularity proof made during a run must remain valid after that run ends");

    for (const invalidAt of [beforeRun, afterRun]) {
      irState.confirmed_at = invalidAt;
      writeJson(path.join(reqDir, "ir-state.json"), irState);
      assert.match(irIntegrity.inspectGate(reqDir).reason, /outside its run interval/);

      pilotState.plan_approval.approved_at = invalidAt;
      assert.match(approvalIntegrity.inspectPlanApproval(reqDir, pilotState, planHash(reqDir)).reason, /outside its run interval/);

      choice.generated_at = invalidAt;
      writeJson(choiceFile, choice);
      assert.match(granularityIntegrity.inspect(reqDir).reason, /outside its run interval/);
    }
    irState.confirmed_at = originalIrAt;
    writeJson(path.join(reqDir, "ir-state.json"), irState);
    pilotState.plan_approval.approved_at = originalApprovalAt;
    choice.generated_at = originalChoiceAt;
    writeJson(choiceFile, choice);

    const eventFile = path.join(reqDir, "artifacts", "veripilot-auto-events.jsonl");
    const originalEvents = fs.readFileSync(eventFile, "utf8");
    const events = originalEvents.trim().split(/\r?\n/).map(JSON.parse);
    delete events.find(event => event.event === "veripilot_auto_run_start").generated_at;
    write(eventFile, events.map(event => JSON.stringify(event)).join("\n") + "\n");
    assert.match(irIntegrity.inspectGate(reqDir).reason, /invalid event/);
    write(eventFile, originalEvents);

    write(path.join(staleReqDir, "IR.md"), readyIrText());
    result = run(["lib/pilot-auto.js", "start", staleReqDir, "--run-id", "../unsafe-run"]);
    assert.notStrictEqual(result.status, 0, "pilot-auto must reject path-like run IDs");
    result = run(["lib/pilot-auto.js", "start", staleReqDir, "--run-id", "bound-run", "--current-loop", "IR_generation_loop"]);
    assert.strictEqual(result.status, 0, result.stderr || result.stdout);
    result = run(["lib/ir-lifecycle.js", "init", staleReqDir, "--status", "draft", "--mode", "auto"]);
    assert.strictEqual(result.status, 0, result.stderr || result.stdout);
    result = run(["lib/pilot-auto.js", "start", staleReqDir, "--run-id", "replacement-run", "--current-loop", "IR_generation_loop"]);
    assert.notStrictEqual(result.status, 0, "pilot-auto must not replace an active run");
    assert.match(`${result.stdout}\n${result.stderr}`, /already running/);
    const tamperedPilotStateFile = path.join(staleReqDir, "pilot-state.json");
    const tamperedPilotState = JSON.parse(fs.readFileSync(tamperedPilotStateFile, "utf8"));
    tamperedPilotState.veripilot_auto.run_id = "replacement-run";
    writeJson(tamperedPilotStateFile, tamperedPilotState);
    result = run(["lib/ir-lifecycle.js", "confirm", staleReqDir, "--auto"]);
    assert.notStrictEqual(result.status, 0, "auto IR confirmation must reject a different current run");
    assert.match(`${result.stdout}\n${result.stderr}`, /matching currently running auto run/);

    tamperedPilotState.veripilot_auto.run_id = "bound-run";
    writeJson(tamperedPilotStateFile, tamperedPilotState);
    result = run(["lib/ir-lifecycle.js", "init", staleReqDir, "--status", "draft", "--mode", "auto"]);
    assert.strictEqual(result.status, 0, result.stderr || result.stdout);
    result = run(["lib/pilot-auto.js", "stop", staleReqDir, "--reason", "stopped-before-confirmation"]);
    assert.strictEqual(result.status, 0, result.stderr || result.stdout);
    result = run(["lib/ir-lifecycle.js", "confirm", staleReqDir, "--auto"]);
    assert.notStrictEqual(result.status, 0, "auto IR confirmation must reject an ended bound run");
    assert.match(`${result.stdout}\n${result.stderr}`, /matching currently running auto run/);
  } finally {
    fs.rmSync(reqDir, { recursive: true, force: true });
    fs.rmSync(staleReqDir, { recursive: true, force: true });
  }
}

function testFlowRejectsSkippingFirstRunnableMilestone() {
  const reqDir = tempDir("vp-first-runnable");
  try {
    writePlanFixture(reqDir, ["M1", "M2"]);
    writePreBuildIntegrityFixture(reqDir, ["M1", "M2"]);
    let result = run(["lib/pilot-check.js", reqDir, "--approve-plan", "--approval-command", "/veripilot:pilot approve"]);
    assert.strictEqual(result.status, 0, result.stderr || result.stdout);
    result = run(["lib/pilot-flow.js", "enter-build", reqDir, "--milestone", "M2", "--write"]);
    assert.notStrictEqual(result.status, 0, "enter-build must not skip an earlier runnable milestone");
    assert.match(`${result.stdout}\n${result.stderr}`, /M1 is the first runnable milestone/);
    const state = JSON.parse(fs.readFileSync(path.join(reqDir, "pilot-state.json"), "utf8"));
    assert.strictEqual(state.last_blocker.type, "milestone_order");
    assert.notStrictEqual(state.milestones.M2.status, "in_progress");
  } finally {
    fs.rmSync(reqDir, { recursive: true, force: true });
  }
}

function testGranularityDeclarationsCannotConflict() {
  const reqDir = tempDir("vp-granularity-conflict");
  try {
    writePlanFixture(reqDir, ["M1"]);
    const srFile = path.join(reqDir, "SR.md");
    const sr = fs.readFileSync(srFile, "utf8");
    write(srFile, `Milestone Granularity: fine\n\n${sr}`);
    let check = granularityIntegrity.inspect(reqDir);
    assert.strictEqual(check.ok, false);
    assert.match(check.reason, /declarations conflict/);

    write(srFile, [
      "Milestone Granularity: normal",
      "Recommended: normal",
      "Granularity Source: auto selected recommended",
      "Granularity Reason: Each independently verifiable feature is one milestone.",
      "",
      sr
    ].join("\n"));
    check = granularityIntegrity.inspect(reqDir);
    assert.strictEqual(check.ok, false);
    assert.match(check.reason, /declarations conflict/);

    write(srFile, [
      "Milestone Granularity: normal",
      "Recommended: true",
      "Granularity Source: explicit user selection",
      "Granularity Reason: Each independently verifiable feature is one milestone.",
      "",
      sr
    ].join("\n"));
    write(path.join(reqDir, "PilotPlan.md"), planText(["M1"]).replace("Recommended: normal", "Recommended: false"));
    check = granularityIntegrity.inspect(reqDir);
    assert.strictEqual(check.ok, false);
    assert.match(check.reason, /declarations conflict/);

    const duplicateConflicts = [
      ["Milestone Granularity: fine", "selected"],
      ["Recommended: fine", "recommended"],
      ["Granularity Source: auto_selected_recommended", "source"],
      ["Granularity Reason: A conflicting grouping rationale.", "reason"]
    ];
    for (const [line, field] of duplicateConflicts) {
      write(srFile, sr);
      write(path.join(reqDir, "PilotPlan.md"), `${planText(["M1"])}\n${line}\n`);
      check = granularityIntegrity.inspect(reqDir);
      assert.strictEqual(check.ok, false, `conflicting duplicate ${field} must fail`);
      assert.match(check.reason, new RegExp(`conflicting duplicate.*${field}.*PilotPlan\\.md`));
    }
  } finally {
    fs.rmSync(reqDir, { recursive: true, force: true });
  }
}

function testBooleanRecommendationMustMatchChoiceRecord() {
  const reqDir = tempDir("vp-granularity-boolean-recommendation");
  try {
    writePlanFixture(reqDir, ["M1"]);
    const planFile = path.join(reqDir, "PilotPlan.md");
    write(planFile, fs.readFileSync(planFile, "utf8").replace("Recommended: normal", "Recommended: true"));
    writeGranularityChoice(reqDir);
    let check = granularityIntegrity.inspect(reqDir);
    assert.strictEqual(check.ok, true, check.reason);

    const choiceFile = path.join(reqDir, "artifacts", "granularity-choice.json");
    const choice = JSON.parse(fs.readFileSync(choiceFile, "utf8"));
    choice.recommended = "fine";
    writeJson(choiceFile, choice);
    check = granularityIntegrity.inspect(reqDir);
    assert.strictEqual(check.ok, false);
    assert.match(check.reason, /selected granularity is recommended/);

    write(planFile, fs.readFileSync(planFile, "utf8").replace("Recommended: true", "Recommended: false"));
    choice.plan_hash = granularityIntegrity.hashText(fs.readFileSync(planFile, "utf8"));
    choice.recommended = "normal";
    writeJson(choiceFile, choice);
    check = granularityIntegrity.inspect(reqDir);
    assert.strictEqual(check.ok, false);
    assert.match(check.reason, /not recommended/);

    choice.recommended = "fine";
    writeJson(choiceFile, choice);
    check = granularityIntegrity.inspect(reqDir);
    assert.strictEqual(check.ok, true, check.reason);
  } finally {
    fs.rmSync(reqDir, { recursive: true, force: true });
  }
}

function testRemovedMilestoneAndCurrentMilestoneAreReconciled() {
  const reqDir = tempDir("vp-milestone-reconcile");
  try {
    writePlanFixture(reqDir);
    let result = run(["lib/pilot-check.js", reqDir, "--approve-plan", "--approval-command", "/veripilot:pilot approve"]);
    assert.strictEqual(result.status, 0, result.stderr || result.stdout);
    const stateFile = path.join(reqDir, "pilot-state.json");
    const state = JSON.parse(fs.readFileSync(stateFile, "utf8"));
    state.milestones.M1.status = "accepted";
    state.current_milestone = "M2";
    writeJson(stateFile, state);

    write(path.join(reqDir, "PilotPlan.md"), planText(["M1"]));
    write(path.join(reqDir, "SR.md"), "# Software Requirements\n\n## SR-1\nFeature 1\n");
    writeJson(path.join(reqDir, "relations.json"), relations(["M1"]));
    result = run(["lib/pilot-check.js", reqDir, "--approve-plan", "--approval-command", "/veripilot:pilot approve"]);
    assert.strictEqual(result.status, 0, result.stderr || result.stdout);
    const reconciled = JSON.parse(fs.readFileSync(stateFile, "utf8"));
    assert.deepStrictEqual(Object.keys(reconciled.milestones), ["M1"]);
    assert.strictEqual(reconciled.current_milestone, "M1");
    assert.strictEqual(reconciled.milestones.M1.status, "accepted");
    assert.strictEqual(reconciled.approved_plan_hash, reconciled.current_plan_hash);
  } finally {
    fs.rmSync(reqDir, { recursive: true, force: true });
  }
}

function testStaleRelationsCannotResurrectRemovedMilestone() {
  const reqDir = tempDir("vp-stale-relations");
  try {
    writePlanFixture(reqDir, ["M1", "M2"]);
    let result = run(["lib/pilot-check.js", reqDir, "--approve-plan", "--approval-command", "/veripilot:pilot approve"]);
    assert.strictEqual(result.status, 0, result.stderr || result.stdout);

    write(path.join(reqDir, "PilotPlan.md"), planText(["M1"]));
    write(path.join(reqDir, "SR.md"), "# Software Requirements\n\n## SR-1\nFeature 1\n");
    const stateFile = path.join(reqDir, "pilot-state.json");
    const state = JSON.parse(fs.readFileSync(stateFile, "utf8"));
    state.approved_plan_hash = planHash(reqDir);
    state.current_plan_hash = state.approved_plan_hash;
    state.plan_drift = false;
    writeJson(stateFile, state);

    result = run(["lib/pilot-relations.js", "validate", reqDir]);
    assert.notStrictEqual(result.status, 0);
    assert.match(`${result.stdout}\n${result.stderr}`, /not present in current PilotPlan|not contained by current PilotPlan/);
    result = run(["lib/pilot-flow.js", "enter-build", reqDir, "--milestone", "M2", "--write"]);
    assert.notStrictEqual(result.status, 0);
    assert.match(`${result.stdout}\n${result.stderr}`, /invalid relations graph/);
  } finally {
    fs.rmSync(reqDir, { recursive: true, force: true });
  }
}

function testRelationsCannotSwapPlanContainmentOwners() {
  const reqDir = tempDir("vp-swapped-relations");
  try {
    writePlanFixture(reqDir, ["M1", "M2"]);
    const graph = relations(["M1", "M2"]);
    graph.edges = graph.edges.map(edge => edge.type === "contains"
      ? { ...edge, from: edge.from === "M1" ? "M2" : "M1", reason: "malicious swapped owner" }
      : edge);
    writeJson(path.join(reqDir, "relations.json"), graph);
    const result = run(["lib/pilot-check.js", reqDir, "--approve-plan", "--approval-command", "/veripilot:pilot approve"]);
    assert.notStrictEqual(result.status, 0);
    assert.match(`${result.stdout}\n${result.stderr}`, /hard edge.*PilotPlan/);
  } finally {
    fs.rmSync(reqDir, { recursive: true, force: true });
  }
}

function testFlowSchedulesOnlyHardRequiresDependencies() {
  const reqDir = tempDir("vp-hard-dependencies-only");
  try {
    writePlanFixture(reqDir, ["M1", "M2"]);
    write(path.join(reqDir, "PilotPlan.md"), fs.readFileSync(path.join(reqDir, "PilotPlan.md"), "utf8")
      .replace("- SR-1: Feature 1", "- SR-1: Feature 1\nDepends on: M2"));
    const graph = relations(["M1", "M2"]);
    graph.edges.push({
      from: "M1",
      to: "M2",
      type: "requires",
      strength: "hard",
      reason: "M1 needs M2 despite its lower numeric id"
    });
    writeJson(path.join(reqDir, "relations.json"), graph);
    writePreBuildIntegrityFixture(reqDir, ["M1", "M2"]);
    let result = run(["lib/pilot-check.js", reqDir, "--approve-plan", "--approval-command", "/veripilot:pilot approve"]);
    assert.strictEqual(result.status, 0, result.stderr || result.stdout);
    result = run(["lib/pilot-flow.js", "next", reqDir]);
    assert.strictEqual(result.status, 0, result.stderr || result.stdout);
    assert.strictEqual(result.stdout.trim(), "M2");
    result = run(["lib/pilot-flow.js", "enter-build", reqDir, "--milestone", "M2", "--write"]);
    assert.strictEqual(result.status, 0, result.stderr || result.stdout);
    const state = JSON.parse(fs.readFileSync(path.join(reqDir, "pilot-state.json"), "utf8"));
    assert.strictEqual(state.last_transition.approved_by_user, false);
    assert.strictEqual(state.last_transition.approval_basis.hash, state.approved_plan_hash);
    state.milestones.M2.status = "accepted";
    writeJson(path.join(reqDir, "pilot-state.json"), state);
    result = run(["lib/pilot-flow.js", "enter-build", reqDir, "--milestone", "M2", "--write"]);
    assert.notStrictEqual(result.status, 0);
    const preserved = JSON.parse(fs.readFileSync(path.join(reqDir, "pilot-state.json"), "utf8"));
    assert.strictEqual(preserved.milestones.M2.status, "accepted");
    assert.strictEqual(preserved.last_blocker.type, "milestone_already_accepted");
  } finally {
    fs.rmSync(reqDir, { recursive: true, force: true });
  }
}

function testFlowAndReadinessRequirePlanApproval() {
  const reqDir = tempDir("vp-approval-gate");
  try {
    writePlanFixture(reqDir, ["M1"]);
    writeJson(path.join(reqDir, "pilot-state.json"), {
      flow: "pilot-v1",
      current_milestone: "M1",
      approved_plan_hash: null,
      milestones: { M1: { status: "pending", srs: ["SR-1"] } }
    });

    let result = run(["lib/pilot-flow.js", "next", reqDir]);
    assert.notStrictEqual(result.status, 0);
    assert.match(`${result.stdout}\n${result.stderr}`, /plan_approval_required/);

    result = run(["lib/pilot-flow.js", "enter-build", reqDir, "--milestone", "M1", "--write"]);
    assert.notStrictEqual(result.status, 0);
    const state = JSON.parse(fs.readFileSync(path.join(reqDir, "pilot-state.json"), "utf8"));
    assert.strictEqual(state.last_blocker.type, "plan_approval_required");
    assert.notStrictEqual(state.milestones.M1.status, "in_progress");

    result = run(["lib/pilot-readiness.js", reqDir, "--phase", "selection", "--json"]);
    const readiness = parseJsonOutput(result);
    assert(readiness.missing.some(item => item.item === "PilotPlan approval"));
  } finally {
    fs.rmSync(reqDir, { recursive: true, force: true });
  }
}

function testBuildReadinessRequiresCurrentRequestProjectLock() {
  const reqDir = tempDir("vp-build-lock-req");
  const project = tempDir("vp-build-lock-project");
  let lock = null;
  try {
    writePlanFixture(reqDir, ["M1"]);
    write(path.join(reqDir, "PRD.md"), "# PRD\n");
    write(path.join(reqDir, "kit-map.md"), "# Kit Map\n");
    write(path.join(project, "build-profile.json5"), "{}\n");
    writeJson(path.join(reqDir, "pilot-state.json"), {
      approved_plan_hash: planHash(reqDir),
      current_plan_hash: planHash(reqDir),
      current_milestone: "M1",
      milestones: { M1: { status: "pending", srs: ["SR-1"] } }
    });

    lock = projectLock.acquireLock(project, "different-request", process.pid);
    let result = run(["lib/pilot-readiness.js", reqDir, "--phase", "build", "--milestone", "M1", "--project", project, "--json"]);
    let readiness = parseJsonOutput(result);
    assert(readiness.missing.some(item => item.item === "PROJECT_PATH lock ownership"));
    projectLock.releaseLock(project, "different-request", { token: lock.owner_token });

    const reqId = path.basename(reqDir);
    lock = projectLock.acquireLock(project, reqId, process.pid);
    result = run(["lib/pilot-readiness.js", reqDir, "--phase", "build", "--milestone", "M1", "--project", project, "--json"]);
    readiness = parseJsonOutput(result);
    assert(!readiness.missing.some(item => item.item.startsWith("PROJECT_PATH lock")));
  } finally {
    if (lock) {
      try { projectLock.releaseLock(project, path.basename(reqDir), { token: lock.owner_token }); } catch {}
    }
    fs.rmSync(reqDir, { recursive: true, force: true });
    fs.rmSync(project, { recursive: true, force: true });
  }
}

function testReviewVerdictsAreBoundToOneArtifactRevision() {
  const reqDir = tempDir("vp-review-revision");
  try {
    writePlanFixture(reqDir, ["M1"]);
    writeJson(path.join(reqDir, "artifacts", "granularity-choice.json"), {
      mode: "user",
      selected: "normal"
    });
    pilotReview.startedReview(reqDir, "plan_loop", { limit: 2, runId: "revision-run-1" });
    let status = pilotReview.reviewStatus(reqDir, "plan_loop");
    const originalHash = status.reviewed_artifact_hash;

    assert.throws(() => pilotReview.applyRecord(reqDir, "plan_loop", {
      role: "doc_author",
      agent: status.agent_tasks.doc_author.agent_id,
      verdict: "approve",
      text: ""
    }), /meaningful reviewer conclusion/);

    fs.appendFileSync(path.join(reqDir, "PilotPlan.md"), "\nAuthor revision before first verdict.\n");
    pilotReview.applyRecord(reqDir, "plan_loop", {
      role: "doc_author",
      agent: status.agent_tasks.doc_author.agent_id,
      verdict: "approve",
      text: "The revised plan is complete and internally consistent."
    });
    status = pilotReview.reviewStatus(reqDir, "plan_loop");
    assert.notStrictEqual(status.reviewed_artifact_hash, originalHash);
    assert.strictEqual(status.records[0].artifact_hash, status.reviewed_artifact_hash);

    fs.appendFileSync(path.join(reqDir, "PilotPlan.md"), "\nDrift after a recorded verdict.\n");
    assert.throws(() => pilotReview.applyRecord(reqDir, "plan_loop", {
      role: "domain_reviewer",
      agent: status.agent_tasks.domain_reviewer.agent_id,
      verdict: "approve",
      text: "The changed plan remains complete."
    }), /changed during review/);
    status = pilotReview.reviewStatus(reqDir, "plan_loop");
    assert.strictEqual(status.status, "stale");
    assert.strictEqual(status.records.length, 1);

    pilotReview.startedReview(reqDir, "plan_loop", { trigger: "drift", limit: 2, runId: "revision-run-2" });
    status = pilotReview.reviewStatus(reqDir, "plan_loop");
    for (const role of ["doc_author", "domain_reviewer", "contract_architect", "critic_verifier"]) {
      pilotReview.applyRecord(reqDir, "plan_loop", {
        role,
        agent: status.agent_tasks[role].agent_id,
        verdict: "approve",
        text: `${role} verified the current plan revision.`
      });
    }
    status = pilotReview.reviewStatus(reqDir, "plan_loop");
    assert.strictEqual(status.status, "approved");
    assert.strictEqual(status.revision_bound, true);
    assert.strictEqual(status.stale, false);
    assert.strictEqual(new Set(status.records.map(record => record.artifact_hash)).size, 1);
    assert(status.records.every(record => record.artifact_hash === status.reviewed_artifact_hash));
    fs.appendFileSync(status.agent_tasks.doc_author.prompt_file, "\nTampered prompt content.\n");
    status = pilotReview.reviewStatus(reqDir, "plan_loop");
    assert.strictEqual(status.status, "invalid");
    assert(status.approval_integrity_errors.some(error => /deterministic role contract/.test(error)));
  } finally {
    fs.rmSync(reqDir, { recursive: true, force: true });
  }
}

function testExpectedNextIterationRevisionRemainsAdvanceable() {
  const reqDir = tempDir("vp-review-next-iteration");
  try {
    writePlanFixture(reqDir, ["M1"]);
    writeJson(path.join(reqDir, "artifacts", "granularity-choice.json"), {
      mode: "user",
      selected: "normal"
    });
    pilotReview.startedReview(reqDir, "plan_loop", { limit: 2, runId: "iteration-run" });
    let status = pilotReview.reviewStatus(reqDir, "plan_loop");
    const verdicts = {
      doc_author: "approve",
      domain_reviewer: "iterate",
      contract_architect: "approve",
      critic_verifier: "approve"
    };
    for (const role of ["doc_author", "domain_reviewer", "contract_architect", "critic_verifier"]) {
      pilotReview.applyRecord(reqDir, "plan_loop", {
        role,
        agent: status.agent_tasks[role].agent_id,
        verdict: verdicts[role],
        text: `${role} recorded a specific ${verdicts[role]} conclusion.`
      });
    }
    status = pilotReview.reviewStatus(reqDir, "plan_loop");
    assert.strictEqual(status.status, "needs_iteration");

    fs.appendFileSync(path.join(reqDir, "PilotPlan.md"), "\nExpected revision for iteration two.\n");
    status = pilotReview.reviewStatus(reqDir, "plan_loop");
    assert.strictEqual(status.status, "needs_iteration");
    assert.strictEqual(status.artifact_changed, true);
    assert.strictEqual(status.stale, false);
    const advanced = pilotReview.advanceIteration(reqDir, "plan_loop");
    assert.strictEqual(advanced.review.current_iteration, 2);
  } finally {
    fs.rmSync(reqDir, { recursive: true, force: true });
  }
}

function testForgedApprovedReviewWithEmptyRecordsFailsClosed() {
  const reqDir = tempDir("vp-review-forged-approval");
  try {
    writePlanFixture(reqDir, ["M1"]);
    writeJson(path.join(reqDir, "artifacts", "granularity-choice.json"), {
      mode: "user",
      selected: "normal"
    });
    pilotReview.startedReview(reqDir, "plan_loop", { limit: 1, runId: "forged-approval-run" });
    const stateFile = path.join(reqDir, "pilot-state.json");
    const state = JSON.parse(fs.readFileSync(stateFile, "utf8"));
    const review = state.machine_reviews.plan_loop;
    const iteration = review.iterations[0];
    review.status = "approved";
    review.final_verdict = "approve";
    review.completed_at = new Date().toISOString();
    review.unresolved_records = [];
    iteration.records = [];
    iteration.roles_completed = pilotReview.REVIEW_ROLES.slice();
    iteration.completed_at = new Date().toISOString();
    iteration.verdict_rollup = {
      final_verdict: "approve",
      non_approve_records: [],
      blocked_records: [],
      ask_human_records: [],
      iterate_records: [],
      all_roles_approved: true
    };
    state.machine_review_status.status = "approved";
    state.machine_review_status.final_verdict = "approve";
    writeJson(stateFile, state);

    const status = pilotReview.reviewStatus(reqDir, "plan_loop");
    assert.strictEqual(status.stored_status, "approved");
    assert.strictEqual(status.status, "invalid");
    assert.strictEqual(status.approval_recomputed, false);
    assert.strictEqual(status.final_verdict, "pending");
    assert(status.approval_integrity_errors.some(error => /exactly four reviewer records/.test(error)));
    const checked = pilotReview.checkApproved(reqDir, "plan_loop");
    assert.strictEqual(checked.ok, false);
    assert.match(checked.failure, /failed integrity validation/);
  } finally {
    fs.rmSync(reqDir, { recursive: true, force: true });
  }
}

function testReviewCannotApproveWithMissingLoopArtifacts() {
  const reqDir = tempDir("vp-review-missing-artifacts");
  try {
    writePlanFixture(reqDir, ["M1"]);
    pilotReview.startedReview(reqDir, "plan_loop", { limit: 1, runId: "missing-artifact-run" });
    const started = pilotReview.reviewStatus(reqDir, "plan_loop");
    assert(started.missing_artifacts.includes("artifacts/granularity-choice.json"));
    for (const role of pilotReview.REVIEW_ROLES) {
      pilotReview.applyRecord(reqDir, "plan_loop", {
        role,
        agent: started.agent_tasks[role].agent_id,
        verdict: "approve",
        text: `${role} reviewed the incomplete fixture artifacts.`
      });
    }
    const status = pilotReview.reviewStatus(reqDir, "plan_loop");
    assert.strictEqual(status.stored_status, "approved");
    assert.strictEqual(status.status, "invalid");
    assert.strictEqual(status.approval_recomputed, false);
    assert(status.approval_integrity_errors.some(error => /required loop artifacts are missing/.test(error)));
    assert.strictEqual(pilotReview.checkApproved(reqDir, "plan_loop").ok, false);
  } finally {
    fs.rmSync(reqDir, { recursive: true, force: true });
  }
}

function testReviewPathsRejectTraversalAndSymlinks() {
  if (process.platform === "win32") return;
  const reqDir = tempDir("vp-review-safe-paths");
  const linkedReqDir = tempDir("vp-review-linked-paths");
  const outside = tempDir("vp-review-outside");
  try {
    for (const target of [reqDir, linkedReqDir]) {
      writePlanFixture(target, ["M1"]);
      writeJson(path.join(target, "artifacts", "granularity-choice.json"), { mode: "user", selected: "normal" });
    }
    assert.throws(() => pilotReview.startedReview(reqDir, "plan_loop", {
      limit: 1,
      runId: "../escaped-run"
    }), /run-id/);
    assert.strictEqual(fs.existsSync(path.join(reqDir, "artifacts", "escaped-run")), false);

    pilotReview.startedReview(reqDir, "plan_loop", { limit: 1, runId: "safe-run" });
    let status = pilotReview.reviewStatus(reqDir, "plan_loop");
    const prompt = status.agent_tasks.doc_author.prompt_file;
    const outsideFile = path.join(outside, "outside.md");
    write(outsideFile, "preserve\n");
    fs.unlinkSync(prompt);
    fs.symlinkSync(outsideFile, prompt);
    fs.appendFileSync(path.join(reqDir, "PilotPlan.md"), "\nrevision before first verdict\n");
    assert.throws(() => pilotReview.applyRecord(reqDir, "plan_loop", {
      role: "doc_author",
      agent: status.agent_tasks.doc_author.agent_id,
      verdict: "approve",
      text: "The revised author artifact is ready for review."
    }), /symlink/);
    assert.strictEqual(fs.readFileSync(outsideFile, "utf8"), "preserve\n");

    const linkedMachineReview = path.join(linkedReqDir, "artifacts", "machine-review");
    fs.symlinkSync(outside, linkedMachineReview, "dir");
    assert.throws(() => pilotReview.startedReview(linkedReqDir, "plan_loop", {
      limit: 1,
      runId: "linked-run"
    }), /non-symlink directory/);
  } finally {
    fs.rmSync(reqDir, { recursive: true, force: true });
    fs.rmSync(linkedReqDir, { recursive: true, force: true });
    fs.rmSync(outside, { recursive: true, force: true });
  }
}

function testScopeWriteRecoversAndIgnoresAlreadyAcceptedHigherMilestones() {
  const root = tempDir("vp-scope-recovery");
  const reqDir = path.join(root, "request");
  const project = path.join(root, "project");
  try {
    writePlanFixture(reqDir, ["M1", "M2"]);
    write(path.join(reqDir, "PRD.md"), [
      "# PRD",
      "",
      "## Acceptance Checklist",
      "| Milestone | SR | Acceptance |",
      "|---|---|---|",
      "| M1 | SR-1 | FIRST_OK |",
      "| M2 | SR-2 | SECOND_OK |",
      ""
    ].join("\n"));
    let result = run(["lib/pilot-check.js", reqDir, "--approve-plan", "--approval-command", "/veripilot:pilot approve"]);
    assert.strictEqual(result.status, 0, result.stderr || result.stdout);
    const source = path.join(project, "entry", "src", "main", "ets", "Index.ets");
    write(source, "// FIRST_OK\n// SECOND_OK\n");

    result = run(["lib/pilot-scope.js", reqDir, "--project", project, "--milestone", "M1", "--write"]);
    assert.notStrictEqual(result.status, 0);
    let state = JSON.parse(fs.readFileSync(path.join(reqDir, "pilot-state.json"), "utf8"));
    assert.strictEqual(state.last_blocker.type, "milestone_scope_violation");
    assert.strictEqual(state.gate_status, "blocked");

    write(source, "// FIRST_OK\n");
    result = run(["lib/pilot-scope.js", reqDir, "--project", project, "--milestone", "M1", "--write"]);
    assert.strictEqual(result.status, 0, result.stderr || result.stdout);
    state = JSON.parse(fs.readFileSync(path.join(reqDir, "pilot-state.json"), "utf8"));
    assert.strictEqual(state.last_blocker, null);
    assert.strictEqual(state.current_loop, "build_loop");
    assert.strictEqual(state.gate_status, "approved");

    state.milestones.M1.status = "pending";
    state.milestones.M2.status = "in_progress";
    writeJson(path.join(reqDir, "pilot-state.json"), state);
    write(source, "// FIRST_OK\n// SECOND_OK\n");
    result = run(["lib/pilot-scope.js", reqDir, "--project", project, "--milestone", "M2"]);
    assert.notStrictEqual(result.status, 0, "out-of-order M2 work must still detect unaccepted M1 implementation evidence");

    state.milestones.M2.status = "accepted";
    writeJson(path.join(reqDir, "pilot-state.json"), state);
    write(source, "// FIRST_OK\n// SECOND_OK\n");
    result = run(["lib/pilot-scope.js", reqDir, "--project", project, "--milestone", "M1"]);
    assert.strictEqual(result.status, 0, result.stderr || result.stdout);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
}

function testStateResumeDoesNotTreatMissingOrCorruptPilotStateAsComplete() {
  const reqDir = tempDir("vp-resume-integrity");
  try {
    writePlanFixture(reqDir, ["M1"]);
    writePreBuildIntegrityFixture(reqDir, ["M1"]);
    write(path.join(reqDir, "prd-status.md"), passingStatusTable(["SR-1"]));
    let approvalResult = run(["lib/pilot-check.js", reqDir, "--approve-plan", "--approval-command", "/veripilot:pilot approve"]);
    assert.strictEqual(approvalResult.status, 0, approvalResult.stderr || approvalResult.stdout);
    const approvedPilotState = JSON.parse(fs.readFileSync(path.join(reqDir, "pilot-state.json"), "utf8"));
    writeJson(path.join(reqDir, "state.json"), { phase: "S7", status: "done" });
    let result = run(["lib/state.js", "resume", reqDir]);
    assert.strictEqual(result.status, 0);
    assert.match(result.stdout, /resume from S7/);

    write(path.join(reqDir, "pilot-state.json"), "{ invalid\n");
    result = run(["lib/state.js", "resume", reqDir]);
    assert.match(result.stdout, /resume from S7/);
    writeJson(path.join(reqDir, "pilot-state.json"), { milestones: {}, stage: "qa_accepted", gate_status: "ready_to_advance" });
    result = run(["lib/state.js", "resume", reqDir]);
    assert.match(result.stdout, /resume from S7/);

    const acceptedState = {
      ...approvedPilotState,
      milestones: { M1: { status: "accepted", srs: ["SR-1"], visual_acceptance: "runtime_screenshot_present" } },
      approved_plan_hash: planHash(reqDir),
      current_plan_hash: planHash(reqDir),
      plan_approval: approvedPilotState.plan_approval,
      plan_drift: false,
      visual_acceptance_debts: {},
      stage: "qa_accepted",
      current_loop: "qa_loop",
      gate_status: "ready_to_advance",
      last_blocker: null
    };
    writeJson(path.join(reqDir, "pilot-state.json"), acceptedState);
    result = run(["lib/state.js", "resume", reqDir]);
    assert.match(result.stdout, /resume from S7/, "accepted status without QA binding must not complete");
    writeJson(path.join(reqDir, "state.json"), { phase: "S6", status: "running", target_project: reqDir });
    result = run(["lib/state.js", "advance", reqDir, "S7", "done"]);
    assert.notStrictEqual(result.status, 0, "direct S7/done advance must enforce comprehensive completion gates");
    assert.match(`${result.stdout}\n${result.stderr}`, /cannot mark S7\/done/);
    assert.strictEqual(JSON.parse(fs.readFileSync(path.join(reqDir, "state.json"), "utf8")).phase, "S6");

    const project = path.join(reqDir, "target-project");
    const source = path.join(project, "entry", "src", "main", "ets", "pages", "Index.ets");
    const proof = path.join(reqDir, "artifacts", "m1-proof.log");
    const originalSource = "import router from '@ohos.router';\n// M1_ACCEPTED_OK\n// source revision one\n";
    write(source, originalSource);
    write(proof, "proof\n");
    writeJson(path.join(reqDir, "state.json"), { phase: "S7", status: "done", target_project: project });
    write(path.join(reqDir, "prd-status.md"), passingStatusTable(["SR-1"]));
    const sourceRevision = projectRevision.projectSourceRevision(project);
    const prdHash = crypto.createHash("sha256")
      .update(fs.readFileSync(path.join(reqDir, "PRD.md"), "utf8").replace(/^\uFEFF/, ""))
      .digest("hex").slice(0, 16);
    const screenshot = path.join(reqDir, "artifacts", "m1-app-screenshot.png");
    const humanConfirmation = path.join(reqDir, "artifacts", "m1-human-confirmation.md");
    const buildLog = path.join(reqDir, "artifacts", "m1-build.log");
    const hap = path.join(reqDir, "artifacts", "m1-entry.hap");
    const buildRunId = crypto.randomUUID();
    write(buildLog, "BUILD SUCCESSFUL\nexit_code=0\n");
    write(hap, hapFixture());
    const buildEvidenceHashes = [
      `artifacts/m1-build.log=${sha256File(buildLog)}`,
      `artifacts/m1-entry.hap=${sha256File(hap)}`
    ].sort();
    write(path.join(reqDir, "artifacts", "capability-calls.jsonl"), JSON.stringify({
      schema_version: "veripilot.capability_call.v1",
      record_source: "capability-runner",
      run_id: buildRunId,
      generated_at: new Date().toISOString(),
      milestone: "M1",
      phase: "build_loop",
      capability: "deveco.cli",
      command: "build",
      status: "ok",
      adapter_status: "ok",
      exit_code: 0,
      project,
      workflow_binding: {
        approved_plan_hash: planHash(reqDir),
        prd_hash: prdHash,
        project_source_hash: sourceRevision.hash,
        project_source_algorithm: sourceRevision.algorithm
      },
      evidence: ["build_log", "hap_artifact"],
      archived_evidence: [
        { ok: true, type: "build_log", milestone: "M1", destination: "artifacts/m1-build.log", sha256: sha256File(buildLog) },
        { ok: true, type: "hap_artifact", milestone: "M1", destination: "artifacts/m1-entry.hap", sha256: sha256File(hap) }
      ],
      output_validation: { ok: true, expected_schema: "veripilot.adapter_result.v1", actual_schema: "veripilot.adapter_result.v1", errors: [] }
    }) + "\n");
    write(screenshot, pngFixture());
    const humanConfirmationText = [
      "Action: approve",
      "Confirmed By: user",
      `Approved Plan Hash: ${planHash(reqDir)}`,
      `PRD Hash: ${prdHash}`,
      `Project: ${project}`,
      `Project Source Hash: ${sourceRevision.hash}`,
      `Project Source Algorithm: ${sourceRevision.algorithm}`,
      `Latest Build Run ID: ${buildRunId}`,
      `Latest Build Evidence Hashes: ${buildEvidenceHashes.join(", ")}`,
      `Screenshot Hashes: m1-app-screenshot.png=${sha256File(screenshot)}`,
      "",
      "Explicit user confirmation recorded."
    ].join("\n") + "\n";
    write(humanConfirmation, humanConfirmationText);
    const evidenceRevision = qaBinding.milestoneEvidenceRevision(reqDir, "M1", ["SR-1"]);
    const contractRevision = qaBinding.workflowContractRevision(reqDir);
    acceptedState.milestones.M1.qa_acceptance_binding = {
      schema_version: "veripilot.qa_acceptance_binding.v1",
      accepted_at: new Date().toISOString(),
      decision: "accepted",
      approved_plan_hash: planHash(reqDir),
      prd_hash: prdHash,
      project,
      project_source_hash: sourceRevision.hash,
      project_source_algorithm: sourceRevision.algorithm,
      evidence_hash: evidenceRevision.hash,
      evidence_algorithm: evidenceRevision.algorithm,
      evidence_entry_count: evidenceRevision.entry_count,
      workflow_contract_hash: contractRevision.hash,
      workflow_contract_algorithm: contractRevision.algorithm,
      workflow_contract_file_count: contractRevision.file_count,
      workflow_contract_components: contractRevision.components,
      latest_build_run_id: buildRunId,
      latest_build_evidence_hashes: buildEvidenceHashes,
      visual_evidence: [{
        destination: "artifacts/m1-app-screenshot.png",
        sha256: sha256File(screenshot)
      }],
      visual_provenance: {
        mode: "human",
        destination: "artifacts/m1-human-confirmation.md",
        sha256: sha256File(humanConfirmation)
      }
    };
    writeJson(path.join(reqDir, "pilot-state.json"), acceptedState);
    const contractCheck = run(["lib/contract-check.js", reqDir]);
    assert.strictEqual(contractCheck.status, 0, contractCheck.stderr || contractCheck.stdout);
    const consistencyCheck = run(["lib/pilot-check.js", reqDir]);
    assert.strictEqual(consistencyCheck.status, 0, consistencyCheck.stderr || consistencyCheck.stdout);
    const staticGate = run(["lib/static-gate.js", reqDir, "--project", project, "--milestone", "M1"]);
    assert.strictEqual(staticGate.status, 0, staticGate.stderr || staticGate.stdout);
    const visualGate = visualIntegrity.inspectBoundVisual(reqDir, "M1", acceptedState.milestones.M1.qa_acceptance_binding, {
      planHash: planHash(reqDir),
      prdHash,
      project,
      projectSourceHash: sourceRevision.hash,
      projectSourceAlgorithm: sourceRevision.algorithm
    });
    assert.strictEqual(visualGate.ok, true, visualGate.reason);
    result = run(["lib/state.js", "resume", reqDir]);
    assert.match(result.stdout, /done \(nothing to resume\)/);

    acceptedState.milestones.M1.status = "done";
    writeJson(path.join(reqDir, "pilot-state.json"), acceptedState);
    result = run(["lib/state.js", "resume", reqDir]);
    assert.match(result.stdout, /resume from S7/,
      "legacy or crafted done milestone status must not bypass canonical QA acceptance semantics");
    acceptedState.milestones.M1.status = "accepted";
    writeJson(path.join(reqDir, "pilot-state.json"), acceptedState);

    const baselineBinding = JSON.parse(JSON.stringify(acceptedState.milestones.M1.qa_acceptance_binding));
    acceptedState.milestones.M1.qa_acceptance_binding.workflow_contract_components["PRD.md"] = "0".repeat(64);
    writeJson(path.join(reqDir, "pilot-state.json"), acceptedState);
    result = run(["lib/state.js", "resume", reqDir]);
    assert.match(result.stdout, /resume from S7/,
      "a hybrid contract binding with a mismatched PRD component must not complete");
    acceptedState.milestones.M1.qa_acceptance_binding = JSON.parse(JSON.stringify(baselineBinding));

    const otherProject = path.join(reqDir, "different-target-project");
    write(path.join(otherProject, "entry", "src", "main", "ets", "pages", "Index.ets"), originalSource);
    acceptedState.milestones.M1.qa_acceptance_binding.project = otherProject;
    writeJson(path.join(reqDir, "pilot-state.json"), acceptedState);
    result = run(["lib/state.js", "resume", reqDir]);
    assert.match(result.stdout, /resume from S7/, "a QA binding for another project must not complete the canonical project");

    write(humanConfirmation, humanConfirmationText.replace("Confirmed By: user", "Confirmed By: automation"));
    acceptedState.milestones.M1.qa_acceptance_binding = JSON.parse(JSON.stringify(baselineBinding));
    acceptedState.milestones.M1.qa_acceptance_binding.visual_provenance.sha256 = sha256File(humanConfirmation);
    const tamperedVisualEvidence = qaBinding.milestoneEvidenceRevision(reqDir, "M1", ["SR-1"]);
    acceptedState.milestones.M1.qa_acceptance_binding.evidence_hash = tamperedVisualEvidence.hash;
    acceptedState.milestones.M1.qa_acceptance_binding.evidence_algorithm = tamperedVisualEvidence.algorithm;
    acceptedState.milestones.M1.qa_acceptance_binding.evidence_entry_count = tamperedVisualEvidence.entry_count;
    writeJson(path.join(reqDir, "pilot-state.json"), acceptedState);
    result = run(["lib/state.js", "resume", reqDir]);
    assert.match(result.stdout, /resume from S7/, "changing the visual approval actor must fail even when binding hashes are recomputed");

    write(humanConfirmation, humanConfirmationText);
    acceptedState.milestones.M1.qa_acceptance_binding = baselineBinding;
    writeJson(path.join(reqDir, "pilot-state.json"), acceptedState);
    result = run(["lib/state.js", "resume", reqDir]);
    assert.match(result.stdout, /done \(nothing to resume\)/, "restoring the exact visual proof must restore completion");

    const originalPrd = fs.readFileSync(path.join(reqDir, "PRD.md"), "utf8");
    fs.appendFileSync(path.join(reqDir, "PRD.md"), "post-acceptance edit\n");
    result = run(["lib/state.js", "resume", reqDir]);
    assert.match(result.stdout, /resume from S7/, "PRD edits after acceptance must invalidate completion");
    write(path.join(reqDir, "PRD.md"), originalPrd);
    write(source, "import router from '@ohos.router';\n// M1_ACCEPTED_OK\n// source revision two\n");
    result = run(["lib/state.js", "resume", reqDir]);
    assert.match(result.stdout, /resume from S7/, "project edits after acceptance must invalidate completion");
    write(source, originalSource);
    fs.unlinkSync(proof);
    result = run(["lib/state.js", "resume", reqDir]);
    assert.match(result.stdout, /resume from S7/, "evidence deletion after acceptance must invalidate completion");
    write(proof, "proof\n");
    write(path.join(reqDir, "prd-status.md"), "| SR | Failure |\n|---|---|\n| SR-1 | PASS |\n");
    result = run(["lib/state.js", "resume", reqDir]);
    assert.match(result.stdout, /resume from S7/, "status-table header edits must invalidate milestone evidence");
    write(path.join(reqDir, "prd-status.md"), passingStatusTable(["SR-1"]));
    const originalIr = fs.readFileSync(path.join(reqDir, "IR.md"), "utf8");
    fs.appendFileSync(path.join(reqDir, "IR.md"), "post-acceptance IR drift\n");
    result = run(["lib/state.js", "resume", reqDir]);
    assert.match(result.stdout, /resume from S7/, "upstream contract edits must invalidate completion");
    write(path.join(reqDir, "IR.md"), originalIr);

    writePlanFixture(reqDir, ["M1", "M2"]);
    const incomplete = JSON.parse(fs.readFileSync(path.join(reqDir, "pilot-state.json"), "utf8"));
    incomplete.approved_plan_hash = planHash(reqDir);
    incomplete.current_plan_hash = planHash(reqDir);
    writeJson(path.join(reqDir, "pilot-state.json"), incomplete);
    result = run(["lib/state.js", "resume", reqDir]);
    assert.match(result.stdout, /resume from S7/, "an omitted planned milestone must prevent completion");

    incomplete.milestones.M2 = { status: "accepted" };
    incomplete.approved_plan_hash = "stale-plan-hash";
    writeJson(path.join(reqDir, "pilot-state.json"), incomplete);
    result = run(["lib/state.js", "resume", reqDir]);
    assert.match(result.stdout, /resume from S7/, "post-acceptance plan drift must prevent completion");

    incomplete.approved_plan_hash = planHash(reqDir);
    writeJson(path.join(reqDir, "pilot-state.json"), incomplete);
    write(path.join(reqDir, "relations.json"), "{ invalid\n");
    result = run(["lib/state.js", "resume", reqDir]);
    assert.match(result.stdout, /resume from S7/, "invalid current relations must prevent completion");
  } finally {
    fs.rmSync(reqDir, { recursive: true, force: true });
  }
}

const tests = [
  testFailedValidationCannotPersistApproval,
  testIrConfirmationCannotBeInitializedOrForged,
  testAutoProofsAreBoundToTheirRunInterval,
  testRemovedMilestoneAndCurrentMilestoneAreReconciled,
  testStaleRelationsCannotResurrectRemovedMilestone,
  testRelationsCannotSwapPlanContainmentOwners,
  testFlowSchedulesOnlyHardRequiresDependencies,
  testFlowRejectsSkippingFirstRunnableMilestone,
  testGranularityDeclarationsCannotConflict,
  testBooleanRecommendationMustMatchChoiceRecord,
  testFlowAndReadinessRequirePlanApproval,
  testBuildReadinessRequiresCurrentRequestProjectLock,
  testReviewVerdictsAreBoundToOneArtifactRevision,
  testExpectedNextIterationRevisionRemainsAdvanceable,
  testForgedApprovedReviewWithEmptyRecordsFailsClosed,
  testReviewCannotApproveWithMissingLoopArtifacts,
  testReviewPathsRejectTraversalAndSymlinks,
  testScopeWriteRecoversAndIgnoresAlreadyAcceptedHigherMilestones,
  testStateResumeDoesNotTreatMissingOrCorruptPilotStateAsComplete
];

for (const test of tests) {
  test();
  console.log(`PASS ${test.name}`);
}

console.log(`approval-review-test: ${tests.length} PASS`);
