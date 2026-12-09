#!/usr/bin/env node
// verification-commit.js - claim-bound, revision-bound verification contracts.
"use strict";

const integrity = require("./integrity-envelope.js");
const revisionManifest = require("./revision-manifest.js");
const semantic = require("./semantic-integrity.js");
const milestonePlan = require("./experimental-contracts/milestone-plan.js");

const ACCEPTANCE_MANIFEST_SCHEMA = "veripilot.acceptance_manifest.v1";
const CLAIM_SCHEMA = "veripilot.claim_contract.v3";
const OBSERVATION_SCHEMA = "veripilot.observation_set.v3";
const VERDICT_SCHEMA = "veripilot.oracle_verdict_set.v3";
const COMMIT_SCHEMA = "veripilot.verification_commit.v3";
const CRITICALITIES = new Set(["p0", "p1", "p2", "advisory"]);
const OBSERVATION_STATUSES = new Set(["observed", "failed", "inconclusive"]);
const VERDICTS = new Set(["proven", "failed", "inconclusive"]);
const SKILL = /^verikit:[a-z0-9][a-z0-9-]*$/;
const MILESTONE = /^M[1-9][0-9]*$/;
const MAX_PLAN_BASE64_LENGTH = 4 * Math.ceil(milestonePlan.MAX_PLAN_BYTES / 3);
const SEMANTIC_CLAIM_SOURCE_COMPONENTS = Object.freeze(["IR.md", "SR.md"]);

function isProjectPathRef(value) {
  return typeof value === "string" && integrity.safeRelativePath(value);
}

function same(left, right) {
  try { return integrity.canonicalJson(left) === integrity.canonicalJson(right); }
  catch { return false; }
}

function semanticWorkflowBindingDiagnostics(inputCapsule, transition, workflowRevision, planRef, planDigest) {
  const diagnostics = [];
  if (integrity.diagnosticsForWorkflowRevision(workflowRevision).length) return ["acceptance_workflow_revision_invalid"];
  if (!integrity.isPlainObject(inputCapsule)
      || !integrity.isPlainObject(inputCapsule.source_bundle)
      || !integrity.isDenseArray(inputCapsule.source_bundle.artifacts)) {
    return ["acceptance_semantic_source_unbound"];
  }
  const artifacts = inputCapsule.source_bundle.artifacts.filter(integrity.isPlainObject);
  const taggedComponents = new Map(integrity.WORKFLOW_COMPONENTS.map(name => [name, `sha256:${workflowRevision.components[name]}`]));
  for (const [name, hash] of taggedComponents) {
    if (!artifacts.some(artifact => artifact.artifact_id === name && artifact.path === name && artifact.sha256 === hash)) {
      diagnostics.push(`acceptance_semantic_source_unbound:${name}`);
    }
  }
  const claimSourceComponents = new Map(SEMANTIC_CLAIM_SOURCE_COMPONENTS.map(name => [name, taggedComponents.get(name)]));
  const claims = [
    ...(integrity.isDenseArray(inputCapsule.claims) ? inputCapsule.claims : []),
    ...(integrity.isPlainObject(transition) && integrity.isDenseArray(transition.output_claims) ? transition.output_claims : [])
  ];
  for (const claim of claims) {
    if (!integrity.isPlainObject(claim) || !new Set(["active", "deferred"]).has(claim.status)) continue;
    const refs = integrity.isDenseArray(claim.source_refs) ? claim.source_refs : [];
    if (!refs.some(ref => integrity.isPlainObject(ref)
      && claimSourceComponents.has(ref.artifact_id)
      && claimSourceComponents.get(ref.artifact_id) === ref.sha256)) {
      diagnostics.push(`acceptance_semantic_claim_source_unbound:${integrity.diagnosticDetail(claim.claim_id)}`);
    }
  }
  const expectedPlanHash = integrity.isRawSha256(planDigest) ? `sha256:${planDigest}` : null;
  const bindings = integrity.isPlainObject(transition) && integrity.isDenseArray(transition.artifact_bindings)
    ? transition.artifact_bindings : [];
  const sourceArtifactsByPath = new Map(artifacts
    .filter(artifact => typeof artifact.path === "string")
    .map(artifact => [artifact.path, artifact]));
  for (const binding of bindings) {
    if (!integrity.isPlainObject(binding)) continue;
    const sourceArtifact = sourceArtifactsByPath.get(binding.path);
    if (sourceArtifact && sourceArtifact.sha256 !== binding.sha256) {
      diagnostics.push(binding.path === planRef
        ? "acceptance_semantic_plan_path_collision"
        : "acceptance_semantic_artifact_path_collision");
    }
  }
  if (!integrity.safeRelativePath(planRef)
      || !expectedPlanHash
      || !bindings.some(binding => integrity.isPlainObject(binding)
        && binding.path === planRef
        && binding.sha256 === expectedPlanHash)) {
    diagnostics.push("acceptance_semantic_plan_binding_invalid");
  }
  return [...new Set(diagnostics)];
}

function strictInput(value, allowed, required, label, code) {
  integrity.throwDiagnostics(code, label, integrity.exactKeys(value, allowed, required, label));
}

function id(value, label) {
  const normalized = typeof value === "string" ? value.trim() : "";
  if (!integrity.isSafeId(normalized)) {
    throw Object.assign(new TypeError(`${label} must be a stable identifier`), { code: "identity_invalid" });
  }
  return normalized;
}

function text(value, label, minimum = 1) {
  const normalized = typeof value === "string" ? value.trim() : "";
  if (normalized.length < minimum) {
    throw Object.assign(new TypeError(`${label} must contain at least ${minimum} characters`), { code: "text_invalid" });
  }
  return normalized;
}

function strings(values, label, pattern = null) {
  return integrity.normalizedStrings(values === undefined ? [] : values, label, pattern ? { pattern } : {});
}

function normalizeEvidenceRefs(values, label) {
  if (!integrity.isDenseArray(values)) throw Object.assign(new TypeError(`${label} must be a dense array without extra properties`), { code: "array_required" });
  const refs = values.map((value, index) => {
    const diagnostics = integrity.diagnosticsForEvidenceRef(value, `${label}[${index}]`);
    integrity.throwDiagnostics("evidence_ref_invalid", label, diagnostics);
    return { path: value.path, sha256: value.sha256 };
  }).sort((left, right) => integrity.compareCodeUnits(left.path, right.path) || integrity.compareCodeUnits(left.sha256, right.sha256));
  if (new Set(refs.map(ref => ref.path)).size !== refs.length) {
    throw Object.assign(new TypeError(`${label} contains duplicate paths`), { code: "evidence_ref_duplicate" });
  }
  return refs;
}

function normalizeWaiverPolicy(value, criticality, label) {
  const policy = value === undefined ? { allow_auto: false, allowed_approvers: [] } : value;
  strictInput(policy, ["allow_auto", "allowed_approvers"], ["allow_auto", "allowed_approvers"], label, "waiver_policy_invalid");
  if (typeof policy.allow_auto !== "boolean") {
    throw Object.assign(new TypeError(`${label}.allow_auto must be boolean`), { code: "waiver_policy_invalid" });
  }
  if (criticality === "p0" && policy.allow_auto) {
    throw Object.assign(new Error("p0 claims cannot be auto-waived"), { code: "p0_auto_waiver_forbidden" });
  }
  return {
    allow_auto: policy.allow_auto,
    allowed_approvers: strings(policy.allowed_approvers, `${label}.allowed_approvers`, integrity.SAFE_ID)
  };
}

function normalizeClaim(value, index) {
  const label = `claim[${index}]`;
  strictInput(
    value,
    ["claim_id", "sr_id", "acceptance_id", "acceptance_goal", "source_claim_ids", "statement", "criticality", "subject_refs", "kit_obligations", "no_kit_reason", "obligations", "waiver_policy"],
    ["claim_id", "sr_id", "acceptance_id", "acceptance_goal", "source_claim_ids", "statement", "criticality", "subject_refs", "obligations"],
    label,
    "claim_invalid"
  );
  if (typeof value.criticality !== "string") throw Object.assign(new TypeError(`${label}.criticality is invalid`), { code: "criticality_invalid" });
  const criticality = value.criticality.toLowerCase();
  if (!CRITICALITIES.has(criticality)) throw Object.assign(new TypeError(`${label}.criticality is invalid`), { code: "criticality_invalid" });
  const kitObligations = strings(value.kit_obligations, `${label}.kit_obligations`, SKILL);
  const subjectRefs = strings(value.subject_refs, `${label}.subject_refs`);
  if (!subjectRefs.some(isProjectPathRef)) throw Object.assign(new Error(`${label} needs at least one project-file subject`), { code: "claim_project_subject_missing" });
  const noKitReason = value.no_kit_reason == null ? null : text(value.no_kit_reason, `${label}.no_kit_reason`, 8);
  if (kitObligations.length && noKitReason !== null) {
    throw Object.assign(new Error(`${label} cannot declare both Kit obligations and a no-Kit reason`), { code: "kit_disposition_invalid" });
  }
  if (!kitObligations.length && noKitReason === null) {
    throw Object.assign(new Error(`${label} must explicitly select a Kit or explain why no Kit applies`), { code: "kit_assessment_missing" });
  }
  if (!integrity.isDenseArray(value.obligations) || !value.obligations.length) {
    throw Object.assign(new TypeError(`${label}.obligations must not be empty`), { code: "obligations_missing" });
  }
  const obligations = value.obligations.map((obligation, obligationIndex) => {
    const obligationLabel = `${label}.obligations[${obligationIndex}]`;
    strictInput(
      obligation,
      ["obligation_id", "kind", "required", "subject_refs"],
      ["obligation_id", "kind"],
      obligationLabel,
      "obligation_invalid"
    );
    if (Object.prototype.hasOwnProperty.call(obligation, "required") && typeof obligation.required !== "boolean") {
      throw Object.assign(new TypeError(`${obligationLabel}.required must be boolean`), { code: "obligation_invalid" });
    }
    return {
      obligation_id: id(obligation.obligation_id, `${obligationLabel}.obligation_id`),
      kind: id(obligation.kind, `${obligationLabel}.kind`),
      required: obligation.required !== false,
      subject_refs: strings(obligation.subject_refs, `${obligationLabel}.subject_refs`)
    };
  }).sort((left, right) => integrity.compareCodeUnits(left.obligation_id, right.obligation_id));
  if (new Set(obligations.map(item => item.obligation_id)).size !== obligations.length) {
    throw Object.assign(new Error(`${label} has duplicate obligation ids`), { code: "obligation_duplicate" });
  }
  if (!obligations.some(item => item.required)) {
    throw Object.assign(new Error(`${label} must have at least one required obligation`), { code: "required_obligation_missing" });
  }
  // The current foundation supports only lossless one-to-one projection from
  // an authoritative semantic claim. Split, merge, or refinement needs a
  // separately evidence-bound projection protocol and therefore fails closed.
  return {
    claim_id: id(value.claim_id, `${label}.claim_id`),
    sr_id: id(value.sr_id, `${label}.sr_id`),
    acceptance_id: id(value.acceptance_id, `${label}.acceptance_id`),
    acceptance_goal: text(value.acceptance_goal, `${label}.acceptance_goal`, 3),
    source_claim_ids: strings(value.source_claim_ids, `${label}.source_claim_ids`, integrity.SAFE_ID),
    statement: text(value.statement, `${label}.statement`, 3),
    criticality,
    subject_refs: subjectRefs,
    kit_obligations: kitObligations,
    kit_status: kitObligations.length ? "selected" : "not_applicable",
    no_kit_reason: noKitReason,
    obligations,
    waiver_policy: normalizeWaiverPolicy(value.waiver_policy, criticality, `${label}.waiver_policy`)
  };
}

