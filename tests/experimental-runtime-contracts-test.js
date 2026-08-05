#!/usr/bin/env node
"use strict";

const assert = require("assert");
const fs = require("fs");
const path = require("path");

const contracts = require("../lib/experimental-contracts/index.js");
const gate = contracts.gate;
const milestonePlan = contracts.milestonePlan;

function clone(value) {
  return JSON.parse(JSON.stringify(value));
}

function artifactMetrics(conclusions = {}) {
  return gate.ARTIFACT_METRICS.map((name) => ({
    name,
    conclusion: conclusions[name] || "PASSED",
    basis: [`Evidence for ${name}`]
  }));
}

function milestoneMetrics(conclusions = {}) {
  return gate.MILESTONE_METRICS.map((name) => ({
    name,
    conclusion: conclusions[name] || "PASSED",
    basis: `Evidence for ${name}`
  }));
}

function exitMetrics(conclusions = {}) {
  return gate.STAGE_3_EXIT_METRICS.map((name) => ({
    name,
    conclusion: conclusions[name] || "PASSED",
    basis: `Evidence for ${name}`
  }));
}

function stage1Request(overrides = {}) {
  return gate.buildGateRequest({
    "request-id": "request-7",
    subject: "stage-1",
    "attempt-id": "attempt-2",
    "gate-call-id": "gate-call-3",
    gate_ref: "stage-1-machine-verification-agent",
    input_refs: ["artifacts/stages/stage-1/attempt-2/input-view.json"],
    input_digest: "a".repeat(64),
    ...overrides
  });
}

function stage1Result(overrides = {}) {
  return {
    schema_version: gate.GATE_RESULT_SCHEMA_VERSION,
    "request-id": "request-7",
    subject: "stage-1",
    "attempt-id": "attempt-2",
    "gate-call-id": "gate-call-3",
    request_digest: gate.gateRequestDigest(stage1Request()),
    result: "PASSED",
    metrics: artifactMetrics(),
    ...overrides
  };
}

function validPlan() {
  return {
    schema_version: milestonePlan.MILESTONE_PLAN_SCHEMA_VERSION,
    implementation_order: ["M1", "M2"],
    milestones: [
      {
        id: "M1",
        sr_ids: ["SR-1"],
        depends_on: [],
        acceptance_goals: ["The base behavior is implemented and verified."],
        expected_verikit: []
      },
      {
        id: "M2",
        sr_ids: ["SR-2", "SR-3"],
        depends_on: ["M1"],
        acceptance_goals: ["The dependent behavior is implemented and verified."],
        expected_verikit: [
          {
            kit: "network-kit",
            purpose: "Verify the remote flow",
            sr_ids: ["SR-2"]
          }
        ]
      }
    ],
    srs: [
      { id: "SR-1", milestone_id: "M1", depends_on: [] },
      { id: "SR-2", milestone_id: "M2", depends_on: ["SR-1"] },
      { id: "SR-3", milestone_id: "M2", depends_on: ["SR-2"] }
    ]
  };
}

function planningRequest(overrides = {}) {
  return {
    schema_version: milestonePlan.PLANNING_VALIDATION_REQUEST_SCHEMA_VERSION,
    "request-id": "request-1",
    subject: milestonePlan.PLANNING_SUBJECT,
    "attempt-id": "attempt-001",
    "validation-call-id": "validation-call-001",
    validator_ref: "milestones-json-structure-validator",
    plan_ref: "spec/milestones.json",
    snapshot_ref: "artifacts/stages/stage-3/planning/attempt-001/plan.json",
    "plan-digest": "c".repeat(64),
    ...overrides
  };
}

function planningResult(overrides = {}) {
  const result = {
    schema_version: milestonePlan.PLANNING_VALIDATION_RESULT_SCHEMA_VERSION,
    "request-id": "request-1",
    subject: milestonePlan.PLANNING_SUBJECT,
    "attempt-id": "attempt-001",
    "validation-call-id": "validation-call-001",
    "plan-digest": "c".repeat(64),
    status: "valid",
    errors: [],
    ...overrides
  };
  if (!Object.prototype.hasOwnProperty.call(overrides, "request_digest")) {
    result.request_digest = milestonePlan.planningValidationRequestDigest(planningRequest({ "plan-digest": result["plan-digest"] }));
  }
  return result;
}

