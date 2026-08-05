#!/usr/bin/env node
"use strict";

const assert = require("assert");
const crypto = require("crypto");
const fs = require("fs");
const os = require("os");
const path = require("path");

const integrity = require("../lib/integrity-envelope.js");
const projectRevision = require("../lib/project-revision.js");
const qaBinding = require("../lib/qa-binding.js");
const semantic = require("../lib/semantic-integrity.js");
const milestonePlan = require("../lib/experimental-contracts/milestone-plan.js");
const revisionManifest = require("../lib/revision-manifest.js");
const verification = require("../lib/verification-commit.js");
const verikit = require("../lib/verikit-coverage.js");
const scope = require("../lib/scope-amendment.js");
const projectSeal = require("../lib/project-seal.js");

const TIMES = Object.freeze({
  observed: "2026-08-05T00:00:00.000Z",
  boundary: "2026-08-05T00:00:30.000Z",
  covered: "2026-08-05T00:01:00.000Z",
  amended: "2026-08-05T00:00:20.000Z",
  amended2: "2026-08-05T00:00:25.000Z",
  committed: "2026-08-05T00:03:00.000Z",
  sealed: "2026-08-05T00:04:00.000Z"
});

function write(file, contents) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, contents);
}

function rawSha(contents) {
  return crypto.createHash("sha256").update(contents).digest("hex");
}

function clone(value) {
  return JSON.parse(JSON.stringify(value));
}

function expectCode(callback, code) {
  assert.throws(callback, error => error && error.code === code, `expected ${code}`);
}

function assertRootSchemaParity(schemaName, value) {
  let schemaPath = path.join(__dirname, "..", "schemas", schemaName);
  let schema = JSON.parse(fs.readFileSync(schemaPath, "utf8"));
  while (typeof schema.$ref === "string") {
    const [target, fragment = ""] = schema.$ref.split("#", 2);
    if (target) {
      schemaPath = path.resolve(path.dirname(schemaPath), target);
      schema = JSON.parse(fs.readFileSync(schemaPath, "utf8"));
    }
    if (fragment) {
      schema = fragment.replace(/^\//, "").split("/").reduce((current, token) => current[token.replace(/~1/g, "/").replace(/~0/g, "~")], schema);
    }
  }
  assert.strictEqual(schema.additionalProperties, false, `${schemaName} must reject unknown root fields`);
  assert.deepStrictEqual([...schema.required].sort(), Object.keys(schema.properties).sort(), `${schemaName} properties and required fields diverge`);
  assert.deepStrictEqual(Object.keys(value).sort(), [...schema.required].sort(), `${schemaName} does not describe its builder output`);
}

function schemaAcceptsEvidencePath(value) {
  const projectSchema = JSON.parse(fs.readFileSync(path.join(__dirname, "..", "schemas", "veripilot.project-revision-manifest.v1.schema.json"), "utf8"));
  const evidenceSchema = JSON.parse(fs.readFileSync(path.join(__dirname, "..", "schemas", "veripilot.evidence-revision-manifest.v1.schema.json"), "utf8"));
  const projectPath = projectSchema.$defs.projectPath;
  if (typeof value !== "string" || value.length < projectPath.minLength || value.length > projectPath.maxLength
      || !new RegExp(projectPath.pattern, "u").test(value)) return false;
  const alternatives = evidenceSchema.$defs.evidencePath.allOf[1].oneOf;
  return alternatives.filter(rule => rule.const === value || rule.pattern && new RegExp(rule.pattern, "u").test(value)).length === 1;
}

function projectManifestFromEntries(entries) {
  const revision = { algorithm: "sha256-path-content-v1", hash: revisionManifest.aggregate(entries), file_count: entries.length };
  return revisionManifest.createProjectManifest({ revision, entries });
}

function evidenceManifestFromEntries(entries) {
  const ordered = [...entries].sort((left, right) => integrity.compareCodeUnits(left.path, right.path));
  const revision = { algorithm: "sha256-milestone-evidence-v1", hash: revisionManifest.aggregate(ordered), entry_count: ordered.length };
  return revisionManifest.createEvidenceManifest({ revision, entries: ordered });
}

function semanticClaim(claimId, sourceHash) {
  return {
    claim_id: claimId,
    kind: "functional",
    statement: `${claimId} must be satisfied by the delivered project.`,
    authority: "baseline",
    priority: "must",
    applicability: "delivery",
    status: "active",
    source_refs: [{ artifact_id: "SR.md", sha256: sourceHash }]
  };
}

function fixture() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "vp-verification-foundation-"));
  const request = path.join(root, "request");
  const project = path.join(root, "project");
  fs.mkdirSync(request);
  fs.mkdirSync(project);
  const contractFiles = {
    "IR.md": "# Intent\n",
    "SR.md": "# Requirements\nSR-1\nSR-2\nSR-3\n",
    "kit-map.md": "# Kit map\nSR-1: arkui, map-kit\n",
    "PilotPlan.md": "# Plan\nM1\nM2\n",
    "relations.json": "{\"M1\":[\"SR-1\",\"SR-2\"],\"M2\":[\"SR-3\"]}\n",
    "PRD.md": "# PRD\n"
  };
  Object.entries(contractFiles).forEach(([name, contents]) => write(path.join(request, name), contents));
  const projectContents = {
    "entry/src/main/ets/components/Helper.ets": "@Component export struct Helper {}\n",
    "entry/src/main/ets/components/Toolbar.ets": "@Component export struct Toolbar {}\n",
    "entry/src/main/ets/model/Data.ets": "export class Data {}\n",
    "entry/src/main/ets/pages/Details.ets": "@Component struct Details {}\n",
    "entry/src/main/ets/pages/Evil.ets": "@Component struct Evil {}\n",
    "entry/src/main/ets/pages/Home.ets": "@Entry @Component struct Home {}\n",
    "shared/src/main/ets/components/Bridge.ets": "@Component export struct Bridge {}\n"
  };
  Object.entries(projectContents).forEach(([relative, contents]) => write(path.join(project, ...relative.split("/")), contents));
  const finalEntries = Object.keys(projectContents).map(relative => ({ path: relative, sha256: rawSha(projectContents[relative]) }));
  const projectManifest = revisionManifest.createProjectManifest({ revision: projectRevision.projectSourceRevision(project), entries: finalEntries });
  const baseEntries = finalEntries.map(entry => ({
    path: entry.path,
    sha256: /(?:Helper|Bridge)\.ets$/.test(entry.path) ? entry.sha256 : rawSha(`before:${entry.path}\n`)
  }));
  const baseProjectManifest = projectManifestFromEntries(baseEntries);

  const skillRecords = [
    { schema_version: "veripilot.skill_call.v1", generated_at: TIMES.observed, milestone: "M1", sr: "SR-1", phase: "selection_loop", skill: "kit-selection", reason: "SR-1 requires ArkUI verification.", output: "arkui", status: "ok" },
    { schema_version: "veripilot.skill_call.v1", generated_at: TIMES.observed, milestone: "M1", sr: "SR-1", phase: "selection_loop", skill: "kit-selection", reason: "SR-1 requires map behavior verification.", output: "map-kit", status: "ok" },
    { schema_version: "veripilot.skill_call.v1", generated_at: TIMES.observed, milestone: "M1", sr: "SR-2", phase: "selection_loop", skill: "kit-selection", reason: "This assertion verifies local fallback behavior only.", output: "not-applicable", status: "ok" },
    { schema_version: "veripilot.skill_call.v1", generated_at: TIMES.observed, milestone: "M1", sr: "SR-1", phase: "build_loop", skill: "unrelated-skill", reason: "This non-selection trace remains legal.", output: "ignored", status: "ok" }
  ];
  const skillLines = skillRecords.map(record => JSON.stringify(record));
  write(path.join(request, "artifacts", "skill-calls.jsonl"), `${skillLines.join("\n")}\n`);
  write(path.join(request, "artifacts", "m1-verification.json"), "{\"status\":\"passed\"}\n");
  const skillLogRef = { path: "artifacts/skill-calls.jsonl#M1", sha256: rawSha(skillLines.join("\n")) };
  const boundaryRecord = {
    schema_version: "veripilot.pre_mutation_boundary.v1",
    milestone: "M1",
    boundary_id: "boundary-m1",
    base_project_manifest_hash: baseProjectManifest.manifest_hash,
    skill_call_log_path: skillLogRef.path,
    pre_mutation_line_count: 3,
    prefix_sha256: rawSha(skillLines.slice(0, 3).join("\n")),
    captured_at: TIMES.boundary
  };
  const boundaryJson = integrity.canonicalJson(boundaryRecord);
  write(path.join(request, "artifacts", "m1-pre-mutation-boundary.json"), boundaryJson);
  const baseHome = baseProjectManifest.entries.find(entry => entry.path.endsWith("/Home.ets"));
  const baseEvil = baseProjectManifest.entries.find(entry => entry.path.endsWith("/Evil.ets"));
  const reachabilityRecord = {
    schema_version: scope.REACHABILITY_PARSER,
    milestone: "M1",
    relation: "route",
    from_file: baseHome,
    to_file: baseEvil,
    result: "reachable",
    analyzed_at: TIMES.observed
  };
  const reachabilityJson = integrity.canonicalJson(reachabilityRecord);
  write(path.join(request, "artifacts", "m1-reachability.json"), reachabilityJson);
  const workflowRevision = qaBinding.workflowContractRevision(request);
  const evidenceRevision = qaBinding.milestoneEvidenceRevision(request, "M1", ["SR-1", "SR-2"]);
  const evidenceEntries = [
    { path: "artifacts/m1-pre-mutation-boundary.json", sha256: rawSha(boundaryJson) },
    { path: "artifacts/m1-reachability.json", sha256: rawSha(reachabilityJson) },
    { path: "artifacts/m1-verification.json", sha256: rawSha("{\"status\":\"passed\"}\n") },
    skillLogRef
  ].sort((a, b) => integrity.compareCodeUnits(a.path, b.path));
  const evidenceManifest = revisionManifest.createEvidenceManifest({ revision: evidenceRevision, entries: evidenceEntries });
  const authorizationEntries = [evidenceEntries.find(entry => entry.path === "artifacts/m1-reachability.json")];
  const authorizationEvidenceManifest = revisionManifest.createEvidenceManifest({
    revision: { algorithm: "sha256-milestone-evidence-v1", hash: revisionManifest.aggregate(authorizationEntries), entry_count: authorizationEntries.length },
    entries: authorizationEntries
  });

  const srSourceHash = `sha256:${workflowRevision.components["SR.md"]}`;
  const semanticInput = semantic.createCapsule({
    request_id: "request-1",
    root_origin: "orchestrated",
    closure_scope: "global",
    source_bundle: { artifacts: integrity.WORKFLOW_COMPONENTS.map(name => ({
      artifact_id: name,
      path: name,
      sha256: `sha256:${workflowRevision.components[name]}`,
      kind: "workflow-contract"
    })) },
    claims: [semanticClaim("SOURCE-A", srSourceHash), semanticClaim("SOURCE-B", srSourceHash), semanticClaim("SOURCE-C", srSourceHash)]
  });
  const plan = {
    schema_version: milestonePlan.MILESTONE_PLAN_SCHEMA_VERSION,
    implementation_order: ["M1", "M2"],
    milestones: [
      { id: "M1", sr_ids: ["SR-1", "SR-2"], depends_on: [], acceptance_goals: ["Primary navigation is verified.", "Local fallback is verified."], expected_verikit: [
        { kit: "arkui", purpose: "Verify the primary view", sr_ids: ["SR-1"] },
        { kit: "map-kit", purpose: "Verify map behavior", sr_ids: ["SR-1"] }
      ] },
      { id: "M2", sr_ids: ["SR-3"], depends_on: ["M1"], acceptance_goals: ["The dependent detail flow is verified."], expected_verikit: [] }
    ],
    srs: [
      { id: "SR-1", milestone_id: "M1", depends_on: [] },
      { id: "SR-2", milestone_id: "M1", depends_on: [] },
      { id: "SR-3", milestone_id: "M2", depends_on: ["SR-1"] }
    ]
  };
  const planJson = JSON.stringify(plan);
  const planDigest = milestonePlan.digestMilestonePlan(planJson);
  const transition = semantic.createTransition(semanticInput, {
    component_id: "planning",
    stage_id: "stage-3",
    records: ["SOURCE-A", "SOURCE-B", "SOURCE-C"].map(claimId => ({ input_claim_id: claimId, disposition: "preserved", output_claim_ids: [claimId], rationale: "The validated plan preserves this requirement." })),
    output_claims: [semanticClaim("SOURCE-A", srSourceHash), semanticClaim("SOURCE-B", srSourceHash), semanticClaim("SOURCE-C", srSourceHash)],
    artifact_refs: ["spec/milestones.json"],
    artifact_bindings: [{ path: "spec/milestones.json", sha256: `sha256:${planDigest}` }]
  });
  const planningReady = { schema_version: milestonePlan.PLANNING_READY_SCHEMA_VERSION, signal: "PLANNING_READY", "request-id": "request-1", subject: milestonePlan.PLANNING_SUBJECT, "attempt-id": "attempt-001", "plan-digest": planDigest, "affected-milestones": [] };
  const planningValidationRequest = { schema_version: milestonePlan.PLANNING_VALIDATION_REQUEST_SCHEMA_VERSION, "request-id": "request-1", subject: milestonePlan.PLANNING_SUBJECT, "attempt-id": "attempt-001", "validation-call-id": "validation-call-001", validator_ref: "milestones-validator", plan_ref: "spec/milestones.json", snapshot_ref: "artifacts/planning/plan.json", "plan-digest": planDigest };
  const planningValidationResult = { schema_version: milestonePlan.PLANNING_VALIDATION_RESULT_SCHEMA_VERSION, "request-id": "request-1", subject: milestonePlan.PLANNING_SUBJECT, "attempt-id": "attempt-001", "validation-call-id": "validation-call-001", "plan-digest": planDigest, request_digest: milestonePlan.planningValidationRequestDigest(planningValidationRequest), status: "valid", errors: [] };
  const expectedClaims = [
    { claim_id: "CLAIM-1", milestone_id: "M1", sr_id: "SR-1", acceptance_id: "AC-1", acceptance_goal: "Primary navigation is verified.", semantic_claim_ids: ["SOURCE-A"] },
    { claim_id: "CLAIM-2", milestone_id: "M1", sr_id: "SR-2", acceptance_id: "AC-2", acceptance_goal: "Local fallback is verified.", semantic_claim_ids: ["SOURCE-B"] },
    { claim_id: "CLAIM-3", milestone_id: "M2", sr_id: "SR-3", acceptance_id: "AC-3", acceptance_goal: "The dependent detail flow is verified.", semantic_claim_ids: ["SOURCE-C"] }
  ];
  const acceptanceManifest = verification.createAcceptanceManifest({
    semantic_input_capsule: semanticInput,
    semantic_transition: transition,
    workflow_contract_revision: workflowRevision,
    planning_ready: planningReady,
    planning_validation_request: planningValidationRequest,
    planning_validation_result: planningValidationResult,
    planning_context: "initial",
    milestone_plan_json: planJson,
    pilot_plan_hash: workflowRevision.components["PilotPlan.md"],
    expected_claims: expectedClaims
  });
  return {
    root, request, project, workflowRevision, projectManifest, baseProjectManifest, evidenceManifest, authorizationEvidenceManifest,
    evidenceRef: evidenceEntries.find(entry => entry.path === "artifacts/m1-verification.json"),
    reachabilityRef: evidenceEntries.find(entry => entry.path === "artifacts/m1-reachability.json"), reachabilityJson,
    skillLogRef, skillLines, boundaryJson,
    preMutationBoundary: { parser: "veripilot.pre-mutation-boundary.v1", evidence_ref: evidenceEntries[0], normalized_json: boundaryJson },
    semanticInput, transition, plan, planJson, planningReady, planningValidationRequest, planningValidationResult,
    expectedClaims, acceptanceManifest
  };
}