function semanticVerificationValid(inputCapsule, transition, outputCapsule, report, expectedRequestId = null) {
  try {
    const capsuleResult = semantic.verifyCapsule(inputCapsule);
    const transitionResult = semantic.verifyTransition(inputCapsule, transition);
    const reportResult = semantic.verifyVerificationReport(report);
    const derivedOutput = transitionResult.ok ? semantic.applyTransition(inputCapsule, transition) : null;
    return capsuleResult.ok && transitionResult.ok && reportResult.ok
      && same(transitionResult.report, report) && same(derivedOutput, outputCapsule)
      && inputCapsule.request_id === transition.request_id
      && outputCapsule.request_id === inputCapsule.request_id
      && report.request_id === inputCapsule.request_id
      && (expectedRequestId === null || inputCapsule.request_id === expectedRequestId)
      && inputCapsule.claims.every(claim => claim.status === "active" || claim.status === "deferred")
      && inputCapsule.root_origin === "orchestrated" && outputCapsule.root_origin === "orchestrated"
      && outputCapsule.closure_scope === "global" && report.closure_scope === "global"
      && report.semantic_head === inputCapsule.semantic_head && report.transition_hash === transition.transition_hash
      && report.integrity_status === "verified" && report.schema_status === "conformant"
      && report.semantic_closure === "full" && report.authority_status === "preserved"
      && report.discrepancy_status !== "open" && report.release_status === "provisional";
  } catch { return false; }
}

function createAcceptanceManifest(input = {}) {
  strictInput(input,
    ["semantic_input_capsule", "semantic_transition", "workflow_contract_revision", "planning_ready", "planning_validation_request", "planning_validation_result", "planning_context", "milestone_plan_json", "pilot_plan_hash", "expected_claims"],
    ["semantic_input_capsule", "semantic_transition", "workflow_contract_revision", "planning_ready", "planning_validation_request", "planning_validation_result", "planning_context", "milestone_plan_json", "pilot_plan_hash", "expected_claims"],
    "acceptance_manifest_input", "acceptance_manifest_invalid");
  integrity.throwDiagnostics(
    "acceptance_workflow_revision_invalid",
    "acceptance workflow contract revision",
    integrity.diagnosticsForWorkflowRevision(input.workflow_contract_revision)
  );
  const semanticResult = semantic.verifyTransition(input.semantic_input_capsule, input.semantic_transition);
  if (!semanticResult.ok) {
    throw Object.assign(new Error("acceptance completeness requires a verified global semantic capsule"), { code: "acceptance_semantic_certificate_invalid" });
  }
  const semanticCapsule = semantic.applyTransition(input.semantic_input_capsule, input.semantic_transition);
  if (!semanticVerificationValid(input.semantic_input_capsule, input.semantic_transition, semanticCapsule, semanticResult.report)) throw Object.assign(new Error("semantic transition certificate is invalid"), { code: "acceptance_semantic_certificate_invalid" });
  try { milestonePlan.validatePlanningReady(input.planning_ready); }
  catch { throw Object.assign(new Error("planning_ready is invalid"), { code: "acceptance_planning_ready_invalid" }); }
  try { milestonePlan.assertMatchingPlanningValidationIdentity(input.planning_validation_request, input.planning_validation_result); }
  catch { throw Object.assign(new Error("planning validation identity is invalid"), { code: "acceptance_planning_validation_invalid" }); }
  if (input.planning_validation_result.status !== "valid") throw Object.assign(new Error("milestone plan validation did not pass"), { code: "acceptance_planning_validation_invalid" });
  const requestId = input.planning_ready["request-id"];
  if (!semanticVerificationValid(input.semantic_input_capsule, input.semantic_transition, semanticCapsule, semanticResult.report, requestId)) {
    throw Object.assign(new Error("semantic and planning request identities do not match"), { code: "acceptance_request_identity_mismatch" });
  }
  let plan;
  let planDigest;
  try {
    plan = milestonePlan.parseAndValidateMilestonePlan(input.milestone_plan_json);
    planDigest = milestonePlan.digestMilestonePlan(input.milestone_plan_json);
  } catch { throw Object.assign(new Error("milestone plan is invalid"), { code: "acceptance_milestone_plan_invalid" }); }
  if (!integrity.isRawSha256(input.pilot_plan_hash)) throw Object.assign(new TypeError("pilot_plan_hash is invalid"), { code: "pilot_plan_hash_invalid" });
  if (input.pilot_plan_hash !== input.workflow_contract_revision.components["PilotPlan.md"]) throw Object.assign(new Error("pilot plan hash is outside the bound workflow revision"), { code: "acceptance_workflow_plan_mismatch" });
  if (!new Set(["initial", "continuation"]).has(input.planning_context)) throw Object.assign(new Error("planning_context must be initial or continuation"), { code: "acceptance_planning_context_invalid" });
  const planningIdentity = ["request-id", "subject", "attempt-id", "plan-digest"];
  if (input.planning_ready["plan-digest"] !== planDigest || input.planning_validation_request["plan-digest"] !== planDigest
      || planningIdentity.some(field => input.planning_ready[field] !== input.planning_validation_request[field])) throw Object.assign(new Error("planning chain does not bind the exact plan"), { code: "acceptance_planning_binding_mismatch" });
  const bindingDiagnostics = semanticWorkflowBindingDiagnostics(
    input.semantic_input_capsule,
    input.semantic_transition,
    input.workflow_contract_revision,
    input.planning_validation_request.plan_ref,
    planDigest
  );
  if (bindingDiagnostics.length) {
    const code = bindingDiagnostics.some(item => new Set([
      "acceptance_semantic_plan_binding_invalid",
      "acceptance_semantic_plan_path_collision"
    ]).has(item))
      ? "acceptance_semantic_plan_binding_invalid" : "acceptance_semantic_workflow_binding_invalid";
    throw Object.assign(new Error("semantic certificate is not bound to the exact workflow and milestone plan"), { code, diagnostics: bindingDiagnostics });
  }
  const affected = input.planning_ready["affected-milestones"];
  if (input.planning_context === "initial" ? affected.length !== 0 : affected.length === 0) throw Object.assign(new Error("planning context and affected milestone set disagree"), { code: "acceptance_planning_context_invalid" });
  const planMilestoneIds = new Set(plan.implementation_order);
  if (affected.some(milestoneId => !planMilestoneIds.has(milestoneId))) throw Object.assign(new Error("affected milestone is outside the frozen plan"), { code: "acceptance_affected_milestone_unknown" });
  const authorizedMilestones = (input.planning_context === "initial" ? plan.implementation_order : affected).slice().sort(integrity.compareCodeUnits);
  if (!integrity.isDenseArray(input.expected_claims) || !input.expected_claims.length) throw Object.assign(new TypeError("expected_claims must be a non-empty dense array"), { code: "acceptance_manifest_empty" });
  const expectedClaims = input.expected_claims.map((entry, index) => {
    const label = `acceptance_manifest_input.expected_claims[${index}]`;
    strictInput(entry, ["claim_id", "milestone_id", "sr_id", "acceptance_id", "acceptance_goal", "semantic_claim_ids"], ["claim_id", "milestone_id", "sr_id", "acceptance_id", "acceptance_goal", "semantic_claim_ids"], label, "acceptance_manifest_entry_invalid");
    const semanticClaimIds = strings(entry.semantic_claim_ids, `${label}.semantic_claim_ids`, integrity.SAFE_ID);
    if (!semanticClaimIds.length) throw Object.assign(new Error(`${label} needs semantic provenance`), { code: "acceptance_semantic_claims_missing" });
    if (semanticClaimIds.length !== 1) {
      throw Object.assign(new Error(`${label} requires an evidence-bound projection record for split or merge semantics`), { code: "acceptance_projection_unsupported" });
    }
    return {
      claim_id: id(entry.claim_id, `${label}.claim_id`),
      milestone_id: id(entry.milestone_id, `${label}.milestone_id`),
      sr_id: id(entry.sr_id, `${label}.sr_id`),
      acceptance_id: id(entry.acceptance_id, `${label}.acceptance_id`),
      acceptance_goal: text(entry.acceptance_goal, `${label}.acceptance_goal`, 3),
      semantic_claim_ids: semanticClaimIds
    };
  }).sort((left, right) => integrity.compareCodeUnits(left.claim_id, right.claim_id));
  if (new Set(expectedClaims.map(entry => entry.claim_id)).size !== expectedClaims.length) throw Object.assign(new Error("acceptance manifest claim ids must be unique"), { code: "acceptance_manifest_claim_duplicate" });
  const expectedSrEdges = [...new Set(expectedClaims.map(entry => `${entry.milestone_id}\0${entry.sr_id}`))].sort(integrity.compareCodeUnits);
  const expectedGoalEdges = [...new Set(expectedClaims.map(entry => `${entry.milestone_id}\0${entry.acceptance_goal}`))].sort(integrity.compareCodeUnits);
  const expectedSemanticIds = [...new Set(expectedClaims.flatMap(entry => entry.semantic_claim_ids))].sort(integrity.compareCodeUnits);
  const planSrEdges = plan.milestones.flatMap(item => item.sr_ids.map(sr => `${item.id}\0${sr}`)).sort(integrity.compareCodeUnits);
  const planGoalEdges = plan.milestones.flatMap(item => item.acceptance_goals.map(goal => `${item.id}\0${goal}`)).sort(integrity.compareCodeUnits);
  const capsuleClaimIds = semanticCapsule.claims.filter(claim => claim.status === "active").map(claim => claim.claim_id).sort(integrity.compareCodeUnits);
  const semanticAssignments = expectedClaims.flatMap(entry => entry.semantic_claim_ids);
  if (new Set(semanticAssignments).size !== semanticAssignments.length || !same(expectedSrEdges, planSrEdges) || !same(expectedGoalEdges, planGoalEdges) || !same(expectedSemanticIds, capsuleClaimIds)) {
    throw Object.assign(new Error("acceptance manifest does not completely cover the semantic capsule and milestone plan"), { code: "acceptance_completeness_mismatch" });
  }
  const value = integrity.sealed({
    schema_version: ACCEPTANCE_MANIFEST_SCHEMA,
    schema_revision: 1,
    request_id: requestId,
    workflow_contract_revision: integrity.cloneCanonical(input.workflow_contract_revision),
    semantic_input_capsule: input.semantic_input_capsule,
    semantic_transition: input.semantic_transition,
    semantic_capsule: semanticCapsule,
    semantic_verification: semanticResult.report,
    semantic_head: semanticCapsule.semantic_head,
    planning_ready: integrity.cloneCanonical(input.planning_ready),
    planning_validation_request: integrity.cloneCanonical(input.planning_validation_request),
    planning_validation_result: integrity.cloneCanonical(input.planning_validation_result),
    planning_context: input.planning_context,
    authorized_milestones: authorizedMilestones,
    milestone_plan: integrity.cloneCanonical(plan),
    milestone_plan_bytes_base64: Buffer.from(input.milestone_plan_json).toString("base64"),
    milestone_plan_digest: planDigest,
    pilot_plan_hash: input.pilot_plan_hash,
    expected_claims: expectedClaims
  }, "manifest_hash");
  integrity.throwDiagnostics("acceptance_manifest_invalid", "acceptance manifest", diagnosticsForAcceptanceManifest(value));
  return value;
}

