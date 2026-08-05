#!/usr/bin/env node
// project-seal.js - aggregate release seal over local verification evidence.
"use strict";

const integrity = require("./integrity-envelope.js");
const verification = require("./verification-commit.js");
const verikit = require("./verikit-coverage.js");
const scope = require("./scope-amendment.js");
const revisionManifest = require("./revision-manifest.js");

const SEAL_SCHEMA = "veripilot.project_seal.v2";
const CHANGE_SET_SCHEMA = "veripilot.project_change_set.v1";
const CHANGE_SET_PARSER = "veripilot.git-diff.v1";

function strictInput(value, allowed, required, label, code) {
  integrity.throwDiagnostics(code, label, integrity.exactKeys(value, allowed, required, label));
}

function time(value) {
  return Date.parse(value);
}

function same(left, right) {
  try { return integrity.canonicalJson(left) === integrity.canonicalJson(right); }
  catch { return false; }
}

function createProjectChangeSet(input = {}) {
  const keys = ["parser", "base_project_manifest", "project_manifest"];
  strictInput(input, keys, keys, "project_change_set_input", "project_change_set_invalid");
  if (input.parser !== CHANGE_SET_PARSER) throw Object.assign(new Error("change-set parser is invalid"), { code: "project_change_set_parser_invalid" });
  integrity.throwDiagnostics("base_project_manifest_invalid", "base project manifest", revisionManifest.diagnosticsForProjectManifest(input.base_project_manifest));
  integrity.throwDiagnostics("project_manifest_invalid", "project manifest", revisionManifest.diagnosticsForProjectManifest(input.project_manifest));
  const before = new Map(input.base_project_manifest.entries.map(entry => [entry.path, entry.sha256]));
  const after = new Map(input.project_manifest.entries.map(entry => [entry.path, entry.sha256]));
  const paths = [...new Set([...before.keys(), ...after.keys()])].sort(integrity.compareCodeUnits);
  const changes = paths.filter(path => before.get(path) !== after.get(path)).map(path => ({
    path,
    kind: !before.has(path) ? "added" : !after.has(path) ? "deleted" : "modified",
    base_sha256: before.get(path) || null,
    final_sha256: after.get(path) || null
  }));
  if (!changes.length) throw Object.assign(new Error("project manifests have no path-level changes"), { code: "project_change_set_empty" });
  if (changes.some(change => change.kind === "deleted")) {
    throw Object.assign(new Error("project sealing does not authorize source-file deletion"), { code: "project_change_set_deletion_forbidden" });
  }
  const value = integrity.sealed({
    schema_version: CHANGE_SET_SCHEMA,
    schema_revision: 1,
    parser: CHANGE_SET_PARSER,
    base_project_manifest_hash: input.base_project_manifest.manifest_hash,
    base_project_revision: integrity.cloneCanonical(input.base_project_manifest.revision),
    project_manifest_hash: input.project_manifest.manifest_hash,
    project_source_revision: integrity.cloneCanonical(input.project_manifest.revision),
    changes
  }, "change_set_hash");
  integrity.throwDiagnostics("project_change_set_invalid", "project change set", diagnosticsForProjectChangeSet(value, input.base_project_manifest, input.project_manifest));
  return value;
}