function m1Claims(reverse = false) {
  const values = [
    {
      claim_id: "CLAIM-1", sr_id: "SR-1", acceptance_id: "AC-1", acceptance_goal: "Primary navigation is verified.", source_claim_ids: ["SOURCE-A"],
      statement: "SOURCE-A must be satisfied by the delivered project.", criticality: "p0", subject_refs: ["entry/src/main/ets/pages/Home.ets"],
      kit_obligations: reverse ? ["verikit:map-kit", "verikit:arkui"] : ["verikit:arkui", "verikit:map-kit"],
      obligations: reverse ? [{ obligation_id: "OB-2", kind: "runtime", subject_refs: ["entry/src/main/ets/components/Toolbar.ets", "entry/src/main/ets/pages/Details.ets"] }, { obligation_id: "OB-1", kind: "build", subject_refs: ["symbol:entry"] }]
        : [{ obligation_id: "OB-1", kind: "build", subject_refs: ["symbol:entry"] }, { obligation_id: "OB-2", kind: "runtime", subject_refs: ["entry/src/main/ets/components/Toolbar.ets", "entry/src/main/ets/pages/Details.ets"] }],
      waiver_policy: { allow_auto: false, allowed_approvers: ["user"] }
    },
    {
      claim_id: "CLAIM-2", sr_id: "SR-2", acceptance_id: "AC-2", acceptance_goal: "Local fallback is verified.", source_claim_ids: ["SOURCE-B"],
      statement: "SOURCE-B must be satisfied by the delivered project.", criticality: "p1", subject_refs: ["entry/src/main/ets/model/Data.ets"],
      no_kit_reason: "This assertion verifies local fallback behavior only.", obligations: [{ obligation_id: "OB-3", kind: "test" }]
    }
  ];
  return reverse ? values.reverse() : values;
}

function m2Claims() {
  return [{
    claim_id: "CLAIM-3", sr_id: "SR-3", acceptance_id: "AC-3", acceptance_goal: "The dependent detail flow is verified.", source_claim_ids: ["SOURCE-C"],
    statement: "SOURCE-C must be satisfied by the delivered project.", criticality: "p1", subject_refs: ["entry/src/main/ets/pages/Details.ets"],
    no_kit_reason: "This detail assertion requires no specialized Kit.", obligations: [{ obligation_id: "OB-4", kind: "test" }]
  }];
}