function diagnosticsForAcceptanceManifest(value) {
  const keys = ["schema_version", "schema_revision", "request_id", "workflow_contract_revision", "semantic_input_capsule", "semantic_transition", "semantic_capsule", "semantic_verification", "semantic_head", "planning_ready", "planning_validation_request", "planning_validation_result", "planning_context", "authorized_milestones", "milestone_plan", "milestone_plan_bytes_base64", "milestone_plan_digest", "pilot_plan_hash", "expected_claims", "manifest_hash"];
  const diagnostics = integrity.exactKeys(value, keys, keys, "acceptance_manifest");
  if (!integrity.isPlainObject(value)) return diagnostics;
  if (value.schema_version !== ACCEPTANCE_MANIFEST_SCHEMA || value.schema_revision !== 1) diagnostics.push("acceptance_manifest_schema_invalid");
  if (!integrity.hashMatches(value, "manifest_hash")) diagnostics.push("acceptance_manifest_hash_invalid");
  if (!integrity.isSafeId(value.request_id)) diagnostics.push("acceptance_request_identity_invalid");
  const workflowDiagnostics = integrity.diagnosticsForWorkflowRevision(value.workflow_contract_revision, "acceptance_manifest.workflow_contract_revision");
  diagnostics.push(...workflowDiagnostics);
  if (!semanticVerificationValid(value.semantic_input_capsule, value.semantic_transition, value.semantic_capsule, value.semantic_verification, value.request_id)) diagnostics.push("acceptance_semantic_certificate_invalid");
  if (!integrity.isTaggedSha256(value.semantic_head) || !value.semantic_capsule || value.semantic_head !== value.semantic_capsule.semantic_head) diagnostics.push("acceptance_manifest_semantic_head_invalid");
  let planValid = true;
  let planBytes = null;
  try {
    if (typeof value.milestone_plan_bytes_base64 !== "string"
        || value.milestone_plan_bytes_base64.length > MAX_PLAN_BASE64_LENGTH
        || !/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(value.milestone_plan_bytes_base64)) throw new Error("base64");
    planBytes = Buffer.from(value.milestone_plan_bytes_base64, "base64");
    if (planBytes.toString("base64") !== value.milestone_plan_bytes_base64) throw new Error("non-canonical base64");
    const parsed = milestonePlan.parseAndValidateMilestonePlan(planBytes);
    if (!same(parsed, value.milestone_plan)) throw new Error("parsed plan mismatch");
    milestonePlan.validatePlanningReady(value.planning_ready);
    milestonePlan.assertMatchingPlanningValidationIdentity(value.planning_validation_request, value.planning_validation_result);
    if (value.planning_validation_result.status !== "valid") throw new Error("validation failed");
  }
  catch { planValid = false; diagnostics.push("acceptance_plan_certificate_invalid"); }
  if (!integrity.isRawSha256(value.milestone_plan_digest) || !integrity.isRawSha256(value.pilot_plan_hash)) diagnostics.push("acceptance_manifest_plan_digest_invalid");
  if (planValid) {
    const derivedDigest = require("crypto").createHash("sha256").update(planBytes).digest("hex");
    const identityFields = ["request-id", "subject", "attempt-id", "plan-digest"];
    if (derivedDigest !== value.milestone_plan_digest || value.planning_ready["plan-digest"] !== value.milestone_plan_digest
        || identityFields.some(field => value.planning_ready[field] !== value.planning_validation_request[field])) diagnostics.push("acceptance_planning_binding_mismatch");
    if (value.request_id !== value.planning_ready["request-id"]) diagnostics.push("acceptance_request_identity_mismatch");
    if (!workflowDiagnostics.length) {
      if (value.pilot_plan_hash !== value.workflow_contract_revision.components["PilotPlan.md"]) diagnostics.push("acceptance_workflow_plan_mismatch");
      diagnostics.push(...semanticWorkflowBindingDiagnostics(
        value.semantic_input_capsule,
        value.semantic_transition,
        value.workflow_contract_revision,
        value.planning_validation_request.plan_ref,
        value.milestone_plan_digest
      ));
    }
    const affected = value.planning_ready["affected-milestones"];
    if (!new Set(["initial", "continuation"]).has(value.planning_context)
        || value.planning_context === "initial" && affected.length !== 0
        || value.planning_context === "continuation" && affected.length === 0) diagnostics.push("acceptance_planning_context_invalid");
    if (affected.some(milestoneId => !value.milestone_plan.implementation_order.includes(milestoneId))) diagnostics.push("acceptance_affected_milestone_unknown");
    const expectedAuthorized = (value.planning_context === "initial" ? value.milestone_plan.implementation_order : affected).slice().sort(integrity.compareCodeUnits);
    if (!same(value.authorized_milestones, expectedAuthorized)) diagnostics.push("acceptance_authorized_milestones_invalid");
  }
  if (!integrity.isDenseArray(value.expected_claims) || !value.expected_claims.length) diagnostics.push("acceptance_manifest_claims_invalid");
  else {
    const ids = new Set();
    let previous = null;
    value.expected_claims.forEach((entry, index) => {
      const label = `acceptance_manifest.expected_claims[${index}]`;
      diagnostics.push(...integrity.exactKeys(entry, ["claim_id", "milestone_id", "sr_id", "acceptance_id", "acceptance_goal", "semantic_claim_ids"], ["claim_id", "milestone_id", "sr_id", "acceptance_id", "acceptance_goal", "semantic_claim_ids"], label));
      if (!integrity.isPlainObject(entry)) return;
      for (const field of ["claim_id", "milestone_id", "sr_id", "acceptance_id"]) if (!integrity.isSafeId(entry[field])) diagnostics.push(`${label}_${field}_invalid`);
      if (!integrity.stringMatches(entry.milestone_id, MILESTONE)) diagnostics.push(`${label}_milestone_invalid`);
      if (typeof entry.acceptance_goal !== "string" || entry.acceptance_goal.trim().length < 3) diagnostics.push(`${label}_acceptance_goal_invalid`);
      diagnostics.push(...diagnosticsForStringArray(entry.semantic_claim_ids, `${label}_semantic_claim_ids`, integrity.SAFE_ID));
      if (!integrity.isDenseArray(entry.semantic_claim_ids) || !entry.semantic_claim_ids.length) diagnostics.push(`${label}_semantic_claims_missing`);
      if (integrity.isDenseArray(entry.semantic_claim_ids) && entry.semantic_claim_ids.length !== 1) diagnostics.push(`${label}_projection_unsupported`);
      if (ids.has(entry.claim_id)) diagnostics.push("acceptance_manifest_claim_duplicate");
      ids.add(entry.claim_id);
      if (previous !== null && integrity.compareCodeUnits(previous, entry.claim_id) >= 0) diagnostics.push("acceptance_manifest_claims_not_canonical");
      previous = entry.claim_id;
    });
    const entriesSafeForCompleteness = value.expected_claims.every(entry => integrity.isPlainObject(entry)
      && integrity.isSafeId(entry.claim_id) && integrity.stringMatches(entry.milestone_id, MILESTONE)
      && integrity.isSafeId(entry.sr_id) && integrity.isSafeId(entry.acceptance_id)
      && typeof entry.acceptance_goal === "string"
      && integrity.isDenseArray(entry.semantic_claim_ids) && entry.semantic_claim_ids.length === 1
      && entry.semantic_claim_ids.every(integrity.isSafeId));
    if (planValid && entriesSafeForCompleteness && integrity.isPlainObject(value.semantic_capsule) && integrity.isDenseArray(value.semantic_capsule.claims)) {
      const actualSrs = [...new Set(value.expected_claims.map(entry => entry && `${entry.milestone_id}\0${entry.sr_id}`))].sort(integrity.compareCodeUnits);
      const actualGoals = [...new Set(value.expected_claims.map(entry => entry && `${entry.milestone_id}\0${entry.acceptance_goal}`))].sort(integrity.compareCodeUnits);
      const actualSemantic = [...new Set(value.expected_claims.flatMap(entry => entry && integrity.isDenseArray(entry.semantic_claim_ids) ? entry.semantic_claim_ids : []))].sort(integrity.compareCodeUnits);
      const semanticAssignments = value.expected_claims.flatMap(entry => entry && integrity.isDenseArray(entry.semantic_claim_ids) ? entry.semantic_claim_ids : []);
      const capsuleIds = value.semantic_capsule.claims.filter(claim => claim && claim.status === "active").map(claim => claim.claim_id).sort(integrity.compareCodeUnits);
      const planSrs = value.milestone_plan.milestones.flatMap(item => item.sr_ids.map(sr => `${item.id}\0${sr}`)).sort(integrity.compareCodeUnits);
      const planGoals = value.milestone_plan.milestones.flatMap(item => item.acceptance_goals.map(goal => `${item.id}\0${goal}`)).sort(integrity.compareCodeUnits);
      if (new Set(semanticAssignments).size !== semanticAssignments.length || !same(actualSrs, planSrs)
          || !same(actualGoals, planGoals) || !same(actualSemantic, capsuleIds)) diagnostics.push("acceptance_completeness_mismatch");
    }
  }
  return [...new Set(diagnostics)];
}