function diagnosticsForProjectChangeSet(value, baseProjectManifest = null, projectManifest = null) {
  const keys = ["schema_version", "schema_revision", "parser", "base_project_manifest_hash", "base_project_revision", "project_manifest_hash", "project_source_revision", "changes", "change_set_hash"];
  const diagnostics = integrity.exactKeys(value, keys, keys, "project_change_set");
  if (!integrity.isPlainObject(value)) return diagnostics;
  if (value.schema_version !== CHANGE_SET_SCHEMA || value.schema_revision !== 1 || value.parser !== CHANGE_SET_PARSER) diagnostics.push("project_change_set_schema_invalid");
  if (!integrity.hashMatches(value, "change_set_hash")) diagnostics.push("project_change_set_hash_invalid");
  diagnostics.push(...integrity.diagnosticsForProjectRevision(value.base_project_revision, "project_change_set.base_project_revision"));
  diagnostics.push(...integrity.diagnosticsForProjectRevision(value.project_source_revision, "project_change_set.project_source_revision"));
  if (integrity.isPlainObject(value.base_project_revision) && integrity.isPlainObject(value.project_source_revision)
      && value.base_project_revision.hash === value.project_source_revision.hash) diagnostics.push("project_change_set_empty_revision");
  const baseManifestDiagnostics = baseProjectManifest ? revisionManifest.diagnosticsForProjectManifest(baseProjectManifest) : ["missing"];
  const manifestDiagnostics = projectManifest ? revisionManifest.diagnosticsForProjectManifest(projectManifest) : ["missing"];
  if (baseProjectManifest && baseManifestDiagnostics.length) diagnostics.push("project_change_set_base_manifest_invalid");
  if (projectManifest && manifestDiagnostics.length) diagnostics.push("project_change_set_manifest_invalid");
  if (baseProjectManifest && !baseManifestDiagnostics.length) {
    if (value.base_project_manifest_hash !== baseProjectManifest.manifest_hash || !same(value.base_project_revision, baseProjectManifest.revision)) diagnostics.push("project_change_set_base_manifest_mismatch");
  }
  if (projectManifest && !manifestDiagnostics.length) {
    if (value.project_manifest_hash !== projectManifest.manifest_hash || !same(value.project_source_revision, projectManifest.revision)) diagnostics.push("project_change_set_manifest_mismatch");
  }
  if (!integrity.isDenseArray(value.changes) || !value.changes.length) diagnostics.push("project_change_set_files_invalid");
  else {
    const paths = new Set();
    let previous = null;
    value.changes.forEach((change, index) => {
      const label = `project_change_set.changes[${index}]`;
      diagnostics.push(...integrity.exactKeys(change, ["path", "kind", "base_sha256", "final_sha256"], ["path", "kind", "base_sha256", "final_sha256"], label));
      if (!integrity.isPlainObject(change)) return;
      if (!integrity.safeRelativePath(change.path) || !new Set(["added", "modified", "deleted"]).has(change.kind)) diagnostics.push(`${label}_identity_invalid`);
      if (change.kind === "deleted") diagnostics.push("project_change_set_deletion_forbidden");
      if (change.base_sha256 !== null && !integrity.isRawSha256(change.base_sha256)) diagnostics.push(`${label}_base_hash_invalid`);
      if (change.final_sha256 !== null && !integrity.isRawSha256(change.final_sha256)) diagnostics.push(`${label}_final_hash_invalid`);
      if (change.kind === "added" ? change.base_sha256 !== null || change.final_sha256 === null
        : change.kind === "deleted" ? change.base_sha256 === null || change.final_sha256 !== null
          : change.base_sha256 === null || change.final_sha256 === null || change.base_sha256 === change.final_sha256) diagnostics.push(`${label}_semantics_invalid`);
      if (typeof change.path === "string") {
        const folded = change.path.toLowerCase();
        if (paths.has(folded)) diagnostics.push("project_change_set_duplicate");
        paths.add(folded);
        if (previous !== null && integrity.compareCodeUnits(previous, change.path) >= 0) diagnostics.push("project_change_set_not_canonical");
        previous = change.path;
      }
    });
    if (baseProjectManifest && projectManifest && !baseManifestDiagnostics.length && !manifestDiagnostics.length) {
      const before = new Map(baseProjectManifest.entries.map(entry => [entry.path, entry.sha256]));
      const after = new Map(projectManifest.entries.map(entry => [entry.path, entry.sha256]));
      const expected = [...new Set([...before.keys(), ...after.keys()])].sort(integrity.compareCodeUnits)
        .filter(path => before.get(path) !== after.get(path)).map(path => ({ path, kind: !before.has(path) ? "added" : !after.has(path) ? "deleted" : "modified", base_sha256: before.get(path) || null, final_sha256: after.get(path) || null }));
      if (!same(value.changes, expected)) diagnostics.push("project_change_set_incomplete");
    }
  }
  return [...new Set(diagnostics)];
}

