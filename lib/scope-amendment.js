#!/usr/bin/env node
// scope-amendment.js - additive, revision-bound runtime reachability closure.
"use strict";

const integrity = require("./integrity-envelope.js");
const verification = require("./verification-commit.js");
const revisionManifest = require("./revision-manifest.js");

const AMENDMENT_SCHEMA = "veripilot.scope_amendment.v2";
const POLICY_VERSION = "veripilot.scope-amendment-policy.v2";
const REACHABILITY_PARSER = "veripilot.reachability-proof.v1";
const HUMAN_APPROVAL_PARSER = "veripilot.scope-approval.v1";
const HUMAN_APPROVAL_SCHEMA = "veripilot.scope_approval.v1";
const AUTO_REASON = "runtime_reachability_closure";
const AUTO_RISK = "reversible_local_wiring";
const MAX_AUTO_ADDITIONS = 8;
const MILESTONE = /^M[1-9][0-9]*$/;
const RELATIONS = new Set(["host", "import", "registration", "route"]);

function same(left, right) {
  try { return integrity.canonicalJson(left) === integrity.canonicalJson(right); }
  catch { return false; }
}

function strictInput(value, allowed, required, label, code) {
  integrity.throwDiagnostics(code, label, integrity.exactKeys(value, allowed, required, label));
}

function paths(values, label, options = {}) {
  if (!Array.isArray(values)) throw Object.assign(new TypeError(`${label} must be an array`), { code: "scope_paths_invalid" });
  if (!integrity.isDenseArray(values)) throw Object.assign(new TypeError(`${label} must be a dense array without extra properties`), { code: "scope_paths_invalid" });
  const normalized = values.map((value, index) => {
    if (!integrity.safeRelativePath(value)) throw Object.assign(new TypeError(`${label}[${index}] must be project-relative`), { code: "scope_path_invalid" });
    return value;
  }).sort(integrity.compareCodeUnits);
  if (new Set(normalized.map(value => value.toLowerCase())).size !== normalized.length) {
    throw Object.assign(new Error(`${label} contains duplicate or case-conflicting paths`), { code: "scope_path_duplicate" });
  }
  if (options.nonEmpty && !normalized.length) throw Object.assign(new Error(`${label} must not be empty`), { code: "scope_paths_empty" });
  return normalized;
}

function autoReachabilityPath(target) {
  if (typeof target !== "string") return false;
  const value = target.toLowerCase();
  return /\/ets\/(?:entryability|ability)\/[^/]*ability\.ets$/.test(value)
    || /\/ets\/(?:router|route|routing)\/[^/]+\.ets$/.test(value)
    || /\/ets\/pages\/[^/]+\.ets$/.test(value)
    || /\/ets\/components\/[^/]+\.ets$/.test(value)
    || /\/resources\/[^/]+\/profile\/main_pages\.json$/.test(value);
}

function normalizeEvidenceRefs(values, label) {
  if (!Array.isArray(values)) throw Object.assign(new TypeError(`${label} must be an array`), { code: "evidence_refs_invalid" });
  if (!integrity.isDenseArray(values)) throw Object.assign(new TypeError(`${label} must be a dense array without extra properties`), { code: "evidence_refs_invalid" });
  const refs = values.map((ref, index) => {
    integrity.throwDiagnostics("evidence_ref_invalid", label, integrity.diagnosticsForEvidenceRef(ref, `${label}[${index}]`));
    return { path: ref.path, sha256: ref.sha256 };
  }).sort((left, right) => integrity.compareCodeUnits(left.path, right.path) || integrity.compareCodeUnits(left.sha256, right.sha256));
  if (new Set(refs.map(ref => ref.path)).size !== refs.length) throw Object.assign(new Error(`${label} contains duplicate paths`), { code: "evidence_ref_duplicate" });
  return refs;
}

function normalizeProjectBindings(values, label) {
  if (!Array.isArray(values)) throw Object.assign(new TypeError(`${label} must be an array`), { code: "project_bindings_invalid" });
  if (!integrity.isDenseArray(values)) throw Object.assign(new TypeError(`${label} must be a dense array without extra properties`), { code: "project_bindings_invalid" });
  const bindings = values.map((binding, index) => {
    integrity.throwDiagnostics("project_binding_invalid", label, integrity.diagnosticsForProjectFileBinding(binding, `${label}[${index}]`));
    return { path: binding.path, sha256: binding.sha256 };
  }).sort((left, right) => integrity.compareCodeUnits(left.path, right.path));
  if (new Set(bindings.map(binding => binding.path.toLowerCase())).size !== bindings.length) {
    throw Object.assign(new Error(`${label} contains duplicate or case-conflicting paths`), { code: "project_binding_duplicate" });
  }
  return bindings;
}

function scopeHash(workflowRevision, modules, targetFiles) {
  return integrity.hashObject({ workflow_contract_hash: workflowRevision.hash, modules, target_files: targetFiles });
}

function scopeDocument(workflowRevision, modules, targetFiles) {
  return { modules: [...modules], target_files: [...targetFiles], scope_hash: scopeHash(workflowRevision, modules, targetFiles) };
}

function refIncluded(refs, ref) {
  return integrity.isDenseArray(refs) && refs.some(item => item && ref && item.path === ref.path && item.sha256 === ref.sha256);
}

function manifestIsAppendOnly(previousManifest, currentManifest) {
  return integrity.isPlainObject(previousManifest) && integrity.isDenseArray(previousManifest.entries)
    && integrity.isPlainObject(currentManifest) && integrity.isDenseArray(currentManifest.entries)
    && previousManifest.entries.every(entry => revisionManifest.contains(currentManifest, entry));
}