function contractFor(fx, milestone = "M1", claimValues = milestone === "M1" ? m1Claims() : m2Claims()) {
  return verification.createClaimContract({ workflow_contract_revision: fx.workflowRevision, acceptance_manifest: fx.acceptanceManifest, milestone_id: milestone, claims: claimValues });
}

function buildChain(fx, claimValues = m1Claims()) {
  const contract = contractFor(fx, "M1", claimValues);
  const observationSet = verification.createObservationSet({
    contract, milestone_id: "M1", attempt: 1, project_manifest: fx.projectManifest, evidence_manifest: fx.evidenceManifest,
    producer: { id: "qa-observer", role: "independent-observer" },
    observations: [
      { observation_id: "OBS-1", claim_id: "CLAIM-1", obligation_id: "OB-1", kind: "build", status: "observed", subject_refs: ["entry/src/main/ets/pages/Home.ets", "symbol:entry"], evidence_refs: [fx.evidenceRef] },
      { observation_id: "OBS-2", claim_id: "CLAIM-1", obligation_id: "OB-2", kind: "runtime", status: "observed", subject_refs: ["entry/src/main/ets/components/Toolbar.ets", "entry/src/main/ets/pages/Details.ets", "entry/src/main/ets/pages/Home.ets"], evidence_refs: [fx.evidenceRef] },
      { observation_id: "OBS-3", claim_id: "CLAIM-2", obligation_id: "OB-3", kind: "test", status: "observed", subject_refs: ["entry/src/main/ets/model/Data.ets"], evidence_refs: [fx.evidenceRef] }
    ]
  });
  const verdictSet = verification.createVerdictSet({ contract, observation_set: observationSet, oracle: { id: "deterministic-oracle", role: "verification-oracle" } });
  const commit = verification.createVerificationCommit({ milestone_id: "M1", attempt: 1, contract, observation_set: observationSet, verdict_set: verdictSet, generated_at: TIMES.committed });
  return { contract, observationSet, verdictSet, commit };
}

function sourceRecord(fx, lineNumber) {
  return { parser: "veripilot.safe-artifacts-jsonl.v1", log_ref: fx.skillLogRef, line_number: lineNumber, normalized_json: fx.skillLines[lineNumber - 1] };
}

function coverageFor(fx, contract, options = {}) {
  const receipts = [
    verikit.createInvocationReceipt({ contract, claim_ids: ["CLAIM-1"], source_record: sourceRecord(fx, 1) }),
    verikit.createInvocationReceipt({ contract, claim_ids: ["CLAIM-1"], source_record: sourceRecord(fx, 2) }),
    verikit.createInvocationReceipt({ contract, claim_ids: ["CLAIM-2"], source_record: sourceRecord(fx, 3) })
  ];
  const selected = receipts.filter((_, index) => !options.omitMap || index !== 1).filter((_, index) => !options.omitNoKit || index !== 2);
  return verikit.createVeriKitCoverage({
    contract, evidence_manifest: fx.evidenceManifest,
    skill_call_log: { parser: "veripilot.safe-artifacts-jsonl.v1", evidence_ref: fx.skillLogRef, lines: fx.skillLines },
    pre_mutation_boundary: fx.preMutationBoundary,
    invocation_receipts: selected,
    verified_at: options.verifiedAt || TIMES.covered
  });
}

function binding(fx, relative, base = false) {
  return (base ? fx.baseProjectManifest : fx.projectManifest).entries.find(entry => entry.path === relative);
}

function amendmentInputFor(fx, contract, overrides = {}) {
  const target = "entry/src/main/ets/pages/Evil.ets";
  const home = "entry/src/main/ets/pages/Home.ets";
  return {
    contract, milestone_id: "M1", sequence: 1, parent_contract_hash: contract.contract_hash,
    project_manifest: fx.baseProjectManifest, evidence_manifest: fx.authorizationEvidenceManifest,
    base_target_files: contract.planned_target_files, modules: ["entry"], add_target_files: [target], target_file_evidence: [binding(fx, target, true)],
    reachability_proofs: [{ parser: scope.REACHABILITY_PARSER, relation: "route", from_file: binding(fx, home, true), to_file: binding(fx, target, true), proof_ref: fx.reachabilityRef, normalized_json: fx.reachabilityJson }],
    acceptance_refs: ["AC-1"], evidence_refs: [fx.reachabilityRef], justification: "The runtime route graph reaches this existing page outside the original claim scope.",
    mode: "auto", human_approval: null, previous_amendment: null, recorded_at: TIMES.amended,
    ...overrides
  };
}

function amendmentFor(fx, contract, overrides = {}) {
  return scope.createScopeAmendment(amendmentInputFor(fx, contract, overrides));
}

function humanScopeFixture(fx, contract, options = {}) {
  const target = options.target || "entry/src/main/ets/pages/Evil.ets";
  const from = options.from || "entry/src/main/ets/pages/Home.ets";
  const relation = options.relation || "route";
  const modules = options.modules || ["entry"];
  const targetFiles = [...contract.planned_target_files, target].sort(integrity.compareCodeUnits);
  const justification = options.justification || "The accepted interaction needs its existing runtime host.";
  const proofRecord = {
    schema_version: scope.REACHABILITY_PARSER,
    milestone: "M1",
    relation,
    from_file: binding(fx, from, true),
    to_file: binding(fx, target, true),
    result: "reachable",
    analyzed_at: TIMES.observed
  };
  const proofJson = integrity.canonicalJson(proofRecord);
  const proofName = path.basename(target).replace(/[^A-Za-z0-9]+/g, "-").toLowerCase();
  const proofRef = target === "entry/src/main/ets/pages/Evil.ets"
    ? fx.reachabilityRef
    : { path: `artifacts/m1-${proofName}-reachability.json`, sha256: rawSha(proofJson) };
  const baseScopeHash = integrity.hashObject({
    workflow_contract_hash: contract.workflow_contract_revision.hash,
    modules: ["entry"],
    target_files: contract.planned_target_files
  });
  const resultingScopeHash = integrity.hashObject({
    workflow_contract_hash: contract.workflow_contract_revision.hash,
    modules,
    target_files: targetFiles
  });
  const approvalRecord = {
    schema_version: scope.HUMAN_APPROVAL_SCHEMA,
    milestone_id: "M1",
    sequence: 1,
    parent_contract_hash: contract.contract_hash,
    base_claim_contract_hash: contract.contract_hash,
    workflow_contract_hash: contract.workflow_contract_revision.hash,
    base_project_manifest_hash: fx.baseProjectManifest.manifest_hash,
    base_modules: ["entry"],
    base_scope_hash: baseScopeHash,
    add_target_files: [target],
    resulting_modules: modules,
    resulting_scope_hash: resultingScopeHash,
    acceptance_refs: ["AC-1"],
    reachability_proof_refs: [proofRef],
    justification_sha256: integrity.sha256(justification).slice(7),
    reason_code: scope.AUTO_REASON,
    risk_class: scope.AUTO_RISK,
    semantic_change: false,
    decision: "approved",
    approved_by: "user",
    approval_command: "approve scope amendment M1 sequence 1",
    approved_at: TIMES.observed
  };
  const approvalJson = integrity.canonicalJson(approvalRecord);
  const approvalRef = { path: `artifacts/m1-${proofName}-scope-approval.json`, sha256: rawSha(approvalJson) };
  const finalEvidenceEntries = [...fx.evidenceManifest.entries, proofRef, approvalRef]
    .filter((entry, index, values) => values.findIndex(candidate => candidate.path === entry.path) === index)
    .sort((left, right) => integrity.compareCodeUnits(left.path, right.path));
  const authorizationEntries = [proofRef, approvalRef].sort((left, right) => integrity.compareCodeUnits(left.path, right.path));
  const manifest = entries => revisionManifest.createEvidenceManifest({
    revision: { algorithm: "sha256-milestone-evidence-v1", hash: revisionManifest.aggregate(entries), entry_count: entries.length },
    entries
  });
  return {
    evidenceManifest: manifest(finalEvidenceEntries),
    authorizationEvidenceManifest: manifest(authorizationEntries),
    approval: { parser: scope.HUMAN_APPROVAL_PARSER, evidence_ref: approvalRef, normalized_json: approvalJson },
    approvalRef, proofRef, proofJson, target, from, relation, modules,
    justification
  };
}

function humanAmendmentFor(fx, contract, human) {
  return scope.createScopeAmendment({
    contract, milestone_id: "M1", sequence: 1, parent_contract_hash: contract.contract_hash,
    project_manifest: fx.baseProjectManifest, evidence_manifest: human.authorizationEvidenceManifest,
    base_target_files: contract.planned_target_files, modules: human.modules, add_target_files: [human.target], target_file_evidence: [binding(fx, human.target, true)],
    reachability_proofs: [{ parser: scope.REACHABILITY_PARSER, relation: human.relation, from_file: binding(fx, human.from, true), to_file: binding(fx, human.target, true), proof_ref: human.proofRef, normalized_json: human.proofJson }],
    acceptance_refs: ["AC-1"], evidence_refs: [human.proofRef, human.approvalRef], justification: human.justification,
    mode: "human", human_approval: human.approval, previous_amendment: null, recorded_at: TIMES.amended
  });
}

function changeSetFor(fx) {
  return projectSeal.createProjectChangeSet({ parser: projectSeal.CHANGE_SET_PARSER, base_project_manifest: fx.baseProjectManifest, project_manifest: fx.projectManifest });
}