function verifyInputs(commit, coverage, amendments, baseProjectManifest, changeSet) {
  integrity.throwDiagnostics(
    "verification_commit_invalid",
    "verification commit",
    verification.diagnosticsForCommit(commit, { require_release_ready: true })
  );
  if (commit.project_source_revision.file_count < 1) {
    throw Object.assign(new Error("project sealing requires a non-empty project snapshot"), { code: "project_seal_empty_project" });
  }
  integrity.throwDiagnostics(
    "verikit_coverage_invalid",
    "VeriKit coverage",
    verikit.diagnosticsForCoverage(coverage, commit.claim_contract)
  );
  if (coverage.status !== "complete" || !coverage.invoked_before_source_edit) {
    throw Object.assign(new Error("project sealing requires complete pre-mutation VeriKit coverage"), { code: "project_seal_verikit_incomplete" });
  }
  if (coverage.claim_contract_hash !== commit.claim_contract.contract_hash
      || coverage.workflow_contract_hash !== commit.workflow_contract_revision.hash) {
    throw Object.assign(new Error("VeriKit coverage is not bound to the verification commit"), { code: "project_seal_binding_mismatch" });
  }
  if (coverage.evidence_manifest_hash !== commit.evidence_manifest_hash) throw Object.assign(new Error("VeriKit coverage uses a different evidence manifest"), { code: "project_seal_evidence_manifest_mismatch" });
  integrity.throwDiagnostics("project_change_set_invalid", "project change set", diagnosticsForProjectChangeSet(changeSet, baseProjectManifest, commit.observation_set.project_manifest));
  let boundaryRecord;
  try { boundaryRecord = JSON.parse(coverage.pre_mutation_boundary.normalized_json); }
  catch { throw Object.assign(new Error("pre-mutation boundary is unreadable"), { code: "project_seal_boundary_invalid" }); }
  if (boundaryRecord.base_project_manifest_hash !== baseProjectManifest.manifest_hash) {
    throw Object.assign(new Error("change-set base is not the project snapshot certified before mutation"), { code: "project_seal_base_manifest_mismatch" });
  }
  if (!integrity.isDenseArray(amendments)) throw Object.assign(new TypeError("scope_amendments must be a dense array without extra properties"), { code: "project_seal_amendments_invalid" });
  let parent = commit.claim_contract.contract_hash;
  let previous = null;
  amendments.forEach((amendment, index) => {
    integrity.throwDiagnostics("scope_amendment_invalid", "scope amendment", scope.diagnosticsForScopeAmendment(amendment, commit.claim_contract, previous));
    if (amendment.sequence !== index + 1) throw Object.assign(new Error("scope amendment sequences must be contiguous"), { code: "project_seal_amendment_sequence_invalid" });
    if (amendment.milestone_id !== commit.milestone_id) throw Object.assign(new Error("scope amendment belongs to a different milestone"), { code: "project_seal_amendment_milestone_mismatch" });
    if (amendment.parent_contract_hash !== parent) throw Object.assign(new Error("scope amendment hash chain is broken"), { code: "project_seal_amendment_chain_invalid" });
    if (integrity.canonicalJson(amendment.project_source_revision) !== integrity.canonicalJson(baseProjectManifest.revision)) {
      throw Object.assign(new Error("scope amendment is not bound to the certified pre-mutation project snapshot"), { code: "project_seal_amendment_project_mismatch" });
    }
    const evidenceIsAppendOnly = amendment.evidence_manifest && integrity.isDenseArray(amendment.evidence_manifest.entries)
      && amendment.evidence_manifest.entries.every(entry => revisionManifest.contains(commit.observation_set.evidence_manifest, entry));
    if (amendment.project_manifest_hash !== baseProjectManifest.manifest_hash || !evidenceIsAppendOnly) {
      throw Object.assign(new Error("scope amendment uses different frozen manifests"), { code: "project_seal_amendment_manifest_mismatch" });
    }
    if (Date.parse(amendment.recorded_at) > Date.parse(commit.generated_at)) {
      throw Object.assign(new Error("scope amendment was authorized after verification completed"), { code: "project_seal_amendment_after_verification" });
    }
    if (Date.parse(amendment.recorded_at) > Date.parse(boundaryRecord.captured_at)) {
      throw Object.assign(new Error("scope amendment was authorized after the pre-mutation boundary"), { code: "project_seal_scope_after_boundary" });
    }
    parent = amendment.amendment_hash;
    previous = amendment;
  });
  const finalTargets = amendments.length ? amendments[amendments.length - 1].resulting_scope.target_files : commit.claim_contract.planned_target_files;
  if (changeSet.changes.some(change => !finalTargets.includes(change.path))) {
    throw Object.assign(new Error("change set contains a file outside the final authorized scope"), { code: "project_seal_unrecorded_scope_change" });
  }
  const plannedTargets = new Set(commit.claim_contract.planned_target_files);
  const observedPlannedTargets = new Set(commit.observation_set.observations
    .filter(observation => observation.status === "observed"
      && integrity.isDenseArray(observation.evidence_refs) && observation.evidence_refs.length > 0)
    .flatMap(observation => observation.subject_refs.filter(subject => integrity.safeRelativePath(subject))));
  if (changeSet.changes.some(change => plannedTargets.has(change.path) && !observedPlannedTargets.has(change.path))) {
    throw Object.assign(new Error("changed files in the original claim scope require an evidence-backed observation"), { code: "project_seal_unobserved_planned_change" });
  }
  const widenedAuthority = new Map(amendments.flatMap(amendment =>
    amendment.add_target_files.map(target => [target, amendment.authorization.mode])));
  if (changeSet.changes.some(change => !plannedTargets.has(change.path) && widenedAuthority.get(change.path) !== "human")) {
    throw Object.assign(new Error("changed files outside the original claim scope require an exact typed human scope approval"), { code: "project_seal_auto_scope_change_forbidden" });
  }
}