function normalizeReachabilityProofs(values, additions, baseTargetFiles, projectManifest, evidenceManifest, evidenceRefs, milestoneId) {
  if (!Array.isArray(values)) throw Object.assign(new TypeError("reachability_proofs must be an array"), { code: "scope_reachability_proofs_invalid" });
  if (!integrity.isDenseArray(values)) throw Object.assign(new TypeError("reachability_proofs must be a dense array without extra properties"), { code: "scope_reachability_proofs_invalid" });
  const base = new Set(baseTargetFiles);
  const proofs = values.map((proof, index) => {
    const label = `reachability_proofs[${index}]`;
    strictInput(proof, ["parser", "relation", "from_file", "to_file", "proof_ref", "normalized_json"], ["parser", "relation", "from_file", "to_file", "proof_ref", "normalized_json"], label, "scope_reachability_proof_invalid");
    if (proof.parser !== REACHABILITY_PARSER || !RELATIONS.has(proof.relation)) {
      throw Object.assign(new Error(`${label} uses an unsupported proof parser or relation`), { code: "scope_reachability_proof_invalid" });
    }
    integrity.throwDiagnostics("scope_reachability_source_invalid", label, integrity.diagnosticsForProjectFileBinding(proof.from_file, `${label}.from_file`));
    integrity.throwDiagnostics("scope_reachability_target_invalid", label, integrity.diagnosticsForProjectFileBinding(proof.to_file, `${label}.to_file`));
    integrity.throwDiagnostics("scope_reachability_evidence_invalid", label, integrity.diagnosticsForEvidenceRef(proof.proof_ref, `${label}.proof_ref`));
    if (!base.has(proof.from_file.path) || !revisionManifest.contains(projectManifest, proof.from_file)) {
      throw Object.assign(new Error(`${label} does not start at a file in the approved base scope`), { code: "scope_reachability_source_unbound" });
    }
    if (!additions.includes(proof.to_file.path) || !revisionManifest.contains(projectManifest, proof.to_file)) {
      throw Object.assign(new Error(`${label} does not end at a manifest-bound addition`), { code: "scope_reachability_target_unbound" });
    }
    if (!revisionManifest.contains(evidenceManifest, proof.proof_ref) || !refIncluded(evidenceRefs, proof.proof_ref)) {
      throw Object.assign(new Error(`${label} is outside the frozen amendment evidence`), { code: "scope_reachability_evidence_unbound" });
    }
    if (typeof proof.normalized_json !== "string" || /[\r\n]/.test(proof.normalized_json) || integrity.sha256(proof.normalized_json).slice(7) !== proof.proof_ref.sha256) {
      throw Object.assign(new Error(`${label} content does not match its evidence digest`), { code: "scope_reachability_proof_hash_mismatch" });
    }
    let record;
    try { record = JSON.parse(proof.normalized_json); } catch { throw Object.assign(new Error(`${label} is invalid JSON`), { code: "scope_reachability_proof_json_invalid" }); }
    const recordKeys = ["schema_version", "milestone", "relation", "from_file", "to_file", "result", "analyzed_at"];
    strictInput(record, recordKeys, recordKeys, `${label}.record`, "scope_reachability_proof_record_invalid");
    if (integrity.canonicalJson(record) !== proof.normalized_json || record.schema_version !== REACHABILITY_PARSER
        || record.milestone !== milestoneId || record.relation !== proof.relation
        || !same(record.from_file, proof.from_file) || !same(record.to_file, proof.to_file)
        || record.result !== "reachable" || !integrity.validIsoTimestamp(record.analyzed_at)) {
      throw Object.assign(new Error(`${label} semantics do not match the declared reachability edge`), { code: "scope_reachability_proof_semantics_invalid" });
    }
    return {
      parser: REACHABILITY_PARSER,
      relation: proof.relation,
      from_file: { path: proof.from_file.path, sha256: proof.from_file.sha256 },
      to_file: { path: proof.to_file.path, sha256: proof.to_file.sha256 },
      proof_ref: { path: proof.proof_ref.path, sha256: proof.proof_ref.sha256 },
      normalized_json: proof.normalized_json
    };
  }).sort((left, right) => integrity.compareCodeUnits(left.to_file.path, right.to_file.path));
  if (proofs.length !== additions.length || additions.some((addition, index) => proofs[index].to_file.path !== addition)) {
    throw Object.assign(new Error("every addition needs exactly one deterministic reachability proof"), { code: "scope_reachability_completeness_invalid" });
  }
  return proofs;
}

function humanApprovalRecord(context, approvedAt) {
  const milestone = integrity.diagnosticDetail(context && context.milestone_id);
  const sequence = integrity.diagnosticDetail(context && context.sequence);
  return {
    schema_version: HUMAN_APPROVAL_SCHEMA,
    milestone_id: context.milestone_id,
    sequence: context.sequence,
    parent_contract_hash: context.parent_contract_hash,
    base_claim_contract_hash: context.base_claim_contract_hash,
    workflow_contract_hash: context.workflow_contract_hash,
    base_project_manifest_hash: context.base_project_manifest_hash,
    base_modules: context.base_modules,
    base_scope_hash: context.base_scope_hash,
    add_target_files: context.add_target_files,
    resulting_modules: context.resulting_modules,
    resulting_scope_hash: context.resulting_scope_hash,
    acceptance_refs: context.acceptance_refs,
    reachability_proof_refs: context.reachability_proof_refs,
    justification_sha256: typeof context.justification === "string"
      ? integrity.sha256(context.justification).slice(7)
      : null,
    reason_code: AUTO_REASON,
    risk_class: AUTO_RISK,
    semantic_change: false,
    decision: "approved",
    approved_by: "user",
    approval_command: `approve scope amendment ${milestone} sequence ${sequence}`,
    approved_at: approvedAt
  };
}

