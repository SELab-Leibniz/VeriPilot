#!/usr/bin/env node
const assert = require("assert");
const crypto = require("crypto");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { spawnSync } = require("child_process");
const projectRevision = require("../lib/project-revision.js");
const pilotReview = require("../lib/pilot-review.js");
const statusIntegrity = require("../lib/status-integrity.js");
const qaBinding = require("../lib/qa-binding.js");
const uiAssertionIntegrity = require("../lib/ui-assertion-integrity.js");

const repoRoot = path.resolve(__dirname, "..");
const qaScript = path.join(repoRoot, "lib", "pilot-qa.js");
const stateScript = path.join(repoRoot, "lib", "state.js");
const checkScript = path.join(repoRoot, "lib", "pilot-check.js");
const readinessScript = path.join(repoRoot, "lib", "pilot-readiness.js");
const evidenceScript = path.join(repoRoot, "lib", "pilot-evidence.js");

function write(file, text) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, text);
}

function appendJsonl(file, record) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.appendFileSync(file, JSON.stringify(record) + "\n");
}

function run(script, args) {
  return spawnSync(process.execPath, [script, ...args], {
    cwd: repoRoot,
    encoding: "utf8",
    shell: false
  });
}

function output(result) {
  return `${result.stdout || ""}${result.stderr || ""}`;
}
function statusTable(rows) {
  return [
    "| SR | build-packaged | install-accepted | runtime-verified | Current Result | Evidence |",
    "| --- | --- | --- | --- | --- | --- |",
    ...rows.map(row => `| ${row[0]} | ${row[1]} | ${row[2] || "PASS"} | ${row[3] || "PASS"} | ${row[4] || "PASS"} | ${row[5] || "build, install, and runtime evidence"} |`),
    ""
  ].join("\n");
}

function sha256(file) {
  return crypto.createHash("sha256").update(fs.readFileSync(file)).digest("hex");
}
function hapFixture() {
  return Buffer.from("UEsDBBQAAAAAAAAAAAAbPY3GlQAAAJUAAAALAAAAbW9kdWxlLmpzb257ImFwcCI6eyJidW5kbGVOYW1lIjoiY29tLmV4YW1wbGUudmVyaXBpbG90IiwidmVyc2lvbkNvZGUiOjEsInZlcnNpb25OYW1lIjoiMS4wLjAifSwibW9kdWxlIjp7Im5hbWUiOiJlbnRyeSIsInR5cGUiOiJlbnRyeSIsImRldmljZVR5cGVzIjpbInBob25lIl19fVBLAwQUAAAAAAAAAAAAIwQoXBEAAAARAAAADwAAAGV0cy9tb2R1bGVzLmFiY1BBTkRBAAAAVkVSSVBJTE9UUEsBAhQAFAAAAAAAAAAAABs9jcaVAAAAlQAAAAsAAAAAAAAAAAAAAAAAAAAAAG1vZHVsZS5qc29uUEsBAhQAFAAAAAAAAAAAACMEKFwRAAAAEQAAAA8AAAAAAAAAAAAAAAAAvgAAAGV0cy9tb2R1bGVzLmFiY1BLBQYAAAAAAgACAHYAAAD8AAAAAAA=", "base64");
}
function pngFixture() {
  return Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=", "base64");
}
function readyIrText() {
  return [
    "# QA Integrity Requirement",
    "", "## Product Overview", "Verify milestone behavior.",
    "", "## User Roles", "One local user.",
    "", "## Functional Requirements", "Provide both milestone features.",
    "", "## Information Architecture", "One application page.",
    "", "## Data and Interfaces", "Local data only.",
    "", "## Permission Matrix", "No permissions.",
    "", "## External Configuration", "None.",
    "", "## Non-Functional Requirements", "Reliable local operation.",
    "", "## Acceptance Criteria", "All milestone checks pass.",
    "", "## Technical Notes", "Use ArkUI.",
    "", "## Change Log", "Initial draft.", ""
  ].join("\n");
}

function runnerBuildRecord(reqDir, milestone) {
  const prefix = milestone.toLowerCase();
  const buildName = `${prefix}-build.log`;
  const hapName = `${prefix}-entry.hap`;
  const buildHash = sha256(path.join(reqDir, "artifacts", buildName));
  const hapHash = sha256(path.join(reqDir, "artifacts", hapName));
  const state = JSON.parse(fs.readFileSync(path.join(reqDir, "pilot-state.json"), "utf8"));
  const prdHash = crypto.createHash("sha256").update(fs.readFileSync(path.join(reqDir, "PRD.md"))).digest("hex").slice(0, 16);
  const revision = projectRevision.projectSourceRevision(path.join(path.dirname(reqDir), "project"));
  return {
    schema_version: "veripilot.capability_call.v1",
    run_id: crypto.randomUUID(),
    generated_at: new Date().toISOString(),
    milestone,
    phase: "build_loop",
    capability: "deveco.cli",
    command: "build",
    status: "ok",
    exit_code: 0,
    adapter_status: "ok",
    project: path.join(path.dirname(reqDir), "project"),
    record_source: "capability-runner",
    workflow_binding: {
      approved_plan_hash: state.approved_plan_hash,
      prd_hash: prdHash,
      project_source_hash: revision.hash,
      project_source_algorithm: revision.algorithm,
      project_source_file_count: revision.file_count
    },
    evidence: ["build_log", "hap_artifact"],
    archived_evidence: [
      { ok: true, type: "build_log", milestone, destination: `artifacts/${buildName}`, sha256: buildHash, source_sha256: buildHash },
      { ok: true, type: "hap_artifact", milestone, destination: `artifacts/${hapName}`, sha256: hapHash, source_sha256: hapHash }
    ],
    output_validation: {
      ok: true,
      expected_schema: "veripilot.adapter_result.v1",
      actual_schema: "veripilot.adapter_result.v1",
      errors: []
    }
  };
}