function testGateRequestIdentityMetricSetsAndSafeReferences() {
  const request = stage1Request();
  assert.strictEqual(gate.validateGateRequest(request), true);
  assert.deepStrictEqual(request.required_metrics, [...gate.ARTIFACT_METRICS]);
  assert.deepStrictEqual(
    gate.buildGateRequest({
      "request-id": "request-m1",
      subject: "milestone:M1",
      "attempt-id": "attempt-1",
      "gate-call-id": "gate-call-1",
      gate_ref: "common-milestone-gate",
      input_refs: ["artifacts/milestones/M1/attempt-1/input-view.json"],
      input_digest: "b".repeat(64)
    }).required_metrics,
    [...gate.MILESTONE_METRICS]
  );
  assert.deepStrictEqual(
    gate.buildGateRequest({
      "request-id": "request-exit",
      subject: "stage-3-exit",
      "attempt-id": "exit-attempt-1",
      "gate-call-id": "gate-call-9",
      gate_ref: "stage-3-exit-machine-verification-agent",
      input_refs: ["artifacts/stages/stage-3/exit/attempt-1/input-view.json"],
      input_digest: "c".repeat(64)
    }).required_metrics,
    [...gate.STAGE_3_EXIT_METRICS]
  );

  assert.throws(
    () => gate.validateGateRequest({ ...request, required_metrics: gate.ARTIFACT_METRICS.slice(0, 2) }),
    /must contain exactly/
  );
  const wrongResultMetrics = stage1Result();
  wrongResultMetrics.metrics[0].name = "Task Completeness";
  assert.throws(() => gate.validateGateResult(wrongResultMetrics), /must contain exactly/);
  const duplicateResultMetrics = stage1Result();
  duplicateResultMetrics.metrics[1].name = duplicateResultMetrics.metrics[0].name;
  assert.throws(() => gate.validateGateResult(duplicateResultMetrics), /duplicate metric/);
  assert.throws(() => gate.validateGateRequest({ ...request, "request-id": "../request" }), /bounded safe/);
  assert.throws(() => gate.validateGateRequest({ ...request, gate_ref: "agents/stage-1" }), /bounded safe/);
  assert.throws(() => gate.validateGateRequest({ ...request, "gate-call-id": "g".repeat(129) }), /bounded safe/);
  for (const reference of ["../secrets", "/absolute/path", "C:\\absolute", "spec\\file.json", "a//b", "a/", "a/./b", "a/../b", "a\0b", "a\nb"] ) {
    assert.throws(
      () => gate.validateGateRequest({ ...request, input_refs: [reference] }),
      /canonical relative reference/,
      reference
    );
  }
  assert.throws(() => gate.validateGateRequest({ ...request, score: 0.9 }), /aggregate scoring fields are forbidden/);
  const scoredResult = stage1Result();
  scoredResult.metrics[0].score = 1;
  assert.throws(() => gate.validateGateResult(scoredResult), /aggregate scoring fields are forbidden/);
  const deepUnknown = {};
  let cursor = deepUnknown;
  for (let index = 0; index < 15000; index += 1) cursor = cursor.next = { score: 0 };
  assert.throws(
    () => gate.validateGateRequest({ ...request, unexpected: deepUnknown }),
    (error) => error instanceof gate.ExperimentalGateContractError
      && !(error instanceof RangeError)
      && error.errors.length <= 64
      && error.message.length < 10000
  );
}

function testGateResultExactIdentity() {
  const request = stage1Request();
  const result = stage1Result();
  assert.strictEqual(gate.assertMatchingGateIdentity(request, result), true);

  const mutations = {
    "request-id": "request-8",
    subject: "stage-2",
    "attempt-id": "attempt-3",
    "gate-call-id": "gate-call-4"
  };
  for (const [field, value] of Object.entries(mutations)) {
    assert.throws(
      () => gate.assertMatchingGateIdentity(request, { ...result, [field]: value }),
      (error) => error instanceof gate.ExperimentalGateIdentityError && error.errors.some((item) => item.path === `$.${field}`),
      field
    );
  }
  const changedInput = stage1Request({ input_refs: ["artifacts/stages/stage-1/attempt-2/changed-input-view.json"] });
  assert.throws(
    () => gate.assertMatchingGateIdentity(changedInput, result),
    (error) => error instanceof gate.ExperimentalGateIdentityError
      && error.errors.some((item) => item.path === "$.request_digest"
        && item.message.includes(gate.gateRequestDigest(changedInput))
        && !item.message.includes("undefined")),
    "stale Gate results must not replay against changed request inputs"
  );
}

