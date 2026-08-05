#!/usr/bin/env node
// verikit-coverage.js - deterministic, claim-bound VeriKit invocation coverage.
"use strict";

const integrity = require("./integrity-envelope.js");
const verification = require("./verification-commit.js");
const revisionManifest = require("./revision-manifest.js");
const crypto = require("crypto");

const RECEIPT_SCHEMA = "veripilot.verikit_invocation_receipt.v1";
const COVERAGE_SCHEMA = "veripilot.verikit_sr_coverage.v1";
const SKILL = /^verikit:[a-z0-9][a-z0-9-]*$/;
const POLICY = "per_sr_claim_bound_and_pre_mutation";
const SOURCE_PARSER = "veripilot.safe-artifacts-jsonl.v1";
const SOURCE_SCHEMA = "veripilot.skill_call.v1";
const BOUNDARY_PARSER = "veripilot.pre-mutation-boundary.v1";
const BOUNDARY_SCHEMA = "veripilot.pre_mutation_boundary.v1";

function strictInput(value, allowed, required, label, code) {
  integrity.throwDiagnostics(code, label, integrity.exactKeys(value, allowed, required, label));
}

function normalizeIds(values, label) {
  return integrity.normalizedStrings(values, label, { pattern: integrity.SAFE_ID });
}

function claimMap(contract) {
  return new Map((contract && integrity.isDenseArray(contract.claims) ? contract.claims : [])
    .filter(integrity.isPlainObject)
    .map(claim => [claim.claim_id, claim]));
}

function rawSha(value) {
  return crypto.createHash("sha256").update(value).digest("hex");
}

function parseSourceLine(source, label) {
  strictInput(source, ["parser", "log_ref", "line_number", "normalized_json"], ["parser", "log_ref", "line_number", "normalized_json"], label, "verikit_source_record_invalid");
  if (source.parser !== SOURCE_PARSER) throw Object.assign(new TypeError(`${label}.parser is invalid`), { code: "verikit_source_parser_invalid" });
  integrity.throwDiagnostics("verikit_source_ref_invalid", label, integrity.diagnosticsForEvidenceRef(source.log_ref, `${label}.log_ref`));
  if (!Number.isSafeInteger(source.line_number) || source.line_number < 1) throw Object.assign(new TypeError(`${label}.line_number is invalid`), { code: "verikit_source_line_invalid" });
  if (typeof source.normalized_json !== "string" || !source.normalized_json.length || /[\r\n]/.test(source.normalized_json)) {
    throw Object.assign(new TypeError(`${label}.normalized_json is invalid`), { code: "verikit_source_json_invalid" });
  }
  let record;
  try { record = JSON.parse(source.normalized_json); }
  catch { throw Object.assign(new TypeError(`${label}.normalized_json is invalid JSON`), { code: "verikit_source_json_invalid" }); }
  if (!integrity.isPlainObject(record) || JSON.stringify(record) !== source.normalized_json) {
    throw Object.assign(new TypeError(`${label}.normalized_json is not a normalized JSON object`), { code: "verikit_source_json_invalid" });
  }
  const recordKeys = ["schema_version", "generated_at", "milestone", "sr", "subtask", "turn_id", "turn_index", "agent", "phase", "skill", "reason", "input", "output", "status"];
  const recordDiagnostics = integrity.exactKeys(record, recordKeys, ["schema_version", "generated_at", "milestone", "sr", "phase", "skill", "reason", "output"], `${label}.record`);
  integrity.throwDiagnostics("verikit_source_record_invalid", label, recordDiagnostics);
  if (record.schema_version !== SOURCE_SCHEMA || !integrity.validIsoTimestamp(record.generated_at)
      || !integrity.stringMatches(record.milestone, /^M[1-9][0-9]*$/) || !integrity.isSafeId(record.sr)
      || record.phase !== "selection_loop" || record.skill !== "kit-selection"
      || typeof record.output !== "string" || !/^[a-z0-9][a-z0-9-]*$/.test(record.output)
      || typeof record.reason !== "string" || record.reason.trim().length < 8
      || (record.status !== undefined && record.status !== "ok")) {
    throw Object.assign(new Error(`${label} is not a successful VeriKit selection record`), { code: "verikit_source_semantics_invalid" });
  }
  return record;
}