function addEvidenceProvenance(reqDir, project, milestone) {
  const prefix = milestone.toLowerCase();
  const state = JSON.parse(fs.readFileSync(path.join(reqDir, "pilot-state.json"), "utf8"));
  const prdHash = crypto.createHash("sha256").update(fs.readFileSync(path.join(reqDir, "PRD.md"))).digest("hex").slice(0, 16);
  const revision = projectRevision.projectSourceRevision(project);
  for (const [type, name] of [
    ["verify_output", `${prefix}-verify-output.log`],
    ["stage_task_summary", `${prefix}-milestone-summary.md`],
    ["test_results", `${prefix}-test-result.log`]
  ]) {
    appendJsonl(path.join(reqDir, "artifacts", "evidence-provenance.jsonl"), {
      schema_version: "veripilot.evidence_provenance.v1",
      generated_at: new Date().toISOString(),
      milestone,
      type,
      destination: `artifacts/${name}`,
      sha256: sha256(path.join(reqDir, "artifacts", name)),
      project,
      workflow_binding: {
        approved_plan_hash: state.approved_plan_hash,
        prd_hash: prdHash,
        project_source_hash: revision.hash,
        project_source_algorithm: revision.algorithm
      }
    });
  }
}

function addTraceEvidence(reqDir, milestone, sr, options = {}) {
  const artifacts = path.join(reqDir, "artifacts");
  appendJsonl(path.join(artifacts, "skill-calls.jsonl"), {
    schema_version: "veripilot.skill_call.v1",
    generated_at: new Date().toISOString(),
    milestone,
    phase: "selection_loop",
    skill: "kit-selection",
    sr,
    subtask: `${sr} selection`,
    reason: `${sr} requires an ArkUI implementation kit`,
    output: "arkui",
    status: "ok"
  });
  appendJsonl(path.join(artifacts, "agent-calls.jsonl"), {
    schema_version: "veripilot.agent_call.v1",
    generated_at: new Date().toISOString(),
    milestone,
    phase: "build_loop",
    agent: "harmony-app-builder",
    sr,
    subtask: `${sr} build`,
    reason: `Implement the approved ${sr} milestone slice`,
    output: `${sr} implementation completed`,
    status: options.agentStatus || "ok"
  });
  if (options.includeRunner !== false) {
    appendJsonl(path.join(artifacts, "capability-calls.jsonl"), runnerBuildRecord(reqDir, milestone));
  }
}

function addPhysicalEvidence(reqDir, milestone, visualMode) {
  const prefix = milestone.toLowerCase();
  const artifacts = path.join(reqDir, "artifacts");
  write(path.join(artifacts, `${prefix}-entry.hap`), hapFixture());
  write(path.join(artifacts, `${prefix}-build.log`), "BUILD SUCCESSFUL\nexit_code=0\n");
  write(path.join(artifacts, `${prefix}-verify-output.log`), "verify-app success exit 0\ninstall success exit_code=0\n");
  write(path.join(artifacts, `${prefix}-milestone-summary.md`), `${milestone} task summary\n`);
  write(path.join(artifacts, `${prefix}-test-result.log`), `${milestone} tests pass\n`);
  const state = JSON.parse(fs.readFileSync(path.join(reqDir, "pilot-state.json"), "utf8"));
  const prdHash = crypto.createHash("sha256").update(fs.readFileSync(path.join(reqDir, "PRD.md"))).digest("hex").slice(0, 16);
  const project = path.join(path.dirname(reqDir), "project");
  const sourceRevision = projectRevision.projectSourceRevision(project);
  const approval = [
    "Action: approve",
    "Confirmed By: user",
    `Approved Plan Hash: ${state.approved_plan_hash}`,
    `PRD Hash: ${prdHash}`,
    `Project: ${project}`,
    `Project Source Hash: ${sourceRevision.hash}`,
    `Project Source Algorithm: ${sourceRevision.algorithm}`
  ];
  try {
    const calls = fs.readFileSync(path.join(artifacts, "capability-calls.jsonl"), "utf8")
      .split(/\r?\n/).filter(Boolean).map(line => JSON.parse(line));
    const builds = calls.filter(call => call.record_source === "capability-runner"
      && call.phase === "build_loop" && call.command === "build"
      && String(call.milestone).toUpperCase() === milestone.toUpperCase());
    const latest = builds[builds.length - 1];
    if (latest && latest.run_id) {
      const hashes = (latest.archived_evidence || [])
        .filter(item => ["build_log", "hap_artifact"].includes(item.type))
        .map(item => `${item.destination}=${item.sha256}`).sort();
      approval.push(`Latest Build Run ID: ${latest.run_id}`);
      approval.push(`Latest Build Evidence Hashes: ${hashes.join(", ")}`);
    }
  } catch {}
  const approvalText = approval.join("\n");
  if (visualMode === "deferred") {
    write(path.join(artifacts, `${prefix}-visual-deferral.md`), `Mode: final_manual_runtime_acceptance\n${approvalText}\nScreenshot Hashes: none\n\nExplicit final manual visual acceptance deferral.\n`);
  } else {
    const screenshot = path.join(artifacts, `${prefix}-app-screenshot.png`);
    write(screenshot, pngFixture());
    write(path.join(artifacts, `${prefix}-human-confirmation.md`), `${approvalText}\nScreenshot Hashes: ${prefix}-app-screenshot.png=${sha256(screenshot)}\n\nExplicit user confirmation recorded.\n`);
  }
  addEvidenceProvenance(reqDir, project, milestone);
}