function testGateOutcomeSemantics() {
  assert.strictEqual(gate.validateGateResult(stage1Result({ warnings: ["Optional wording cleanup remains."] })), true);
  assert.throws(
    () => gate.validateGateResult(stage1Result({ metrics: artifactMetrics({ "Artifact Consistency": "FAILED" }) })),
    /PASSED requires every metric/
  );
  assert.throws(() => gate.validateGateResult(stage1Result({ issues: ["Unexpected issue"] })), /PASSED cannot contain issues/);

  const revision = stage1Result({
    result: "REVISION_REQUIRED",
    metrics: artifactMetrics({ "Artifact Completeness": "FAILED" }),
    issues: ["SR-4 has no observable acceptance intent."],
    revision_targets: ["stage-1"]
  });
  assert.strictEqual(gate.validateGateResult(revision), true);
  assert.throws(() => gate.validateGateResult({ ...revision, issues: [] }), /requires explicit issues/);
  assert.throws(() => gate.validateGateResult({ ...revision, revision_targets: [] }), /requires at least one revision target/);
  assert.throws(() => gate.validateGateResult({ ...revision, metrics: artifactMetrics() }), /requires at least one FAILED/);
  assert.throws(
    () => gate.validateGateResult({ ...revision, metrics: artifactMetrics({ "Artifact Completeness": "BLOCKED" }) }),
    /cannot contain a BLOCKED metric/
  );

  const blocked = stage1Result({
    result: "BLOCKED",
    metrics: artifactMetrics({ "Constraint Compliance": "BLOCKED" }),
    blocked_on: ["The required specification source is unavailable."]
  });
  assert.strictEqual(gate.validateGateResult(blocked), true);
  assert.throws(() => gate.validateGateResult({ ...blocked, blocked_on: [] }), /requires at least one blocked-on/);
  assert.throws(
    () => gate.validateGateResult({ ...blocked, metrics: artifactMetrics({ "Artifact Completeness": "FAILED" }) }),
    /requires at least one BLOCKED/
  );
  assert.throws(
    () => gate.validateGateResult({
      ...blocked,
      metrics: artifactMetrics({ "Artifact Completeness": "FAILED", "Constraint Compliance": "BLOCKED" })
    }),
    /cannot contain a FAILED metric/
  );
  assert.throws(() => gate.validateGateResult(stage1Result({ result: "APPROVED" })), /must be one of/);
}