function testAcceptanceCompletenessAndDeterminism() {
  const fx = fixture();
  try {
    const first = contractFor(fx, "M1", m1Claims());
    const second = contractFor(fx, "M1", m1Claims(true));
    assert.strictEqual(first.contract_hash, second.contract_hash);
    assert.deepStrictEqual(first.planned_target_files, [
      "entry/src/main/ets/components/Toolbar.ets",
      "entry/src/main/ets/model/Data.ets",
      "entry/src/main/ets/pages/Details.ets",
      "entry/src/main/ets/pages/Home.ets"
    ]);
    assertRootSchemaParity("veripilot.acceptance-manifest.v1.schema.json", fx.acceptanceManifest);
    assert.strictEqual(contractFor(fx, "M2").claims.length, 1, "global manifest must partition cleanly by milestone");
    assert.deepStrictEqual(fx.acceptanceManifest.authorized_milestones, ["M1", "M2"]);
    assert.strictEqual(fx.acceptanceManifest.request_id, fx.planningReady["request-id"]);
    assert.deepStrictEqual(fx.acceptanceManifest.workflow_contract_revision, fx.workflowRevision);
    const acceptanceInput = overrides => ({
      semantic_input_capsule: fx.semanticInput,
      semantic_transition: fx.transition,
      workflow_contract_revision: fx.workflowRevision,
      planning_ready: fx.planningReady,
      planning_validation_request: fx.planningValidationRequest,
      planning_validation_result: fx.planningValidationResult,
      planning_context: "initial",
      milestone_plan_json: fx.planJson,
      pilot_plan_hash: fx.workflowRevision.components["PilotPlan.md"],
      expected_claims: fx.expectedClaims,
      ...overrides
    });
    const otherReady = { ...fx.planningReady, "request-id": "request-other" };
    const otherRequest = { ...fx.planningValidationRequest, "request-id": "request-other" };
    const otherResult = {
      ...fx.planningValidationResult,
      "request-id": "request-other",
      request_digest: milestonePlan.planningValidationRequestDigest(otherRequest)
    };
    expectCode(() => verification.createAcceptanceManifest(acceptanceInput({
      planning_ready: otherReady,
      planning_validation_request: otherRequest,
      planning_validation_result: otherResult
    })), "acceptance_request_identity_mismatch");
    const staleComponents = { ...fx.workflowRevision.components, "SR.md": rawSha("stale request requirements\n") };
    const staleWorkflowRevision = {
      ...fx.workflowRevision,
      hash: integrity.workflowRevisionHash(staleComponents),
      components: staleComponents
    };
    expectCode(() => verification.createAcceptanceManifest(acceptanceInput({
      workflow_contract_revision: staleWorkflowRevision
    })), "acceptance_semantic_workflow_binding_invalid");
    for (const name of ["IR.md", "kit-map.md", "PilotPlan.md", "relations.json", "PRD.md"]) {
      const staleComponentSet = { ...fx.workflowRevision.components, [name]: rawSha(`stale:${name}\n`) };
      const staleRevision = {
        ...fx.workflowRevision,
        hash: integrity.workflowRevisionHash(staleComponentSet),
        components: staleComponentSet
      };
      expectCode(() => verification.createAcceptanceManifest(acceptanceInput({
        workflow_contract_revision: staleRevision,
        pilot_plan_hash: staleComponentSet["PilotPlan.md"]
      })), "acceptance_semantic_workflow_binding_invalid");
    }
    const advisoryClaims = clone(fx.semanticInput.claims);
    advisoryClaims[0].authority = "advisory";
    advisoryClaims[0].source_refs = [{ path: "notes.md" }];
    const advisoryInput = semantic.createCapsule({
      request_id: fx.semanticInput.request_id,
      root_origin: "orchestrated",
      closure_scope: "global",
      source_bundle: fx.semanticInput.source_bundle,
      claims: advisoryClaims
    });
    const advisoryTransition = semantic.createTransition(advisoryInput, {
      component_id: fx.transition.component_id,
      stage_id: fx.transition.stage_id,
      records: fx.transition.records,
      output_claims: advisoryClaims,
      artifact_refs: fx.transition.artifact_refs,
      artifact_bindings: fx.transition.artifact_bindings
    });
    expectCode(() => verification.createAcceptanceManifest(acceptanceInput({
      semantic_input_capsule: advisoryInput,
      semantic_transition: advisoryTransition
    })), "acceptance_semantic_workflow_binding_invalid");
    for (const planRef of ["SR.md", "PilotPlan.md"]) {
      const collisionTransition = semantic.createTransition(fx.semanticInput, {
        component_id: fx.transition.component_id,
        stage_id: fx.transition.stage_id,
        records: fx.transition.records,
        output_claims: fx.semanticInput.claims,
        artifact_refs: [planRef],
        artifact_bindings: [{ path: planRef, sha256: `sha256:${fx.planningReady["plan-digest"]}` }]
      });
      const collisionRequest = { ...fx.planningValidationRequest, plan_ref: planRef };
      const collisionResult = {
        ...fx.planningValidationResult,
        request_digest: milestonePlan.planningValidationRequestDigest(collisionRequest)
      };
      expectCode(() => verification.createAcceptanceManifest(acceptanceInput({
        semantic_transition: collisionTransition,
        planning_validation_request: collisionRequest,
        planning_validation_result: collisionResult
      })), "acceptance_semantic_plan_binding_invalid");
    }
    const conflictingArtifactTransition = semantic.createTransition(fx.semanticInput, {
      component_id: fx.transition.component_id,
      stage_id: fx.transition.stage_id,
      records: fx.transition.records,
      output_claims: fx.semanticInput.claims,
      artifact_refs: [...fx.transition.artifact_refs, "IR.md"],
      artifact_bindings: [
        ...fx.transition.artifact_bindings,
        { path: "IR.md", sha256: `sha256:${rawSha("changed IR output\n")}` }
      ]
    });
    expectCode(() => verification.createAcceptanceManifest(acceptanceInput({
      semantic_transition: conflictingArtifactTransition
    })), "acceptance_semantic_workflow_binding_invalid");
    const reformattedPlan = JSON.stringify(fx.plan, null, 2);
    const reformattedDigest = milestonePlan.digestMilestonePlan(reformattedPlan);
    const reformattedReady = { ...fx.planningReady, "plan-digest": reformattedDigest };
    const reformattedRequest = { ...fx.planningValidationRequest, "plan-digest": reformattedDigest };
    const reformattedResult = {
      ...fx.planningValidationResult,
      "plan-digest": reformattedDigest,
      request_digest: milestonePlan.planningValidationRequestDigest(reformattedRequest)
    };
    expectCode(() => verification.createAcceptanceManifest(acceptanceInput({
      planning_ready: reformattedReady,
      planning_validation_request: reformattedRequest,
      planning_validation_result: reformattedResult,
      milestone_plan_json: reformattedPlan
    })), "acceptance_semantic_plan_binding_invalid");
    const deferredClaims = clone(fx.semanticInput.claims);
    deferredClaims[0].status = "deferred";
    const deferredInput = semantic.createCapsule({
      request_id: fx.semanticInput.request_id,
      root_origin: "orchestrated",
      closure_scope: "global",
      source_bundle: fx.semanticInput.source_bundle,
      claims: deferredClaims
    });
    const deferredTransition = semantic.createTransition(deferredInput, {
      component_id: fx.transition.component_id,
      stage_id: fx.transition.stage_id,
      records: fx.transition.records,
      output_claims: deferredClaims,
      artifact_refs: fx.transition.artifact_refs,
      artifact_bindings: fx.transition.artifact_bindings
    });
    const deferredResult = semantic.verifyTransition(deferredInput, deferredTransition);
    assert.strictEqual(deferredResult.report.semantic_closure, "partial");
    assert.strictEqual(deferredResult.report.release_status, "blocked");
    expectCode(() => verification.createAcceptanceManifest(acceptanceInput({
      semantic_input_capsule: deferredInput,
      semantic_transition: deferredTransition
    })), "acceptance_semantic_certificate_invalid");
    for (const status of ["rejected", "not_applicable"]) {
      const terminalClaims = clone(fx.semanticInput.claims);
      terminalClaims[0].status = status;
      const terminalInput = semantic.createCapsule({
        request_id: fx.semanticInput.request_id,
        root_origin: "orchestrated",
        closure_scope: "global",
        source_bundle: fx.semanticInput.source_bundle,
        claims: terminalClaims
      });
      const terminalTransition = semantic.createTransition(terminalInput, {
        component_id: fx.transition.component_id,
        stage_id: fx.transition.stage_id,
        records: fx.transition.records.filter(record => record.input_claim_id !== terminalClaims[0].claim_id),
        output_claims: terminalClaims.filter(claim => claim.claim_id !== terminalClaims[0].claim_id),
        artifact_refs: fx.transition.artifact_refs,
        artifact_bindings: fx.transition.artifact_bindings
      });
      const terminalReport = semantic.verifyTransition(terminalInput, terminalTransition);
      assert.strictEqual(terminalReport.ok, true);
      assert.strictEqual(terminalReport.report.semantic_closure, "full");
      expectCode(() => verification.createAcceptanceManifest(acceptanceInput({
        semantic_input_capsule: terminalInput,
        semantic_transition: terminalTransition
      })), "acceptance_semantic_certificate_invalid");
    }
    const staleContractRevision = integrity.sealed({
      ...clone(first),
      workflow_contract_revision: staleWorkflowRevision
    }, "contract_hash");
    assert(verification.diagnosticsForClaimContract(staleContractRevision).includes("claim_contract_workflow_binding_mismatch"));
    const omitted = fx.expectedClaims.slice(0, 2);
    expectCode(() => verification.createAcceptanceManifest({
      semantic_input_capsule: fx.semanticInput, semantic_transition: fx.transition, workflow_contract_revision: fx.workflowRevision, planning_ready: fx.planningReady,
      planning_validation_request: fx.planningValidationRequest, planning_validation_result: fx.planningValidationResult,
      planning_context: "initial", milestone_plan_json: fx.planJson, pilot_plan_hash: fx.workflowRevision.components["PilotPlan.md"], expected_claims: omitted
    }), "acceptance_completeness_mismatch");
    const alteredPlan = reformattedPlan;
    expectCode(() => verification.createAcceptanceManifest({
      semantic_input_capsule: fx.semanticInput, semantic_transition: fx.transition, workflow_contract_revision: fx.workflowRevision, planning_ready: fx.planningReady,
      planning_validation_request: fx.planningValidationRequest, planning_validation_result: fx.planningValidationResult,
      planning_context: "initial", milestone_plan_json: alteredPlan, pilot_plan_hash: fx.workflowRevision.components["PilotPlan.md"], expected_claims: fx.expectedClaims
    }), "acceptance_planning_binding_mismatch");
    const forgedReport = semantic.seal({ ...clone(fx.acceptanceManifest.semantic_verification), semantic_closure: "partial", report_hash: null }, "report_hash");
    const forgedManifest = integrity.sealed({ ...clone(fx.acceptanceManifest), semantic_verification: forgedReport }, "manifest_hash");
    assert(verification.diagnosticsForAcceptanceManifest(forgedManifest).includes("acceptance_semantic_certificate_invalid"));
    const nonCanonicalPlanEncoding = clone(fx.acceptanceManifest);
    assert(nonCanonicalPlanEncoding.milestone_plan_bytes_base64.endsWith("Q=="));
    nonCanonicalPlanEncoding.milestone_plan_bytes_base64 = `${nonCanonicalPlanEncoding.milestone_plan_bytes_base64.slice(0, -3)}R==`;
    const resealedPlanEncoding = integrity.sealed(nonCanonicalPlanEncoding, "manifest_hash");
    assert(verification.diagnosticsForAcceptanceManifest(resealedPlanEncoding).includes("acceptance_plan_certificate_invalid"));
    const wrongKits = m1Claims();
    wrongKits[0].kit_obligations = ["verikit:arkui"];
    expectCode(() => contractFor(fx, "M1", wrongKits), "claim_kit_plan_mismatch");
    const contradictory = m1Claims();
    contradictory[0].statement = "SOURCE-A must not be satisfied by the delivered project.";
    expectCode(() => contractFor(fx, "M1", contradictory), "claim_statement_projection_mismatch");
    const mergedProjection = clone(fx.expectedClaims);
    mergedProjection[0].semantic_claim_ids = ["SOURCE-A", "SOURCE-C"];
    expectCode(() => verification.createAcceptanceManifest({
      semantic_input_capsule: fx.semanticInput, semantic_transition: fx.transition, workflow_contract_revision: fx.workflowRevision, planning_ready: fx.planningReady,
      planning_validation_request: fx.planningValidationRequest, planning_validation_result: fx.planningValidationResult,
      planning_context: "initial", milestone_plan_json: fx.planJson, pilot_plan_hash: fx.workflowRevision.components["PilotPlan.md"], expected_claims: mergedProjection
    }), "acceptance_projection_unsupported");
    const rootFileClaims = m1Claims();
    rootFileClaims[0].subject_refs = ["build-profile.json5"];
    assert(contractFor(fx, "M1", rootFileClaims).planned_target_files.includes("build-profile.json5"));
    const symbolicOnlyClaims = m1Claims();
    symbolicOnlyClaims[0].subject_refs = ["symbol:entry"];
    expectCode(() => contractFor(fx, "M1", symbolicOnlyClaims), "claim_project_subject_missing");
  } finally { fs.rmSync(fx.root, { recursive: true, force: true }); }
}