function qa(reqDir, project, milestone) {
  return run(qaScript, [reqDir, "--project", project, "--milestone", milestone, "--write"]);
}

function readJson(file) {
  return JSON.parse(fs.readFileSync(file, "utf8"));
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

function testScopedUiAssertionSemantics() {
  const prd = [
    "# Contract",
    "",
    "The app contains a button and text on its home page.",
    "",
    "## Acceptance Checklist",
    "",
    "| Milestone | SR | Acceptance criterion |",
    "| --- | --- | --- |",
    "| M1 | SR-1 | The exact visible result is M1_ACCEPTED. |",
    "| M2 | SR-2 | The exact visible result is M2_ACCEPTED. |",
    ""
  ].join("\n");
  assert.strictEqual(uiAssertionIntegrity.inspectScopedExpectation(prd, "M1", ["SR-1"], "M1_ACCEPTED").ok, true);
  assert.strictEqual(uiAssertionIntegrity.inspectScopedExpectation(prd, "M1", ["SR-1"], "M2_ACCEPTED").ok, false,
    "an assertion declared only for another milestone must not pass");
  const misleading = prd.replace("M2_ACCEPTED", "M1_WRONG_SCOPE");
  assert.strictEqual(uiAssertionIntegrity.inspectScopedExpectation(misleading, "M1", ["SR-1"], "M1_WRONG_SCOPE").ok, false,
    "a milestone token inside expected text must not masquerade as the row scope");
  for (const generic of ["app", "button", "text", "page"]) {
    assert.strictEqual(uiAssertionIntegrity.inspectScopedExpectation(prd, "M1", ["SR-1"], generic).ok, false,
      `${generic} must not become proof merely because it appears in PRD prose`);
  }
  assert.strictEqual(uiAssertionIntegrity.inspectScopedExpectation(
    "# PRD\n\n## Notes\nM1 SR-1 M1_ACCEPTED\n",
    "M1",
    ["SR-1"],
    "M1_ACCEPTED"
  ).ok, false, "assertions outside the acceptance contract must not pass");
}

function testStrictStatusSemantics() {
  assert.strictEqual(statusIntegrity.normalizedStatusVerdict("✅ FAIL"), false);
  for (const value of ["pending", "blocked", "partial", "almost", "WIP", "needs review", "NOT PASS"]) {
    assert.notStrictEqual(statusIntegrity.normalizedStatusVerdict(value), true, `${value} must not pass`);
  }
  assert.strictEqual(statusIntegrity.prdStatusTablePassesSr("| SR | build |\n|---|---|\n| SR-1 | PASS |\n", "SR-1"), false,
    "legacy one-column status tables must not claim three-tier acceptance");
  assert.strictEqual(statusIntegrity.prdStatusTablePassesSr(statusTable([["SR-1", "PASS"]]), "SR-1"), true);
  assert.strictEqual(statusIntegrity.prdStatusTablePassesSr(statusTable([["SR-1", "PASS", "PASS", "PASS", "PASS", "none"]]), "SR-1"), false,
    "passing tier labels require concrete evidence");
  for (const clear of ["Blocking: none", "Blocking: no external blockers", "No external blocker", "Blocking: external blocker resolved", "not blocked"]) {
    assert.strictEqual(statusIntegrity.hasManualBlocker(clear), false, `${clear} must not create a blocker`);
  }
  for (const blocked of ["Blocking: external device", "⏸ awaiting human", "外部阻塞未解决", "manual verification pending"]) {
    assert.strictEqual(statusIntegrity.hasManualBlocker(blocked), true, `${blocked} must block`);
  }
  if (process.platform !== "win32") {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "veripilot-status-symlink-"));
    try {
      const reqDir = path.join(root, "request");
      const outside = path.join(root, "outside-status.md");
      fs.mkdirSync(reqDir);
      write(outside, statusTable([["SR-1", "PASS"]]));
      fs.symlinkSync(outside, path.join(reqDir, "prd-status.md"));
      const inspected = statusIntegrity.inspectFile(reqDir, ["SR-1"]);
      assert.strictEqual(inspected.ok, false);
      assert.match(inspected.reason, /unsafe|symlink/);
      assert.throws(() => qaBinding.milestoneEvidenceRevision(reqDir, "M1", ["SR-1"]), /unsafe|symlink/,
        "a symlinked status table must not enter a QA evidence binding");
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }

    const hardLinkRoot = fs.mkdtempSync(path.join(os.tmpdir(), "veripilot-status-hardlink-"));
    try {
      const reqDir = path.join(hardLinkRoot, "request");
      const outside = path.join(hardLinkRoot, "outside-status.md");
      fs.mkdirSync(reqDir);
      write(outside, statusTable([["SR-1", "PASS"]]));
      try {
        fs.linkSync(outside, path.join(reqDir, "prd-status.md"));
      } catch (error) {
        if (!["EPERM", "ENOTSUP", "EOPNOTSUPP", "ENOSYS"].includes(error && error.code)) throw error;
      }
      if (fs.existsSync(path.join(reqDir, "prd-status.md"))) {
        const inspected = statusIntegrity.inspectFile(reqDir, ["SR-1"]);
        assert.strictEqual(inspected.ok, false, "a hard-linked status table must not authorize acceptance");
        assert.match(inspected.reason, /hard link|exactly one|unsafe/i);
        assert.throws(() => qaBinding.milestoneEvidenceRevision(reqDir, "M1", ["SR-1"]), /hard link|exactly one|unsafe/i);
      }
    } finally {
      fs.rmSync(hardLinkRoot, { recursive: true, force: true });
    }

    const changingRoot = fs.mkdtempSync(path.join(os.tmpdir(), "veripilot-status-changing-"));
    const changingReq = path.join(changingRoot, "request");
    const changingFile = path.join(changingReq, "prd-status.md");
    fs.mkdirSync(changingReq);
    write(changingFile, statusTable([["SR-1", "PASS"]]));
    const originalReadFileSync = fs.readFileSync;
    let mutatedDuringRead = false;
    try {
      fs.readFileSync = function patchedReadFileSync(target, ...args) {
        const value = originalReadFileSync.call(fs, target, ...args);
        if (!mutatedDuringRead && typeof target === "number") {
          mutatedDuringRead = true;
          fs.appendFileSync(changingFile, "<!-- concurrent mutation -->\n");
        }
        return value;
      };
      const inspected = statusIntegrity.inspectFile(changingReq, ["SR-1"]);
      assert.strictEqual(mutatedDuringRead, true, "mid-read mutation regression did not exercise the fd reader");
      assert.strictEqual(inspected.ok, false, "a status table changed during read must fail closed");
      assert.match(inspected.reason, /changed while it was being read|unsafe/i);
    } finally {
      fs.readFileSync = originalReadFileSync;
      fs.rmSync(changingRoot, { recursive: true, force: true });
    }
  }
}