function createClaimContract(input = {}) {
  strictInput(input, ["workflow_contract_revision", "acceptance_manifest", "milestone_id", "claims"], ["workflow_contract_revision", "acceptance_manifest", "milestone_id", "claims"], "claim_contract_input", "claim_contract_invalid");
  integrity.throwDiagnostics(
    "workflow_revision_invalid",
    "workflow contract revision",
    integrity.diagnosticsForWorkflowRevision(input.workflow_contract_revision)
  );
  integrity.throwDiagnostics("acceptance_manifest_invalid", "acceptance manifest", diagnosticsForAcceptanceManifest(input.acceptance_manifest));
  if (!same(input.acceptance_manifest.workflow_contract_revision, input.workflow_contract_revision)) {
    throw Object.assign(new Error("acceptance manifest does not match the complete workflow contract revision"), { code: "claim_workflow_binding_mismatch" });
  }
  if (!integrity.stringMatches(input.milestone_id, MILESTONE) || !input.acceptance_manifest.authorized_milestones.includes(input.milestone_id)) {
    throw Object.assign(new Error("milestone is not authorized by the planning certificate"), { code: "claim_milestone_unauthorized" });
  }
  if (!integrity.isDenseArray(input.claims) || !input.claims.length) {
    throw Object.assign(new TypeError("claim contract must contain claims"), { code: "claim_contract_empty" });
  }
  const claims = input.claims.map(normalizeClaim).sort((left, right) => integrity.compareCodeUnits(left.claim_id, right.claim_id));
  if (new Set(claims.map(claim => claim.claim_id)).size !== claims.length) {
    throw Object.assign(new Error("claim contract has duplicate claim ids"), { code: "claim_duplicate" });
  }
  const planMilestone = input.acceptance_manifest.milestone_plan.milestones.find(item => item.id === input.milestone_id);
  for (const srId of planMilestone.sr_ids) {
    const planned = planMilestone.expected_verikit.filter(item => item.sr_ids.includes(srId)).map(item => `verikit:${item.kit}`).sort(integrity.compareCodeUnits);
    const actual = [...new Set(claims.filter(claim => claim.sr_id === srId).flatMap(claim => claim.kit_obligations))].sort(integrity.compareCodeUnits);
    if (!same(planned, actual)) throw Object.assign(new Error(`claim Kit obligations for ${srId} do not match the frozen milestone plan`), { code: "claim_kit_plan_mismatch" });
  }
  const actualClaims = claims.map(claim => ({
    claim_id: claim.claim_id,
    milestone_id: input.milestone_id,
    sr_id: claim.sr_id,
    acceptance_id: claim.acceptance_id,
    acceptance_goal: claim.acceptance_goal,
    semantic_claim_ids: claim.source_claim_ids
  }));
  const expectedClaims = input.acceptance_manifest.expected_claims.filter(entry => entry.milestone_id === input.milestone_id);
  if (!expectedClaims.length || !same(actualClaims, expectedClaims)) {
    throw Object.assign(new Error("claim contract is not a complete bijection of the acceptance manifest"), { code: "claim_completeness_mismatch" });
  }
  const semanticClaims = new Map(input.acceptance_manifest.semantic_capsule.claims.map(claim => [claim.claim_id, claim]));
  for (const claim of claims) {
    if (claim.source_claim_ids.length !== 1) {
      throw Object.assign(new Error(`claim ${claim.claim_id} uses an unsupported semantic projection`), { code: "claim_projection_unsupported" });
    }
    const source = semanticClaims.get(claim.source_claim_ids[0]);
    if (!source || source.status !== "active" || claim.statement !== source.statement) {
      throw Object.assign(new Error(`claim ${claim.claim_id} changes its authoritative semantic statement`), { code: "claim_statement_projection_mismatch" });
    }
  }
  const plannedTargetFiles = [...new Set(claims.flatMap(claim => [
    ...claim.subject_refs,
    ...claim.obligations.filter(obligation => obligation.required).flatMap(obligation => obligation.subject_refs)
  ].filter(isProjectPathRef)))].sort(integrity.compareCodeUnits);
  const value = integrity.sealed({
    schema_version: CLAIM_SCHEMA,
    schema_revision: 3,
    workflow_contract_revision: integrity.cloneCanonical(input.workflow_contract_revision),
    acceptance_manifest: input.acceptance_manifest,
    semantic_head: input.acceptance_manifest.semantic_head,
    milestone_id: input.milestone_id,
    pilot_plan_hash: input.acceptance_manifest.pilot_plan_hash,
    milestone_plan_digest: input.acceptance_manifest.milestone_plan_digest,
    planned_target_files: plannedTargetFiles,
    planned_scope_hash: integrity.hashObject({ milestone_id: input.milestone_id, target_files: plannedTargetFiles }),
    claims
  }, "contract_hash");
  integrity.throwDiagnostics("claim_contract_invalid", "claim contract", diagnosticsForClaimContract(value));
  return value;
}

function diagnosticsForStringArray(values, label, pattern = null) {
  if (!integrity.sortedUnique(values)) return [`${label}_not_sorted_unique`];
  return pattern && values.some(value => !pattern.test(value)) ? [`${label}_value_invalid`] : [];
}