function testGateRevisionTargetsAndStage3Mapping() {
  assert.strictEqual(gate.isLegalRevisionTarget("stage-1", "stage-1"), true);
  assert.strictEqual(gate.isLegalRevisionTarget("stage-1", "stage-2"), false);
  assert.strictEqual(gate.isLegalRevisionTarget("stage-2", "stage-1"), true);
  assert.strictEqual(gate.isLegalRevisionTarget("stage-2", "stage-2"), true);
  assert.strictEqual(gate.isLegalRevisionTarget("milestone:M2", "milestone:M2"), true);
  assert.strictEqual(gate.isLegalRevisionTarget("milestone:M2", "planning"), true);
  assert.strictEqual(gate.isLegalRevisionTarget("milestone:M2", "milestone:M1"), false);
  assert.strictEqual(gate.isLegalRevisionTarget("stage-3-exit", "milestone:M19"), true);
  assert.strictEqual(gate.isLegalRevisionTarget("stage-3-exit", "planning"), true);

  const exitRevision = {
    schema_version: gate.GATE_RESULT_SCHEMA_VERSION,
    "request-id": "request-exit",
    subject: "stage-3-exit",
    "attempt-id": "exit-attempt-1",
    "gate-call-id": "gate-call-9",
    request_digest: "d".repeat(64),
    result: "REVISION_REQUIRED",
    metrics: exitMetrics({ "Task Completeness": "FAILED" }),
    issues: ["M2 lacks required evidence.", "The milestone partition is incomplete."],
    revision_targets: ["milestone:M2", "planning"],
    revision_items: [
      { id: "exit-issue-1", issue: "M2 lacks required evidence.", targets: ["milestone:M2"] },
      { id: "exit-issue-2", issue: "The milestone partition is incomplete.", targets: ["planning"] }
    ]
  };
  assert.strictEqual(gate.validateGateResult(exitRevision), true);
  assert.throws(
    () => gate.validateGateResult({ ...exitRevision, revision_items: [] }),
    /requires at least one revision item/
  );
  const mixed = clone(exitRevision);
  mixed.revision_items[0].targets = ["milestone:M2", "planning"];
  mixed.revision_targets = ["milestone:M2", "planning"];
  assert.throws(() => gate.validateGateResult(mixed), /cannot mix planning and milestone/);
  const wrongIssueOrder = clone(exitRevision);
  wrongIssueOrder.issues.reverse();
  assert.throws(() => gate.validateGateResult(wrongIssueOrder), /issues must match/);
  const wrongUnion = clone(exitRevision);
  wrongUnion.revision_targets.reverse();
  assert.throws(() => gate.validateGateResult(wrongUnion), /first-seen union/);
  const duplicateItemId = clone(exitRevision);
  duplicateItemId.revision_items[1].id = duplicateItemId.revision_items[0].id;
  assert.throws(() => gate.validateGateResult(duplicateItemId), /duplicates "exit-issue-1"/);
  assert.throws(
    () => gate.validateGateResult(stage1Result({
      revision_items: [{ id: "issue-1", issue: "Not applicable.", targets: ["stage-1"] }]
    })),
    /PASSED cannot contain revision items/
  );
}

function testMilestoneOwnershipUniquenessAndFrozenByteDigest() {
  const plan = validPlan();
  assert.strictEqual(milestonePlan.validateMilestonePlan(plan), true);
  const frozenBytes = Buffer.from(JSON.stringify(plan));
  assert.deepStrictEqual(milestonePlan.parseAndValidateMilestonePlan(frozenBytes), plan);
  assert.throws(() => milestonePlan.parseAndValidateMilestonePlan({}), /string or Buffer/);
  assert.throws(() => milestonePlan.parseAndValidateMilestonePlan("{"), /malformed JSON/);
  const duplicateTopLevelKey = JSON.stringify(plan).replace(
    `{"schema_version":"${milestonePlan.MILESTONE_PLAN_SCHEMA_VERSION}"`,
    `{"schema_version":"attacker-v0","schema_version":"${milestonePlan.MILESTONE_PLAN_SCHEMA_VERSION}"`
  );
  assert.throws(() => milestonePlan.parseAndValidateMilestonePlan(duplicateTopLevelKey), /duplicate object key/);
  const duplicateNestedKey = JSON.stringify(plan).replace('"id":"M1"', '"id":"M9","id":"M1"');
  assert.throws(() => milestonePlan.digestMilestonePlan(duplicateNestedKey), /duplicate object key/);
  const invalidUtf8 = Buffer.from(frozenBytes);
  const textOffset = invalidUtf8.indexOf(Buffer.from("The base"));
  assert(textOffset >= 0);
  invalidUtf8[textOffset] = 0xff;
  assert.throws(() => milestonePlan.parseAndValidateMilestonePlan(invalidUtf8), /malformed JSON/);
  const reordered = {
    srs: plan.srs,
    milestones: plan.milestones,
    implementation_order: plan.implementation_order,
    schema_version: plan.schema_version
  };
  const reorderedBytes = Buffer.from(JSON.stringify(reordered));
  assert.notStrictEqual(milestonePlan.digestMilestonePlan(frozenBytes), milestonePlan.digestMilestonePlan(reorderedBytes));
  assert.notStrictEqual(milestonePlan.digestMilestonePlan(frozenBytes), milestonePlan.digestMilestonePlan(JSON.stringify(plan, null, 2)));
  assert.strictEqual(milestonePlan.digestMilestonePlan(frozenBytes), milestonePlan.digestMilestonePlan(Buffer.from(frozenBytes)));
  assert.match(milestonePlan.digestMilestonePlan(frozenBytes), /^[a-f0-9]{64}$/);
  assert.throws(() => milestonePlan.digestMilestonePlan(plan), /string or Buffer/);
  assert.throws(() => milestonePlan.canonicalJson({ bad: Number.NaN }), /non-finite/);

  const duplicateSrRecord = validPlan();
  duplicateSrRecord.srs.push(clone(duplicateSrRecord.srs[0]));
  assert.throws(() => milestonePlan.validateMilestonePlan(duplicateSrRecord), /duplicates SR-1/);

  const duplicateOwnership = validPlan();
  duplicateOwnership.milestones[1].sr_ids.push("SR-1");
  assert.throws(() => milestonePlan.validateMilestonePlan(duplicateOwnership), /more than one Milestone/);

  const mismatchedOwner = validPlan();
  mismatchedOwner.srs[1].milestone_id = "M1";
  assert.throws(() => milestonePlan.validateMilestonePlan(mismatchedOwner), /ownership/);

  const missingRecord = validPlan();
  missingRecord.srs = missingRecord.srs.filter((sr) => sr.id !== "SR-3");
  assert.throws(() => milestonePlan.validateMilestonePlan(missingRecord), /has no SR record/);

  const executionState = validPlan();
  executionState.milestones[0].status = "complete";
  assert.throws(() => milestonePlan.validateMilestonePlan(executionState), /status: is not allowed/);
}