function testQaAndStateIntegrity() {
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), "veripilot-qa-state-"));
  const reqDir = path.join(temp, "request");
  const project = path.join(temp, "project");
  const source = path.join(project, "entry", "src", "main", "ets", "pages", "Index.ets");
  const pilotStatePath = path.join(reqDir, "pilot-state.json");
  try {
    write(path.join(reqDir, "PilotPlan.md"), `# Pilot Plan

## 3. Milestones

### M1: Foundation
- SR-1: Foundation behavior

## Cross-Milestone Notes
- SR-999: This SR must not leak into M1.

### M2: Follow-up
- SR-2: Follow-up behavior
`);
    write(path.join(reqDir, "IR.md"), readyIrText());
    let irResult = run(path.join(repoRoot, "lib", "ir-lifecycle.js"), ["init", reqDir, "--status", "draft"]);
    assert.strictEqual(irResult.status, 0, output(irResult));
    irResult = run(path.join(repoRoot, "lib", "ir-lifecycle.js"), ["confirm", reqDir, "--approval-command", "/veripilot:pilot approve"]);
    assert.strictEqual(irResult.status, 0, output(irResult));
    write(path.join(reqDir, "SR.md"), "Milestone Granularity: normal\n\n## SR-1\nFoundation\n\n## SR-2\nFollow-up\n");
    write(path.join(reqDir, "relations.json"), JSON.stringify({
      schema_version: "veripilot.relations.v1",
      nodes: [
        { id: "M1", type: "milestone" }, { id: "SR-1", type: "sr" },
        { id: "M2", type: "milestone" }, { id: "SR-2", type: "sr" }
      ],
      edges: [
        { from: "M1", to: "SR-1", type: "contains", strength: "hard", reason: "M1 owns SR-1" },
        { from: "M2", to: "SR-2", type: "contains", strength: "hard", reason: "M2 owns SR-2" }
      ]
    }, null, 2));
    write(path.join(reqDir, "kit-map.md"), `# Kit Map

## SR-1 Foundation behavior
- **Selected**: arkui
- **references**: ArkUI state and page patterns
- **Confidence**: auto-pass because the UI requirement has one direct match

## SR-2 Follow-up behavior
- **Selected**: arkui
- **references**: ArkUI interaction patterns
- **Confidence**: auto-pass because the follow-up remains in the same UI kit
`);
    write(path.join(reqDir, "PRD.md"), `# PRD

## Feature Kit Mapping Table
| Milestone | SR | Kit | Must output files |
| --- | --- | --- | --- |
| M1 | SR-1 | arkui | entry/src/main/ets/pages/Index.ets |
| M2 | SR-2 | arkui | entry/src/main/ets/pages/Index.ets |

## Data Structures And Keys
none

## Permission Matrix
none

## Acceptance Checklist
| Milestone | SR | Acceptance |
| --- | --- | --- |
| M1 | SR-1 | M1_FOUNDATION_OK |
| M2 | SR-2 | M2_FOLLOW_UP_OK |
`);
    write(path.join(reqDir, "prd-status.md"), statusTable([["SR-1", "PASS"]]));
    write(source, "import x from 'x';\n// M1_FOUNDATION_OK\n");
    write(path.join(reqDir, "state.json"), JSON.stringify({
      req_id: "qa-state-test",
      type: "R1",
      phase: "S7",
      status: "done",
      target_project: project
    }, null, 2));

    write(path.join(reqDir, "artifacts", "granularity-choice.json"), JSON.stringify({
      schema_version: "veripilot.granularity_choice.v1",
      mode: "user",
      selected: "normal",
      recommended: "normal",
      source: "explicit_user_selection",
      confirmed_by: "user",
      auto_run_id: null,
      reason: "User approved the normal milestone grouping.",
      sr_hash: crypto.createHash("sha256").update(fs.readFileSync(path.join(reqDir, "SR.md"))).digest("hex").slice(0, 16),
      plan_hash: crypto.createHash("sha256").update(fs.readFileSync(path.join(reqDir, "PilotPlan.md"))).digest("hex").slice(0, 16)
    }, null, 2));
    approveAllMachineReviews(reqDir);

    const approval = run(checkScript, [reqDir, "--approve-plan", "--approval-command", "/veripilot:pilot approve"]);
    assert.strictEqual(approval.status, 0, output(approval));

    const emptySummary = run(evidenceScript, ["summary", reqDir, "--milestone", "M1"]);
    assert.notStrictEqual(emptySummary.status, 0, "pilot-evidence summary must require meaningful --text");
    assert.match(output(emptySummary), /--text must contain an explicit, meaningful/);

    const unconfirmedDeferral = run(evidenceScript, [
      "visual-deferral", reqDir, "--milestone", "M1", "--mode", "final", "--text", "Defer visual QA to final manual acceptance."
    ]);
    assert.notStrictEqual(unconfirmedDeferral.status, 0);
    assert.match(output(unconfirmedDeferral), /--confirmed-by user/);

    addPhysicalEvidence(reqDir, "M1", "deferred");
    write(path.join(reqDir, "artifacts", "m1-visual-deferral.md"), "A filename alone must not authorize visual deferral.\n");
    addTraceEvidence(reqDir, "M1", "SR-1", { agentStatus: "failed" });
    const failedAgent = qa(reqDir, project, "M1");
    assert.notStrictEqual(failedAgent.status, 0, output(failedAgent));
    assert.match(fs.readFileSync(path.join(reqDir, "qa-report.md"), "utf8"), /FAIL artifacts include build_loop implementation trace/);
    addTraceEvidence(reqDir, "M1", "SR-1");
    const unboundDeferral = qa(reqDir, project, "M1");
    assert.notStrictEqual(unboundDeferral.status, 0, output(unboundDeferral));
    assert.match(fs.readFileSync(path.join(reqDir, "qa-report.md"), "utf8"), /FAIL visual deferral is explicit and bound to current workflow/);
    addPhysicalEvidence(reqDir, "M1", "deferred");

    write(path.join(reqDir, "prd-status.md"), statusTable([["SR-1", "FAIL"]]));
    let invalidStatus = qa(reqDir, project, "M1");
    assert.notStrictEqual(invalidStatus.status, 0, output(invalidStatus));
    assert.match(fs.readFileSync(path.join(reqDir, "qa-report.md"), "utf8"), /FAIL prd-status covers milestone SR ids/);
    write(path.join(reqDir, "prd-status.md"), "SR-1 PASS appears only in prose.\n");
    invalidStatus = qa(reqDir, project, "M1");
    assert.notStrictEqual(invalidStatus.status, 0, output(invalidStatus));
    write(path.join(reqDir, "prd-status.md"), statusTable([["SR-2", "PASS", "PASS", "PASS", "PASS", "depends on SR-1 proof"]]));
    invalidStatus = qa(reqDir, project, "M1");
    assert.notStrictEqual(invalidStatus.status, 0, output(invalidStatus), "an SR token in another row's prose must not satisfy the requested SR");
    write(path.join(reqDir, "prd-status.md"), statusTable([["SR-1", "pending"]]));
    invalidStatus = qa(reqDir, project, "M1");
    assert.notStrictEqual(invalidStatus.status, 0, output(invalidStatus));
    for (const negated of ["NOT PASS", "not verified", "never passed", "not yet passed", "not currently implemented", "cannot pass", "unable to pass"]) {
      write(path.join(reqDir, "prd-status.md"), statusTable([["SR-1", negated]]));
      invalidStatus = qa(reqDir, project, "M1");
      assert.notStrictEqual(invalidStatus.status, 0, output(invalidStatus), `${negated} must not be treated as a passing status`);
    }
    for (const incompleteRow of [
      "| SR | Build Status | Verify Status |\n| --- | --- | --- |\n| SR-1 | PASS | |",
      "| SR | Build Status | Verify Status |\n| --- | --- | --- |\n| SR-1 | PASS | unknown |"
    ]) {
      write(path.join(reqDir, "prd-status.md"), incompleteRow + "\n");
      invalidStatus = qa(reqDir, project, "M1");
      assert.notStrictEqual(invalidStatus.status, 0, output(invalidStatus), "every declared status column must pass");
    }
    for (const canonical of ["✅ 自动验证", "🟢 实现并达到 build-packaged"]) {
      write(path.join(reqDir, "prd-status.md"), statusTable([["SR-1", canonical, canonical, canonical, canonical]]));
      assert.strictEqual(qa(reqDir, project, "M1").status, 0, `canonical status should pass: ${canonical}`);
    }
    write(path.join(reqDir, "prd-status.md"), statusTable([["SR-1", "PASS"]]));
    const m1 = qa(reqDir, project, "M1");
    assert.strictEqual(m1.status, 0, output(m1));
    const m1Report = fs.readFileSync(path.join(reqDir, "qa-report.md"), "utf8");
    assert.match(m1Report, /Decision: visual_deferred/);
    const milestoneSrSection = m1Report.match(/## Milestone SRs\n([\s\S]*?)(?=\n## )/);
    assert(milestoneSrSection, "Milestone SR section missing");
    assert.match(milestoneSrSection[1], /SR-1/);
    assert.doesNotMatch(milestoneSrSection[1], /SR-999/);

    let state = readJson(pilotStatePath);
    assert.strictEqual(state.visual_acceptance_debts.M1.status, "deferred_to_final_manual_acceptance");
    assert.strictEqual(state.visual_acceptance_debt.milestone, "M1");
    assert.strictEqual(state.last_transition.approved_by_user, false);
    let resume = run(stateScript, ["resume", reqDir]);
    assert.strictEqual(resume.status, 0, output(resume));
    assert.match(resume.stdout, /resume from S7/);

    // Simulate state produced before the debt map existed. The next QA write
    // must migrate this scalar instead of losing it.
    delete state.visual_acceptance_debts;
    write(pilotStatePath, JSON.stringify(state, null, 2));
    resume = run(stateScript, ["resume", reqDir]);
    assert.strictEqual(resume.status, 0, output(resume));
    assert.match(resume.stdout, /resume from S7/);
    appendJsonl(path.join(reqDir, "artifacts", "capability-calls.jsonl"), {
      schema_version: "veripilot.capability_call.v1",
      generated_at: new Date().toISOString(),
      milestone: "M2",
      phase: "build_loop",
      capability: "deveco.cli",
      command: "build",
      status: "ok",
      exit_code: 0,
      adapter_status: "ok"
    });

    const m2WithoutM2Evidence = qa(reqDir, project, "M2");
    assert.notStrictEqual(m2WithoutM2Evidence.status, 0, output(m2WithoutM2Evidence));
    const missingM2Report = fs.readFileSync(path.join(reqDir, "qa-report.md"), "utf8");
    assert.match(missingM2Report, /Decision: rejected/);
    assert.match(missingM2Report, /- hap_artifact: missing/);
    assert.match(missingM2Report, /- build_log: missing/);
    assert.match(missingM2Report, /- app_screenshot: missing/);
    assert.match(missingM2Report, /FAIL artifacts include external build capability trace/);
    state = readJson(pilotStatePath);
    assert.strictEqual(state.visual_acceptance_debts.M1.milestone, "M1");

    write(path.join(reqDir, "prd-status.md"), statusTable([["SR-1", "PASS"], ["SR-2", "PASS"]]));
    write(source, "import x from 'x';\n// M1_FOUNDATION_OK\n// M2_FOLLOW_UP_OK\n");
    addPhysicalEvidence(reqDir, "M2", "screenshot");
    addTraceEvidence(reqDir, "M2", "SR-2", { includeRunner: false });
    appendJsonl(path.join(reqDir, "artifacts", "capability-calls.jsonl"), {
      schema_version: "veripilot.capability_call.v1",
      run_id: crypto.randomUUID(),
      generated_at: new Date().toISOString(),
      milestone: "M2",
      phase: "build_loop",
      capability: "deveco.cli",
      command: "build",
      status: "ok",
      exit_code: 0,
      adapter_status: "ok",
      project,
      record_source: "capability-runner",
      workflow_binding: {
        approved_plan_hash: readJson(pilotStatePath).approved_plan_hash,
        prd_hash: crypto.createHash("sha256").update(fs.readFileSync(path.join(reqDir, "PRD.md"))).digest("hex").slice(0, 16),
        project_source_hash: projectRevision.projectSourceRevision(project).hash,
        project_source_algorithm: "sha256-path-content-v1"
      },
      evidence: ["build_log", "hap_artifact"],
      archived_evidence: [],
      output_validation: { ok: true, expected_schema: "veripilot.adapter_result.v1", actual_schema: "veripilot.adapter_result.v1", errors: [] }
    });
    const unarchived = qa(reqDir, project, "M2");
    assert.notStrictEqual(unarchived.status, 0, output(unarchived));
    assert.match(fs.readFileSync(path.join(reqDir, "qa-report.md"), "utf8"), /FAIL artifacts include external build capability trace/);
    appendJsonl(path.join(reqDir, "artifacts", "capability-calls.jsonl"), runnerBuildRecord(reqDir, "M2"));
    write(path.join(reqDir, "artifacts", "m2-human-confirmation.md"), "Action: approve\nThis record has no workflow binding.\n");
    const unboundConfirmation = qa(reqDir, project, "M2");
    assert.notStrictEqual(unboundConfirmation.status, 0, output(unboundConfirmation));
    assert.match(fs.readFileSync(path.join(reqDir, "qa-report.md"), "utf8"), /FAIL human confirmation is explicit and bound to current workflow/);
    assert.match(fs.readFileSync(path.join(reqDir, "qa-report.md"), "utf8"), /FAIL runtime screenshot provenance is current/);
    addPhysicalEvidence(reqDir, "M2", "screenshot");
    const m2 = qa(reqDir, project, "M2");
    assert.strictEqual(m2.status, 0, output(m2));
    assert.match(fs.readFileSync(path.join(reqDir, "qa-report.md"), "utf8"), /Decision: accepted/);

    const provenancePath = path.join(reqDir, "artifacts", "evidence-provenance.jsonl");
    const fullProvenance = fs.readFileSync(provenancePath, "utf8");
    const summaryPath = path.join(reqDir, "artifacts", "m2-milestone-summary.md");
    const validSummary = fs.readFileSync(summaryPath, "utf8");
    write(summaryPath, "No stage task summary text provided.\n");
    const placeholderProvenance = fullProvenance.split(/\r?\n/).filter(Boolean).map(line => {
      const record = JSON.parse(line);
      if (String(record.milestone || "").toUpperCase() === "M2" && record.type === "stage_task_summary") {
        record.sha256 = sha256(summaryPath);
      }
      return JSON.stringify(record);
    }).join("\n") + "\n";
    write(provenancePath, placeholderProvenance);
    const placeholderSummary = qa(reqDir, project, "M2");
    assert.notStrictEqual(placeholderSummary.status, 0,
      "a provenance-bound placeholder must not satisfy the stage summary gate");
    assert.match(fs.readFileSync(path.join(reqDir, "qa-report.md"), "utf8"), /FAIL artifacts include stage task summary/);
    write(summaryPath, validSummary);
    write(provenancePath, fullProvenance);
    assert.strictEqual(qa(reqDir, project, "M2").status, 0,
      "restoring a meaningful summary must restore QA acceptance");

    const withoutM2Provenance = fullProvenance.split(/\r?\n/).filter(Boolean)
      .filter(line => String(JSON.parse(line).milestone || "").toUpperCase() !== "M2")
      .join("\n") + "\n";
    write(provenancePath, withoutM2Provenance);
    const forgedState = readJson(pilotStatePath);
    const forgedRevision = projectRevision.projectSourceRevision(project);
    const forgedPrdHash = crypto.createHash("sha256").update(fs.readFileSync(path.join(reqDir, "PRD.md"))).digest("hex").slice(0, 16);
    const forgedItems = [
      ["verify_output", "m2-verify-output.log"],
      ["test_results", "m2-test-result.log"],
      ["stage_task_summary", "m2-milestone-summary.md"]
    ].map(([type, name]) => ({
      ok: true,
      type,
      milestone: "M2",
      destination: `artifacts/${name}`,
      sha256: sha256(path.join(reqDir, "artifacts", name))
    }));
    appendJsonl(path.join(reqDir, "artifacts", "capability-calls.jsonl"), {
      schema_version: "veripilot.capability_call.v1",
      record_source: "manual",
      run_id: crypto.randomUUID(),
      generated_at: new Date().toISOString(),
      milestone: "M2",
      phase: "build_loop",
      capability: "deveco.cli",
      command: "build",
      status: "ok",
      adapter_status: "ok",
      exit_code: 0,
      project,
      workflow_binding: {
        approved_plan_hash: forgedState.approved_plan_hash,
        prd_hash: forgedPrdHash,
        project_source_hash: forgedRevision.hash,
        project_source_algorithm: forgedRevision.algorithm
      },
      archived_evidence: forgedItems,
      output_validation: { ok: true, expected_schema: "veripilot.adapter_result.v1", actual_schema: "veripilot.adapter_result.v1" }
    });
    const manualArchive = qa(reqDir, project, "M2");
    assert.notStrictEqual(manualArchive.status, 0,
      "a manually authored capability record must not satisfy runner evidence provenance");
    const manualArchiveReport = fs.readFileSync(path.join(reqDir, "qa-report.md"), "utf8");
    assert.match(manualArchiveReport, /FAIL non-build QA evidence provenance is current/);
    write(provenancePath, fullProvenance);
    assert.strictEqual(qa(reqDir, project, "M2").status, 0,
      "restoring authoritative evidence provenance must restore QA acceptance");

    const wrongProject = runnerBuildRecord(reqDir, "M2");
    wrongProject.project = path.join(temp, "different-project");
    appendJsonl(path.join(reqDir, "artifacts", "capability-calls.jsonl"), wrongProject);
    let staleBuild = qa(reqDir, project, "M2");
    assert.notStrictEqual(staleBuild.status, 0, output(staleBuild));
    assert.match(fs.readFileSync(path.join(reqDir, "qa-report.md"), "utf8"), /FAIL artifacts include external build capability trace/);
    appendJsonl(path.join(reqDir, "artifacts", "capability-calls.jsonl"), runnerBuildRecord(reqDir, "M2"));
    const staleHumanConfirmation = qa(reqDir, project, "M2");
    assert.notStrictEqual(staleHumanConfirmation.status, 0, "old human confirmation must not approve changed source");
    assert.match(fs.readFileSync(path.join(reqDir, "qa-report.md"), "utf8"), /FAIL human confirmation is explicit and bound to current workflow/);
    addPhysicalEvidence(reqDir, "M2", "screenshot");
    assert.strictEqual(qa(reqDir, project, "M2").status, 0);

    const failedLatestBuild = runnerBuildRecord(reqDir, "M2");
    failedLatestBuild.status = "failed";
    failedLatestBuild.adapter_status = "failed";
    failedLatestBuild.exit_code = 1;
    appendJsonl(path.join(reqDir, "artifacts", "capability-calls.jsonl"), failedLatestBuild);
    staleBuild = qa(reqDir, project, "M2");
    assert.notStrictEqual(staleBuild.status, 0, output(staleBuild));
    assert.match(fs.readFileSync(path.join(reqDir, "qa-report.md"), "utf8"), /FAIL artifacts include external build capability trace/);
    appendJsonl(path.join(reqDir, "artifacts", "capability-calls.jsonl"), runnerBuildRecord(reqDir, "M2"));
    assert.notStrictEqual(qa(reqDir, project, "M2").status, 0, "a rebuild requires fresh runtime confirmation");
    addPhysicalEvidence(reqDir, "M2", "screenshot");
    assert.strictEqual(qa(reqDir, project, "M2").status, 0);

    fs.appendFileSync(source, "// changed after the last successful build\n");
    staleBuild = qa(reqDir, project, "M2");
    assert.notStrictEqual(staleBuild.status, 0, output(staleBuild));
    assert.match(fs.readFileSync(path.join(reqDir, "qa-report.md"), "utf8"), /FAIL artifacts include external build capability trace/);
    appendJsonl(path.join(reqDir, "artifacts", "capability-calls.jsonl"), runnerBuildRecord(reqDir, "M2"));
    assert.notStrictEqual(qa(reqDir, project, "M2").status, 0, "source rebuild requires fresh runtime confirmation");
    addPhysicalEvidence(reqDir, "M2", "screenshot");
    assert.strictEqual(qa(reqDir, project, "M2").status, 0);

    state = readJson(pilotStatePath);
    assert.strictEqual(state.visual_acceptance_debts.M1.milestone, "M1");
    assert.strictEqual(state.visual_acceptance_debts.M2, undefined);
    assert.strictEqual(state.visual_acceptance_debt.milestone, "M1");
    assert.strictEqual(state.gate_status, "ready_to_advance_with_visual_debt");
    assert.strictEqual(state.last_transition.approved_by_user, false);
    resume = run(stateScript, ["resume", reqDir]);
    assert.strictEqual(resume.status, 0, output(resume));
    assert.match(resume.stdout, /resume from S7/);

    // Supplying an M1-scoped screenshot retires only M1's debt while preserving
    // the already-accepted M2 behavior for the cross-milestone regression gate.
    write(source, "import x from 'x';\n// M1_FOUNDATION_OK\n// M2_FOLLOW_UP_OK\n// changed after the last successful build\n");
    appendJsonl(path.join(reqDir, "artifacts", "capability-calls.jsonl"), runnerBuildRecord(reqDir, "M1"));
    addPhysicalEvidence(reqDir, "M1", "screenshot");
    const m1Resolved = qa(reqDir, project, "M1");
    assert.strictEqual(m1Resolved.status, 0,
      `${output(m1Resolved)}\n${fs.readFileSync(path.join(reqDir, "qa-report.md"), "utf8")}`);
    state = readJson(pilotStatePath);
    assert.deepStrictEqual(state.visual_acceptance_debts, {});
    assert.strictEqual(state.visual_acceptance_debt, null);
    assert.strictEqual(state.milestones.M1.visual_acceptance, "runtime_screenshot_present");
    assert.strictEqual(state.gate_status, "ready_to_advance");
    resume = run(stateScript, ["resume", reqDir]);
    assert.strictEqual(resume.status, 0, output(resume));
    assert.match(resume.stdout, /done \(nothing to resume\)/);

    if (process.platform !== "win32") {
      const hap = path.join(reqDir, "artifacts", "m1-entry.hap");
      const outsideHap = path.join(temp, "outside.hap");
      fs.unlinkSync(hap);
      write(outsideHap, hapFixture());
      fs.symlinkSync(outsideHap, hap);
      const symlinkQa = qa(reqDir, project, "M1");
      assert.notStrictEqual(symlinkQa.status, 0, output(symlinkQa));
      assert.match(fs.readFileSync(path.join(reqDir, "qa-report.md"), "utf8"), /- hap_artifact: missing/);
      const readiness = run(readinessScript, [reqDir, "--phase", "qa", "--milestone", "M1", "--project", project, "--json"]);
      const readinessJson = JSON.parse(readiness.stdout);
      assert(readinessJson.warnings.some(item => item.item === "m1-*.hap"));
    }
  } finally {
    fs.rmSync(temp, { recursive: true, force: true });
  }
}

testScopedUiAssertionSemantics();
console.log("PASS testScopedUiAssertionSemantics");
testStrictStatusSemantics();
console.log("PASS testStrictStatusSemantics");
testQaAndStateIntegrity();
console.log("PASS testQaAndStateIntegrity");
console.log("qa-state-integrity-test: 3 PASS");