function testEvidencePathParity() {
  const invalid = [
    "artifacts/../escape.json",
    "artifacts/con",
    "artifacts/a:b.json",
    "artifacts/a.",
    "artifacts//x",
    "artifacts/ x.json",
    "artifacts/x.json ",
    " artifacts/x.json"
  ];
  for (const value of invalid) {
    assert.strictEqual(revisionManifest.evidenceKey(value), false, `runtime accepted ${value}`);
    assert.strictEqual(schemaAcceptsEvidencePath(value), false, `schema accepted ${value}`);
  }
  for (const value of ["artifacts/x.json", "prd-status.md", "prd-status.md#M1"]) {
    assert.strictEqual(revisionManifest.evidenceKey(value), true, `runtime rejected ${value}`);
    assert.strictEqual(schemaAcceptsEvidencePath(value), true, `schema rejected ${value}`);
  }
}

function testObservationMembershipAndCommitIdentity() {
  const fx = fixture();
  try {
    const chain = buildChain(fx);
    assertRootSchemaParity("veripilot.project-revision-manifest.v1.schema.json", fx.projectManifest);
    assertRootSchemaParity("veripilot.evidence-revision-manifest.v1.schema.json", fx.evidenceManifest);
    assertRootSchemaParity("veripilot.claim-contract.v3.schema.json", chain.contract);
    assertRootSchemaParity("veripilot.observation-set.v3.schema.json", chain.observationSet);
    assertRootSchemaParity("veripilot.oracle-verdict-set.v3.schema.json", chain.verdictSet);
    assertRootSchemaParity("veripilot.verification-commit.v3.schema.json", chain.commit);
    assert.strictEqual(chain.commit.release_status, "ready");
    const secondPrecisionCommit = verification.createVerificationCommit({
      milestone_id: "M1", attempt: 1, contract: chain.contract,
      observation_set: chain.observationSet, verdict_set: chain.verdictSet,
      generated_at: "2026-08-05T00:03:00Z"
    });
    assert.strictEqual(secondPrecisionCommit.generated_at, TIMES.committed);
    assert.strictEqual(secondPrecisionCommit.commit_hash, chain.commit.commit_hash);
    const nonCanonicalCommit = integrity.sealed({ ...clone(chain.commit), generated_at: "2026-08-05T00:03:00Z" }, "commit_hash");
    assert(verification.diagnosticsForCommit(nonCanonicalCommit).includes("verification_commit_timestamp_invalid"));
    for (const target of chain.contract.planned_target_files) {
      assert(chain.observationSet.observations.some(observation => observation.subject_refs.includes(target)), `${target} lacks a required claim-bound observation`);
    }
    assert.strictEqual(verification.diagnosticsForCommit(chain.commit, {
      expected_contract_hash: chain.contract.contract_hash,
      expected_project_source_hash: fx.projectManifest.revision.hash,
      expected_workflow_contract_hash: fx.workflowRevision.hash,
      expected_milestone_evidence_hash: fx.evidenceManifest.revision.hash,
      expected_acceptance_manifest_hash: fx.acceptanceManifest.manifest_hash,
      expected_semantic_head: fx.acceptanceManifest.semantic_head,
      expected_pilot_plan_hash: fx.workflowRevision.components["PilotPlan.md"],
      expected_milestone_plan_digest: fx.acceptanceManifest.milestone_plan_digest,
      expected_project_manifest_hash: fx.projectManifest.manifest_hash,
      expected_evidence_manifest_hash: fx.evidenceManifest.manifest_hash,
      require_release_ready: true
    }).length, 0);
    assert(verification.diagnosticsForCommit(chain.commit, { typo_expected_hash: "x" }).some(item => item.includes("unknown_field")));
    const nonmember = { path: "artifacts/other.json", sha256: "0".repeat(64) };
    expectCode(() => verification.createObservationSet({
      contract: chain.contract, milestone_id: "M1", attempt: 1, project_manifest: fx.projectManifest, evidence_manifest: fx.evidenceManifest,
      producer: { id: "qa", role: "observer" }, observations: [{ observation_id: "OBS-X", claim_id: "CLAIM-1", obligation_id: "OB-1", kind: "build", status: "observed", subject_refs: ["entry/src/main/ets/pages/Home.ets", "symbol:entry"], evidence_refs: [nonmember] }]
    }), "observation_evidence_not_in_manifest");
    const withoutDataEntries = fx.projectManifest.entries.filter(entry => !entry.path.endsWith("Data.ets"));
    const withoutData = projectManifestFromEntries(withoutDataEntries);
    expectCode(() => verification.createObservationSet({
      contract: chain.contract, milestone_id: "M1", attempt: 1, project_manifest: withoutData, evidence_manifest: fx.evidenceManifest,
      producer: { id: "qa", role: "observer" }, observations: [{ observation_id: "OBS-X", claim_id: "CLAIM-2", obligation_id: "OB-3", kind: "test", status: "observed", subject_refs: ["entry/src/main/ets/model/Data.ets"], evidence_refs: [fx.evidenceRef] }]
    }), "observation_subject_not_in_manifest");
    const tampered = integrity.sealed({ ...clone(chain.commit), release_status: "blocked" }, "commit_hash");
    assert(verification.diagnosticsForCommit(tampered).includes("verification_commit_release_invalid"));
  } finally { fs.rmSync(fx.root, { recursive: true, force: true }); }
}