function testMilestoneDependencyDagAndOrder() {
  const incompleteOrder = validPlan();
  incompleteOrder.implementation_order = ["M1"];
  assert.throws(() => milestonePlan.validateMilestonePlan(incompleteOrder), /every Milestone exactly once/);

  const reversedOrder = validPlan();
  reversedOrder.implementation_order = ["M2", "M1"];
  assert.throws(() => milestonePlan.validateMilestonePlan(reversedOrder), /must precede dependent M2/);

  const missingMilestone = validPlan();
  missingMilestone.milestones[1].depends_on = ["M9"];
  assert.throws(() => milestonePlan.validateMilestonePlan(missingMilestone), /M9 does not exist/);

  const milestoneCycle = validPlan();
  milestoneCycle.milestones[0].depends_on = ["M2"];
  assert.throws(() => milestonePlan.validateMilestonePlan(milestoneCycle), /dependency cycle detected/);

  const srCycle = validPlan();
  srCycle.srs[1].depends_on = ["SR-3"];
  assert.throws(() => milestonePlan.validateMilestonePlan(srCycle), /dependency cycle detected/);

  const laterDependency = validPlan();
  laterDependency.srs[0].depends_on = ["SR-2"];
  assert.throws(() => milestonePlan.validateMilestonePlan(laterDependency), /must not follow M1/);

  const missingSr = validPlan();
  missingSr.srs[2].depends_on = ["SR-99"];
  assert.throws(() => milestonePlan.validateMilestonePlan(missingSr), /SR-99 does not exist/);

  const deepIds = Array.from({ length: 6000 }, (_, index) => `SR-${index + 1}`);
  const deepPlan = {
    schema_version: milestonePlan.MILESTONE_PLAN_SCHEMA_VERSION,
    implementation_order: ["M1"],
    milestones: [{
      id: "M1",
      sr_ids: deepIds,
      depends_on: [],
      acceptance_goals: ["The deep dependency chain remains valid."],
      expected_verikit: []
    }],
    srs: deepIds.map((id, index) => ({
      id,
      milestone_id: "M1",
      depends_on: index + 1 < deepIds.length ? [deepIds[index + 1]] : []
    }))
  };
  assert.doesNotThrow(() => milestonePlan.validateMilestonePlan(deepPlan));
  deepPlan.srs[0].depends_on = [deepIds[1]];
  for (let index = 1; index < deepPlan.srs.length - 1; index += 1) {
    deepPlan.srs[index].depends_on = [deepIds[index + 1], deepIds[0]];
  }
  deepPlan.srs[deepPlan.srs.length - 1].depends_on = [deepIds[0]];
  assert.throws(
    () => milestonePlan.validateMilestonePlan(deepPlan),
    (error) => error instanceof milestonePlan.ExperimentalMilestonePlanContractError
      && error.errors.some((item) => item.code === "dependency-cycle")
      && error.errors.length <= 64
      && error.message.length < 10000
  );
}