function createInvocationReceipt(input = {}) {
  const keys = ["contract", "claim_ids", "source_record"];
  strictInput(input, keys, keys, "verikit_receipt_input", "verikit_receipt_invalid");
  integrity.throwDiagnostics("claim_contract_invalid", "claim contract", verification.diagnosticsForClaimContract(input.contract));
  const record = parseSourceLine(input.source_record, "source_record");
  if (record.milestone !== input.contract.milestone_id) throw Object.assign(new Error("VeriKit source record belongs to a different milestone"), { code: "verikit_source_milestone_mismatch" });
  const srId = record.sr;
  const selectionStatus = record.output === "not-applicable" ? "not_applicable" : "selected";
  const skill = selectionStatus === "selected" ? `verikit:${record.output}` : null;
  const selectionReason = record.reason.trim();
  const claimIds = normalizeIds(input.claim_ids, "claim_ids");
  if (!claimIds.length) throw Object.assign(new Error("a VeriKit receipt must bind at least one claim"), { code: "verikit_claim_binding_missing" });
  const claims = claimMap(input.contract);
  for (const claimId of claimIds) {
    const claim = claims.get(claimId);
    const authorized = claim && claim.sr_id === srId && (selectionStatus === "selected"
      ? claim.kit_obligations.includes(skill)
      : claim.kit_status === "not_applicable" && claim.no_kit_reason === selectionReason);
    if (!authorized) {
      throw Object.assign(new Error(`VeriKit receipt is not authorized by claim ${claimId}`), { code: "verikit_claim_binding_invalid" });
    }
  }
  const value = integrity.sealed({
    schema_version: RECEIPT_SCHEMA,
    schema_revision: 1,
    source: SOURCE_SCHEMA,
    source_record: {
      parser: SOURCE_PARSER,
      log_ref: integrity.cloneCanonical(input.source_record.log_ref),
      line_number: input.source_record.line_number,
      record_hash: rawSha(input.source_record.normalized_json)
    },
    claim_contract_hash: input.contract.contract_hash,
    workflow_contract_hash: input.contract.workflow_contract_revision.hash,
    milestone_id: record.milestone,
    sr_id: srId,
    selection_status: selectionStatus,
    skill,
    selection_reason: selectionReason,
    selection_reason_hash: rawSha(selectionReason),
    claim_ids: claimIds,
    invocation_index: input.source_record.line_number,
    observed_at: integrity.canonicalTimestamp(record.generated_at)
  }, "receipt_id");
  integrity.throwDiagnostics("verikit_receipt_invalid", "VeriKit receipt", diagnosticsForInvocationReceipt(value, input.contract));
  return value;
}

function diagnosticsForInvocationReceipt(value, contract) {
  const keys = ["schema_version", "schema_revision", "source", "source_record", "claim_contract_hash", "workflow_contract_hash", "milestone_id", "sr_id", "selection_status", "skill", "selection_reason", "selection_reason_hash", "claim_ids", "invocation_index", "observed_at", "receipt_id"];
  const diagnostics = integrity.exactKeys(value, keys, keys, "verikit_receipt");
  if (!integrity.isPlainObject(value)) return diagnostics;
  if (value.schema_version !== RECEIPT_SCHEMA || value.schema_revision !== 1) diagnostics.push("verikit_receipt_schema_invalid");
  if (value.source !== SOURCE_SCHEMA) diagnostics.push("verikit_receipt_source_invalid");
  if (!integrity.hashMatches(value, "receipt_id")) diagnostics.push("verikit_receipt_hash_invalid");
  const contractValid = Boolean(contract) && verification.diagnosticsForClaimContract(contract).length === 0;
  if (!contractValid) diagnostics.push("verikit_receipt_contract_invalid");
  else {
    if (value.claim_contract_hash !== contract.contract_hash) diagnostics.push("verikit_receipt_contract_mismatch");
    if (value.workflow_contract_hash !== contract.workflow_contract_revision.hash) diagnostics.push("verikit_receipt_workflow_mismatch");
    if (value.milestone_id !== contract.milestone_id) diagnostics.push("verikit_receipt_milestone_mismatch");
  }
  const sourceKeys = ["parser", "log_ref", "line_number", "record_hash"];
  diagnostics.push(...integrity.exactKeys(value.source_record, sourceKeys, sourceKeys, "verikit_receipt.source_record"));
  if (integrity.isPlainObject(value.source_record)) {
    if (value.source_record.parser !== SOURCE_PARSER) diagnostics.push("verikit_receipt_source_parser_invalid");
    diagnostics.push(...integrity.diagnosticsForEvidenceRef(value.source_record.log_ref, "verikit_receipt.source_record.log_ref"));
    if (!Number.isSafeInteger(value.source_record.line_number) || value.source_record.line_number < 1) diagnostics.push("verikit_receipt_source_line_invalid");
    if (!integrity.isRawSha256(value.source_record.record_hash)) diagnostics.push("verikit_receipt_source_record_hash_invalid");
  }
  if (!integrity.stringMatches(value.milestone_id, /^M[1-9][0-9]*$/)) diagnostics.push("verikit_receipt_milestone_invalid");
  if (!integrity.isSafeId(value.sr_id)) diagnostics.push("verikit_receipt_sr_invalid");
  if (!new Set(["selected", "not_applicable"]).has(value.selection_status)) diagnostics.push("verikit_receipt_selection_status_invalid");
  if (value.selection_status === "selected" ? !integrity.stringMatches(value.skill, SKILL) : value.skill !== null) diagnostics.push("verikit_receipt_skill_invalid");
  if (typeof value.selection_reason !== "string" || value.selection_reason.trim() !== value.selection_reason || value.selection_reason.length < 8) diagnostics.push("verikit_receipt_selection_reason_invalid");
  if (!integrity.isRawSha256(value.selection_reason_hash)
      || typeof value.selection_reason === "string" && rawSha(value.selection_reason) !== value.selection_reason_hash) diagnostics.push("verikit_receipt_selection_reason_hash_invalid");
  if (!Number.isSafeInteger(value.invocation_index) || value.invocation_index < 1) diagnostics.push("verikit_receipt_index_invalid");
  if (integrity.isPlainObject(value.source_record) && value.invocation_index !== value.source_record.line_number) diagnostics.push("verikit_receipt_index_source_mismatch");
  if (!integrity.isCanonicalTimestamp(value.observed_at)) diagnostics.push("verikit_receipt_timestamp_invalid");
  if (!integrity.sortedUnique(value.claim_ids) || !value.claim_ids.length || value.claim_ids.some(claimId => !integrity.isSafeId(claimId))) {
    diagnostics.push("verikit_receipt_claim_ids_invalid");
  } else if (contractValid) {
    const claims = claimMap(contract);
    for (const claimId of value.claim_ids) {
      const claim = claims.get(claimId);
      const authorized = claim && claim.sr_id === value.sr_id && (value.selection_status === "selected"
        ? integrity.isDenseArray(claim.kit_obligations) && claim.kit_obligations.includes(value.skill)
        : claim.kit_status === "not_applicable" && claim.no_kit_reason === value.selection_reason);
      if (!authorized) {
        diagnostics.push(`verikit_receipt_claim_binding_invalid:${claimId}`);
      }
    }
  }
  return [...new Set(diagnostics)];
}