function normalizeHumanApproval(value, context, evidenceManifest, evidenceRefs, recordedAt) {
  strictInput(value, ["parser", "evidence_ref", "normalized_json"], ["parser", "evidence_ref", "normalized_json"], "human_approval", "scope_human_approval_invalid");
  if (value.parser !== HUMAN_APPROVAL_PARSER) {
    throw Object.assign(new Error("human approval parser is invalid"), { code: "scope_human_approval_invalid" });
  }
  integrity.throwDiagnostics("scope_human_approval_invalid", "scope human approval", integrity.diagnosticsForEvidenceRef(value.evidence_ref, "human_approval.evidence_ref"));
  if (!revisionManifest.contains(evidenceManifest, value.evidence_ref) || !refIncluded(evidenceRefs, value.evidence_ref)) {
    throw Object.assign(new Error("human approval must be frozen in the amendment evidence"), { code: "scope_human_approval_unbound" });
  }
  if (typeof value.normalized_json !== "string" || /[\r\n]/.test(value.normalized_json)
      || integrity.sha256(value.normalized_json).slice(7) !== value.evidence_ref.sha256) {
    throw Object.assign(new Error("human approval content does not match its evidence digest"), { code: "scope_human_approval_hash_mismatch" });
  }
  let record;
  try { record = JSON.parse(value.normalized_json); }
  catch { throw Object.assign(new Error("human approval is invalid JSON"), { code: "scope_human_approval_json_invalid" }); }
  const recordKeys = Object.keys(humanApprovalRecord(context, recordedAt));
  strictInput(record, recordKeys, recordKeys, "human_approval.record", "scope_human_approval_record_invalid");
  if (!integrity.validIsoTimestamp(record.approved_at)) {
    throw Object.assign(new Error("human approval timestamp is invalid"), { code: "scope_human_approval_semantics_invalid" });
  }
  const expected = humanApprovalRecord(context, record.approved_at);
  if (integrity.canonicalJson(record) !== value.normalized_json || !same(record, expected)) {
    throw Object.assign(new Error("human approval does not approve this exact scope amendment"), { code: "scope_human_approval_semantics_invalid" });
  }
  if (Date.parse(record.approved_at) > Date.parse(recordedAt)) {
    throw Object.assign(new Error("human approval postdates scope authorization"), { code: "scope_human_approval_after_authorization" });
  }
  return {
    parser: HUMAN_APPROVAL_PARSER,
    evidence_ref: { path: value.evidence_ref.path, sha256: value.evidence_ref.sha256 },
    normalized_json: value.normalized_json
  };
}