function testVeriKitReceiptsAndPreMutationBoundary() {
  const fx = fixture();
  try {
    const contract = contractFor(fx);
    const complete = coverageFor(fx, contract);
    assertRootSchemaParity("veripilot.verikit-invocation-receipt.v1.schema.json", complete.invocation_receipts[0]);
    assertRootSchemaParity("veripilot.verikit-sr-coverage.v1.schema.json", complete);
    assert.strictEqual(complete.status, "complete");
    assert.strictEqual(complete.invoked_before_source_edit, true);
    assert.strictEqual(verikit.diagnosticsForCoverage(complete, contract).length, 0);
    const secondPrecisionCoverage = coverageFor(fx, contract, { verifiedAt: "2026-08-05T00:01:00Z" });
    assert.strictEqual(secondPrecisionCoverage.verified_at, TIMES.covered);
    assert.strictEqual(secondPrecisionCoverage.coverage_hash, complete.coverage_hash);
    assert.strictEqual(coverageFor(fx, contract, { omitMap: true }).status, "incomplete");
    const noKitMissing = coverageFor(fx, contract, { omitNoKit: true });
    assert.strictEqual(noKitMissing.status, "incomplete");
    assert.strictEqual(noKitMissing.per_sr.find(item => item.sr_id === "SR-2").assessment_status, "incomplete");
    expectCode(() => verikit.createInvocationReceipt({ contract, claim_ids: ["CLAIM-2"], source_record: sourceRecord(fx, 1) }), "verikit_claim_binding_invalid");
    const mismatchedNoKitClaims = m1Claims();
    mismatchedNoKitClaims.find(claim => claim.claim_id === "CLAIM-2").no_kit_reason = "A contradictory no-Kit reason that is absent from the sealed selection log.";
    const mismatchedNoKitContract = contractFor(fx, "M1", mismatchedNoKitClaims);
    expectCode(() => verikit.createInvocationReceipt({ contract: mismatchedNoKitContract, claim_ids: ["CLAIM-2"], source_record: sourceRecord(fx, 3) }), "verikit_claim_binding_invalid");
    const twoNoKitClaims = [
      { claim_id: "CLAIM-A", kit_status: "not_applicable", no_kit_reason: "Reason for claim A." },
      { claim_id: "CLAIM-B", kit_status: "not_applicable", no_kit_reason: "Different reason for claim B." }
    ];
    const twoNoKitReceipts = [
      { sr_id: "SR-X", selection_status: "not_applicable", selection_reason: "Reason for claim A.", claim_ids: ["CLAIM-A"] },
      { sr_id: "SR-X", selection_status: "not_applicable", selection_reason: "Different reason for claim B.", claim_ids: ["CLAIM-B"] }
    ];
    assert.strictEqual(verikit.noKitAssessmentComplete(twoNoKitClaims, twoNoKitReceipts, "SR-X"), true);
    assert.strictEqual(verikit.noKitAssessmentComplete(twoNoKitClaims, twoNoKitReceipts.slice(0, 1), "SR-X"), false);
    expectCode(() => verikit.createInvocationReceipt({ contract, claim_ids: ["CLAIM-1"], source_record: sourceRecord(fx, 4) }), "verikit_source_semantics_invalid");
    const forged = integrity.sealed({ ...clone(complete.invocation_receipts[0]), invocation_index: 99 }, "receipt_id");
    assert(verikit.diagnosticsForInvocationReceipt(forged, contract).includes("verikit_receipt_index_source_mismatch"));
    const boundaryRecord = JSON.parse(fx.boundaryJson);
    const reorderedBoundaryJson = JSON.stringify(Object.fromEntries(Object.entries(boundaryRecord).reverse()));
    assert.notStrictEqual(reorderedBoundaryJson, integrity.canonicalJson(boundaryRecord));
    const reorderedBoundaryRef = { path: fx.preMutationBoundary.evidence_ref.path, sha256: rawSha(reorderedBoundaryJson) };
    const reorderedBoundaryManifest = evidenceManifestFromEntries(fx.evidenceManifest.entries.map(entry =>
      entry.path === reorderedBoundaryRef.path ? reorderedBoundaryRef : entry));
    expectCode(() => verikit.createVeriKitCoverage({
      contract,
      evidence_manifest: reorderedBoundaryManifest,
      skill_call_log: { parser: "veripilot.safe-artifacts-jsonl.v1", evidence_ref: fx.skillLogRef, lines: fx.skillLines },
      pre_mutation_boundary: { parser: "veripilot.pre-mutation-boundary.v1", evidence_ref: reorderedBoundaryRef, normalized_json: reorderedBoundaryJson },
      invocation_receipts: complete.invocation_receipts,
      verified_at: TIMES.covered
    }), "verikit_boundary_semantics_invalid");
  } finally { fs.rmSync(fx.root, { recursive: true, force: true }); }
}