function requiredForSr(claims) {
  const bySkill = new Map();
  for (const claim of claims) {
    for (const skill of claim.kit_obligations) {
      if (!bySkill.has(skill)) bySkill.set(skill, []);
      bySkill.get(skill).push(claim.claim_id);
    }
  }
  return [...bySkill.entries()].sort((left, right) => integrity.compareCodeUnits(left[0], right[0])).map(([skill, claimIds]) => ({
    skill,
    claim_ids: [...new Set(claimIds)].sort(integrity.compareCodeUnits)
  }));
}

function normalizeSkillCallLog(value, evidenceManifest, label = "skill_call_log") {
  strictInput(value, ["parser", "evidence_ref", "lines"], ["parser", "evidence_ref", "lines"], label, "verikit_source_log_invalid");
  if (value.parser !== SOURCE_PARSER) throw Object.assign(new TypeError(`${label}.parser is invalid`), { code: "verikit_source_parser_invalid" });
  integrity.throwDiagnostics("verikit_source_ref_invalid", label, integrity.diagnosticsForEvidenceRef(value.evidence_ref, `${label}.evidence_ref`));
  if (!revisionManifest.contains(evidenceManifest, value.evidence_ref)) {
    throw Object.assign(new Error("the skill-call log is outside the sealed evidence manifest"), { code: "verikit_source_not_in_manifest" });
  }
  if (!integrity.isDenseArray(value.lines) || !value.lines.length || value.lines.some(line => typeof line !== "string" || !line.length || /[\r\n]/.test(line))) {
    throw Object.assign(new TypeError(`${label}.lines is invalid`), { code: "verikit_source_lines_invalid" });
  }
  if (rawSha(value.lines.join("\n")) !== value.evidence_ref.sha256) {
    throw Object.assign(new Error("the supplied skill-call log does not match its evidence digest"), { code: "verikit_source_log_hash_mismatch" });
  }
  value.lines.forEach((line, index) => {
    let record;
    try { record = JSON.parse(line); }
    catch { throw Object.assign(new TypeError(`${label}.lines[${index}] is invalid JSON`), { code: "verikit_source_json_invalid" }); }
    if (!integrity.isPlainObject(record) || JSON.stringify(record) !== line || record.schema_version !== SOURCE_SCHEMA) {
      throw Object.assign(new TypeError(`${label}.lines[${index}] is not a normalized skill-call record`), { code: "verikit_source_json_invalid" });
    }
  });
  return { parser: SOURCE_PARSER, evidence_ref: integrity.cloneCanonical(value.evidence_ref), lines: [...value.lines] };
}