function diagnosticsForClaimContract(value) {
  const diagnostics = integrity.exactKeys(
    value,
    ["schema_version", "schema_revision", "workflow_contract_revision", "acceptance_manifest", "semantic_head", "milestone_id", "pilot_plan_hash", "milestone_plan_digest", "planned_target_files", "planned_scope_hash", "claims", "contract_hash"],
    ["schema_version", "schema_revision", "workflow_contract_revision", "acceptance_manifest", "semantic_head", "milestone_id", "pilot_plan_hash", "milestone_plan_digest", "planned_target_files", "planned_scope_hash", "claims", "contract_hash"],
    "claim_contract"
  );
  if (!integrity.isPlainObject(value)) return diagnostics;
  if (value.schema_version !== CLAIM_SCHEMA || value.schema_revision !== 3) diagnostics.push("claim_contract_schema_invalid");
  if (!integrity.hashMatches(value, "contract_hash")) diagnostics.push("claim_contract_hash_invalid");
  if (!integrity.stringMatches(value.milestone_id, MILESTONE)) diagnostics.push("claim_contract_milestone_invalid");
  diagnostics.push(...integrity.diagnosticsForWorkflowRevision(value.workflow_contract_revision, "claim_contract.workflow_contract_revision"));
  const manifestDiagnostics = diagnosticsForAcceptanceManifest(value.acceptance_manifest);
  diagnostics.push(...manifestDiagnostics);
  const semanticClaims = !manifestDiagnostics.length && integrity.isPlainObject(value.acceptance_manifest.semantic_capsule)
      && integrity.isDenseArray(value.acceptance_manifest.semantic_capsule.claims)
    ? new Map(value.acceptance_manifest.semantic_capsule.claims.filter(integrity.isPlainObject).map(claim => [claim.claim_id, claim]))
    : new Map();
  if (!manifestDiagnostics.length) {
    if (!same(value.workflow_contract_revision, value.acceptance_manifest.workflow_contract_revision)) diagnostics.push("claim_contract_workflow_binding_mismatch");
    if (value.semantic_head !== value.acceptance_manifest.semantic_head) diagnostics.push("claim_contract_semantic_head_mismatch");
    if (!integrity.isDenseArray(value.acceptance_manifest.authorized_milestones) || !value.acceptance_manifest.authorized_milestones.includes(value.milestone_id)) diagnostics.push("claim_contract_milestone_unauthorized");
    if (value.pilot_plan_hash !== value.acceptance_manifest.pilot_plan_hash) diagnostics.push("claim_contract_pilot_plan_hash_mismatch");
    if (value.milestone_plan_digest !== value.acceptance_manifest.milestone_plan_digest) diagnostics.push("claim_contract_milestone_plan_digest_mismatch");
    if (integrity.isPlainObject(value.workflow_contract_revision)
        && integrity.isPlainObject(value.workflow_contract_revision.components)
        && value.pilot_plan_hash !== value.workflow_contract_revision.components["PilotPlan.md"]) diagnostics.push("claim_contract_plan_binding_mismatch");
  }
  if (!integrity.isDenseArray(value.claims) || !value.claims.length) return [...diagnostics, "claim_contract_empty"];
  const claimIds = new Set();
  let previousClaim = null;
  value.claims.forEach((claim, index) => {
    const label = `claim_contract.claims[${index}]`;
    diagnostics.push(...integrity.exactKeys(
      claim,
      ["claim_id", "sr_id", "acceptance_id", "acceptance_goal", "source_claim_ids", "statement", "criticality", "subject_refs", "kit_obligations", "kit_status", "no_kit_reason", "obligations", "waiver_policy"],
      ["claim_id", "sr_id", "acceptance_id", "acceptance_goal", "source_claim_ids", "statement", "criticality", "subject_refs", "kit_obligations", "kit_status", "no_kit_reason", "obligations", "waiver_policy"],
      label
    ));
    if (!integrity.isPlainObject(claim)) return;
    for (const field of ["claim_id", "sr_id", "acceptance_id"]) {
      if (!integrity.isSafeId(claim[field])) diagnostics.push(`${label}_${field}_invalid`);
    }
    if (claimIds.has(claim.claim_id)) diagnostics.push(`claim_duplicate:${integrity.diagnosticDetail(claim.claim_id)}`);
    claimIds.add(claim.claim_id);
    if (previousClaim !== null && integrity.compareCodeUnits(previousClaim, claim.claim_id) >= 0) diagnostics.push("claims_not_canonical");
    previousClaim = claim.claim_id;
    if (typeof claim.statement !== "string" || claim.statement.trim().length < 3) diagnostics.push(`${label}_statement_invalid`);
    if (typeof claim.acceptance_goal !== "string" || claim.acceptance_goal.trim().length < 3) diagnostics.push(`${label}_acceptance_goal_invalid`);
    if (!CRITICALITIES.has(claim.criticality)) diagnostics.push(`${label}_criticality_invalid`);
    diagnostics.push(...diagnosticsForStringArray(claim.source_claim_ids, `${label}_source_claim_ids`, integrity.SAFE_ID));
    if (integrity.isDenseArray(claim.source_claim_ids) && claim.source_claim_ids.length !== 1) diagnostics.push(`${label}_projection_unsupported`);
    else if (!manifestDiagnostics.length && integrity.isDenseArray(claim.source_claim_ids)) {
      const source = semanticClaims.get(claim.source_claim_ids[0]);
      if (!source || source.status !== "active" || claim.statement !== source.statement) diagnostics.push(`${label}_statement_projection_mismatch`);
    }
    diagnostics.push(...diagnosticsForStringArray(claim.subject_refs, `${label}_subject_refs`));
    diagnostics.push(...diagnosticsForStringArray(claim.kit_obligations, `${label}_kit_obligations`, SKILL));
    const hasKits = integrity.isDenseArray(claim.kit_obligations) && claim.kit_obligations.length > 0;
    if (claim.kit_status !== (hasKits ? "selected" : "not_applicable")) diagnostics.push(`${label}_kit_status_invalid`);
    if (hasKits && claim.no_kit_reason !== null) diagnostics.push(`${label}_no_kit_reason_forbidden`);
    if (!hasKits && (typeof claim.no_kit_reason !== "string" || claim.no_kit_reason.trim().length < 8)) diagnostics.push(`${label}_no_kit_reason_missing`);
    if (!integrity.isDenseArray(claim.obligations) || !claim.obligations.length) diagnostics.push(`${label}_obligations_empty`);
    const obligationIds = new Set();
    let previousObligation = null;
    for (const [obligationIndex, obligation] of (integrity.isDenseArray(claim.obligations) ? claim.obligations : []).entries()) {
      const obligationLabel = `${label}.obligations[${obligationIndex}]`;
      diagnostics.push(...integrity.exactKeys(
        obligation,
        ["obligation_id", "kind", "required", "subject_refs"],
        ["obligation_id", "kind", "required", "subject_refs"],
        obligationLabel
      ));
      if (!integrity.isPlainObject(obligation)) continue;
      if (!integrity.isSafeId(obligation.obligation_id)) diagnostics.push(`${obligationLabel}_id_invalid`);
      if (!integrity.isSafeId(obligation.kind)) diagnostics.push(`${obligationLabel}_kind_invalid`);
      if (typeof obligation.required !== "boolean") diagnostics.push(`${obligationLabel}_required_invalid`);
      diagnostics.push(...diagnosticsForStringArray(obligation.subject_refs, `${obligationLabel}_subject_refs`));
      if (obligationIds.has(obligation.obligation_id)) diagnostics.push(`obligation_duplicate:${integrity.diagnosticDetail(claim.claim_id)}:${integrity.diagnosticDetail(obligation.obligation_id)}`);
      obligationIds.add(obligation.obligation_id);
      if (previousObligation !== null && integrity.compareCodeUnits(previousObligation, obligation.obligation_id) >= 0) diagnostics.push(`${label}_obligations_not_canonical`);
      previousObligation = obligation.obligation_id;
    }
    if (integrity.isDenseArray(claim.obligations) && !claim.obligations.some(item => item && item.required === true)) diagnostics.push(`${label}_required_obligation_missing`);
    diagnostics.push(...integrity.exactKeys(
      claim.waiver_policy,
      ["allow_auto", "allowed_approvers"],
      ["allow_auto", "allowed_approvers"],
      `${label}.waiver_policy`
    ));
    if (integrity.isPlainObject(claim.waiver_policy)) {
      if (typeof claim.waiver_policy.allow_auto !== "boolean") diagnostics.push(`${label}_waiver_allow_auto_invalid`);
      if (claim.criticality === "p0" && claim.waiver_policy.allow_auto === true) diagnostics.push(`p0_auto_waiver_forbidden:${integrity.diagnosticDetail(claim.claim_id)}`);
      diagnostics.push(...diagnosticsForStringArray(claim.waiver_policy.allowed_approvers, `${label}_allowed_approvers`, integrity.SAFE_ID));
    }
  });
  if (!manifestDiagnostics.length && integrity.isDenseArray(value.claims)) {
    const actualClaims = value.claims.map(claim => claim && ({
      claim_id: claim.claim_id,
      milestone_id: value.milestone_id,
      sr_id: claim.sr_id,
      acceptance_id: claim.acceptance_id,
      acceptance_goal: claim.acceptance_goal,
      semantic_claim_ids: claim.source_claim_ids
    }));
    const expectedClaims = value.acceptance_manifest.expected_claims.filter(entry => entry && entry.milestone_id === value.milestone_id);
    if (!expectedClaims.length || !same(actualClaims, expectedClaims)) diagnostics.push("claim_contract_completeness_mismatch");
    const plannedTargets = [...new Set(value.claims.flatMap(claim => {
      if (!claim || !integrity.isDenseArray(claim.subject_refs) || !integrity.isDenseArray(claim.obligations)) return [];
      return [...claim.subject_refs, ...claim.obligations.flatMap(obligation => obligation && obligation.required === true && integrity.isDenseArray(obligation.subject_refs) ? obligation.subject_refs : [])]
        .filter(isProjectPathRef);
    }))].sort(integrity.compareCodeUnits);
    if (!same(value.planned_target_files, plannedTargets)) diagnostics.push("claim_contract_planned_targets_invalid");
    if (integrity.stringMatches(value.milestone_id, MILESTONE)
        && value.planned_scope_hash !== integrity.hashObject({ milestone_id: value.milestone_id, target_files: plannedTargets })) diagnostics.push("claim_contract_planned_scope_hash_invalid");
    const planMilestone = value.acceptance_manifest.milestone_plan.milestones.find(item => item.id === value.milestone_id);
    if (!planMilestone) diagnostics.push("claim_contract_plan_milestone_missing");
    else for (const srId of planMilestone.sr_ids) {
      const planned = planMilestone.expected_verikit.filter(item => item.sr_ids.includes(srId)).map(item => `verikit:${item.kit}`).sort(integrity.compareCodeUnits);
      const actual = [...new Set(value.claims.filter(claim => claim && claim.sr_id === srId && integrity.isDenseArray(claim.kit_obligations)).flatMap(claim => claim.kit_obligations))].sort(integrity.compareCodeUnits);
      if (!same(planned, actual)) diagnostics.push(`claim_kit_plan_mismatch:${srId}`);
    }
  }
  return [...new Set(diagnostics)];
}

function claimById(contract, claimId) {
  return (contract && integrity.isDenseArray(contract.claims) ? contract.claims : []).find(claim => claim && claim.claim_id === claimId) || null;
}

function requiredObservationSubjects(claim, obligation) {
  return [...new Set([...claim.subject_refs, ...obligation.subject_refs])].sort(integrity.compareCodeUnits);
}

function normalizeProducer(value, label) {
  strictInput(value, ["id", "role"], ["id", "role"], label, "producer_invalid");
  return { id: id(value.id, `${label}.id`), role: id(value.role, `${label}.role`) };
}