function testMilestoneVeriKitOwnershipAndUniqueness() {
  const foreignSr = validPlan();
  foreignSr.milestones[1].expected_verikit[0].sr_ids = ["SR-1"];
  assert.throws(() => milestonePlan.validateMilestonePlan(foreignSr), /not owned by this Milestone/);

  const duplicateKit = validPlan();
  duplicateKit.milestones[1].expected_verikit.push({
    kit: "network-kit",
    purpose: "A second declaration is ambiguous",
    sr_ids: ["SR-3"]
  });
  assert.throws(() => milestonePlan.validateMilestonePlan(duplicateKit), /duplicates network-kit/);

  const unsafeKit = validPlan();
  unsafeKit.milestones[1].expected_verikit[0].kit = "../../network-kit";
  assert.throws(() => milestonePlan.validateMilestonePlan(unsafeKit), /bounded safe VeriKit id/);
}

function testPlanningEnvelopesBindExactIdentityAndSafeReferences() {
  const digest = milestonePlan.digestMilestonePlan(JSON.stringify(validPlan()));
  const ready = {
    schema_version: milestonePlan.PLANNING_READY_SCHEMA_VERSION,
    signal: "PLANNING_READY",
    "request-id": "request-1",
    subject: milestonePlan.PLANNING_SUBJECT,
    "attempt-id": "attempt-001",
    "plan-digest": digest,
    "affected-milestones": ["M2"]
  };
  assert.strictEqual(milestonePlan.validatePlanningReady(ready), true);

  const request = planningRequest({ "plan-digest": digest });
  const result = planningResult({ "plan-digest": digest });
  assert.strictEqual(milestonePlan.assertMatchingPlanningValidationIdentity(request, result), true);
  const missingRequestDigest = { ...result };
  delete missingRequestDigest.request_digest;
  assert.throws(() => milestonePlan.validatePlanningValidationResult(missingRequestDigest), /request_digest/);
  for (const [field, value] of Object.entries({
    validator_ref: "alternate-milestones-validator",
    plan_ref: "spec/alternate-milestones.json",
    snapshot_ref: "artifacts/stages/stage-3/planning/attempt-001/changed-plan.json"
  })) {
    assert.throws(
      () => milestonePlan.assertMatchingPlanningValidationIdentity({ ...request, [field]: value }, result),
      (error) => error instanceof milestonePlan.ExperimentalPlanningIdentityError
        && error.errors.some((item) => item.path === "$.request_digest"),
      `stale planning result must not replay after ${field} changes`
    );
  }
  for (const [field, value] of Object.entries({
    "request-id": "request-2",
    "attempt-id": "attempt-002",
    "validation-call-id": "validation-call-002",
    "plan-digest": "d".repeat(64)
  })) {
    assert.throws(
      () => milestonePlan.assertMatchingPlanningValidationIdentity(request, { ...result, [field]: value }),
      (error) => error instanceof milestonePlan.ExperimentalPlanningIdentityError &&
        error.errors.some((item) => item.path === `$.${field}`),
      field
    );
  }
  assert.throws(
    () => milestonePlan.validatePlanningValidationRequest(planningRequest({ plan_ref: "../milestones.json" })),
    /canonical relative reference/
  );
  assert.throws(
    () => milestonePlan.validatePlanningValidationRequest(planningRequest({ snapshot_ref: "artifacts\\plan.json" })),
    /canonical relative reference/
  );
  assert.throws(
    () => milestonePlan.validatePlanningValidationRequest(planningRequest({ validator_ref: "validators/plan" })),
    /bounded safe validator reference/
  );
  assert.throws(
    () => milestonePlan.validatePlanningValidationRequest(planningRequest({ "request-id": "r".repeat(129) })),
    /bounded safe request id/
  );
  assert.throws(
    () => milestonePlan.validatePlanningValidationResult(planningResult({ status: "invalid", errors: [] })),
    /must explain invalid or unavailable/
  );
  assert.strictEqual(milestonePlan.validatePlanningValidationResult(planningResult({
    status: "unavailable",
    errors: [{ code: "validator-unavailable", path: "$", message: "validator is offline" }]
  })), true);
}