function receiptMatchesLog(receipt, log) {
  if (!integrity.isPlainObject(receipt) || !integrity.isPlainObject(receipt.source_record)
      || !Number.isSafeInteger(receipt.source_record.line_number) || receipt.source_record.line_number < 1
      || !integrity.isPlainObject(log) || !integrity.isDenseArray(log.lines)) return false;
  const line = log.lines[receipt.source_record.line_number - 1];
  if (typeof line !== "string" || receipt.source_record.parser !== log.parser
      || !integrity.isPlainObject(receipt.source_record.log_ref)
      || !sameRef(receipt.source_record.log_ref, log.evidence_ref)
      || rawSha(line) !== receipt.source_record.record_hash) return false;
  try {
    const record = parseSourceLine({
      parser: log.parser,
      log_ref: log.evidence_ref,
      line_number: receipt.source_record.line_number,
      normalized_json: line
    }, "skill_call_log.receipt_source");
    const status = record.output === "not-applicable" ? "not_applicable" : "selected";
    const skill = status === "selected" ? `verikit:${record.output}` : null;
    const selectionReason = record.reason.trim();
    return receipt.milestone_id === record.milestone && receipt.sr_id === record.sr
      && receipt.selection_status === status && receipt.skill === skill
      && receipt.selection_reason === selectionReason && receipt.selection_reason_hash === rawSha(selectionReason)
      && receipt.invocation_index === receipt.source_record.line_number
      && receipt.observed_at === integrity.canonicalTimestamp(record.generated_at);
  } catch { return false; }
}

function sameRef(left, right) {
  return left && right && left.path === right.path && left.sha256 === right.sha256;
}

function normalizePreMutationBoundary(value, evidenceManifest, skillCallLog, contract) {
  strictInput(value, ["parser", "evidence_ref", "normalized_json"], ["parser", "evidence_ref", "normalized_json"], "pre_mutation_boundary", "verikit_boundary_invalid");
  if (value.parser !== BOUNDARY_PARSER) throw Object.assign(new Error("pre-mutation boundary parser is invalid"), { code: "verikit_boundary_parser_invalid" });
  integrity.throwDiagnostics("verikit_boundary_ref_invalid", "pre-mutation boundary", integrity.diagnosticsForEvidenceRef(value.evidence_ref, "pre_mutation_boundary.evidence_ref"));
  if (!revisionManifest.contains(evidenceManifest, value.evidence_ref)) throw Object.assign(new Error("pre-mutation boundary is outside the evidence manifest"), { code: "verikit_boundary_not_in_manifest" });
  if (typeof value.normalized_json !== "string" || /[\r\n]/.test(value.normalized_json) || rawSha(value.normalized_json) !== value.evidence_ref.sha256) {
    throw Object.assign(new Error("pre-mutation boundary digest is invalid"), { code: "verikit_boundary_hash_mismatch" });
  }
  let record;
  try { record = JSON.parse(value.normalized_json); } catch { throw Object.assign(new Error("pre-mutation boundary JSON is invalid"), { code: "verikit_boundary_json_invalid" }); }
  const fields = ["schema_version", "milestone", "boundary_id", "base_project_manifest_hash", "skill_call_log_path", "pre_mutation_line_count", "prefix_sha256", "captured_at"];
  strictInput(record, fields, fields, "pre_mutation_boundary.record", "verikit_boundary_record_invalid");
  if (integrity.canonicalJson(record) !== value.normalized_json || record.schema_version !== BOUNDARY_SCHEMA
      || record.milestone !== contract.milestone_id || !integrity.isSafeId(record.boundary_id)
      || !integrity.isTaggedSha256(record.base_project_manifest_hash)
      || record.skill_call_log_path !== skillCallLog.evidence_ref.path
      || !Number.isSafeInteger(record.pre_mutation_line_count) || record.pre_mutation_line_count < 1 || record.pre_mutation_line_count > skillCallLog.lines.length
      || !integrity.isRawSha256(record.prefix_sha256)
      || rawSha(skillCallLog.lines.slice(0, record.pre_mutation_line_count).join("\n")) !== record.prefix_sha256
      || !integrity.validIsoTimestamp(record.captured_at)) {
    throw Object.assign(new Error("pre-mutation boundary does not certify this exact skill-call snapshot"), { code: "verikit_boundary_semantics_invalid" });
  }
  return { parser: BOUNDARY_PARSER, evidence_ref: integrity.cloneCanonical(value.evidence_ref), normalized_json: value.normalized_json };
}

function noKitAssessmentComplete(claims, receipts, srId) {
  const noKitClaims = (integrity.isDenseArray(claims) ? claims : [])
    .filter(claim => claim && claim.kit_status === "not_applicable");
  return noKitClaims.every(claim => (integrity.isDenseArray(receipts) ? receipts : []).some(receipt =>
    receipt && receipt.sr_id === srId && receipt.selection_status === "not_applicable"
      && receipt.selection_reason === claim.no_kit_reason
      && integrity.isDenseArray(receipt.claim_ids) && receipt.claim_ids.includes(claim.claim_id)));
}