function createScopeAmendment(input = {}) {
  const keys = [
    "contract", "milestone_id", "sequence", "parent_contract_hash", "project_manifest", "evidence_manifest",
    "base_target_files", "modules", "add_target_files", "target_file_evidence", "reachability_proofs", "acceptance_refs",
    "evidence_refs", "justification", "mode", "human_approval", "previous_amendment", "recorded_at"
  ];
  strictInput(input, keys, keys, "scope_amendment_input", "scope_amendment_invalid");
  integrity.throwDiagnostics("claim_contract_invalid", "claim contract", verification.diagnosticsForClaimContract(input.contract));
  if (!integrity.stringMatches(input.milestone_id, MILESTONE)) throw Object.assign(new TypeError("milestone_id is invalid"), { code: "milestone_invalid" });
  if (input.milestone_id !== input.contract.milestone_id) throw Object.assign(new Error("scope amendment milestone does not match the acceptance manifest"), { code: "scope_milestone_mismatch" });
  if (!Number.isSafeInteger(input.sequence) || input.sequence < 1) throw Object.assign(new TypeError("sequence must be a positive integer"), { code: "scope_sequence_invalid" });
  if (!integrity.isTaggedSha256(input.parent_contract_hash)) throw Object.assign(new TypeError("parent_contract_hash is invalid"), { code: "scope_parent_invalid" });
  integrity.throwDiagnostics("project_manifest_invalid", "project manifest", revisionManifest.diagnosticsForProjectManifest(input.project_manifest));
  integrity.throwDiagnostics("evidence_manifest_invalid", "evidence manifest", revisionManifest.diagnosticsForEvidenceManifest(input.evidence_manifest));
  const recordedAt = integrity.canonicalTimestamp(input.recorded_at);
  if (recordedAt === null) throw Object.assign(new TypeError("recorded_at must be an ISO UTC timestamp"), { code: "timestamp_invalid" });

  let previous = null;
  if (input.sequence === 1) {
    if (input.previous_amendment !== null) throw Object.assign(new Error("the first amendment cannot have a previous amendment"), { code: "scope_previous_forbidden" });
    if (input.parent_contract_hash !== input.contract.contract_hash) throw Object.assign(new Error("the first amendment must descend from the claim contract"), { code: "scope_parent_mismatch" });
  } else {
    previous = input.previous_amendment;
    integrity.throwDiagnostics("scope_previous_invalid", "previous scope amendment", diagnosticsForScopeAmendment(previous, input.contract, undefined, { allow_unverified_previous: true }));
    if (previous.sequence !== input.sequence - 1) throw Object.assign(new Error("scope amendment sequences must be contiguous"), { code: "scope_sequence_gap" });
    if (previous.milestone_id !== input.milestone_id) throw Object.assign(new Error("scope amendment chain crossed milestones"), { code: "scope_milestone_mismatch" });
    if (input.parent_contract_hash !== previous.amendment_hash) throw Object.assign(new Error("scope amendment parent hash does not match"), { code: "scope_parent_mismatch" });
    if (input.project_manifest.manifest_hash !== previous.project_manifest_hash
        || !manifestIsAppendOnly(previous.evidence_manifest, input.evidence_manifest)) {
      throw Object.assign(new Error("scope amendment chain changed its project snapshot or rewrote prior evidence"), { code: "scope_manifest_mismatch" });
    }
    if (Date.parse(recordedAt) < Date.parse(previous.recorded_at)) throw Object.assign(new Error("scope amendment predates its parent"), { code: "scope_time_invalid" });
  }

  const modules = integrity.normalizedStrings(input.modules, "modules", { pattern: integrity.SAFE_ID });
  if (!modules.length) throw Object.assign(new Error("scope amendments require declared modules"), { code: "scope_modules_missing" });
  if (!new Set(["auto", "human"]).has(input.mode)) throw Object.assign(new TypeError("scope amendment mode must be auto or human"), { code: "scope_mode_invalid" });
  const baseTargetFiles = paths(input.base_target_files, "base_target_files", { nonEmpty: true });
  const additions = paths(input.add_target_files, "add_target_files", { nonEmpty: true });
  if (!previous && !same(baseTargetFiles, input.contract.planned_target_files)) {
    throw Object.assign(new Error("the first amendment must start at the claim contract's planned scope"), { code: "scope_planned_base_mismatch" });
  }
  if (previous && !same(baseTargetFiles, previous.resulting_scope.target_files)) {
    throw Object.assign(new Error("scope amendment must inherit the previous effective scope exactly"), { code: "scope_inheritance_mismatch" });
  }
  const baseModules = previous
    ? previous.resulting_scope.modules
    : [...new Set(input.contract.planned_target_files.map(target => target.split("/")[0]))].sort(integrity.compareCodeUnits);
  if (input.mode === "auto" && !same(modules, baseModules)) {
    throw Object.assign(new Error("automatic scope amendments cannot expand the claim contract's module roots"), { code: "scope_auto_modules_invalid" });
  }
  if (input.mode === "human" && baseModules.some(module => !modules.includes(module))) {
    throw Object.assign(new Error("human scope amendments cannot remove an approved module root"), { code: "scope_human_modules_invalid" });
  }
  if (additions.length > MAX_AUTO_ADDITIONS) throw Object.assign(new Error(`one amendment permits at most ${MAX_AUTO_ADDITIONS} additions`), { code: "scope_addition_limit" });
  const existing = new Set(baseTargetFiles.map(value => value.toLowerCase()));
  for (const target of [...baseTargetFiles, ...additions]) {
    if (!modules.includes(target.split("/")[0])) throw Object.assign(new Error(`${target} is outside the declared modules`), { code: "scope_cross_module_forbidden" });
  }
  for (const target of baseTargetFiles) {
    if (!input.project_manifest.entries.some(entry => entry.path === target)) throw Object.assign(new Error(`${target} is outside the project manifest`), { code: "scope_base_target_unbound" });
  }
  for (const addition of additions) {
    if (existing.has(addition.toLowerCase())) throw Object.assign(new Error(`${addition} is already in base scope`), { code: "scope_target_already_declared" });
    if (!autoReachabilityPath(addition)) throw Object.assign(new Error("scope authority is limited to runtime reachability files"), { code: "scope_path_not_nonsemantic_closure" });
  }

  const fileBindings = normalizeProjectBindings(input.target_file_evidence, "target_file_evidence");
  if (fileBindings.length !== additions.length || additions.some((target, index) => fileBindings[index].path !== target)) {
    throw Object.assign(new Error("every added target needs an exact project file digest"), { code: "scope_target_evidence_mismatch" });
  }
  if (fileBindings.some(binding => !revisionManifest.contains(input.project_manifest, binding))) {
    throw Object.assign(new Error("an added target is outside the sealed project manifest"), { code: "scope_target_not_in_manifest" });
  }
  const evidenceRefs = normalizeEvidenceRefs(input.evidence_refs, "evidence_refs");
  if (!evidenceRefs.length) throw Object.assign(new Error("scope amendments require frozen evidence"), { code: "scope_evidence_missing" });
  if (evidenceRefs.some(ref => !revisionManifest.contains(input.evidence_manifest, ref))) {
    throw Object.assign(new Error("scope evidence is outside the sealed evidence manifest"), { code: "scope_evidence_not_in_manifest" });
  }
  const proofs = normalizeReachabilityProofs(input.reachability_proofs, additions, baseTargetFiles, input.project_manifest, input.evidence_manifest, evidenceRefs, input.milestone_id);
  if (proofs.some(proof => Date.parse(JSON.parse(proof.normalized_json).analyzed_at) > Date.parse(recordedAt))) {
    throw Object.assign(new Error("reachability proof postdates scope authorization"), { code: "scope_reachability_proof_after_authorization" });
  }
  const acceptanceRefs = integrity.normalizedStrings(input.acceptance_refs, "acceptance_refs", { pattern: integrity.SAFE_ID });
  if (!acceptanceRefs.length) throw Object.assign(new Error("scope amendments require acceptance bindings"), { code: "scope_acceptance_missing" });
  const acceptedIds = new Set(input.contract.claims.map(claim => claim.acceptance_id));
  if (acceptanceRefs.some(ref => !acceptedIds.has(ref))) throw Object.assign(new Error("scope amendment references unknown acceptance criteria"), { code: "scope_acceptance_unknown" });
  const justification = typeof input.justification === "string" ? input.justification.trim() : "";
  if (justification.length < 8) throw Object.assign(new Error("scope amendment justification is too short"), { code: "scope_justification_invalid" });

  const resultingTargetFiles = paths([...baseTargetFiles, ...additions], "resulting_target_files", { nonEmpty: true });
  const baseScope = scopeDocument(input.contract.workflow_contract_revision, baseModules, baseTargetFiles);
  const resultingScope = scopeDocument(input.contract.workflow_contract_revision, modules, resultingTargetFiles);
  const approvalContext = {
    milestone_id: input.milestone_id,
    sequence: input.sequence,
    parent_contract_hash: input.parent_contract_hash,
    base_claim_contract_hash: input.contract.contract_hash,
    workflow_contract_hash: input.contract.workflow_contract_revision.hash,
    base_project_manifest_hash: input.project_manifest.manifest_hash,
    base_modules: baseModules,
    base_scope_hash: baseScope.scope_hash,
    add_target_files: additions,
    resulting_modules: modules,
    resulting_scope_hash: resultingScope.scope_hash,
    acceptance_refs: acceptanceRefs,
    reachability_proof_refs: proofs.map(proof => proof.proof_ref),
    justification
  };

  let authorization;
  if (input.mode === "auto") {
    if (input.human_approval !== null) throw Object.assign(new Error("auto amendments cannot claim human approval"), { code: "scope_approval_mode_mismatch" });
    authorization = { mode: "auto", result: "auto_authorized", reviewer: "auto-policy", policy_version: POLICY_VERSION, approval: null };
  } else if (input.mode === "human") {
    authorization = {
      mode: "human",
      result: "human_authorized",
      reviewer: "user",
      policy_version: POLICY_VERSION,
      approval: normalizeHumanApproval(input.human_approval, approvalContext, input.evidence_manifest, evidenceRefs, recordedAt)
    };
  }

  const value = integrity.sealed({
    schema_version: AMENDMENT_SCHEMA,
    schema_revision: 2,
    milestone_id: input.milestone_id,
    sequence: input.sequence,
    parent_contract_hash: input.parent_contract_hash,
    base_claim_contract_hash: input.contract.contract_hash,
    workflow_contract_revision: integrity.cloneCanonical(input.contract.workflow_contract_revision),
    project_manifest: input.project_manifest,
    evidence_manifest: input.evidence_manifest,
    project_manifest_hash: input.project_manifest.manifest_hash,
    evidence_manifest_hash: input.evidence_manifest.manifest_hash,
    project_source_revision: integrity.cloneCanonical(input.project_manifest.revision),
    milestone_evidence_revision: integrity.cloneCanonical(input.evidence_manifest.revision),
    base_scope: baseScope,
    resulting_scope: resultingScope,
    reason_code: AUTO_REASON,
    justification,
    acceptance_refs: acceptanceRefs,
    evidence_refs: evidenceRefs,
    add_target_files: additions,
    target_file_evidence: fileBindings,
    reachability_proofs: proofs,
    remove_target_files: [],
    semantic_change: false,
    risk_class: AUTO_RISK,
    authorization,
    recorded_at: recordedAt
  }, "amendment_hash");
  integrity.throwDiagnostics("scope_amendment_invalid", "scope amendment", diagnosticsForScopeAmendment(value, input.contract, previous));
  return value;
}