function createObservationSet(input = {}) {
  strictInput(
    input,
    ["contract", "milestone_id", "attempt", "project_manifest", "evidence_manifest", "producer", "observations"],
    ["contract", "milestone_id", "attempt", "project_manifest", "evidence_manifest", "producer", "observations"],
    "observation_set_input",
    "observation_set_invalid"
  );
  integrity.throwDiagnostics("claim_contract_invalid", "claim contract", diagnosticsForClaimContract(input.contract));
  if (!integrity.stringMatches(input.milestone_id, MILESTONE)) throw Object.assign(new TypeError("milestone_id is invalid"), { code: "milestone_invalid" });
  if (input.milestone_id !== input.contract.milestone_id) {
    throw Object.assign(new Error("observation milestone does not match the acceptance manifest"), { code: "observation_milestone_mismatch" });
  }
  if (!Number.isSafeInteger(input.attempt) || input.attempt < 1) throw Object.assign(new TypeError("attempt must be a positive integer"), { code: "attempt_invalid" });
  integrity.throwDiagnostics("project_manifest_invalid", "project manifest", revisionManifest.diagnosticsForProjectManifest(input.project_manifest));
  integrity.throwDiagnostics("evidence_manifest_invalid", "evidence manifest", revisionManifest.diagnosticsForEvidenceManifest(input.evidence_manifest));
  if (!integrity.isDenseArray(input.observations)) throw Object.assign(new TypeError("observations must be a dense array without extra properties"), { code: "observations_invalid" });
  const observations = input.observations.map((observation, index) => {
    const label = `observation[${index}]`;
    strictInput(
      observation,
      ["observation_id", "claim_id", "obligation_id", "kind", "status", "subject_refs", "evidence_refs", "note"],
      ["observation_id", "claim_id", "obligation_id", "kind", "status", "evidence_refs"],
      label,
      "observation_invalid"
    );
    const claim = claimById(input.contract, observation.claim_id);
    if (!claim) throw Object.assign(new Error(`${label} refers to an unknown claim`), { code: "observation_claim_unknown" });
    const obligation = claim.obligations.find(item => item.obligation_id === observation.obligation_id);
    if (!obligation) {
      throw Object.assign(new Error(`${label} refers to an unknown obligation`), { code: "observation_obligation_unknown" });
    }
    if (observation.kind !== obligation.kind) {
      throw Object.assign(new Error(`${label} kind does not match its declared obligation`), { code: "observation_kind_mismatch" });
    }
    const status = observation.status;
    if (!OBSERVATION_STATUSES.has(status)) throw Object.assign(new TypeError(`${label}.status is invalid`), { code: "observation_status_invalid" });
    const subjectRefs = strings(observation.subject_refs, `${label}.subject_refs`);
    const requiredSubjects = requiredObservationSubjects(claim, obligation);
    if (!same(subjectRefs, requiredSubjects)) {
      throw Object.assign(new Error(`${label} subjects do not match the declared obligation`), { code: "observation_subject_mismatch" });
    }
    for (const subject of requiredSubjects.filter(isProjectPathRef)) {
      if (!input.project_manifest.entries.some(entry => entry.path === subject)) {
        throw Object.assign(new Error(`${label} project subject is outside the sealed project manifest`), { code: "observation_subject_not_in_manifest" });
      }
    }
    const evidenceRefs = normalizeEvidenceRefs(observation.evidence_refs, `${label}.evidence_refs`);
    if (evidenceRefs.some(ref => !revisionManifest.contains(input.evidence_manifest, ref))) {
      throw Object.assign(new Error(`${label} cites evidence outside the sealed evidence manifest`), { code: "observation_evidence_not_in_manifest" });
    }
    if (status === "observed" && !evidenceRefs.length) {
      throw Object.assign(new Error(`${label} needs digest-bound evidence`), { code: "observation_evidence_missing" });
    }
    const note = observation.note == null ? null : text(observation.note, `${label}.note`, 3);
    if (status !== "observed" && note === null) {
      throw Object.assign(new Error(`${label} needs an explanation when it is not observed`), { code: "observation_note_missing" });
    }
    return {
      observation_id: id(observation.observation_id, `${label}.observation_id`),
      claim_id: claim.claim_id,
      sr_id: claim.sr_id,
      obligation_id: id(observation.obligation_id, `${label}.obligation_id`),
      kind: id(observation.kind, `${label}.kind`),
      status,
      subject_refs: subjectRefs,
      evidence_refs: evidenceRefs,
      note
    };
  }).sort((left, right) => integrity.compareCodeUnits(left.observation_id, right.observation_id));
  if (new Set(observations.map(item => item.observation_id)).size !== observations.length) {
    throw Object.assign(new Error("observation ids must be unique"), { code: "observation_duplicate" });
  }
  const value = integrity.sealed({
    schema_version: OBSERVATION_SCHEMA,
    schema_revision: 3,
    milestone_id: input.milestone_id,
    attempt: input.attempt,
    claim_contract_hash: input.contract.contract_hash,
    workflow_contract_revision: integrity.cloneCanonical(input.contract.workflow_contract_revision),
    project_manifest: input.project_manifest,
    evidence_manifest: input.evidence_manifest,
    project_source_revision: integrity.cloneCanonical(input.project_manifest.revision),
    milestone_evidence_revision: integrity.cloneCanonical(input.evidence_manifest.revision),
    producer: normalizeProducer(input.producer, "producer"),
    observations
  }, "observation_set_hash");
  integrity.throwDiagnostics("observation_set_invalid", "observation set", diagnosticsForObservationSet(value, input.contract));
  return value;
}

function diagnosticsForObservationSet(value, contract) {
  const allowed = ["schema_version", "schema_revision", "milestone_id", "attempt", "claim_contract_hash", "workflow_contract_revision", "project_manifest", "evidence_manifest", "project_source_revision", "milestone_evidence_revision", "producer", "observations", "observation_set_hash"];
  const diagnostics = integrity.exactKeys(value, allowed, allowed, "observation_set");
  if (!integrity.isPlainObject(value)) return diagnostics;
  if (value.schema_version !== OBSERVATION_SCHEMA || value.schema_revision !== 3) diagnostics.push("observation_set_schema_invalid");
  if (!integrity.hashMatches(value, "observation_set_hash")) diagnostics.push("observation_set_hash_invalid");
  if (!integrity.stringMatches(value.milestone_id, MILESTONE)) diagnostics.push("observation_set_milestone_invalid");
  if (!Number.isSafeInteger(value.attempt) || value.attempt < 1) diagnostics.push("observation_set_attempt_invalid");
  const contractValid = Boolean(contract) && diagnosticsForClaimContract(contract).length === 0;
  if (!contractValid) diagnostics.push("observation_contract_invalid");
  else {
    if (value.claim_contract_hash !== contract.contract_hash) diagnostics.push("observation_contract_mismatch");
    if (!same(value.workflow_contract_revision, contract.workflow_contract_revision)) diagnostics.push("observation_workflow_revision_mismatch");
    if (value.milestone_id !== contract.milestone_id) diagnostics.push("observation_milestone_mismatch");
  }
  diagnostics.push(...integrity.diagnosticsForWorkflowRevision(value.workflow_contract_revision, "observation_set.workflow_contract_revision"));
  const projectManifestDiagnostics = revisionManifest.diagnosticsForProjectManifest(value.project_manifest);
  const evidenceManifestDiagnostics = revisionManifest.diagnosticsForEvidenceManifest(value.evidence_manifest);
  diagnostics.push(...projectManifestDiagnostics, ...evidenceManifestDiagnostics);
  diagnostics.push(...integrity.diagnosticsForProjectRevision(value.project_source_revision, "observation_set.project_source_revision"));
  diagnostics.push(...integrity.diagnosticsForEvidenceRevision(value.milestone_evidence_revision, "observation_set.milestone_evidence_revision"));
  if (!projectManifestDiagnostics.length && !same(value.project_source_revision, value.project_manifest.revision)) diagnostics.push("observation_project_manifest_mismatch");
  if (!evidenceManifestDiagnostics.length && !same(value.milestone_evidence_revision, value.evidence_manifest.revision)) diagnostics.push("observation_evidence_manifest_mismatch");
  diagnostics.push(...integrity.exactKeys(value.producer, ["id", "role"], ["id", "role"], "observation_set.producer"));
  if (integrity.isPlainObject(value.producer)) {
    if (!integrity.isSafeId(value.producer.id)) diagnostics.push("observation_producer_id_invalid");
    if (!integrity.isSafeId(value.producer.role)) diagnostics.push("observation_producer_role_invalid");
  }
  if (!integrity.isDenseArray(value.observations)) return [...diagnostics, "observations_not_array"];
  const ids = new Set();
  let previous = null;
  value.observations.forEach((observation, index) => {
    const label = `observation_set.observations[${index}]`;
    const keys = ["observation_id", "claim_id", "sr_id", "obligation_id", "kind", "status", "subject_refs", "evidence_refs", "note"];
    diagnostics.push(...integrity.exactKeys(observation, keys, keys, label));
    if (!integrity.isPlainObject(observation)) return;
    for (const field of ["observation_id", "claim_id", "sr_id", "obligation_id", "kind"]) {
      if (!integrity.isSafeId(observation[field])) diagnostics.push(`${label}_${field}_invalid`);
    }
    if (ids.has(observation.observation_id)) diagnostics.push(`observation_duplicate:${integrity.diagnosticDetail(observation.observation_id)}`);
    ids.add(observation.observation_id);
    if (previous !== null && integrity.compareCodeUnits(previous, observation.observation_id) >= 0) diagnostics.push("observations_not_canonical");
    previous = observation.observation_id;
    const claim = contractValid ? claimById(contract, observation.claim_id) : null;
    if (!claim) diagnostics.push(`observation_claim_unknown:${integrity.diagnosticDetail(observation.claim_id)}`);
    else {
      if (observation.sr_id !== claim.sr_id) diagnostics.push(`observation_sr_mismatch:${integrity.diagnosticDetail(observation.observation_id)}`);
      const obligation = claim.obligations.find(item => item.obligation_id === observation.obligation_id);
      if (!obligation) diagnostics.push(`observation_obligation_unknown:${integrity.diagnosticDetail(observation.obligation_id)}`);
      else {
        if (observation.kind !== obligation.kind) diagnostics.push(`observation_kind_mismatch:${integrity.diagnosticDetail(observation.observation_id)}`);
        if (!same(observation.subject_refs, requiredObservationSubjects(claim, obligation))) diagnostics.push(`observation_subject_mismatch:${integrity.diagnosticDetail(observation.observation_id)}`);
        if (!projectManifestDiagnostics.length && requiredObservationSubjects(claim, obligation).filter(isProjectPathRef)
          .some(subject => !value.project_manifest.entries.some(entry => entry.path === subject))) diagnostics.push(`observation_subject_not_in_manifest:${integrity.diagnosticDetail(observation.observation_id)}`);
      }
    }
    if (!OBSERVATION_STATUSES.has(observation.status)) diagnostics.push(`observation_status_invalid:${integrity.diagnosticDetail(observation.observation_id)}`);
    diagnostics.push(...diagnosticsForStringArray(observation.subject_refs, `${label}_subject_refs`));
    if (!integrity.isDenseArray(observation.evidence_refs)) diagnostics.push(`${label}_evidence_refs_not_array`);
    else {
      const paths = new Set();
      let previousRef = null;
      observation.evidence_refs.forEach((ref, refIndex) => {
        diagnostics.push(...integrity.diagnosticsForEvidenceRef(ref, `${label}.evidence_refs[${refIndex}]`));
        if (integrity.isPlainObject(ref)) {
          if (paths.has(ref.path)) diagnostics.push(`${label}_evidence_path_duplicate`);
          paths.add(ref.path);
          if (typeof ref.path === "string" && typeof ref.sha256 === "string") {
            const key = `${ref.path}\0${ref.sha256}`;
            if (previousRef !== null && integrity.compareCodeUnits(previousRef, key) >= 0) diagnostics.push(`${label}_evidence_refs_not_canonical`);
            previousRef = key;
          }
          if (!evidenceManifestDiagnostics.length && !revisionManifest.contains(value.evidence_manifest, ref)) diagnostics.push(`${label}_evidence_not_in_manifest`);
        }
      });
    }
    if (observation.status === "observed" && (!integrity.isDenseArray(observation.evidence_refs) || !observation.evidence_refs.length)) diagnostics.push(`observation_evidence_missing:${integrity.diagnosticDetail(observation.observation_id)}`);
    if (observation.status !== "observed" && (typeof observation.note !== "string" || observation.note.trim().length < 3)) diagnostics.push(`observation_note_missing:${integrity.diagnosticDetail(observation.observation_id)}`);
    if (observation.status === "observed" && observation.note !== null && (typeof observation.note !== "string" || observation.note.trim().length < 3)) diagnostics.push(`observation_note_invalid:${integrity.diagnosticDetail(observation.observation_id)}`);
  });
  return [...new Set(diagnostics)];
}