function coverageBody(contract, receipts, verifiedAt, evidenceManifest, skillCallLog, boundary) {
  const srIds = [...new Set(contract.claims.map(claim => claim.sr_id))].sort(integrity.compareCodeUnits);
  const perSr = srIds.map(srId => {
    const claims = contract.claims.filter(claim => claim.sr_id === srId);
    const requirements = requiredForSr(claims);
    const confirmed = [];
    const missing = [];
    for (const requirement of requirements) {
      const covered = new Set();
      for (const receipt of receipts) {
        if (receipt.selection_status === "selected" && receipt.sr_id === srId && receipt.skill === requirement.skill) {
          for (const claimId of receipt.claim_ids) covered.add(claimId);
        }
      }
      if (requirement.claim_ids.every(claimId => covered.has(claimId))) confirmed.push(requirement.skill);
      else missing.push(requirement.skill);
    }
    const noKitReasons = claims.filter(claim => claim.kit_status === "not_applicable").map(claim => ({
      claim_id: claim.claim_id,
      reason: claim.no_kit_reason
    }));
    const noKitAssessed = noKitAssessmentComplete(claims, receipts, srId);
    return {
      sr_id: srId,
      claim_ids: claims.map(claim => claim.claim_id).sort(integrity.compareCodeUnits),
      decision_status: requirements.length ? "selected" : "not_applicable",
      requirements,
      confirmed_skills: confirmed,
      missing_skills: missing,
      no_kit_reasons: noKitReasons,
      assessment_status: noKitAssessed ? "complete" : "incomplete",
      status: missing.length || !noKitAssessed ? "incomplete" : "complete"
    };
  });
  const requiredSkills = [...new Set(perSr.flatMap(item => item.requirements.map(requirement => requirement.skill)))].sort(integrity.compareCodeUnits);
  const confirmedSkills = requiredSkills.filter(skill => perSr.every(item =>
    !item.requirements.some(requirement => requirement.skill === skill) || item.confirmed_skills.includes(skill)
  ));
  const missingSkills = requiredSkills.filter(skill => !confirmedSkills.includes(skill));
  const complete = perSr.length > 0 && perSr.every(item => item.status === "complete");
  return {
    schema_version: COVERAGE_SCHEMA,
    schema_revision: 1,
    policy: POLICY,
    claim_contract_hash: contract.contract_hash,
    workflow_contract_hash: contract.workflow_contract_revision.hash,
    evidence_manifest: evidenceManifest,
    evidence_manifest_hash: evidenceManifest.manifest_hash,
    skill_call_log: skillCallLog,
    pre_mutation_boundary: boundary,
    invocation_receipts: receipts,
    required_skills: requiredSkills,
    confirmed_skills: confirmedSkills,
    missing_skills: missingSkills,
    invoked_before_source_edit: complete,
    per_sr: perSr,
    status: complete ? "complete" : "incomplete",
    verified_at: verifiedAt
  };
}