function testScopeAndProjectSeal() {
  const fx = fixture();
  try {
    const chain = buildChain(fx);
    const coverage = coverageFor(fx, chain.contract);
    const amendment = amendmentFor(fx, chain.contract);
    const changeSet = changeSetFor(fx);
    const changedSecondarySubject = "entry/src/main/ets/pages/Details.ets";
    assert(changeSet.changes.some(change => change.path === changedSecondarySubject));
    assert(chain.observationSet.observations.some(observation => observation.subject_refs.indexOf(changedSecondarySubject) > 0));
    assert.strictEqual(scope.diagnosticsForScopeAmendment(amendment, chain.contract).length, 0);
    const secondPrecisionAmendment = amendmentFor(fx, chain.contract, { recorded_at: "2026-08-05T00:00:20Z" });
    assert.strictEqual(secondPrecisionAmendment.recorded_at, TIMES.amended);
    assert.strictEqual(secondPrecisionAmendment.amendment_hash, amendment.amendment_hash);
    expectCode(() => amendmentFor(fx, chain.contract, { modules: ["entry", "shared"] }), "scope_auto_modules_invalid");
    const forgedAutoModules = clone(amendment);
    forgedAutoModules.resulting_scope.modules = ["entry", "shared"];
    forgedAutoModules.resulting_scope.scope_hash = integrity.hashObject({
      workflow_contract_hash: forgedAutoModules.workflow_contract_revision.hash,
      modules: forgedAutoModules.resulting_scope.modules,
      target_files: forgedAutoModules.resulting_scope.target_files
    });
    const resealedAutoModules = integrity.sealed(forgedAutoModules, "amendment_hash");
    assert(scope.diagnosticsForScopeAmendment(resealedAutoModules, chain.contract).includes("scope_amendment_auto_modules_invalid"));

    const evil = "entry/src/main/ets/pages/Evil.ets";
    const evilProofRecord = {
      schema_version: scope.REACHABILITY_PARSER,
      milestone: "M1",
      relation: "route",
      from_file: binding(fx, "entry/src/main/ets/pages/Home.ets", true),
      to_file: binding(fx, evil, true),
      result: "reachable",
      analyzed_at: TIMES.observed
    };
    const evilProofJson = integrity.canonicalJson(evilProofRecord);
    const evilProofRef = { path: "artifacts/m1-evil-reachability.json", sha256: rawSha(evilProofJson) };
    const alternateAutoAmendment = amendmentFor(fx, chain.contract, {
      evidence_manifest: evidenceManifestFromEntries([evilProofRef]),
      add_target_files: [evil],
      target_file_evidence: [binding(fx, evil, true)],
      reachability_proofs: [{ parser: scope.REACHABILITY_PARSER, relation: "route", from_file: evilProofRecord.from_file, to_file: evilProofRecord.to_file, proof_ref: evilProofRef, normalized_json: evilProofJson }],
      evidence_refs: [evilProofRef]
    });
    assert.strictEqual(scope.diagnosticsForScopeAmendment(alternateAutoAmendment, chain.contract).length, 0);
    const optionalClaims = m1Claims();
    optionalClaims[0].obligations.push({
      obligation_id: "OB-OPTIONAL",
      kind: "advisory",
      required: false,
      subject_refs: [evil]
    });
    const optionalChain = buildChain(fx, optionalClaims);
    const optionalCoverage = coverageFor(fx, optionalChain.contract);
    assert.strictEqual(optionalChain.commit.release_status, "ready");
    assert.strictEqual(optionalChain.contract.planned_target_files.includes(evil), false);
    assert.strictEqual(optionalChain.observationSet.observations.some(observation => observation.subject_refs.includes(evil)), false);
    expectCode(() => projectSeal.createProjectSeal({ verification_commit: optionalChain.commit, verikit_coverage: optionalCoverage, scope_amendments: [], base_project_manifest: fx.baseProjectManifest, project_change_set: changeSet, sealed_at: TIMES.sealed }), "project_seal_unrecorded_scope_change");
    const reorderedEvilProofJson = JSON.stringify(Object.fromEntries(Object.entries(evilProofRecord).reverse()));
    const reorderedEvilProofRef = { path: "artifacts/m1-evil-reordered.json", sha256: rawSha(reorderedEvilProofJson) };
    expectCode(() => amendmentFor(fx, chain.contract, {
      evidence_manifest: evidenceManifestFromEntries([reorderedEvilProofRef]),
      add_target_files: [evil],
      target_file_evidence: [binding(fx, evil, true)],
      reachability_proofs: [{ parser: scope.REACHABILITY_PARSER, relation: "route", from_file: evilProofRecord.from_file, to_file: evilProofRecord.to_file, proof_ref: reorderedEvilProofRef, normalized_json: reorderedEvilProofJson }],
      evidence_refs: [reorderedEvilProofRef]
    }), "scope_reachability_proof_semantics_invalid");
    const human = humanScopeFixture(fx, chain.contract);
    const humanFx = { ...fx, evidenceManifest: human.evidenceManifest };
    const humanChain = buildChain(humanFx);
    const humanCoverage = coverageFor(humanFx, humanChain.contract);
    const humanAmendment = humanAmendmentFor(humanFx, humanChain.contract, human);
    expectCode(() => projectSeal.createProjectSeal({ verification_commit: chain.commit, verikit_coverage: coverage, scope_amendments: [amendment], base_project_manifest: fx.baseProjectManifest, project_change_set: changeSet, sealed_at: TIMES.sealed }), "project_seal_auto_scope_change_forbidden");
    const seal = projectSeal.createProjectSeal({ verification_commit: humanChain.commit, verikit_coverage: humanCoverage, scope_amendments: [humanAmendment], base_project_manifest: fx.baseProjectManifest, project_change_set: changeSet, sealed_at: TIMES.sealed });
    const secondPrecisionSeal = projectSeal.createProjectSeal({ verification_commit: humanChain.commit, verikit_coverage: humanCoverage, scope_amendments: [humanAmendment], base_project_manifest: fx.baseProjectManifest, project_change_set: changeSet, sealed_at: "2026-08-05T00:04:00Z" });
    assert.strictEqual(secondPrecisionSeal.sealed_at, TIMES.sealed);
    assert.strictEqual(secondPrecisionSeal.seal_hash, seal.seal_hash);
    assert.strictEqual(seal.status, "sealed");
    assert.strictEqual(seal.project_manifest_hash, fx.projectManifest.manifest_hash);
    assert.strictEqual(projectSeal.diagnosticsForProjectSeal(seal, { verification_commit: humanChain.commit, verikit_coverage: humanCoverage, scope_amendments: [humanAmendment], base_project_manifest: fx.baseProjectManifest, project_change_set: changeSet }).length, 0);
    assert(projectSeal.diagnosticsForProjectSeal(seal, { verification_commit: chain.commit, verikit_coverage: coverage, scope_amendments: [amendment], base_project_manifest: fx.baseProjectManifest, project_change_set: changeSet }).includes("project_seal_auto_scope_change_forbidden"));
    assertRootSchemaParity("veripilot.scope-amendment.v2.schema.json", humanAmendment);
    assertRootSchemaParity("veripilot.project-change-set.v1.schema.json", changeSet);
    assertRootSchemaParity("veripilot.project-seal.v2.schema.json", seal);
    const unknownAmendment = integrity.sealed({ ...clone(humanAmendment), unexpected: true }, "amendment_hash");
    assert(scope.diagnosticsForScopeAmendment(unknownAmendment, humanChain.contract).some(item => item.includes("unknown_field")));
    const unknownChangeSet = integrity.sealed({ ...clone(changeSet), unexpected: true }, "change_set_hash");
    assert(projectSeal.diagnosticsForProjectChangeSet(unknownChangeSet, fx.baseProjectManifest, fx.projectManifest).some(item => item.includes("unknown_field")));
    const unknownSeal = integrity.sealed({ ...clone(seal), unexpected: true }, "seal_hash");
    assert(projectSeal.diagnosticsForProjectSeal(unknownSeal, { verification_commit: humanChain.commit, verikit_coverage: humanCoverage, scope_amendments: [humanAmendment], base_project_manifest: fx.baseProjectManifest, project_change_set: changeSet }).some(item => item.includes("unknown_field")));

    const helper = "entry/src/main/ets/components/Helper.ets";
    const home = "entry/src/main/ets/pages/Home.ets";
    const secondProofRecord = {
      schema_version: scope.REACHABILITY_PARSER,
      milestone: "M1",
      relation: "host",
      from_file: binding(fx, home, true),
      to_file: binding(fx, helper, true),
      result: "reachable",
      analyzed_at: TIMES.observed
    };
    const secondProofJson = integrity.canonicalJson(secondProofRecord);
    const secondProofRef = { path: "artifacts/m1-helper-reachability.json", sha256: rawSha(secondProofJson) };
    const secondAuthorizationEntries = [...human.authorizationEvidenceManifest.entries, secondProofRef]
      .sort((left, right) => integrity.compareCodeUnits(left.path, right.path));
    const secondAuthorizationManifest = evidenceManifestFromEntries(secondAuthorizationEntries);
    const extendedEvidenceEntries = [...human.evidenceManifest.entries, secondProofRef]
      .sort((left, right) => integrity.compareCodeUnits(left.path, right.path));
    const extendedFx = { ...fx, evidenceManifest: evidenceManifestFromEntries(extendedEvidenceEntries) };
    const extendedChain = buildChain(extendedFx);
    const secondAmendmentInput = {
      contract: extendedChain.contract, milestone_id: "M1", sequence: 2, parent_contract_hash: humanAmendment.amendment_hash,
      project_manifest: fx.baseProjectManifest, evidence_manifest: secondAuthorizationManifest,
      base_target_files: humanAmendment.resulting_scope.target_files, modules: humanAmendment.resulting_scope.modules,
      add_target_files: [helper], target_file_evidence: [binding(fx, helper, true)],
      reachability_proofs: [{ parser: scope.REACHABILITY_PARSER, relation: "host", from_file: binding(fx, home, true), to_file: binding(fx, helper, true), proof_ref: secondProofRef, normalized_json: secondProofJson }],
      acceptance_refs: ["AC-1"], evidence_refs: [secondProofRef], justification: "The runtime graph also reaches this existing unchanged helper component.",
      mode: "auto", human_approval: null, previous_amendment: humanAmendment, recorded_at: TIMES.amended2
    };
    const secondAmendment = scope.createScopeAmendment(secondAmendmentInput);
    assert.strictEqual(scope.diagnosticsForScopeAmendment(secondAmendment, extendedChain.contract, humanAmendment).length, 0);
    const extendedCoverage = coverageFor(extendedFx, extendedChain.contract);
    const twoAmendmentSeal = projectSeal.createProjectSeal({ verification_commit: extendedChain.commit, verikit_coverage: extendedCoverage, scope_amendments: [humanAmendment, secondAmendment], base_project_manifest: fx.baseProjectManifest, project_change_set: changeSet, sealed_at: TIMES.sealed });
    assert.strictEqual(twoAmendmentSeal.scope_amendments.length, 2);
    const rewrittenAuthorizationManifest = evidenceManifestFromEntries([secondProofRef]);
    expectCode(() => scope.createScopeAmendment({ ...secondAmendmentInput, evidence_manifest: rewrittenAuthorizationManifest }), "scope_manifest_mismatch");
    expectCode(() => projectSeal.createProjectSeal({ verification_commit: chain.commit, verikit_coverage: coverage, scope_amendments: [], base_project_manifest: fx.baseProjectManifest, project_change_set: changeSet, sealed_at: TIMES.sealed }), "project_seal_unrecorded_scope_change");
    expectCode(() => scope.createScopeAmendment({
      contract: chain.contract, milestone_id: "M1", sequence: 1, parent_contract_hash: chain.contract.contract_hash,
      project_manifest: fx.projectManifest, evidence_manifest: fx.evidenceManifest, base_target_files: chain.contract.planned_target_files,
      modules: ["entry"], add_target_files: ["entry/src/main/ets/components/Helper.ets"], target_file_evidence: [binding(fx, "entry/src/main/ets/components/Helper.ets")],
      reachability_proofs: [], acceptance_refs: ["AC-1"], evidence_refs: [fx.evidenceRef], justification: "This lacks a reachability proof.", mode: "auto", human_approval: null, previous_amendment: null, recorded_at: TIMES.amended
    }), "scope_reachability_completeness_invalid");
    const modelInput = clone({
      contract: chain.contract, milestone_id: "M1", sequence: 1, parent_contract_hash: chain.contract.contract_hash,
      project_manifest: fx.projectManifest, evidence_manifest: fx.evidenceManifest, base_target_files: chain.contract.planned_target_files,
      modules: ["entry"], add_target_files: ["entry/src/main/ets/model/Data.ets"], target_file_evidence: [binding(fx, "entry/src/main/ets/model/Data.ets")],
      reachability_proofs: [], acceptance_refs: ["AC-1"], evidence_refs: [fx.evidenceRef], justification: "Human approval cannot misclassify semantics.", mode: "human", human_approval: { parser: scope.HUMAN_APPROVAL_PARSER, evidence_ref: fx.evidenceRef, normalized_json: "{}" }, previous_amendment: null, recorded_at: TIMES.amended
    });
    expectCode(() => scope.createScopeAmendment(modelInput), "scope_target_already_declared");

    assert.strictEqual(seal.status, "sealed");
    const forgedApproval = clone(humanAmendment);
    forgedApproval.authorization.approval.normalized_json = "{}";
    const resealedForgery = integrity.sealed({ ...forgedApproval }, "amendment_hash");
    assert(scope.diagnosticsForScopeAmendment(resealedForgery, humanChain.contract).includes("scope_amendment_human_approval_hash_mismatch"));
    const approvalRecord = JSON.parse(human.approval.normalized_json);
    const reorderedApprovalJson = JSON.stringify(Object.fromEntries(Object.entries(approvalRecord).reverse()));
    const reorderedApprovalRef = { path: human.approvalRef.path, sha256: rawSha(reorderedApprovalJson) };
    const reorderedHuman = {
      ...human,
      approvalRef: reorderedApprovalRef,
      approval: { parser: scope.HUMAN_APPROVAL_PARSER, evidence_ref: reorderedApprovalRef, normalized_json: reorderedApprovalJson },
      authorizationEvidenceManifest: evidenceManifestFromEntries([human.proofRef, reorderedApprovalRef])
    };
    expectCode(() => humanAmendmentFor(fx, chain.contract, reorderedHuman), "scope_human_approval_semantics_invalid");

    const crossModuleHuman = humanScopeFixture(fx, chain.contract, {
      target: "shared/src/main/ets/components/Bridge.ets",
      modules: ["entry", "shared"],
      relation: "import",
      justification: "The user explicitly approves the exact shared runtime bridge required by this scope closure."
    });
    const crossModuleAmendment = humanAmendmentFor(fx, chain.contract, crossModuleHuman);
    assert.deepStrictEqual(crossModuleAmendment.base_scope.modules, ["entry"]);
    assert.deepStrictEqual(crossModuleAmendment.resulting_scope.modules, ["entry", "shared"]);
    assert.strictEqual(scope.diagnosticsForScopeAmendment(crossModuleAmendment, chain.contract).length, 0);

    const deletionBaseEntries = [...fx.projectManifest.entries, { path: "entry/src/main/ets/pages/Removed.ets", sha256: rawSha("before deletion\n") }]
      .sort((left, right) => integrity.compareCodeUnits(left.path, right.path));
    const deletionBase = projectManifestFromEntries(deletionBaseEntries);
    expectCode(() => projectSeal.createProjectChangeSet({ parser: projectSeal.CHANGE_SET_PARSER, base_project_manifest: deletionBase, project_manifest: fx.projectManifest }), "project_change_set_deletion_forbidden");
  } finally { fs.rmSync(fx.root, { recursive: true, force: true }); }
}