function expectedVerdict(claim, observations) {
  const required = claim.obligations.filter(item => item.required);
  if (required.some(obligation => observations.some(item => item.obligation_id === obligation.obligation_id && item.status === "failed"))) return "failed";
  if (required.every(obligation => observations.some(item => item.obligation_id === obligation.obligation_id && item.status === "observed"))) return "proven";
  return "inconclusive";
}

function computedVerdicts(contract, observationSet) {
  return contract.claims.map(claim => {
    const observations = observationSet.observations.filter(item => item.claim_id === claim.claim_id);
    const obligationResults = claim.obligations.map(obligation => ({
      obligation_id: obligation.obligation_id,
      status: observations.some(item => item.obligation_id === obligation.obligation_id && item.status === "failed") ? "failed"
        : observations.some(item => item.obligation_id === obligation.obligation_id && item.status === "observed") ? "observed"
          : "inconclusive"
    }));
    const refs = observations.flatMap(item => item.evidence_refs).map(ref => `${ref.path}\0${ref.sha256}`);
    const uniqueRefs = [...new Set(refs)].sort().map(item => {
      const separator = item.indexOf("\0");
      return { path: item.slice(0, separator), sha256: item.slice(separator + 1) };
    });
    return {
      claim_id: claim.claim_id,
      sr_id: claim.sr_id,
      verdict: expectedVerdict(claim, observations),
      obligation_results: obligationResults,
      evidence_refs: uniqueRefs
    };
  });
}

function createVerdictSet(input = {}) {
  strictInput(input, ["contract", "observation_set", "oracle"], ["contract", "observation_set", "oracle"], "verdict_set_input", "verdict_set_invalid");
  integrity.throwDiagnostics("claim_contract_invalid", "claim contract", diagnosticsForClaimContract(input.contract));
  integrity.throwDiagnostics("observation_set_invalid", "observation set", diagnosticsForObservationSet(input.observation_set, input.contract));
  const value = integrity.sealed({
    schema_version: VERDICT_SCHEMA,
    schema_revision: 3,
    milestone_id: input.observation_set.milestone_id,
    attempt: input.observation_set.attempt,
    claim_contract_hash: input.contract.contract_hash,
    observation_set_hash: input.observation_set.observation_set_hash,
    oracle: normalizeProducer(input.oracle, "oracle"),
    verdicts: computedVerdicts(input.contract, input.observation_set)
  }, "verdict_set_hash");
  integrity.throwDiagnostics("verdict_set_invalid", "verdict set", diagnosticsForVerdictSet(value, input.contract, input.observation_set));
  return value;
}

function diagnosticsForVerdictSet(value, contract, observationSet) {
  const keys = ["schema_version", "schema_revision", "milestone_id", "attempt", "claim_contract_hash", "observation_set_hash", "oracle", "verdicts", "verdict_set_hash"];
  const diagnostics = integrity.exactKeys(value, keys, keys, "verdict_set");
  if (!integrity.isPlainObject(value)) return diagnostics;
  if (value.schema_version !== VERDICT_SCHEMA || value.schema_revision !== 3) diagnostics.push("verdict_set_schema_invalid");
  if (!integrity.hashMatches(value, "verdict_set_hash")) diagnostics.push("verdict_set_hash_invalid");
  const contractValid = Boolean(contract) && diagnosticsForClaimContract(contract).length === 0;
  const observationValid = Boolean(observationSet) && contractValid
    && diagnosticsForObservationSet(observationSet, contract).length === 0;
  if (!contractValid) diagnostics.push("verdict_contract_invalid");
  else if (value.claim_contract_hash !== contract.contract_hash) diagnostics.push("verdict_contract_mismatch");
  if (!observationValid) diagnostics.push("verdict_observation_invalid");
  else {
    if (value.observation_set_hash !== observationSet.observation_set_hash) diagnostics.push("verdict_observation_mismatch");
    if (value.milestone_id !== observationSet.milestone_id) diagnostics.push("verdict_milestone_mismatch");
    if (value.attempt !== observationSet.attempt) diagnostics.push("verdict_attempt_mismatch");
  }
  diagnostics.push(...integrity.exactKeys(value.oracle, ["id", "role"], ["id", "role"], "verdict_set.oracle"));
  if (integrity.isPlainObject(value.oracle)) {
    if (!integrity.isSafeId(value.oracle.id)) diagnostics.push("verdict_oracle_id_invalid");
    if (!integrity.isSafeId(value.oracle.role)) diagnostics.push("verdict_oracle_role_invalid");
  }
  if (!integrity.isDenseArray(value.verdicts)) diagnostics.push("verdicts_not_array");
  else {
    for (const [index, verdict] of value.verdicts.entries()) {
      const label = `verdict_set.verdicts[${index}]`;
      diagnostics.push(...integrity.exactKeys(verdict, ["claim_id", "sr_id", "verdict", "obligation_results", "evidence_refs"], ["claim_id", "sr_id", "verdict", "obligation_results", "evidence_refs"], label));
      if (!integrity.isPlainObject(verdict)) continue;
      if (!VERDICTS.has(verdict.verdict)) diagnostics.push(`${label}_verdict_invalid`);
      if (!integrity.isDenseArray(verdict.obligation_results)) diagnostics.push(`${label}_obligation_results_not_array`);
      else verdict.obligation_results.forEach((result, resultIndex) => {
        diagnostics.push(...integrity.exactKeys(result, ["obligation_id", "status"], ["obligation_id", "status"], `${label}.obligation_results[${resultIndex}]`));
        if (integrity.isPlainObject(result) && !["observed", "failed", "inconclusive"].includes(result.status)) diagnostics.push(`${label}_obligation_status_invalid`);
      });
      if (!integrity.isDenseArray(verdict.evidence_refs)) diagnostics.push(`${label}_evidence_refs_not_array`);
      else verdict.evidence_refs.forEach((ref, refIndex) => diagnostics.push(...integrity.diagnosticsForEvidenceRef(ref, `${label}.evidence_refs[${refIndex}]`)));
    }
  }
  if (contractValid && observationValid && !same(value.verdicts, computedVerdicts(contract, observationSet))) diagnostics.push("verdict_set_semantics_invalid");
  return [...new Set(diagnostics)];
}

function closureFor(contract, verdictSet) {
  const counts = { total: contract.claims.length, proven: 0, failed: 0, inconclusive: 0 };
  for (const verdict of verdictSet.verdicts) counts[verdict.verdict] += 1;
  const p0 = new Set(contract.claims.filter(claim => claim.criticality === "p0").map(claim => claim.claim_id));
  const p0Open = verdictSet.verdicts.filter(item => p0.has(item.claim_id) && item.verdict !== "proven").map(item => item.claim_id).sort();
  const ready = counts.proven === counts.total && counts.failed === 0 && counts.inconclusive === 0 && p0Open.length === 0;
  return {
    ...counts,
    p0_open: p0Open,
    conformance_status: ready ? "full" : counts.failed ? "failed" : "partial",
    release_status: ready ? "ready" : "blocked"
  };
}

function createVerificationCommit(input = {}) {
  strictInput(
    input,
    ["milestone_id", "attempt", "contract", "observation_set", "verdict_set", "generated_at"],
    ["milestone_id", "attempt", "contract", "observation_set", "verdict_set", "generated_at"],
    "verification_commit_input",
    "verification_commit_invalid"
  );
  integrity.throwDiagnostics("claim_contract_invalid", "claim contract", diagnosticsForClaimContract(input.contract));
  integrity.throwDiagnostics("observation_set_invalid", "observation set", diagnosticsForObservationSet(input.observation_set, input.contract));
  integrity.throwDiagnostics("verdict_set_invalid", "verdict set", diagnosticsForVerdictSet(input.verdict_set, input.contract, input.observation_set));
  if (input.milestone_id !== input.observation_set.milestone_id || input.milestone_id !== input.verdict_set.milestone_id) {
    throw Object.assign(new Error("verification milestone identities do not match"), { code: "verification_milestone_mismatch" });
  }
  if (input.attempt !== input.observation_set.attempt || input.attempt !== input.verdict_set.attempt) {
    throw Object.assign(new Error("verification attempt identities do not match"), { code: "verification_attempt_mismatch" });
  }
  const generatedAt = integrity.canonicalTimestamp(input.generated_at);
  if (generatedAt === null) throw Object.assign(new TypeError("generated_at must be an ISO UTC timestamp"), { code: "timestamp_invalid" });
  const closure = closureFor(input.contract, input.verdict_set);
  const value = integrity.sealed({
    schema_version: COMMIT_SCHEMA,
    schema_revision: 3,
    milestone_id: input.milestone_id,
    attempt: input.attempt,
    acceptance_manifest_hash: input.contract.acceptance_manifest.manifest_hash,
    semantic_head: input.contract.semantic_head,
    pilot_plan_hash: input.contract.pilot_plan_hash,
    milestone_plan_digest: input.contract.milestone_plan_digest,
    project_manifest_hash: input.observation_set.project_manifest.manifest_hash,
    evidence_manifest_hash: input.observation_set.evidence_manifest.manifest_hash,
    claim_contract: input.contract,
    observation_set: input.observation_set,
    oracle_verdict_set: input.verdict_set,
    workflow_contract_revision: integrity.cloneCanonical(input.observation_set.workflow_contract_revision),
    project_source_revision: integrity.cloneCanonical(input.observation_set.project_source_revision),
    milestone_evidence_revision: integrity.cloneCanonical(input.observation_set.milestone_evidence_revision),
    closure,
    workflow_status: "completed",
    conformance_status: closure.conformance_status,
    release_status: closure.release_status,
    policy: {
      p0_auto_waiver: false,
      require_claim_bound_evidence: true,
      require_local_revision_binding: true
    },
    generated_at: generatedAt
  }, "commit_hash");
  integrity.throwDiagnostics("verification_commit_invalid", "verification commit", diagnosticsForCommit(value));
  return value;
}