function createProjectSeal(input = {}) {
  const keys = ["verification_commit", "verikit_coverage", "scope_amendments", "base_project_manifest", "project_change_set", "sealed_at"];
  strictInput(input, keys, keys, "project_seal_input", "project_seal_invalid");
  verifyInputs(input.verification_commit, input.verikit_coverage, input.scope_amendments, input.base_project_manifest, input.project_change_set);
  const sealedAt = integrity.canonicalTimestamp(input.sealed_at);
  if (sealedAt === null) throw Object.assign(new TypeError("sealed_at must be an ISO UTC timestamp"), { code: "timestamp_invalid" });
  const latestInputTime = Math.max(
    time(input.verification_commit.generated_at),
    time(input.verikit_coverage.verified_at),
    ...input.scope_amendments.map(amendment => time(amendment.recorded_at))
  );
  if (time(sealedAt) < latestInputTime) throw Object.assign(new Error("project seal predates one of its inputs"), { code: "project_seal_time_invalid" });
  const value = integrity.sealed({
    schema_version: SEAL_SCHEMA,
    schema_revision: 2,
    status: "sealed",
    milestone_id: input.verification_commit.milestone_id,
    attempt: input.verification_commit.attempt,
    claim_contract_hash: input.verification_commit.claim_contract.contract_hash,
    acceptance_manifest_hash: input.verification_commit.acceptance_manifest_hash,
    semantic_head: input.verification_commit.semantic_head,
    pilot_plan_hash: input.verification_commit.pilot_plan_hash,
    milestone_plan_digest: input.verification_commit.milestone_plan_digest,
    project_manifest_hash: input.verification_commit.project_manifest_hash,
    evidence_manifest_hash: input.verification_commit.evidence_manifest_hash,
    workflow_contract_revision: integrity.cloneCanonical(input.verification_commit.workflow_contract_revision),
    project_source_revision: integrity.cloneCanonical(input.verification_commit.project_source_revision),
    milestone_evidence_revision: integrity.cloneCanonical(input.verification_commit.milestone_evidence_revision),
    verification: {
      commit_hash: input.verification_commit.commit_hash,
      release_status: input.verification_commit.release_status
    },
    verikit: {
      coverage_hash: input.verikit_coverage.coverage_hash,
      status: input.verikit_coverage.status
    },
    project_change_set: {
      change_set_hash: input.project_change_set.change_set_hash,
      base_project_manifest_hash: input.base_project_manifest.manifest_hash,
      base_project_hash: input.project_change_set.base_project_revision.hash,
      changes: input.project_change_set.changes
    },
    planned_scope_hash: input.verification_commit.claim_contract.planned_scope_hash,
    final_scope_hash: input.scope_amendments.length
      ? input.scope_amendments[input.scope_amendments.length - 1].resulting_scope.scope_hash
      : input.verification_commit.claim_contract.planned_scope_hash,
    scope_amendments: input.scope_amendments.map(amendment => ({
      sequence: amendment.sequence,
      amendment_hash: amendment.amendment_hash,
      project_source_hash: amendment.project_source_revision.hash
    })),
    policy: {
      require_release_ready_commit: true,
      require_complete_verikit_coverage: true,
      require_revision_bound_evidence: true,
      require_human_scope_change_authorization: true,
      permit_unrecorded_scope_change: false
    },
    sealed_at: sealedAt
  }, "seal_hash");
  integrity.throwDiagnostics(
    "project_seal_invalid",
    "project seal",
    diagnosticsForProjectSeal(value, {
      verification_commit: input.verification_commit,
      verikit_coverage: input.verikit_coverage,
      scope_amendments: input.scope_amendments,
      base_project_manifest: input.base_project_manifest,
      project_change_set: input.project_change_set
    })
  );
  return value;
}