function testDiagnosticsAreTotal() {
  const fx = fixture();
  try {
    const chain = buildChain(fx);
    const coverage = coverageFor(fx, chain.contract);
    const changeSet = changeSetFor(fx);
    const human = humanScopeFixture(fx, chain.contract);
    const humanAmendment = humanAmendmentFor(fx, chain.contract, human);
    const acceptanceLeaf = { ...fx.acceptanceManifest, expected_claims: fx.acceptanceManifest.expected_claims.map(entry => ({ ...entry })) };
    acceptanceLeaf.expected_claims[0].sr_id = Symbol("invalid-sr");
    const contractLeaf = { ...chain.contract, milestone_id: undefined };
    const observationLeaf = { ...chain.observationSet, observations: chain.observationSet.observations.map(entry => ({ ...entry })) };
    observationLeaf.observations[0].claim_id = Symbol("invalid-claim");
    const coverageLeaf = {
      ...coverage,
      invocation_receipts: coverage.invocation_receipts.map((receipt, index) => index === 0
        ? { ...receipt, source_record: { ...receipt.source_record, line_number: 1n } }
        : receipt)
    };
    const humanLeaf = { ...humanAmendment, justification: Symbol("invalid-justification") };
    const sparseModules = [];
    sparseModules.length = 2;
    sparseModules[1] = "x";
    const sparseScopeLeaf = {
      ...humanAmendment,
      base_scope: { ...humanAmendment.base_scope, modules: sparseModules }
    };
    const sparsePaths = [];
    sparsePaths.length = 2;
    sparsePaths[1] = "entry/x";
    const sparseBasePathsLeaf = {
      ...humanAmendment,
      base_scope: { ...humanAmendment.base_scope, target_files: sparsePaths }
    };
    const sparseResultModulesLeaf = {
      ...humanAmendment,
      resulting_scope: { ...humanAmendment.resulting_scope, modules: sparseModules }
    };
    const sparseResultPathsLeaf = {
      ...humanAmendment,
      resulting_scope: { ...humanAmendment.resulting_scope, target_files: sparsePaths }
    };
    const sparseProjectManifest = clone(fx.projectManifest);
    delete sparseProjectManifest.entries[0];
    const sparseEvidenceManifest = clone(fx.evidenceManifest);
    delete sparseEvidenceManifest.entries[0];
    const calls = [
      () => verification.diagnosticsForAcceptanceManifest({}),
      () => verification.diagnosticsForAcceptanceManifest(acceptanceLeaf),
      () => verification.diagnosticsForAcceptanceManifest({ milestone_plan_bytes_base64: "A".repeat(verification.MAX_PLAN_BASE64_LENGTH + 1) }),
      () => verification.diagnosticsForClaimContract({ claims: [null] }),
      () => verification.diagnosticsForClaimContract(contractLeaf),
      () => verification.diagnosticsForObservationSet({ observations: [{ evidence_refs: {} }] }, { claims: {} }),
      () => verification.diagnosticsForObservationSet(observationLeaf, chain.contract),
      () => verification.diagnosticsForVerdictSet({ verdicts: [{ obligation_results: {} }] }, {}, {}),
      () => verification.diagnosticsForCommit({}, null),
      () => verikit.diagnosticsForInvocationReceipt({}, { claims: {} }),
      () => verikit.diagnosticsForCoverage({ per_sr: [{ requirements: {} }] }, { claims: {} }),
      () => verikit.diagnosticsForCoverage(coverageLeaf, chain.contract),
      () => scope.diagnosticsForScopeAmendment({ sequence: 2, add_target_files: [7], resulting_scope: {} }, null, undefined, null),
      () => scope.diagnosticsForScopeAmendment(humanLeaf, chain.contract),
      () => scope.diagnosticsForScopeAmendment(sparseScopeLeaf, chain.contract),
      () => scope.diagnosticsForScopeAmendment(sparseBasePathsLeaf, chain.contract),
      () => scope.diagnosticsForScopeAmendment(sparseResultModulesLeaf, chain.contract),
      () => scope.diagnosticsForScopeAmendment(sparseResultPathsLeaf, chain.contract),
      () => projectSeal.diagnosticsForProjectChangeSet({ changes: [null] }),
      () => projectSeal.diagnosticsForProjectSeal({}, null),
      () => projectSeal.diagnosticsForProjectSeal({ policy: { recorded_at: undefined } }, null),
      () => projectSeal.diagnosticsForProjectSeal({ policy: { x: Infinity } }, null),
      () => projectSeal.diagnosticsForProjectSeal({ policy: { x: 1n } }, null),
      () => projectSeal.diagnosticsForProjectSeal({}, {
        verification_commit: chain.commit,
        verikit_coverage: coverage,
        scope_amendments: [null],
        base_project_manifest: fx.baseProjectManifest,
        project_change_set: changeSet
      }),
      () => revisionManifest.diagnosticsForProjectManifest({ entries: [null] }),
      () => revisionManifest.diagnosticsForEvidenceManifest({ entries: [null] }),
      () => revisionManifest.diagnosticsForProjectManifest(sparseProjectManifest),
      () => revisionManifest.diagnosticsForEvidenceManifest(sparseEvidenceManifest)
    ];
    for (const inspect of calls) {
      let diagnostics;
      assert.doesNotThrow(() => { diagnostics = inspect(); });
      assert(Array.isArray(diagnostics) && diagnostics.length > 0);
    }
    expectCode(() => integrity.normalizedStrings(new Array(1), "sparse_strings"), "array_invalid");
    assert.strictEqual(integrity.sortedUnique(new Array(0xffffffff)), false);
    const arrayWithMetadata = ["entry"];
    arrayWithMetadata.extra = "unbound";
    assert.strictEqual(integrity.sortedUnique(arrayWithMetadata), false);
    assert.throws(() => integrity.canonicalJson(arrayWithMetadata), /dense arrays/);
    expectCode(() => revisionManifest.createProjectManifest({ revision: fx.projectManifest.revision, entries: new Array(1) }), "revision_manifest_entries_invalid");
    expectCode(() => revisionManifest.createEvidenceManifest({ revision: fx.evidenceManifest.revision, entries: new Array(1) }), "revision_manifest_entries_invalid");
  } finally { fs.rmSync(fx.root, { recursive: true, force: true }); }
}

function run() {
  testAcceptanceCompletenessAndDeterminism();
  testEvidencePathParity();
  testObservationMembershipAndCommitIdentity();
  testVeriKitReceiptsAndPreMutationBoundary();
  testScopeAndProjectSeal();
  testDiagnosticsAreTotal();
  console.log("verification foundation tests: PASS");
}

if (require.main === module) run();

module.exports = { fixture, buildChain, coverageFor, amendmentFor, changeSetFor, run, TIMES };