function diagnosticsForCommit(value, options = {}) {
  const optionKeys = ["expected_contract_hash", "expected_project_source_hash", "expected_workflow_contract_hash", "expected_milestone_evidence_hash", "expected_acceptance_manifest_hash", "expected_semantic_head", "expected_pilot_plan_hash", "expected_milestone_plan_digest", "expected_project_manifest_hash", "expected_evidence_manifest_hash", "require_release_ready"];
  const optionDiagnostics = integrity.exactKeys(options, optionKeys, [], "verification_commit.options");
  options = integrity.isPlainObject(options) ? options : {};
  const keys = ["schema_version", "schema_revision", "milestone_id", "attempt", "acceptance_manifest_hash", "semantic_head", "pilot_plan_hash", "milestone_plan_digest", "project_manifest_hash", "evidence_manifest_hash", "claim_contract", "observation_set", "oracle_verdict_set", "workflow_contract_revision", "project_source_revision", "milestone_evidence_revision", "closure", "workflow_status", "conformance_status", "release_status", "policy", "generated_at", "commit_hash"];
  const diagnostics = integrity.exactKeys(value, keys, keys, "verification_commit");
  diagnostics.push(...optionDiagnostics);
  if (!integrity.isPlainObject(value)) return diagnostics;
  if (value.schema_version !== COMMIT_SCHEMA || value.schema_revision !== 3) diagnostics.push("verification_commit_schema_invalid");
  if (!integrity.hashMatches(value, "commit_hash")) diagnostics.push("verification_commit_hash_invalid");
  const contractDiagnostics = diagnosticsForClaimContract(value.claim_contract);
  diagnostics.push(...contractDiagnostics);
  if (!integrity.isTaggedSha256(value.acceptance_manifest_hash)) diagnostics.push("verification_commit_acceptance_manifest_hash_invalid");
  if (!integrity.isTaggedSha256(value.semantic_head)) diagnostics.push("verification_commit_semantic_head_invalid");
  if (!integrity.isRawSha256(value.pilot_plan_hash) || !integrity.isRawSha256(value.milestone_plan_digest)) diagnostics.push("verification_commit_plan_digest_invalid");
  if (!integrity.isTaggedSha256(value.project_manifest_hash)) diagnostics.push("verification_commit_project_manifest_hash_invalid");
  if (!integrity.isTaggedSha256(value.evidence_manifest_hash)) diagnostics.push("verification_commit_evidence_manifest_hash_invalid");
  if (!contractDiagnostics.length) {
    if (value.acceptance_manifest_hash !== value.claim_contract.acceptance_manifest.manifest_hash) diagnostics.push("verification_commit_acceptance_manifest_mismatch");
    if (value.semantic_head !== value.claim_contract.semantic_head) diagnostics.push("verification_commit_semantic_head_mismatch");
    if (value.pilot_plan_hash !== value.claim_contract.pilot_plan_hash) diagnostics.push("verification_commit_pilot_plan_hash_mismatch");
    if (value.milestone_plan_digest !== value.claim_contract.milestone_plan_digest) diagnostics.push("verification_commit_milestone_plan_digest_mismatch");
    if (value.milestone_id !== value.claim_contract.milestone_id) diagnostics.push("verification_commit_contract_milestone_mismatch");
  }
  const observationDiagnostics = diagnosticsForObservationSet(value.observation_set, value.claim_contract);
  diagnostics.push(...observationDiagnostics);
  const verdictDiagnostics = diagnosticsForVerdictSet(value.oracle_verdict_set, value.claim_contract, value.observation_set);
  diagnostics.push(...verdictDiagnostics);
  if (integrity.isPlainObject(value.observation_set)) {
    if (value.milestone_id !== value.observation_set.milestone_id) diagnostics.push("verification_commit_milestone_mismatch");
    if (value.attempt !== value.observation_set.attempt) diagnostics.push("verification_commit_attempt_mismatch");
    if (!same(value.workflow_contract_revision, value.observation_set.workflow_contract_revision)) diagnostics.push("verification_commit_workflow_revision_mismatch");
    if (!same(value.project_source_revision, value.observation_set.project_source_revision)) diagnostics.push("verification_commit_project_revision_mismatch");
    if (!same(value.milestone_evidence_revision, value.observation_set.milestone_evidence_revision)) diagnostics.push("verification_commit_evidence_revision_mismatch");
    if (!value.observation_set.project_manifest || value.project_manifest_hash !== value.observation_set.project_manifest.manifest_hash) diagnostics.push("verification_commit_project_manifest_mismatch");
    if (!value.observation_set.evidence_manifest || value.evidence_manifest_hash !== value.observation_set.evidence_manifest.manifest_hash) diagnostics.push("verification_commit_evidence_manifest_mismatch");
  }
  diagnostics.push(...integrity.diagnosticsForWorkflowRevision(value.workflow_contract_revision, "verification_commit.workflow_contract_revision"));
  diagnostics.push(...integrity.diagnosticsForProjectRevision(value.project_source_revision, "verification_commit.project_source_revision"));
  diagnostics.push(...integrity.diagnosticsForEvidenceRevision(value.milestone_evidence_revision, "verification_commit.milestone_evidence_revision"));
  if (!contractDiagnostics.length && !verdictDiagnostics.length && integrity.isPlainObject(value.oracle_verdict_set)) {
    const closure = closureFor(value.claim_contract, value.oracle_verdict_set);
    if (!same(value.closure, closure)) diagnostics.push("verification_commit_closure_invalid");
    if (value.conformance_status !== closure.conformance_status) diagnostics.push("verification_commit_conformance_invalid");
    if (value.release_status !== closure.release_status) diagnostics.push("verification_commit_release_invalid");
  }
  diagnostics.push(...integrity.exactKeys(
    value.policy,
    ["p0_auto_waiver", "require_claim_bound_evidence", "require_local_revision_binding"],
    ["p0_auto_waiver", "require_claim_bound_evidence", "require_local_revision_binding"],
    "verification_commit.policy"
  ));
  if (!same(value.policy, { p0_auto_waiver: false, require_claim_bound_evidence: true, require_local_revision_binding: true })) diagnostics.push("verification_commit_policy_invalid");
  if (value.workflow_status !== "completed") diagnostics.push("verification_commit_workflow_status_invalid");
  if (!integrity.isCanonicalTimestamp(value.generated_at)) diagnostics.push("verification_commit_timestamp_invalid");
  const expectedRaw = ["expected_project_source_hash", "expected_workflow_contract_hash", "expected_milestone_evidence_hash", "expected_pilot_plan_hash", "expected_milestone_plan_digest"];
  const expectedTagged = ["expected_contract_hash", "expected_acceptance_manifest_hash", "expected_semantic_head", "expected_project_manifest_hash", "expected_evidence_manifest_hash"];
  for (const field of expectedRaw) if (Object.prototype.hasOwnProperty.call(options, field) && !integrity.isRawSha256(options[field])) diagnostics.push(`verification_commit_option_invalid:${field}`);
  for (const field of expectedTagged) if (Object.prototype.hasOwnProperty.call(options, field) && !integrity.isTaggedSha256(options[field])) diagnostics.push(`verification_commit_option_invalid:${field}`);
  if (Object.prototype.hasOwnProperty.call(options, "require_release_ready") && typeof options.require_release_ready !== "boolean") diagnostics.push("verification_commit_option_invalid:require_release_ready");
  if (integrity.isTaggedSha256(options.expected_contract_hash) && value.claim_contract && value.claim_contract.contract_hash !== options.expected_contract_hash) diagnostics.push("verification_commit_contract_stale");
  if (integrity.isRawSha256(options.expected_project_source_hash) && value.project_source_revision && value.project_source_revision.hash !== options.expected_project_source_hash) diagnostics.push("verification_commit_project_stale");
  if (integrity.isRawSha256(options.expected_workflow_contract_hash) && value.workflow_contract_revision && value.workflow_contract_revision.hash !== options.expected_workflow_contract_hash) diagnostics.push("verification_commit_workflow_stale");
  if (integrity.isRawSha256(options.expected_milestone_evidence_hash) && value.milestone_evidence_revision && value.milestone_evidence_revision.hash !== options.expected_milestone_evidence_hash) diagnostics.push("verification_commit_evidence_stale");
  if (integrity.isTaggedSha256(options.expected_acceptance_manifest_hash) && value.acceptance_manifest_hash !== options.expected_acceptance_manifest_hash) diagnostics.push("verification_commit_acceptance_manifest_stale");
  if (integrity.isTaggedSha256(options.expected_semantic_head) && value.semantic_head !== options.expected_semantic_head) diagnostics.push("verification_commit_semantic_head_stale");
  if (integrity.isRawSha256(options.expected_pilot_plan_hash) && value.pilot_plan_hash !== options.expected_pilot_plan_hash) diagnostics.push("verification_commit_pilot_plan_stale");
  if (integrity.isRawSha256(options.expected_milestone_plan_digest) && value.milestone_plan_digest !== options.expected_milestone_plan_digest) diagnostics.push("verification_commit_milestone_plan_stale");
  if (integrity.isTaggedSha256(options.expected_project_manifest_hash) && value.project_manifest_hash !== options.expected_project_manifest_hash) diagnostics.push("verification_commit_project_manifest_stale");
  if (integrity.isTaggedSha256(options.expected_evidence_manifest_hash) && value.evidence_manifest_hash !== options.expected_evidence_manifest_hash) diagnostics.push("verification_commit_evidence_manifest_stale");
  if (options.require_release_ready && value.release_status !== "ready") diagnostics.push("verification_commit_not_release_ready");
  return [...new Set(diagnostics)];
}

module.exports = {
  ACCEPTANCE_MANIFEST_SCHEMA,
  CLAIM_SCHEMA,
  OBSERVATION_SCHEMA,
  VERDICT_SCHEMA,
  COMMIT_SCHEMA,
  MAX_PLAN_BASE64_LENGTH,
  createAcceptanceManifest,
  createClaimContract,
  createObservationSet,
  createVerdictSet,
  createVerificationCommit,
  diagnosticsForAcceptanceManifest,
  diagnosticsForClaimContract,
  diagnosticsForObservationSet,
  diagnosticsForVerdictSet,
  diagnosticsForCommit,
  closureFor
};