function createVeriKitCoverage(input = {}) {
  const keys = ["contract", "evidence_manifest", "skill_call_log", "pre_mutation_boundary", "invocation_receipts", "verified_at"];
  strictInput(input, keys, keys, "verikit_coverage_input", "verikit_coverage_invalid");
  integrity.throwDiagnostics("claim_contract_invalid", "claim contract", verification.diagnosticsForClaimContract(input.contract));
  integrity.throwDiagnostics("evidence_manifest_invalid", "evidence manifest", revisionManifest.diagnosticsForEvidenceManifest(input.evidence_manifest));
  const skillCallLog = normalizeSkillCallLog(input.skill_call_log, input.evidence_manifest);
  const boundary = normalizePreMutationBoundary(input.pre_mutation_boundary, input.evidence_manifest, skillCallLog, input.contract);
  const boundaryRecord = JSON.parse(boundary.normalized_json);
  if (!integrity.isDenseArray(input.invocation_receipts)) throw Object.assign(new TypeError("invocation_receipts must be a dense array without extra properties"), { code: "verikit_receipts_invalid" });
  const verifiedAt = integrity.canonicalTimestamp(input.verified_at);
  if (verifiedAt === null) throw Object.assign(new TypeError("verified_at must be an ISO UTC timestamp"), { code: "timestamp_invalid" });
  if (Date.parse(verifiedAt) < Date.parse(boundaryRecord.captured_at)) throw Object.assign(new Error("coverage verification predates the certified boundary"), { code: "verikit_coverage_before_boundary" });
  for (const receipt of input.invocation_receipts) {
    integrity.throwDiagnostics("verikit_receipt_invalid", "VeriKit invocation receipt", diagnosticsForInvocationReceipt(receipt, input.contract));
    if (Date.parse(receipt.observed_at) > Date.parse(verifiedAt)) {
      throw Object.assign(new Error("VeriKit coverage cannot predate an invocation receipt"), { code: "verikit_coverage_time_invalid" });
    }
    if (Date.parse(receipt.observed_at) > Date.parse(boundaryRecord.captured_at)) {
      throw Object.assign(new Error("VeriKit receipt postdates the certified pre-mutation boundary"), { code: "verikit_receipt_after_boundary" });
    }
    if (receipt.source_record.line_number > boundaryRecord.pre_mutation_line_count) {
      throw Object.assign(new Error("VeriKit receipt is outside the certified pre-mutation log prefix"), { code: "verikit_receipt_after_boundary" });
    }
    if (!receiptMatchesLog(receipt, skillCallLog)) {
      throw Object.assign(new Error("VeriKit receipt is not an included record in the sealed skill-call log"), { code: "verikit_receipt_source_not_in_log" });
    }
  }
  const receipts = [...input.invocation_receipts].sort((left, right) =>
    left.invocation_index - right.invocation_index || integrity.compareCodeUnits(left.receipt_id, right.receipt_id)
  );
  if (new Set(receipts.map(receipt => receipt.receipt_id)).size !== receipts.length) {
    throw Object.assign(new Error("VeriKit invocation receipt ids must be unique"), { code: "verikit_receipt_duplicate" });
  }
  // invocation_index is the one-based line number within the exact certified
  // pre-mutation log snapshot, not the caller-controlled turn_index field.
  if (new Set(receipts.map(receipt => receipt.invocation_index)).size !== receipts.length) {
    throw Object.assign(new Error("VeriKit invocation indices must be unique"), { code: "verikit_invocation_index_duplicate" });
  }
  const value = integrity.sealed(coverageBody(input.contract, receipts, verifiedAt, input.evidence_manifest, skillCallLog, boundary), "coverage_hash");
  integrity.throwDiagnostics("verikit_coverage_invalid", "VeriKit coverage", diagnosticsForCoverage(value, input.contract));
  return value;
}

function diagnosticsForRequirement(value, label, contractClaims) {
  const diagnostics = integrity.exactKeys(value, ["skill", "claim_ids"], ["skill", "claim_ids"], label);
  if (!integrity.isPlainObject(value)) return diagnostics;
  if (!integrity.stringMatches(value.skill, SKILL)) diagnostics.push(`${label}_skill_invalid`);
  if (!integrity.sortedUnique(value.claim_ids) || !value.claim_ids.length) diagnostics.push(`${label}_claim_ids_invalid`);
  else if (value.claim_ids.some(claimId => !contractClaims.has(claimId))) diagnostics.push(`${label}_claim_unknown`);
  return diagnostics;
}

function diagnosticsForSkillCallLog(value, evidenceManifest) {
  const diagnostics = integrity.exactKeys(value, ["parser", "evidence_ref", "lines"], ["parser", "evidence_ref", "lines"], "verikit_coverage.skill_call_log");
  if (!integrity.isPlainObject(value)) return diagnostics;
  if (value.parser !== SOURCE_PARSER) diagnostics.push("verikit_source_parser_invalid");
  diagnostics.push(...integrity.diagnosticsForEvidenceRef(value.evidence_ref, "verikit_coverage.skill_call_log.evidence_ref"));
  const manifestValid = revisionManifest.diagnosticsForEvidenceManifest(evidenceManifest).length === 0;
  if (manifestValid && !revisionManifest.contains(evidenceManifest, value.evidence_ref)) diagnostics.push("verikit_source_not_in_manifest");
  if (!integrity.isDenseArray(value.lines) || !value.lines.length) diagnostics.push("verikit_source_lines_invalid");
  else {
    value.lines.forEach((line, index) => {
      if (typeof line !== "string" || !line.length || /[\r\n]/.test(line)) diagnostics.push(`verikit_source_line_invalid:${index + 1}`);
      else {
        try {
          const record = JSON.parse(line);
          if (!integrity.isPlainObject(record) || JSON.stringify(record) !== line || record.schema_version !== SOURCE_SCHEMA) throw new Error("not normalized skill-call JSON");
        } catch (error) { diagnostics.push(error.code || `verikit_source_line_invalid:${index + 1}`); }
      }
    });
    if (integrity.isPlainObject(value.evidence_ref) && integrity.isRawSha256(value.evidence_ref.sha256)
        && value.lines.every(line => typeof line === "string") && rawSha(value.lines.join("\n")) !== value.evidence_ref.sha256) diagnostics.push("verikit_source_log_hash_mismatch");
  }
  return [...new Set(diagnostics)];
}

function diagnosticsForBoundary(value, evidenceManifest, skillCallLog, contract) {
  try {
    normalizePreMutationBoundary(value, evidenceManifest, skillCallLog, contract);
    return [];
  } catch (error) { return [error.code || "verikit_boundary_invalid"]; }
}