function diagnosticsForProjectSeal(value, sources = null) {
  const keys = [
    "schema_version", "schema_revision", "status", "milestone_id", "attempt", "claim_contract_hash",
    "acceptance_manifest_hash", "semantic_head", "pilot_plan_hash", "milestone_plan_digest", "project_manifest_hash", "evidence_manifest_hash",
    "workflow_contract_revision", "project_source_revision", "milestone_evidence_revision", "verification",
    "verikit", "project_change_set", "planned_scope_hash", "final_scope_hash", "scope_amendments", "policy", "sealed_at", "seal_hash"
  ];
  const diagnostics = integrity.exactKeys(value, keys, keys, "project_seal");
  if (!integrity.isPlainObject(value)) return diagnostics;
  if (value.schema_version !== SEAL_SCHEMA || value.schema_revision !== 2 || value.status !== "sealed") diagnostics.push("project_seal_schema_invalid");
  if (!integrity.hashMatches(value, "seal_hash")) diagnostics.push("project_seal_hash_invalid");
  if (!integrity.stringMatches(value.milestone_id, /^M[1-9][0-9]*$/)) diagnostics.push("project_seal_milestone_invalid");
  if (!Number.isSafeInteger(value.attempt) || value.attempt < 1) diagnostics.push("project_seal_attempt_invalid");
  if (!integrity.isTaggedSha256(value.claim_contract_hash)) diagnostics.push("project_seal_contract_hash_invalid");
  for (const field of ["acceptance_manifest_hash", "semantic_head", "project_manifest_hash", "evidence_manifest_hash", "planned_scope_hash", "final_scope_hash"]) {
    if (!integrity.isTaggedSha256(value[field])) diagnostics.push(`project_seal_${field}_invalid`);
  }
  if (!integrity.isRawSha256(value.pilot_plan_hash) || !integrity.isRawSha256(value.milestone_plan_digest)) diagnostics.push("project_seal_plan_digest_invalid");
  diagnostics.push(...integrity.diagnosticsForWorkflowRevision(value.workflow_contract_revision, "project_seal.workflow_contract_revision"));
  diagnostics.push(...integrity.diagnosticsForProjectRevision(value.project_source_revision, "project_seal.project_source_revision"));
  if (integrity.isPlainObject(value.project_source_revision) && value.project_source_revision.file_count === 0) diagnostics.push("project_seal_empty_project");
  diagnostics.push(...integrity.diagnosticsForEvidenceRevision(value.milestone_evidence_revision, "project_seal.milestone_evidence_revision"));
  diagnostics.push(...integrity.exactKeys(value.verification, ["commit_hash", "release_status"], ["commit_hash", "release_status"], "project_seal.verification"));
  if (integrity.isPlainObject(value.verification)) {
    if (!integrity.isTaggedSha256(value.verification.commit_hash)) diagnostics.push("project_seal_commit_hash_invalid");
    if (value.verification.release_status !== "ready") diagnostics.push("project_seal_release_not_ready");
  }
  diagnostics.push(...integrity.exactKeys(value.verikit, ["coverage_hash", "status"], ["coverage_hash", "status"], "project_seal.verikit"));
  if (integrity.isPlainObject(value.verikit)) {
    if (!integrity.isTaggedSha256(value.verikit.coverage_hash)) diagnostics.push("project_seal_coverage_hash_invalid");
    if (value.verikit.status !== "complete") diagnostics.push("project_seal_coverage_incomplete");
  }
  diagnostics.push(...integrity.exactKeys(value.project_change_set, ["change_set_hash", "base_project_manifest_hash", "base_project_hash", "changes"], ["change_set_hash", "base_project_manifest_hash", "base_project_hash", "changes"], "project_seal.project_change_set"));
  if (integrity.isPlainObject(value.project_change_set)) {
    if (!integrity.isTaggedSha256(value.project_change_set.change_set_hash) || !integrity.isTaggedSha256(value.project_change_set.base_project_manifest_hash) || !integrity.isRawSha256(value.project_change_set.base_project_hash)) diagnostics.push("project_seal_change_set_hash_invalid");
    if (!integrity.isDenseArray(value.project_change_set.changes) || !value.project_change_set.changes.length) diagnostics.push("project_seal_changed_files_invalid");
  }
  if (!integrity.isDenseArray(value.scope_amendments)) diagnostics.push("project_seal_amendments_not_array");
  else value.scope_amendments.forEach((amendment, index) => {
    const label = `project_seal.scope_amendments[${index}]`;
    diagnostics.push(...integrity.exactKeys(amendment, ["sequence", "amendment_hash", "project_source_hash"], ["sequence", "amendment_hash", "project_source_hash"], label));
    if (!integrity.isPlainObject(amendment)) return;
    if (amendment.sequence !== index + 1) diagnostics.push("project_seal_amendment_sequence_invalid");
    if (!integrity.isTaggedSha256(amendment.amendment_hash)) diagnostics.push(`${label}_hash_invalid`);
    if (!integrity.isRawSha256(amendment.project_source_hash)) diagnostics.push(`${label}_project_hash_invalid`);
  });
  const expectedPolicy = {
    require_release_ready_commit: true,
    require_complete_verikit_coverage: true,
    require_revision_bound_evidence: true,
    require_human_scope_change_authorization: true,
    permit_unrecorded_scope_change: false
  };
  diagnostics.push(...integrity.exactKeys(value.policy, Object.keys(expectedPolicy), Object.keys(expectedPolicy), "project_seal.policy"));
  if (!integrity.isPlainObject(value.policy) || !same(value.policy, expectedPolicy)) diagnostics.push("project_seal_policy_invalid");
  if (!integrity.isCanonicalTimestamp(value.sealed_at)) diagnostics.push("project_seal_timestamp_invalid");

  if (!sources || !integrity.isPlainObject(sources)
      || !sources.verification_commit || !sources.verikit_coverage || !integrity.isDenseArray(sources.scope_amendments) || !sources.base_project_manifest || !sources.project_change_set) {
    diagnostics.push("project_seal_sources_required");
    return [...new Set(diagnostics)];
  }
  diagnostics.push(...integrity.exactKeys(
    sources,
    ["verification_commit", "verikit_coverage", "scope_amendments", "base_project_manifest", "project_change_set"],
    ["verification_commit", "verikit_coverage", "scope_amendments", "base_project_manifest", "project_change_set"],
    "project_seal.sources"
  ));
  const commit = sources.verification_commit;
  const coverage = sources.verikit_coverage;
  const amendments = sources.scope_amendments;
  const baseProjectManifest = sources.base_project_manifest;
  const changeSet = sources.project_change_set;
  const commitDiagnostics = verification.diagnosticsForCommit(commit, { require_release_ready: true });
  diagnostics.push(...commitDiagnostics);
  const commitValid = commitDiagnostics.length === 0;
  if (commitValid) {
    if (value.milestone_id !== commit.milestone_id || value.attempt !== commit.attempt) diagnostics.push("project_seal_verification_identity_mismatch");
    if (value.claim_contract_hash !== commit.claim_contract.contract_hash) diagnostics.push("project_seal_contract_mismatch");
    for (const field of ["acceptance_manifest_hash", "semantic_head", "pilot_plan_hash", "milestone_plan_digest", "project_manifest_hash", "evidence_manifest_hash"]) {
      if (value[field] !== commit[field]) diagnostics.push(`project_seal_${field}_mismatch`);
    }
    if (value.planned_scope_hash !== commit.claim_contract.planned_scope_hash) diagnostics.push("project_seal_planned_scope_mismatch");
    if (!same(value.workflow_contract_revision, commit.workflow_contract_revision)) diagnostics.push("project_seal_workflow_revision_mismatch");
    if (!same(value.project_source_revision, commit.project_source_revision)) diagnostics.push("project_seal_project_revision_mismatch");
    if (!same(value.milestone_evidence_revision, commit.milestone_evidence_revision)) diagnostics.push("project_seal_evidence_revision_mismatch");
    if (value.verification && value.verification.commit_hash !== commit.commit_hash) diagnostics.push("project_seal_commit_mismatch");
  }
  const coverageDiagnostics = commitValid
    ? verikit.diagnosticsForCoverage(coverage, commit.claim_contract)
    : ["project_seal_coverage_source_unverifiable"];
  diagnostics.push(...coverageDiagnostics);
  const coverageValid = coverageDiagnostics.length === 0;
  if (coverageValid) {
    if (value.verikit && value.verikit.coverage_hash !== coverage.coverage_hash) diagnostics.push("project_seal_coverage_mismatch");
    if (commitValid && coverage.evidence_manifest_hash !== commit.evidence_manifest_hash) diagnostics.push("project_seal_evidence_manifest_mismatch");
  }
  if (commitValid && coverageValid) {
    const changeSetDiagnostics = diagnosticsForProjectChangeSet(changeSet, baseProjectManifest, commit.observation_set.project_manifest);
    diagnostics.push(...changeSetDiagnostics);
    try { verifyInputs(commit, coverage, amendments, baseProjectManifest, changeSet); }
    catch (error) { diagnostics.push(error.code || "project_seal_source_invalid"); }
    if (amendments.every(amendment => integrity.isPlainObject(amendment) && integrity.isPlainObject(amendment.project_source_revision))) {
      const expected = amendments.map(amendment => ({
        sequence: amendment.sequence,
        amendment_hash: amendment.amendment_hash,
        project_source_hash: amendment.project_source_revision.hash
      }));
      if (!same(value.scope_amendments, expected)) diagnostics.push("project_seal_amendments_mismatch");
    } else diagnostics.push("project_seal_amendment_source_invalid");
    if (!changeSetDiagnostics.length) {
      const expectedChangeSet = { change_set_hash: changeSet.change_set_hash, base_project_manifest_hash: baseProjectManifest.manifest_hash, base_project_hash: changeSet.base_project_revision.hash, changes: changeSet.changes };
      if (!same(value.project_change_set, expectedChangeSet)) diagnostics.push("project_seal_change_set_mismatch");
      if (!amendments.length) {
        if (value.final_scope_hash !== commit.claim_contract.planned_scope_hash) diagnostics.push("project_seal_final_scope_mismatch");
      } else {
        const lastAmendment = amendments[amendments.length - 1];
        if (integrity.isPlainObject(lastAmendment)
            && integrity.isPlainObject(lastAmendment.resulting_scope)
            && integrity.isTaggedSha256(lastAmendment.resulting_scope.scope_hash)) {
          if (value.final_scope_hash !== lastAmendment.resulting_scope.scope_hash) diagnostics.push("project_seal_final_scope_mismatch");
        } else diagnostics.push("project_seal_amendment_source_invalid");
      }
    }
  }
  if (integrity.validIsoTimestamp(value.sealed_at)) {
    const sourceTimes = [commit && commit.generated_at, coverage && coverage.verified_at, ...amendments.map(item => item && item.recorded_at)]
      .filter(integrity.validIsoTimestamp);
    if (sourceTimes.some(sourceTime => time(value.sealed_at) < time(sourceTime))) diagnostics.push("project_seal_time_invalid");
  }
  return [...new Set(diagnostics)];
}

module.exports = {
  SEAL_SCHEMA,
  CHANGE_SET_SCHEMA,
  CHANGE_SET_PARSER,
  createProjectChangeSet,
  diagnosticsForProjectChangeSet,
  createProjectSeal,
  diagnosticsForProjectSeal
};