function sortedPaths(values) {
  return integrity.isDenseArray(values) && values.every(value => integrity.safeRelativePath(value))
    && new Set(values.map(value => value.toLowerCase())).size === values.length
    && values.every((value, index) => index === 0 || integrity.compareCodeUnits(values[index - 1], value) < 0);
}

function validScopeShape(value) {
  return integrity.isPlainObject(value) && integrity.sortedUnique(value.modules) && sortedPaths(value.target_files) && integrity.isTaggedSha256(value.scope_hash);
}

function diagnosticsForScopeAmendment(value, contract = null, previousAmendment = undefined, options = {}) {
  options = integrity.isPlainObject(options) ? options : {};
  const keys = [
    "schema_version", "schema_revision", "milestone_id", "sequence", "parent_contract_hash", "base_claim_contract_hash",
    "workflow_contract_revision", "project_manifest", "evidence_manifest", "project_manifest_hash", "evidence_manifest_hash",
    "project_source_revision", "milestone_evidence_revision", "base_scope", "resulting_scope", "reason_code", "justification",
    "acceptance_refs", "evidence_refs", "add_target_files", "target_file_evidence", "reachability_proofs", "remove_target_files",
    "semantic_change", "risk_class", "authorization", "recorded_at", "amendment_hash"
  ];
  const diagnostics = integrity.exactKeys(value, keys, keys, "scope_amendment");
  if (!integrity.isPlainObject(value)) return diagnostics;
  if (value.schema_version !== AMENDMENT_SCHEMA || value.schema_revision !== 2) diagnostics.push("scope_amendment_schema_invalid");
  if (!integrity.hashMatches(value, "amendment_hash")) diagnostics.push("scope_amendment_hash_invalid");
  if (!integrity.stringMatches(value.milestone_id, MILESTONE)) diagnostics.push("scope_amendment_milestone_invalid");
  if (!Number.isSafeInteger(value.sequence) || value.sequence < 1) diagnostics.push("scope_amendment_sequence_invalid");
  if (!integrity.isTaggedSha256(value.parent_contract_hash)) diagnostics.push("scope_amendment_parent_invalid");
  if (!integrity.isTaggedSha256(value.base_claim_contract_hash)) diagnostics.push("scope_amendment_contract_hash_invalid");
  const contractValid = Boolean(contract) && verification.diagnosticsForClaimContract(contract).length === 0;
  if (contract && !contractValid) diagnostics.push("scope_amendment_contract_invalid");
  if (contractValid) {
    if (value.base_claim_contract_hash !== contract.contract_hash) diagnostics.push("scope_amendment_contract_mismatch");
    if (value.milestone_id !== contract.milestone_id) diagnostics.push("scope_amendment_milestone_mismatch");
    if (value.sequence === 1 && value.parent_contract_hash !== contract.contract_hash) diagnostics.push("scope_amendment_parent_mismatch");
    if (value.sequence === 1 && validScopeShape(value.base_scope)) {
      if (!same(value.base_scope.target_files, contract.planned_target_files)) diagnostics.push("scope_amendment_planned_base_mismatch");
      const plannedModules = [...new Set(contract.planned_target_files.map(target => target.split("/")[0]))].sort(integrity.compareCodeUnits);
      if (!same(value.base_scope.modules, plannedModules)) diagnostics.push("scope_amendment_planned_modules_mismatch");
    }
    if (!same(value.workflow_contract_revision, contract.workflow_contract_revision)) diagnostics.push("scope_amendment_workflow_mismatch");
    const accepted = new Set(contract.claims.map(claim => claim.acceptance_id));
    if (integrity.isDenseArray(value.acceptance_refs) && value.acceptance_refs.some(ref => !accepted.has(ref))) diagnostics.push("scope_amendment_acceptance_unknown");
  }
  diagnostics.push(...integrity.diagnosticsForWorkflowRevision(value.workflow_contract_revision, "scope_amendment.workflow_contract_revision"));
  const projectManifestDiagnostics = revisionManifest.diagnosticsForProjectManifest(value.project_manifest);
  const evidenceManifestDiagnostics = revisionManifest.diagnosticsForEvidenceManifest(value.evidence_manifest);
  diagnostics.push(...projectManifestDiagnostics, ...evidenceManifestDiagnostics);
  if (!integrity.isTaggedSha256(value.project_manifest_hash) || !projectManifestDiagnostics.length && value.project_manifest_hash !== value.project_manifest.manifest_hash) diagnostics.push("scope_amendment_project_manifest_mismatch");
  if (!integrity.isTaggedSha256(value.evidence_manifest_hash) || !evidenceManifestDiagnostics.length && value.evidence_manifest_hash !== value.evidence_manifest.manifest_hash) diagnostics.push("scope_amendment_evidence_manifest_mismatch");
  diagnostics.push(...integrity.diagnosticsForProjectRevision(value.project_source_revision, "scope_amendment.project_source_revision"));
  diagnostics.push(...integrity.diagnosticsForEvidenceRevision(value.milestone_evidence_revision, "scope_amendment.milestone_evidence_revision"));
  if (!projectManifestDiagnostics.length && !same(value.project_source_revision, value.project_manifest.revision)) diagnostics.push("scope_amendment_project_revision_mismatch");
  if (!evidenceManifestDiagnostics.length && !same(value.milestone_evidence_revision, value.evidence_manifest.revision)) diagnostics.push("scope_amendment_evidence_revision_mismatch");

  for (const [field, label] of [["base_scope", "base"], ["resulting_scope", "resulting"]]) {
    const scopeValue = value[field];
    diagnostics.push(...integrity.exactKeys(scopeValue, ["modules", "target_files", "scope_hash"], ["modules", "target_files", "scope_hash"], `scope_amendment.${field}`));
    if (integrity.isPlainObject(scopeValue)) {
      if (!integrity.sortedUnique(scopeValue.modules) || !scopeValue.modules.length || scopeValue.modules.some(module => !integrity.isSafeId(module))) diagnostics.push(`scope_amendment_${label}_modules_invalid`);
      if (!sortedPaths(scopeValue.target_files) || !scopeValue.target_files.length) diagnostics.push(`scope_amendment_${label}_targets_invalid`);
      if (integrity.diagnosticsForWorkflowRevision(value.workflow_contract_revision).length === 0 && integrity.sortedUnique(scopeValue.modules)
          && sortedPaths(scopeValue.target_files) && scopeValue.scope_hash !== scopeHash(value.workflow_contract_revision, scopeValue.modules, scopeValue.target_files)) diagnostics.push(`scope_amendment_${label}_scope_hash_invalid`);
    }
  }
  if (value.reason_code !== AUTO_REASON || value.risk_class !== AUTO_RISK || value.semantic_change !== false) diagnostics.push("scope_amendment_authority_invalid");
  if (!integrity.isDenseArray(value.remove_target_files) || value.remove_target_files.length) diagnostics.push("scope_amendment_removal_forbidden");
  if (typeof value.justification !== "string" || value.justification.trim().length < 8) diagnostics.push("scope_amendment_justification_invalid");
  if (!integrity.sortedUnique(value.acceptance_refs) || !value.acceptance_refs.length || value.acceptance_refs.some(ref => !integrity.isSafeId(ref))) diagnostics.push("scope_amendment_acceptance_refs_invalid");
  if (!sortedPaths(value.add_target_files) || !value.add_target_files.length || value.add_target_files.length > MAX_AUTO_ADDITIONS
      || value.add_target_files.some(path => !autoReachabilityPath(path))) diagnostics.push("scope_amendment_additions_invalid");
  if (validScopeShape(value.base_scope) && validScopeShape(value.resulting_scope) && integrity.isDenseArray(value.add_target_files)) {
    const expected = [...new Set([...value.base_scope.target_files, ...value.add_target_files])].sort(integrity.compareCodeUnits);
    if (value.base_scope.modules.some(module => !value.resulting_scope.modules.includes(module))
        || !same(expected, value.resulting_scope.target_files)) diagnostics.push("scope_amendment_resulting_scope_invalid");
    if (!projectManifestDiagnostics.length && value.base_scope.target_files.some(path => !value.project_manifest.entries.some(entry => entry.path === path))) diagnostics.push("scope_amendment_base_target_unbound");
  }
  if (!integrity.isDenseArray(value.target_file_evidence) || !integrity.isDenseArray(value.add_target_files) || value.target_file_evidence.length !== value.add_target_files.length) diagnostics.push("scope_amendment_target_evidence_invalid");
  else value.target_file_evidence.forEach((binding, index) => {
    diagnostics.push(...integrity.diagnosticsForProjectFileBinding(binding, `scope_amendment.target_file_evidence[${index}]`));
    if (!binding || binding.path !== value.add_target_files[index]) diagnostics.push("scope_amendment_target_evidence_mismatch");
    if (!projectManifestDiagnostics.length && !revisionManifest.contains(value.project_manifest, binding)) diagnostics.push("scope_amendment_target_not_in_manifest");
  });
  if (!integrity.isDenseArray(value.evidence_refs) || !value.evidence_refs.length) diagnostics.push("scope_amendment_evidence_refs_invalid");
  else value.evidence_refs.forEach((ref, index) => {
    diagnostics.push(...integrity.diagnosticsForEvidenceRef(ref, `scope_amendment.evidence_refs[${index}]`));
    if (!evidenceManifestDiagnostics.length && !revisionManifest.contains(value.evidence_manifest, ref)) diagnostics.push("scope_amendment_evidence_not_in_manifest");
  });
  if (!integrity.isDenseArray(value.reachability_proofs) || !integrity.isDenseArray(value.add_target_files) || value.reachability_proofs.length !== value.add_target_files.length) diagnostics.push("scope_reachability_completeness_invalid");
  else value.reachability_proofs.forEach((proof, index) => {
    const label = `scope_amendment.reachability_proofs[${index}]`;
    diagnostics.push(...integrity.exactKeys(proof, ["parser", "relation", "from_file", "to_file", "proof_ref", "normalized_json"], ["parser", "relation", "from_file", "to_file", "proof_ref", "normalized_json"], label));
    if (!integrity.isPlainObject(proof)) return;
    if (proof.parser !== REACHABILITY_PARSER || !RELATIONS.has(proof.relation)) diagnostics.push("scope_reachability_proof_invalid");
    diagnostics.push(...integrity.diagnosticsForProjectFileBinding(proof.from_file, `${label}.from_file`));
    diagnostics.push(...integrity.diagnosticsForProjectFileBinding(proof.to_file, `${label}.to_file`));
    diagnostics.push(...integrity.diagnosticsForEvidenceRef(proof.proof_ref, `${label}.proof_ref`));
    if (proof.to_file && proof.to_file.path !== value.add_target_files[index]) diagnostics.push("scope_reachability_target_unbound");
    if (validScopeShape(value.base_scope) && (!proof.from_file || !value.base_scope.target_files.includes(proof.from_file.path))) diagnostics.push("scope_reachability_source_unbound");
    if (!projectManifestDiagnostics.length && (!revisionManifest.contains(value.project_manifest, proof.from_file) || !revisionManifest.contains(value.project_manifest, proof.to_file))) diagnostics.push("scope_reachability_project_unbound");
    if (!evidenceManifestDiagnostics.length && (!revisionManifest.contains(value.evidence_manifest, proof.proof_ref) || !refIncluded(value.evidence_refs, proof.proof_ref))) diagnostics.push("scope_reachability_evidence_unbound");
    if (typeof proof.normalized_json !== "string" || /[\r\n]/.test(proof.normalized_json)
        || integrity.isPlainObject(proof.proof_ref) && integrity.isRawSha256(proof.proof_ref.sha256) && integrity.sha256(proof.normalized_json).slice(7) !== proof.proof_ref.sha256) diagnostics.push("scope_reachability_proof_hash_mismatch");
    else {
      try {
        const record = JSON.parse(proof.normalized_json);
        const recordKeys = ["schema_version", "milestone", "relation", "from_file", "to_file", "result", "analyzed_at"];
        diagnostics.push(...integrity.exactKeys(record, recordKeys, recordKeys, `${label}.record`));
        if (!integrity.isPlainObject(record) || integrity.canonicalJson(record) !== proof.normalized_json || record.schema_version !== REACHABILITY_PARSER
            || record.milestone !== value.milestone_id || record.relation !== proof.relation || !same(record.from_file, proof.from_file)
            || !same(record.to_file, proof.to_file) || record.result !== "reachable" || !integrity.validIsoTimestamp(record.analyzed_at)) diagnostics.push("scope_reachability_proof_semantics_invalid");
        if (integrity.validIsoTimestamp(record.analyzed_at) && integrity.validIsoTimestamp(value.recorded_at)
            && Date.parse(record.analyzed_at) > Date.parse(value.recorded_at)) diagnostics.push("scope_reachability_proof_after_authorization");
      } catch { diagnostics.push("scope_reachability_proof_json_invalid"); }
    }
  });
  const authKeys = ["mode", "result", "reviewer", "policy_version", "approval"];
  diagnostics.push(...integrity.exactKeys(value.authorization, authKeys, authKeys, "scope_amendment.authorization"));
  if (integrity.isPlainObject(value.authorization)) {
    if (value.authorization.policy_version !== POLICY_VERSION) diagnostics.push("scope_amendment_policy_invalid");
    if (value.authorization.mode === "auto") {
      if (value.authorization.result !== "auto_authorized" || value.authorization.reviewer !== "auto-policy" || value.authorization.approval !== null) diagnostics.push("scope_amendment_auto_authorization_invalid");
      if (validScopeShape(value.base_scope) && validScopeShape(value.resulting_scope)
          && !same(value.base_scope.modules, value.resulting_scope.modules)) diagnostics.push("scope_amendment_auto_modules_invalid");
    } else if (value.authorization.mode === "human") {
      if (value.authorization.result !== "human_authorized" || value.authorization.reviewer !== "user") diagnostics.push("scope_amendment_human_authorization_invalid");
      const approval = value.authorization.approval;
      diagnostics.push(...integrity.exactKeys(approval, ["parser", "evidence_ref", "normalized_json"], ["parser", "evidence_ref", "normalized_json"], "scope_amendment.authorization.approval"));
      if (integrity.isPlainObject(approval)) {
        if (approval.parser !== HUMAN_APPROVAL_PARSER) diagnostics.push("scope_amendment_human_approval_parser_invalid");
        diagnostics.push(...integrity.diagnosticsForEvidenceRef(approval.evidence_ref, "scope_amendment.authorization.approval.evidence_ref"));
        if (!refIncluded(value.evidence_refs, approval.evidence_ref)
            || !evidenceManifestDiagnostics.length && !revisionManifest.contains(value.evidence_manifest, approval.evidence_ref)) diagnostics.push("scope_amendment_human_approval_unbound");
        if (typeof approval.normalized_json !== "string" || /[\r\n]/.test(approval.normalized_json)
            || integrity.isPlainObject(approval.evidence_ref) && integrity.isRawSha256(approval.evidence_ref.sha256)
              && integrity.sha256(approval.normalized_json).slice(7) !== approval.evidence_ref.sha256) diagnostics.push("scope_amendment_human_approval_hash_mismatch");
        else {
          try {
            const record = JSON.parse(approval.normalized_json);
            const context = {
              milestone_id: value.milestone_id,
              sequence: value.sequence,
              parent_contract_hash: value.parent_contract_hash,
              base_claim_contract_hash: value.base_claim_contract_hash,
              workflow_contract_hash: integrity.isPlainObject(value.workflow_contract_revision) ? value.workflow_contract_revision.hash : undefined,
              base_project_manifest_hash: value.project_manifest_hash,
              base_modules: integrity.isPlainObject(value.base_scope) ? value.base_scope.modules : undefined,
              base_scope_hash: integrity.isPlainObject(value.base_scope) ? value.base_scope.scope_hash : undefined,
              add_target_files: value.add_target_files,
              resulting_modules: integrity.isPlainObject(value.resulting_scope) ? value.resulting_scope.modules : undefined,
              resulting_scope_hash: integrity.isPlainObject(value.resulting_scope) ? value.resulting_scope.scope_hash : undefined,
              acceptance_refs: value.acceptance_refs,
              reachability_proof_refs: integrity.isDenseArray(value.reachability_proofs) ? value.reachability_proofs.map(proof => proof && proof.proof_ref) : [],
              justification: value.justification
            };
            const recordKeys = Object.keys(humanApprovalRecord(context, value.recorded_at));
            diagnostics.push(...integrity.exactKeys(record, recordKeys, recordKeys, "scope_amendment.authorization.approval.record"));
            if (!integrity.isPlainObject(record) || integrity.canonicalJson(record) !== approval.normalized_json || !integrity.validIsoTimestamp(record.approved_at)
                || typeof value.justification !== "string" || !same(record, humanApprovalRecord(context, record.approved_at))) diagnostics.push("scope_amendment_human_approval_semantics_invalid");
            if (integrity.validIsoTimestamp(record.approved_at) && integrity.validIsoTimestamp(value.recorded_at)
                && Date.parse(record.approved_at) > Date.parse(value.recorded_at)) diagnostics.push("scope_amendment_human_approval_after_authorization");
          } catch { diagnostics.push("scope_amendment_human_approval_json_invalid"); }
        }
      }
    } else diagnostics.push("scope_amendment_mode_invalid");
  }
  if (!integrity.isCanonicalTimestamp(value.recorded_at)) diagnostics.push("scope_amendment_timestamp_invalid");
  if (value.sequence === 1) {
    if (previousAmendment !== undefined && previousAmendment !== null) diagnostics.push("scope_amendment_previous_forbidden");
  } else if (previousAmendment === undefined || previousAmendment === null) {
    if (!options.allow_unverified_previous) diagnostics.push("scope_amendment_previous_required");
  } else {
    const previousDiagnostics = diagnosticsForScopeAmendment(previousAmendment, contract, undefined, { allow_unverified_previous: true });
    if (previousDiagnostics.length) diagnostics.push("scope_amendment_previous_invalid");
    if (previousAmendment.sequence !== value.sequence - 1) diagnostics.push("scope_amendment_sequence_gap");
    if (previousAmendment.milestone_id !== value.milestone_id) diagnostics.push("scope_amendment_milestone_mismatch");
    if (value.parent_contract_hash !== previousAmendment.amendment_hash) diagnostics.push("scope_amendment_parent_mismatch");
    if (!validScopeShape(previousAmendment.resulting_scope) || !validScopeShape(value.base_scope) || !same(value.base_scope, previousAmendment.resulting_scope)) diagnostics.push("scope_amendment_inheritance_mismatch");
    if (value.project_manifest_hash !== previousAmendment.project_manifest_hash
        || !manifestIsAppendOnly(previousAmendment.evidence_manifest, value.evidence_manifest)) diagnostics.push("scope_amendment_manifest_mismatch");
    if (integrity.validIsoTimestamp(value.recorded_at) && integrity.validIsoTimestamp(previousAmendment.recorded_at)
        && Date.parse(value.recorded_at) < Date.parse(previousAmendment.recorded_at)) diagnostics.push("scope_amendment_time_invalid");
  }
  return [...new Set(diagnostics)];
}

module.exports = {
  AMENDMENT_SCHEMA,
  POLICY_VERSION,
  REACHABILITY_PARSER,
  HUMAN_APPROVAL_PARSER,
  HUMAN_APPROVAL_SCHEMA,
  AUTO_REASON,
  AUTO_RISK,
  MAX_AUTO_ADDITIONS,
  autoReachabilityPath,
  createScopeAmendment,
  diagnosticsForScopeAmendment
};