function testSparseArraysFailClosed() {
  const request = stage1Request();
  assert.throws(
    () => gate.validateGateRequest({ ...request, input_refs: new Array(1) }),
    /dense array/
  );
  assert.throws(
    () => gate.validateGateResult(stage1Result({ warnings: new Array(1) })),
    /dense array/
  );
  const sparsePlan = validPlan();
  sparsePlan.milestones[1].expected_verikit = new Array(1);
  assert.throws(() => milestonePlan.validateMilestonePlan(sparsePlan), /dense array/);
  const sparseOrderPlan = validPlan();
  sparseOrderPlan.implementation_order = new Array(2);
  sparseOrderPlan.implementation_order[1] = "x";
  assert.throws(
    () => milestonePlan.validateMilestonePlan(sparseOrderPlan),
    (error) => error instanceof milestonePlan.ExperimentalMilestonePlanContractError
      && /dense array/.test(error.message)
  );
  assert.throws(
    () => milestonePlan.validatePlanningValidationResult(planningResult({ status: "invalid", errors: new Array(1) })),
    /dense array/
  );
  const hugeSparse = new Array(0xffffffff);
  assert.throws(() => gate.validateGateRequest({ ...request, input_refs: hugeSparse }), /dense array/);
  const hugeSparsePlan = validPlan();
  hugeSparsePlan.implementation_order = hugeSparse;
  assert.throws(() => milestonePlan.validateMilestonePlan(hugeSparsePlan), /dense array/);
  const arrayWithMetadata = ["artifacts/stages/stage-1/attempt-2/input-view.json"];
  arrayWithMetadata.extra = "unbound";
  assert.throws(() => gate.validateGateRequest({ ...request, input_refs: arrayWithMetadata }), /dense array/);
}

function testExperimentalSchemasAreStrictAndAligned() {
  const schemaDirectory = path.join(__dirname, "..", "schemas", "experimental");
  const filenames = [
    "veripilot.gate-request.v0.2.schema.json",
    "veripilot.gate-result.v0.2.schema.json",
    "veripilot.milestones.v0.2.schema.json",
    "veripilot.planning-ready.v0.2.schema.json",
    "veripilot.planning-validation-request.v0.2.schema.json",
    "veripilot.planning-validation-result.v0.2.schema.json"
  ];
  for (const filename of filenames) {
    const schema = JSON.parse(fs.readFileSync(path.join(schemaDirectory, filename), "utf8"));
    assert.strictEqual(schema.$schema, "https://json-schema.org/draft/2020-12/schema");
    assert.match(schema.$id, /\/schemas\/experimental\//);
    assert.strictEqual(schema.type, "object");
    assert.strictEqual(schema.additionalProperties, false);
    assert.ok(Array.isArray(schema.required) && schema.required.length > 0);
  }
  const requestSchema = JSON.parse(fs.readFileSync(
    path.join(schemaDirectory, "veripilot.gate-request.v0.2.schema.json"),
    "utf8"
  ));
  const relativeRef = new RegExp(requestSchema.$defs.relativeRef.pattern);
  assert.strictEqual(relativeRef.test("artifacts/stages/stage-1/input-view.json"), true);
  for (const invalid of [
    "../secret", "/absolute", "a\\b", "a/../b", "a//b", "a/", "a\0b", "a\nb",
    "artifacts/con", "foo/a:b", "foo/a?b", "foo/a.", "foo/ a", `foo/${"a".repeat(256)}`
  ]) {
    assert.strictEqual(relativeRef.test(invalid), false, invalid);
  }
  assert.strictEqual(requestSchema.$defs.safeId.maxLength, 128);
  assert.strictEqual(requestSchema.properties.input_refs.items.$ref, "#/$defs/relativeRef");
}

const tests = [
  testGateRequestIdentityMetricSetsAndSafeReferences,
  testGateResultExactIdentity,
  testGateOutcomeSemantics,
  testGateRevisionTargetsAndStage3Mapping,
  testMilestoneOwnershipUniquenessAndFrozenByteDigest,
  testMilestoneDependencyDagAndOrder,
  testMilestoneVeriKitOwnershipAndUniqueness,
  testPlanningEnvelopesBindExactIdentityAndSafeReferences,
  testSparseArraysFailClosed,
  testExperimentalSchemasAreStrictAndAligned
];

for (const test of tests) {
  test();
  console.log(`PASS ${test.name}`);
}

console.log(`experimental-runtime-contracts-test: ${tests.length} PASS`);