function diagnosticsForCoverage(value, contract) {
  const keys = ["schema_version", "schema_revision", "policy", "claim_contract_hash", "workflow_contract_hash", "evidence_manifest", "evidence_manifest_hash", "skill_call_log", "pre_mutation_boundary", "invocation_receipts", "required_skills", "confirmed_skills", "missing_skills", "invoked_before_source_edit", "per_sr", "status", "verified_at", "coverage_hash"];
  const diagnostics = integrity.exactKeys(value, keys, keys, "verikit_coverage");
  if (!integrity.isPlainObject(value)) return diagnostics;
  if (value.schema_version !== COVERAGE_SCHEMA || value.schema_revision !== 1 || value.policy !== POLICY) diagnostics.push("verikit_coverage_schema_invalid");
  if (!integrity.hashMatches(value, "coverage_hash")) diagnostics.push("verikit_coverage_hash_invalid");
  const contractDiagnostics = contract ? verification.diagnosticsForClaimContract(contract) : ["missing"];
  if (contractDiagnostics.length) diagnostics.push("verikit_coverage_contract_invalid");
  else {
    if (value.claim_contract_hash !== contract.contract_hash) diagnostics.push("verikit_coverage_contract_mismatch");
    if (value.workflow_contract_hash !== contract.workflow_contract_revision.hash) diagnostics.push("verikit_coverage_workflow_mismatch");
  }
  const evidenceManifestDiagnostics = revisionManifest.diagnosticsForEvidenceManifest(value.evidence_manifest);
  diagnostics.push(...evidenceManifestDiagnostics);
  if (!integrity.isTaggedSha256(value.evidence_manifest_hash)) diagnostics.push("verikit_coverage_evidence_manifest_hash_invalid");
  if (!evidenceManifestDiagnostics.length && value.evidence_manifest_hash !== value.evidence_manifest.manifest_hash) diagnostics.push("verikit_coverage_evidence_manifest_mismatch");
  const logDiagnostics = diagnosticsForSkillCallLog(value.skill_call_log, value.evidence_manifest);
  diagnostics.push(...logDiagnostics);
  const boundaryDiagnostics = !contractDiagnostics.length && !evidenceManifestDiagnostics.length && !logDiagnostics.length
    ? diagnosticsForBoundary(value.pre_mutation_boundary, value.evidence_manifest, value.skill_call_log, contract) : ["verikit_boundary_unverifiable"];
  diagnostics.push(...boundaryDiagnostics);
  if (!integrity.isCanonicalTimestamp(value.verified_at)) diagnostics.push("verikit_coverage_timestamp_invalid");
  if (!boundaryDiagnostics.length && integrity.validIsoTimestamp(value.verified_at)) {
    try {
      if (Date.parse(value.verified_at) < Date.parse(JSON.parse(value.pre_mutation_boundary.normalized_json).captured_at)) diagnostics.push("verikit_coverage_before_boundary");
    } catch { diagnostics.push("verikit_boundary_json_invalid"); }
  }
  let receiptsValid = true;
  if (!integrity.isDenseArray(value.invocation_receipts)) {
    diagnostics.push("verikit_coverage_receipts_not_array");
    receiptsValid = false;
  }
  else {
    const ids = new Set();
    const indices = new Set();
    let previous = null;
    value.invocation_receipts.forEach(receipt => {
      const receiptDiagnostics = diagnosticsForInvocationReceipt(receipt, contract);
      diagnostics.push(...receiptDiagnostics);
      if (receiptDiagnostics.length) receiptsValid = false;
      if (integrity.isPlainObject(receipt)) {
        if (ids.has(receipt.receipt_id)) diagnostics.push("verikit_coverage_receipt_duplicate");
        ids.add(receipt.receipt_id);
        if (indices.has(receipt.invocation_index)) diagnostics.push("verikit_coverage_invocation_index_duplicate");
        indices.add(receipt.invocation_index);
        const order = `${String(receipt.invocation_index).padStart(20, "0")}\0${receipt.receipt_id}`;
        if (previous !== null && integrity.compareCodeUnits(previous, order) >= 0) diagnostics.push("verikit_coverage_receipts_not_canonical");
        previous = order;
        if (integrity.validIsoTimestamp(receipt.observed_at)
            && integrity.validIsoTimestamp(value.verified_at)
            && Date.parse(receipt.observed_at) > Date.parse(value.verified_at)) diagnostics.push("verikit_coverage_time_invalid");
        if (!boundaryDiagnostics.length && integrity.validIsoTimestamp(receipt.observed_at)) {
          try {
            const boundaryRecord = JSON.parse(value.pre_mutation_boundary.normalized_json);
            if (Date.parse(receipt.observed_at) > Date.parse(boundaryRecord.captured_at)
                || receipt.source_record && receipt.source_record.line_number > boundaryRecord.pre_mutation_line_count) diagnostics.push("verikit_receipt_after_boundary");
          } catch { diagnostics.push("verikit_boundary_json_invalid"); }
        }
        if (!logDiagnostics.length && !receiptMatchesLog(receipt, value.skill_call_log)) diagnostics.push("verikit_receipt_source_not_in_log");
      }
    });
  }
  for (const field of ["required_skills", "confirmed_skills", "missing_skills"]) {
    if (!integrity.sortedUnique(value[field]) || value[field].some(skill => !SKILL.test(skill))) diagnostics.push(`verikit_coverage_${field}_invalid`);
  }
  if (typeof value.invoked_before_source_edit !== "boolean") diagnostics.push("verikit_coverage_pre_mutation_flag_invalid");
  if (!integrity.isDenseArray(value.per_sr) || !value.per_sr.length) diagnostics.push("verikit_coverage_per_sr_invalid");
  else {
    const knownClaims = new Set(!contractDiagnostics.length && integrity.isDenseArray(contract.claims)
      ? contract.claims.map(claim => claim.claim_id)
      : []);
    value.per_sr.forEach((item, index) => {
      const label = `verikit_coverage.per_sr[${index}]`;
      const itemKeys = ["sr_id", "claim_ids", "decision_status", "requirements", "confirmed_skills", "missing_skills", "no_kit_reasons", "assessment_status", "status"];
      diagnostics.push(...integrity.exactKeys(item, itemKeys, itemKeys, label));
      if (!integrity.isPlainObject(item)) return;
      if (!integrity.isSafeId(item.sr_id)) diagnostics.push(`${label}_sr_invalid`);
      if (!integrity.sortedUnique(item.claim_ids) || item.claim_ids.some(claimId => !knownClaims.has(claimId))) diagnostics.push(`${label}_claim_ids_invalid`);
      if (!integrity.isDenseArray(item.requirements)) diagnostics.push(`${label}_requirements_invalid`);
      else item.requirements.forEach((requirement, requirementIndex) => diagnostics.push(...diagnosticsForRequirement(requirement, `${label}.requirements[${requirementIndex}]`, knownClaims)));
      for (const field of ["confirmed_skills", "missing_skills"]) {
        if (!integrity.sortedUnique(item[field]) || item[field].some(skill => !SKILL.test(skill))) diagnostics.push(`${label}_${field}_invalid`);
      }
      if (!integrity.isDenseArray(item.no_kit_reasons)) diagnostics.push(`${label}_no_kit_reasons_invalid`);
      else item.no_kit_reasons.forEach((reason, reasonIndex) => {
        diagnostics.push(...integrity.exactKeys(reason, ["claim_id", "reason"], ["claim_id", "reason"], `${label}.no_kit_reasons[${reasonIndex}]`));
      });
      if (!["selected", "not_applicable"].includes(item.decision_status)) diagnostics.push(`${label}_decision_invalid`);
      if (!["complete", "incomplete"].includes(item.assessment_status)) diagnostics.push(`${label}_assessment_invalid`);
      if (!["complete", "incomplete"].includes(item.status)) diagnostics.push(`${label}_status_invalid`);
    });
  }
  if (!["complete", "incomplete"].includes(value.status)) diagnostics.push("verikit_coverage_status_invalid");
  if (contract && !contractDiagnostics.length && receiptsValid && integrity.isDenseArray(value.invocation_receipts)) {
    try {
      const expected = coverageBody(contract, value.invocation_receipts, value.verified_at, value.evidence_manifest, value.skill_call_log, value.pre_mutation_boundary);
      const actual = { ...value };
      delete actual.coverage_hash;
      if (integrity.canonicalJson(actual) !== integrity.canonicalJson(expected)) diagnostics.push("verikit_coverage_semantics_invalid");
    } catch {
      diagnostics.push("verikit_coverage_semantics_invalid");
    }
  }
  return [...new Set(diagnostics)];
}

function invocationForKit(coverage, skill) {
  const raw = typeof skill === "string" ? skill : "";
  const normalized = raw.startsWith("verikit:") ? raw : `verikit:${raw}`;
  return {
    skill: normalized,
    required: Boolean(coverage && integrity.isDenseArray(coverage.required_skills) && coverage.required_skills.includes(normalized)),
    observed: Boolean(coverage && integrity.isDenseArray(coverage.confirmed_skills) && coverage.confirmed_skills.includes(normalized)),
    before_edit: Boolean(coverage && coverage.invoked_before_source_edit)
  };
}

module.exports = {
  RECEIPT_SCHEMA,
  COVERAGE_SCHEMA,
  POLICY,
  createInvocationReceipt,
  createVeriKitCoverage,
  diagnosticsForInvocationReceipt,
  diagnosticsForCoverage,
  noKitAssessmentComplete,
  invocationForKit
};
