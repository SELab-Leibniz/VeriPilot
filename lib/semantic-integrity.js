#!/usr/bin/env node
"use strict";

// Portable, fail-closed semantic continuity contracts. This module deliberately
// has no filesystem or plugin-shell dependencies so every workflow stage can use
// the same claim, transition, discrepancy, and closure rules.
const integrityEnvelope = require("./integrity-envelope.js");

const {
  canonicalJson: canonical,
  cloneCanonical,
  isDenseArray,
  isPlainObject,
  sha256: sha,
  stable
} = integrityEnvelope;

const CAPSULE_SCHEMA = "veripilot.semantic_capsule.v1";
const TRANSITION_SCHEMA = "veripilot.semantic_transition.v1";
const VERIFICATION_SCHEMA = "veripilot.semantic_verification.v1";
const SOURCE_BUNDLE_SCHEMA = "veripilot.source_bundle.v1";
const PROTOCOL_VERSION = "1.1.0";

const DISPOSITIONS = new Set([
  "preserved", "refined", "split", "merged", "deferred",
  "rejected", "not_applicable", "conflicted"
]);
const CLOSED_DISPOSITIONS = new Set([
  "preserved", "refined", "split", "merged", "rejected", "not_applicable"
]);
const TERMINAL_DISPOSITIONS = new Set(["rejected", "not_applicable"]);
const RETAINED_DISPOSITIONS = new Set(["preserved", "deferred", "conflicted"]);
const DECISION_REQUIRED_DISPOSITIONS = new Set(["refined", "split", "merged", "rejected", "not_applicable"]);
const AUTHORITY_RANK = Object.freeze({
  untrusted: 0,
  advisory: 1,
  captured: 2,
  baseline: 3,
  authoritative: 4,
  decision: 5
});
const CLOSURE_SCOPE_RANK = Object.freeze({ partial: 0, local: 1, global: 2 });
const EVIDENCE_STATUSES = new Set(["not_assessed", "missing", "partial", "proven", "failed"]);
const PROJECTION_STATUSES = new Set(["not_assessed", "complete", "partial", "failed"]);
const CLAIM_STATUSES = new Set(["active", "deferred", "rejected", "not_applicable"]);
const INTEGRITY_STATUSES = new Set(["verified", "failed"]);
const SCHEMA_STATUSES = new Set(["conformant", "failed"]);
const SEMANTIC_CLOSURES = new Set(["full", "partial", "failed"]);
const AUTHORITY_STATUSES = new Set(["preserved", "violated"]);
const DISCREPANCY_STATUSES = new Set(["clean", "open", "resolved"]);
const RELEASE_STATUSES = new Set(["blocked", "provisional"]);

const DEFAULT_POLICY = Object.freeze({
  require_explicit_disposition: true,
  forbid_orphan_output_claims: true,
  forbid_silent_authority_change: true,
  release_requires_global_closure: true
});

const REQUIRED_CAPABILITIES = Object.freeze([
  "semantic-capsule-v1",
  "semantic-discrepancy-v1",
  "semantic-transition-v1",
  "semantic-verification-v1"
]);

const PROTOCOL_CONTRACT = integrityEnvelope.deepFreeze({
  protocol_version: PROTOCOL_VERSION,
  capsule_schema: CAPSULE_SCHEMA,
  transition_schema: TRANSITION_SCHEMA,
  verification_schema: VERIFICATION_SCHEMA,
  dispositions: [...DISPOSITIONS].sort(),
  authority_order: Object.keys(AUTHORITY_RANK),
  closure_scopes: Object.keys(CLOSURE_SCOPE_RANK),
  evidence_statuses: [...EVIDENCE_STATUSES].sort(),
  projection_statuses: [...PROJECTION_STATUSES].sort(),
  release_statuses: [...RELEASE_STATUSES].sort(),
  request_identity: "required-and-preserved",
  global_scope_origin: "orchestrated-only",
  transition_artifact_binding: "sha256-reference-v1",
  release_claim_status: "active-only",
  required_capabilities: [...REQUIRED_CAPABILITIES]
});

const CAPSULE_FIELDS = new Set([
  "schema_version", "schema_revision", "protocol_version", "protocol_fingerprint",
  "request_id", "root_origin", "closure_scope", "source_bundle", "claims", "decisions",
  "discrepancies", "history", "policy", "required_capabilities", "semantic_head"
]);
const CAPSULE_REQUIRED = [...CAPSULE_FIELDS];
const CLAIM_FIELDS = new Set([
  "claim_id", "kind", "statement", "authority", "priority", "applicability",
  "modality", "polarity", "conditions", "quantifiers", "status", "source_refs"
]);
const QUANTIFIER_FIELDS = new Set(["minimum", "maximum", "exact", "unit", "subject"]);
const CLAIM_REQUIRED = [
  "claim_id", "kind", "statement", "authority", "priority", "applicability", "status", "source_refs"
];
const REFERENCE_FIELDS = new Set(["artifact_id", "path", "uri", "locator", "revision", "sha256", "kind"]);
const ARTIFACT_BINDING_FIELDS = new Set(["path", "sha256"]);
const SOURCE_BUNDLE_FIELDS = new Set(["schema_version", "artifacts", "bundle_hash"]);
const SOURCE_ARTIFACT_FIELDS = new Set(["artifact_id", "path", "uri", "revision", "sha256", "kind"]);
const DECISION_FIELDS = new Set(["decision_id", "rationale", "decided_by", "decided_at", "evidence_refs"]);
const DISCREPANCY_FIELDS = new Set([
  "discrepancy_id", "claim_ids", "conflict_type", "asserted_by", "evidence_refs",
  "owner", "status", "resolution"
]);
const ASSERTED_BY_FIELDS = new Set(["component_id", "stage_id"]);
const RESOLUTION_FIELDS = new Set(["basis", "rationale", "decision_ref", "evidence_refs"]);
const HISTORY_FIELDS = new Set([
  "component_id", "stage_id", "input_semantic_head", "transition_hash", "verification_hash"
]);
const POLICY_FIELDS = new Set(Object.keys(DEFAULT_POLICY));
const TRANSITION_FIELDS = new Set([
  "schema_version", "schema_revision", "protocol_version", "protocol_fingerprint",
  "request_id", "component_id", "stage_id", "input_semantic_head", "closure_scope", "records",
  "output_claims", "created_records", "decisions", "discrepancies", "artifact_refs", "artifact_bindings",
  "transition_hash"
]);
const TRANSITION_REQUIRED = [...TRANSITION_FIELDS];
const RECORD_FIELDS = new Set([
  "input_claim_id", "disposition", "output_claim_ids", "rationale", "decision_ref", "artifact_refs"
]);
const CREATED_RECORD_FIELDS = new Set([
  "output_claim_id", "source_claim_ids", "rationale", "decision_ref", "artifact_refs"
]);
const REPORT_FIELDS = new Set([
  "schema_version", "schema_revision", "protocol_version", "protocol_fingerprint",
  "request_id", "component_id", "stage_id", "semantic_head", "transition_hash", "closure_scope",
  "integrity_status", "schema_status", "semantic_closure", "authority_status",
  "projection_status", "discrepancy_status", "evidence_status", "release_status",
  "diagnostics", "report_hash"
]);
const DIAGNOSTIC_FIELDS = new Set([
  "code", "message", "blocking", "path", "field", "value", "claim_id",
  "output_claim_id", "discrepancy_id", "decision_ref", "authority", "status",
  "disposition", "protocol_version", "protocol_fingerprint"
]);

function compareText(left, right) {
  return left < right ? -1 : left > right ? 1 : 0;
}

function seal(value, field) {
  if (!isPlainObject(value)) throw new TypeError("only a plain object can be sealed");
  // Clone before the shared helper deep-freezes so caller-owned nested values are
  // never frozen as a side effect of constructing a contract.
  return integrityEnvelope.sealed(cloneCanonical(value), field);
}

const PROTOCOL_FINGERPRINT = sha(canonical(PROTOCOL_CONTRACT));

function diagnostic(code, message, details = {}, blocking = true) {
  const safeDetails = {};
  if (isPlainObject(details)) {
    for (const [field, value] of Object.entries(details)) {
      if (!DIAGNOSTIC_FIELDS.has(field) || new Set(["code", "message", "blocking"]).has(field)) continue;
      if (value === null || typeof value === "string" || typeof value === "boolean"
          || (typeof value === "number" && Number.isFinite(value))) {
        safeDetails[field] = value;
      }
    }
  }
  return { code, message, blocking, ...safeDetails };
}

function addShapeDiagnostics(value, path, allowed, required, diagnostics) {
  if (!isPlainObject(value)) {
    diagnostics.push(diagnostic("object_invalid", `${path} must be a plain object`, { path }));
    return false;
  }
  for (const field of Object.keys(value).sort(compareText)) {
    if (!allowed.has(field)) diagnostics.push(diagnostic("unknown_field", `${path}.${field} is not allowed`, { path, field }));
  }
  for (const field of required) {
    if (!Object.prototype.hasOwnProperty.call(value, field)) {
      diagnostics.push(diagnostic("required_field_missing", `${path}.${field} is required`, { path, field }));
    }
  }
  return true;
}

function normalizedText(value) {
  return typeof value === "string" ? value.normalize("NFKC").replace(/\s+/g, " ").trim() : value;
}

function normalizedId(value) {
  return typeof value === "string" ? value.normalize("NFKC").trim() : value;
}

function sortedStrings(values) {
  if (!isDenseArray(values)) return values;
  // Preserve duplicates so verification can reject them; normalization must not
  // turn malformed input into a valid contract.
  return values.map(item => normalizedId(item)).sort(compareText);
}

function sortCanonical(values) {
  return [...values].sort((left, right) => compareText(canonical(left), canonical(right)));
}

function requireCanonicalForm(value, normalized, path, diagnostics) {
  try {
    if (canonical(value) !== canonical(normalized)) diagnostics.push(diagnostic(
      "canonical_form_invalid",
      `${path} must use constructor-normalized values and deterministic ordering`,
      { path }
    ));
  } catch {
    diagnostics.push(diagnostic("canonical_form_invalid", `${path} is not canonical JSON`, { path }));
  }
}

function requireCanonicalCollection(value, path, normalizer, diagnostics) {
  if (!isDenseArray(value)) return;
  try { requireCanonicalForm(value, sortCanonical(value.map(normalizer)), path, diagnostics); }
  catch { diagnostics.push(diagnostic("canonical_form_invalid", `${path} cannot be canonically ordered`, { path })); }
}

function normalizeArrayOption(value, normalizer, shouldSort = true) {
  if (value === undefined) return [];
  if (!isDenseArray(value)) return value;
  const normalized = value.map(normalizer);
  return shouldSort ? sortCanonical(normalized) : normalized;
}

function normalizeReference(value) {
  if (!isPlainObject(value)) return value;
  const next = { ...value };
  for (const field of ["artifact_id", "path", "uri", "revision", "sha256"]) {
    if (Object.prototype.hasOwnProperty.call(next, field)) next[field] = normalizedId(next[field]);
  }
  for (const field of ["locator", "kind"]) {
    if (Object.prototype.hasOwnProperty.call(next, field)) next[field] = normalizedText(next[field]);
  }
  return next;
}

function normalizeSourceArtifact(value) {
  if (!isPlainObject(value)) return value;
  const next = { ...value };
  for (const field of ["artifact_id", "path", "uri", "revision", "sha256"]) {
    if (Object.prototype.hasOwnProperty.call(next, field)) next[field] = normalizedId(next[field]);
  }
  if (Object.prototype.hasOwnProperty.call(next, "kind")) next.kind = normalizedText(next.kind);
  return next;
}

function normalizeReferences(values) {
  return isDenseArray(values) ? sortCanonical(values.map(normalizeReference)) : values;
}

function referenceLocatorFields(value) {
  return isPlainObject(value)
    ? ["artifact_id", "path", "uri"].filter(field => typeof value[field] === "string" && value[field])
    : [];
}

function sourceArtifactForReference(reference, bundle) {
  const fields = referenceLocatorFields(reference);
  if (fields.length === 0 || !isPlainObject(bundle) || !isDenseArray(bundle.artifacts)) return null;
  // Builders accept a verbose reference only when every supplied locator names
  // the same sealed source artifact. They then collapse it to the bundle's one
  // canonical locator. Persisted references are still required to contain
  // exactly one locator, so aliases cannot create multiple valid hashes.
  return bundle.artifacts.find(artifact => isPlainObject(artifact)
    && fields.every(field => artifact[field] === reference[field])) || null;
}

function canonicalizeSourceReference(value, bundle) {
  const reference = normalizeReference(value);
  if (!isPlainObject(reference)) return reference;
  const artifact = sourceArtifactForReference(reference, bundle);
  if (!artifact) return reference;
  const canonicalField = typeof artifact.artifact_id === "string" && artifact.artifact_id
    ? "artifact_id"
    : typeof artifact.path === "string" && artifact.path ? "path" : "uri";
  const next = { ...reference };
  for (const field of ["artifact_id", "path", "uri"]) delete next[field];
  next[canonicalField] = artifact[canonicalField];
  // Source identity metadata belongs to the sealed bundle, not to the caller.
  // Copy the exact artifact values (and remove absent values) so omitted,
  // duplicated, or contradictory metadata cannot create alternate valid heads.
  for (const field of ["revision", "sha256", "kind"]) {
    delete next[field];
    if (Object.prototype.hasOwnProperty.call(artifact, field)) next[field] = artifact[field];
  }
  return normalizeReference(next);
}

function semanticClaimView(claim) {
  const result = {};
  for (const field of CLAIM_FIELDS) {
    if (Object.prototype.hasOwnProperty.call(claim, field)) result[field] = claim[field];
  }
  return result;
}

function normalizeClaim(value) {
  const claim = isPlainObject(value) ? { ...value } : {};
  for (const field of ["claim_id", "authority", "status"]) {
    if (Object.prototype.hasOwnProperty.call(claim, field)) claim[field] = normalizedId(claim[field]);
  }
  for (const field of ["kind", "statement", "priority", "applicability", "modality", "polarity"]) {
    if (Object.prototype.hasOwnProperty.call(claim, field)) claim[field] = normalizedText(claim[field]);
  }
  if (Object.prototype.hasOwnProperty.call(claim, "source_refs") && isDenseArray(claim.source_refs)) claim.source_refs = normalizeReferences(claim.source_refs);
  if (Object.prototype.hasOwnProperty.call(claim, "conditions") && isDenseArray(claim.conditions)) {
    claim.conditions = claim.conditions.map(normalizedText).sort(compareText);
    if (claim.conditions.length === 0) delete claim.conditions;
  }
  if (Object.prototype.hasOwnProperty.call(claim, "quantifiers") && isPlainObject(claim.quantifiers)) {
    claim.quantifiers = { ...claim.quantifiers };
    for (const field of ["unit", "subject"]) {
      if (Object.prototype.hasOwnProperty.call(claim.quantifiers, field)) claim.quantifiers[field] = normalizedText(claim.quantifiers[field]);
    }
    if (claim.quantifiers.exact === undefined
        && Number.isFinite(claim.quantifiers.minimum)
        && claim.quantifiers.minimum === claim.quantifiers.maximum) {
      claim.quantifiers.exact = claim.quantifiers.minimum;
      delete claim.quantifiers.minimum;
      delete claim.quantifiers.maximum;
    }
  }
  return claim;
}

function normalizeClaimAgainstBundle(value, bundle) {
  const claim = normalizeClaim(value);
  if (isPlainObject(claim) && isDenseArray(claim.source_refs)) {
    claim.source_refs = sortCanonical(claim.source_refs.map(reference => canonicalizeSourceReference(reference, bundle)));
  }
  return claim;
}

function claimId(sourceId, anchor, statement) {
  const source = normalizedId(sourceId);
  const location = normalizedId(anchor);
  const text = normalizedText(statement);
  if (typeof source !== "string" || typeof location !== "string" || typeof text !== "string" || !source || !location || !text) {
    throw new TypeError("claimId requires non-empty string sourceId, anchor, and statement");
  }
  return `INT-${sha(`${source}\0${location}\0${text}`).slice(7, 39).toUpperCase()}`;
}

function normalizeDecision(value) {
  if (!isPlainObject(value)) return value;
  const next = { ...value };
  if (Object.prototype.hasOwnProperty.call(next, "decision_id")) next.decision_id = normalizedId(next.decision_id);
  if (Object.prototype.hasOwnProperty.call(next, "decided_at")) {
    const timestamp = normalizedId(next.decided_at);
    next.decided_at = integrityEnvelope.validIsoTimestamp(timestamp)
      ? new Date(timestamp).toISOString()
      : timestamp;
  }
  for (const field of ["rationale", "decided_by"]) if (Object.prototype.hasOwnProperty.call(next, field)) next[field] = normalizedText(next[field]);
  if (Object.prototype.hasOwnProperty.call(next, "evidence_refs")) next.evidence_refs = normalizeReferences(next.evidence_refs);
  return next;
}

function decisionId(value) {
  return isPlainObject(value) && typeof value.decision_id === "string" ? normalizedId(value.decision_id) : "";
}

function normalizeDiscrepancy(value = {}) {
  if (!isPlainObject(value)) return value;
  const next = { ...value };
  for (const field of ["discrepancy_id", "owner", "status"]) {
    if (Object.prototype.hasOwnProperty.call(next, field)) next[field] = normalizedId(next[field]);
  }
  if (Object.prototype.hasOwnProperty.call(next, "conflict_type")) next.conflict_type = normalizedText(next.conflict_type);
  if (Object.prototype.hasOwnProperty.call(next, "claim_ids") && isDenseArray(next.claim_ids)) next.claim_ids = sortedStrings(next.claim_ids);
  if (Object.prototype.hasOwnProperty.call(next, "asserted_by") && isPlainObject(next.asserted_by)) {
    next.asserted_by = {
      ...next.asserted_by,
      ...(Object.prototype.hasOwnProperty.call(next.asserted_by, "component_id") ? { component_id: normalizedId(next.asserted_by.component_id) } : {}),
      ...(Object.prototype.hasOwnProperty.call(next.asserted_by, "stage_id") ? { stage_id: normalizedId(next.asserted_by.stage_id) } : {})
    };
  }
  if (Object.prototype.hasOwnProperty.call(next, "evidence_refs") && isDenseArray(next.evidence_refs)) next.evidence_refs = normalizeReferences(next.evidence_refs);
  if (Object.prototype.hasOwnProperty.call(next, "resolution") && isPlainObject(next.resolution)) {
    next.resolution = {
      ...value.resolution,
      ...(Object.prototype.hasOwnProperty.call(value.resolution, "basis") ? { basis: normalizedId(value.resolution.basis) } : {}),
      ...(Object.prototype.hasOwnProperty.call(value.resolution, "rationale") ? { rationale: normalizedText(value.resolution.rationale) } : {}),
      ...(Object.prototype.hasOwnProperty.call(value.resolution, "decision_ref")
        ? { decision_ref: value.resolution.decision_ref === null ? null : normalizedId(value.resolution.decision_ref) }
        : {}),
      ...(Object.prototype.hasOwnProperty.call(value.resolution, "evidence_refs")
        ? { evidence_refs: normalizeReferences(value.resolution.evidence_refs) }
        : {})
    };
    if (next.resolution.decision_ref === null) delete next.resolution.decision_ref;
    if (isDenseArray(next.resolution.evidence_refs) && next.resolution.evidence_refs.length === 0) delete next.resolution.evidence_refs;
  }
  return next;
}

function normalizeSourceBundle(value = {}) {
  const source = isPlainObject(value) ? value : {};
  const artifacts = source.artifacts === undefined
    ? []
    : isDenseArray(source.artifacts) ? sortCanonical(source.artifacts.map(normalizeSourceArtifact)) : source.artifacts;
  return seal({
    ...source,
    schema_version: source.schema_version === undefined ? SOURCE_BUNDLE_SCHEMA : source.schema_version,
    artifacts,
    bundle_hash: null
  }, "bundle_hash");
}

function normalizeTransitionRecord(value) {
  if (!isPlainObject(value)) return value;
  const next = { ...value };
  for (const field of ["input_claim_id", "disposition"]) if (Object.prototype.hasOwnProperty.call(next, field)) next[field] = normalizedId(next[field]);
  if (Object.prototype.hasOwnProperty.call(next, "rationale")) next.rationale = normalizedText(next.rationale);
  if (Object.prototype.hasOwnProperty.call(next, "output_claim_ids") && isDenseArray(next.output_claim_ids)) next.output_claim_ids = sortedStrings(next.output_claim_ids);
  if (Object.prototype.hasOwnProperty.call(next, "decision_ref")) next.decision_ref = next.decision_ref === null ? null : normalizedId(next.decision_ref);
  if (Object.prototype.hasOwnProperty.call(next, "artifact_refs") && isDenseArray(next.artifact_refs)) next.artifact_refs = sortedStrings(next.artifact_refs);
  if (next.decision_ref === null) delete next.decision_ref;
  if (isDenseArray(next.artifact_refs) && next.artifact_refs.length === 0) delete next.artifact_refs;
  return next;
}

function normalizeCreatedRecord(value) {
  if (!isPlainObject(value)) return value;
  const next = { ...value };
  if (Object.prototype.hasOwnProperty.call(next, "output_claim_id")) next.output_claim_id = normalizedId(next.output_claim_id);
  if (Object.prototype.hasOwnProperty.call(next, "rationale")) next.rationale = normalizedText(next.rationale);
  if (Object.prototype.hasOwnProperty.call(next, "source_claim_ids") && isDenseArray(next.source_claim_ids)) next.source_claim_ids = sortedStrings(next.source_claim_ids);
  if (Object.prototype.hasOwnProperty.call(next, "decision_ref")) next.decision_ref = next.decision_ref === null ? null : normalizedId(next.decision_ref);
  if (Object.prototype.hasOwnProperty.call(next, "artifact_refs") && isDenseArray(next.artifact_refs)) next.artifact_refs = sortedStrings(next.artifact_refs);
  if (next.decision_ref === null) delete next.decision_ref;
  if (isDenseArray(next.artifact_refs) && next.artifact_refs.length === 0) delete next.artifact_refs;
  return next;
}

function normalizeHistoryEntry(value) {
  if (!isPlainObject(value)) return value;
  const next = { ...value };
  for (const field of ["component_id", "stage_id", "input_semantic_head", "transition_hash", "verification_hash"]) {
    if (Object.prototype.hasOwnProperty.call(next, field)) next[field] = normalizedId(next[field]);
  }
  return next;
}

function normalizeDiagnostic(value) {
  if (!isPlainObject(value)) return value;
  const next = { ...value };
  for (const field of Object.keys(next)) {
    if (typeof next[field] === "string") next[field] = field === "message" ? normalizedText(next[field]) : normalizedId(next[field]);
    if (!new Set(["code", "message", "blocking"]).has(field)
        && (next[field] === null || (typeof next[field] === "string" && next[field] === ""))) delete next[field];
  }
  return next;
}

function normalizeDiagnostics(values) {
  const unique = new Map();
  for (const value of values) {
    const normalized = normalizeDiagnostic(value);
    unique.set(canonical(normalized), normalized);
  }
  return sortCanonical([...unique.values()]);
}

function assertBuilderOptions(options, allowed, name) {
  if (!isPlainObject(options)) throw new TypeError(`${name} options must be a plain object`);
  const unknown = Object.keys(options).filter(field => !allowed.has(field)).sort(compareText);
  if (unknown.length) throw new TypeError(`${name} options contain unknown fields: ${unknown.join(", ")}`);
}

function contractError(code, message, diagnostics) {
  const error = new Error(message);
  error.code = code;
  error.diagnostics = diagnostics;
  return error;
}

function createCapsule(options = {}) {
  const allowed = new Set([
    "request_id", "root_origin", "closure_scope", "source_bundle", "claims", "decisions",
    "discrepancies", "history", "policy"
  ]);
  assertBuilderOptions(options, allowed, "createCapsule");
  const scope = options.closure_scope === undefined ? "local" : normalizedId(options.closure_scope);
  const sourceBundle = options.source_bundle === undefined
    ? normalizeSourceBundle({})
    : isPlainObject(options.source_bundle) ? normalizeSourceBundle(options.source_bundle) : options.source_bundle;
  const capsule = seal({
    schema_version: CAPSULE_SCHEMA,
    schema_revision: 1,
    protocol_version: PROTOCOL_VERSION,
    protocol_fingerprint: PROTOCOL_FINGERPRINT,
    request_id: normalizedId(options.request_id),
    root_origin: options.root_origin === undefined
      ? (scope === "global" ? "orchestrated" : "standalone_bootstrap")
      : normalizedId(options.root_origin),
    closure_scope: scope,
    source_bundle: sourceBundle,
    claims: normalizeArrayOption(options.claims, value => normalizeClaimAgainstBundle(value, sourceBundle)),
    decisions: normalizeArrayOption(options.decisions, normalizeDecision),
    discrepancies: normalizeArrayOption(options.discrepancies, normalizeDiscrepancy),
    history: normalizeArrayOption(options.history, normalizeHistoryEntry, false),
    policy: options.policy === undefined
      ? { ...DEFAULT_POLICY }
      : isPlainObject(options.policy) ? { ...options.policy } : options.policy,
    required_capabilities: [...REQUIRED_CAPABILITIES],
    semantic_head: null
  }, "semantic_head");
  const verification = verifyCapsule(capsule);
  if (!verification.ok) throw contractError("semantic_capsule_invalid", "semantic capsule is invalid", verification.diagnostics);
  return capsule;
}

function bootstrapCapsule(options = {}) {
  if (isPlainObject(options)
      && Object.prototype.hasOwnProperty.call(options, "root_origin")
      && options.root_origin !== "standalone_bootstrap") {
    throw contractError(
      "bootstrap_root_origin_invalid",
      "standalone bootstrap cannot assert an orchestrated or imported root"
    );
  }
  return createCapsule({
    ...options,
    root_origin: "standalone_bootstrap",
    closure_scope: options.closure_scope === undefined ? "local" : options.closure_scope
  });
}

function hashMatches(value, field) {
  return integrityEnvelope.hashMatches(value, field);
}

function isSha256(value) {
  return typeof value === "string" && /^sha256:[a-f0-9]{64}$/.test(value);
}

function validateNonEmptyString(value, path, diagnostics) {
  if (typeof value !== "string" || !value.trim()) diagnostics.push(diagnostic("string_invalid", `${path} must be a non-empty string`, { path }));
}

function validateSafeId(value, path, diagnostics) {
  validateNonEmptyString(value, path, diagnostics);
  if (typeof value === "string" && value.trim() && !integrityEnvelope.SAFE_ID.test(value)) {
    diagnostics.push(diagnostic("safe_id_invalid", `${path} must be a stable safe identifier`, { path }));
  }
}

function validateStringArray(value, path, diagnostics, options = {}) {
  if (!isDenseArray(value)) {
    diagnostics.push(diagnostic("array_invalid", `${path} must be an array`, { path }));
    return [];
  }
  const seen = new Set();
  for (let index = 0; index < value.length; index += 1) {
    const itemPath = `${path}[${index}]`;
    if (options.safeIds) validateSafeId(value[index], itemPath, diagnostics);
    else validateNonEmptyString(value[index], itemPath, diagnostics);
    if (typeof value[index] === "string") {
      if (seen.has(value[index])) diagnostics.push(diagnostic("array_item_duplicate", `${path} must contain unique values`, { path, value: value[index] }));
      seen.add(value[index]);
    }
  }
  if (options.minItems && value.length < options.minItems) diagnostics.push(diagnostic("array_too_short", `${path} must contain at least ${options.minItems} item(s)`, { path }));
  return value;
}

function validateArtifactRefs(value, path, diagnostics) {
  const refs = validateStringArray(value, path, diagnostics);
  for (let index = 0; index < refs.length; index += 1) {
    if (typeof refs[index] === "string" && !integrityEnvelope.safeRelativePath(refs[index])) {
      diagnostics.push(diagnostic(
        "artifact_ref_invalid",
        `${path}[${index}] must be a canonical safe relative path`,
        { path: `${path}[${index}]`, value: refs[index] }
      ));
    }
  }
  return refs;
}

function validateArtifactBindings(value, artifactRefs, path, diagnostics) {
  validateReferences(value, path, diagnostics, { requireHash: true });
  if (!isDenseArray(value)) return;
  const declaredPaths = isDenseArray(artifactRefs)
    ? new Set(artifactRefs.filter(artifactRef => typeof artifactRef === "string"))
    : null;
  const seenPaths = new Set();
  for (let index = 0; index < value.length; index += 1) {
    const binding = value[index];
    const itemPath = `${path}[${index}]`;
    if (!isPlainObject(binding)) continue;
    addShapeDiagnostics(binding, itemPath, ARTIFACT_BINDING_FIELDS, [...ARTIFACT_BINDING_FIELDS], diagnostics);
    const locatorFields = referenceLocatorFields(binding);
    if (locatorFields.length !== 1 || locatorFields[0] !== "path" || !integrityEnvelope.safeRelativePath(binding.path)) {
      diagnostics.push(diagnostic("artifact_binding_path_invalid", `${itemPath} must use one canonical safe relative path`, { path: itemPath }));
      continue;
    }
    if (seenPaths.has(binding.path)) diagnostics.push(diagnostic("artifact_binding_duplicate", `${path} must bind each path once`, { path: itemPath, value: binding.path }));
    seenPaths.add(binding.path);
    if (!declaredPaths || !declaredPaths.has(binding.path)) {
      diagnostics.push(diagnostic("artifact_binding_ref_missing", `${itemPath} must bind a declared transition artifact_ref`, { path: itemPath, value: binding.path }));
    }
  }
  if (isDenseArray(artifactRefs)) {
    for (const artifactRef of artifactRefs) {
      if (typeof artifactRef === "string" && !seenPaths.has(artifactRef)) {
        diagnostics.push(diagnostic(
          "artifact_binding_missing",
          `${path} must provide one SHA-256 binding for every transition artifact_ref`,
          { path, value: artifactRef }
        ));
      }
    }
  }
  try { requireCanonicalForm(value, normalizeReferences(value), path, diagnostics); }
  catch { diagnostics.push(diagnostic("canonical_form_invalid", `${path} cannot be canonically normalized`, { path })); }
}

function validateReference(value, path, diagnostics, options = {}) {
  if (!addShapeDiagnostics(value, path, options.sourceArtifact ? SOURCE_ARTIFACT_FIELDS : REFERENCE_FIELDS, [], diagnostics)) return;
  const locatorCount = referenceLocatorFields(value).length;
  if (locatorCount === 0) diagnostics.push(diagnostic("reference_locator_missing", `${path} requires artifact_id, path, or uri`, { path }));
  if (!options.sourceArtifact && locatorCount > 1) diagnostics.push(diagnostic("reference_locator_ambiguous", `${path} must use exactly one canonical locator`, { path }));
  for (const field of Object.keys(value)) {
    if (typeof value[field] !== "string" || !value[field].trim()) diagnostics.push(diagnostic("reference_field_invalid", `${path}.${field} must be a non-empty string`, { path: `${path}.${field}` }));
  }
  if (typeof value.artifact_id === "string" && !integrityEnvelope.SAFE_ID.test(value.artifact_id)) diagnostics.push(diagnostic("reference_id_invalid", `${path}.artifact_id must be a stable safe identifier`, { path: `${path}.artifact_id` }));
  if (typeof value.path === "string" && !integrityEnvelope.safeRelativePath(value.path)) diagnostics.push(diagnostic("reference_path_invalid", `${path}.path must be a safe relative path`, { path: `${path}.path` }));
  if ((options.requireHash || value.sha256 !== undefined) && !isSha256(value.sha256)) diagnostics.push(diagnostic("reference_hash_invalid", `${path}.sha256 must be a SHA-256 content hash`, { path: `${path}.sha256` }));
}

function validateReferences(value, path, diagnostics, options = {}) {
  if (!isDenseArray(value)) {
    diagnostics.push(diagnostic("array_invalid", `${path} must be an array`, { path }));
    return;
  }
  const seen = new Set();
  for (let index = 0; index < value.length; index += 1) {
    validateReference(value[index], `${path}[${index}]`, diagnostics, options);
    try {
      const identity = canonical(value[index]);
      if (seen.has(identity)) diagnostics.push(diagnostic("reference_duplicate", `${path} must not contain duplicate references`, { path }));
      seen.add(identity);
    } catch {
      diagnostics.push(diagnostic("reference_not_canonical", `${path}[${index}] is not canonical JSON`, { path: `${path}[${index}]` }));
    }
  }
  try { requireCanonicalForm(value, normalizeReferences(value), path, diagnostics); }
  catch { diagnostics.push(diagnostic("canonical_form_invalid", `${path} cannot be canonically normalized`, { path })); }
}

function verifyClaimSet(claims, label = "claims") {
  const diagnostics = [];
  if (!isDenseArray(claims)) return [diagnostic("claims_invalid", `${label} must be a dense array without extra properties`, { path: label })];
  const seen = new Map();
  for (let index = 0; index < claims.length; index += 1) {
    const path = `${label}[${index}]`;
    const raw = claims[index];
    if (!addShapeDiagnostics(raw, path, CLAIM_FIELDS, CLAIM_REQUIRED, diagnostics)) continue;
    const claim = normalizeClaim(raw);
    requireCanonicalForm(raw, claim, path, diagnostics);
    validateSafeId(claim.claim_id, `${path}.claim_id`, diagnostics);
    validateNonEmptyString(claim.kind, `${path}.kind`, diagnostics);
    validateNonEmptyString(claim.statement, `${path}.statement`, diagnostics);
    if (!Object.prototype.hasOwnProperty.call(AUTHORITY_RANK, claim.authority)) {
      diagnostics.push(diagnostic("claim_authority_invalid", `${path}.authority is not recognized`, { path, claim_id: claim.claim_id, authority: claim.authority }));
    }
    validateNonEmptyString(claim.priority, `${path}.priority`, diagnostics);
    validateNonEmptyString(claim.applicability, `${path}.applicability`, diagnostics);
    if (!CLAIM_STATUSES.has(claim.status)) diagnostics.push(diagnostic("claim_status_invalid", `${path}.status is not recognized`, { path, claim_id: claim.claim_id, status: claim.status }));
    validateReferences(claim.source_refs, `${path}.source_refs`, diagnostics);
    if (isDenseArray(claim.source_refs) && claim.source_refs.length === 0) diagnostics.push(diagnostic("claim_source_missing", "claim must retain at least one source reference", { path, claim_id: claim.claim_id || null }));
    for (const field of ["modality", "polarity"]) {
      if (Object.prototype.hasOwnProperty.call(claim, field)) validateNonEmptyString(claim[field], `${path}.${field}`, diagnostics);
    }
    if (Object.prototype.hasOwnProperty.call(claim, "conditions")) {
      if (!isDenseArray(claim.conditions)) diagnostics.push(diagnostic("claim_conditions_invalid", `${path}.conditions must be a dense array`, { path }));
      else validateStringArray(claim.conditions, `${path}.conditions`, diagnostics);
    }
    if (Object.prototype.hasOwnProperty.call(claim, "quantifiers")) {
      if (addShapeDiagnostics(claim.quantifiers, `${path}.quantifiers`, QUANTIFIER_FIELDS, [], diagnostics)) {
        if (Object.keys(claim.quantifiers).length === 0) diagnostics.push(diagnostic("claim_quantifiers_empty", `${path}.quantifiers must not be empty`, { path }));
        for (const field of ["minimum", "maximum", "exact"]) {
          if (claim.quantifiers[field] !== undefined && (!Number.isFinite(claim.quantifiers[field]) || claim.quantifiers[field] < 0)) diagnostics.push(diagnostic("claim_quantifier_invalid", `${path}.quantifiers.${field} must be a non-negative finite number`, { path: `${path}.quantifiers.${field}` }));
        }
        for (const field of ["unit", "subject"]) if (claim.quantifiers[field] !== undefined) validateNonEmptyString(claim.quantifiers[field], `${path}.quantifiers.${field}`, diagnostics);
        if (claim.quantifiers.exact !== undefined && (claim.quantifiers.minimum !== undefined || claim.quantifiers.maximum !== undefined)) diagnostics.push(diagnostic("claim_quantifier_conflict", `${path}.quantifiers.exact cannot be combined with minimum or maximum`, { path }));
        if (claim.quantifiers.minimum !== undefined && claim.quantifiers.maximum !== undefined && claim.quantifiers.minimum > claim.quantifiers.maximum) diagnostics.push(diagnostic("claim_quantifier_range_invalid", `${path}.quantifiers.minimum cannot exceed maximum`, { path }));
      }
    }
    if (seen.has(claim.claim_id)) {
      const conflict = canonical(semanticClaimView(seen.get(claim.claim_id))) !== canonical(semanticClaimView(claim));
      diagnostics.push(diagnostic(conflict ? "claim_identity_conflict" : "claim_id_duplicate", conflict
        ? "the same claim_id carries different semantics"
        : "claim_id must occur only once", { path, claim_id: claim.claim_id }));
    } else if (claim.claim_id) {
      seen.set(claim.claim_id, claim);
    }
  }
  requireCanonicalCollection(claims, label, normalizeClaim, diagnostics);
  return diagnostics;
}

function verifyDecisions(values, label = "decisions") {
  const diagnostics = [];
  if (!isDenseArray(values)) return [diagnostic("decisions_invalid", `${label} must be a dense array without extra properties`, { path: label })];
  const seen = new Set();
  for (let index = 0; index < values.length; index += 1) {
    const path = `${label}[${index}]`;
    const item = values[index];
    if (!addShapeDiagnostics(item, path, DECISION_FIELDS, ["decision_id", "rationale", "decided_by", "decided_at", "evidence_refs"], diagnostics)) continue;
    requireCanonicalForm(item, normalizeDecision(item), path, diagnostics);
    const id = decisionId(item);
    validateSafeId(item.decision_id, `${path}.decision_id`, diagnostics);
    validateNonEmptyString(item.rationale, `${path}.rationale`, diagnostics);
    validateNonEmptyString(item.decided_by, `${path}.decided_by`, diagnostics);
    if (seen.has(id)) diagnostics.push(diagnostic("decision_id_duplicate", "decision_id must be unique", { path, decision_ref: id }));
    seen.add(id);
    if (!integrityEnvelope.validIsoTimestamp(item.decided_at)) {
      diagnostics.push(diagnostic("decision_time_invalid", `${path}.decided_at must be a canonical ISO-8601 timestamp`, { path: `${path}.decided_at` }));
    }
    validateReferences(item.evidence_refs, `${path}.evidence_refs`, diagnostics, { requireHash: true });
    if (isDenseArray(item.evidence_refs) && item.evidence_refs.length === 0) diagnostics.push(diagnostic("decision_evidence_missing", "decision requires content-bound approval evidence", { path, decision_ref: id }));
  }
  requireCanonicalCollection(values, label, normalizeDecision, diagnostics);
  return diagnostics;
}

function verifyDiscrepancies(values, label = "discrepancies", context = {}) {
  const diagnostics = [];
  if (!isDenseArray(values)) return [diagnostic("discrepancies_invalid", `${label} must be a dense array without extra properties`, { path: label })];
  const seen = new Set();
  for (let index = 0; index < values.length; index += 1) {
    const path = `${label}[${index}]`;
    const raw = values[index];
    if (!addShapeDiagnostics(raw, path, DISCREPANCY_FIELDS, [...DISCREPANCY_FIELDS], diagnostics)) continue;
    const item = normalizeDiscrepancy(raw);
    requireCanonicalForm(raw, item, path, diagnostics);
    validateSafeId(item.discrepancy_id, `${path}.discrepancy_id`, diagnostics);
    if (seen.has(item.discrepancy_id)) diagnostics.push(diagnostic("discrepancy_id_duplicate", "discrepancy_id must be unique", { path, discrepancy_id: item.discrepancy_id }));
    seen.add(item.discrepancy_id);
    const claimIds = validateStringArray(item.claim_ids, `${path}.claim_ids`, diagnostics, { minItems: 1, safeIds: true });
    for (const claim of claimIds) {
      if (context.claimIds && !context.claimIds.has(claim)) diagnostics.push(diagnostic("discrepancy_claim_unknown", "discrepancy references an unknown claim", { path, discrepancy_id: item.discrepancy_id, claim_id: claim }));
    }
    validateNonEmptyString(item.conflict_type, `${path}.conflict_type`, diagnostics);
    if (addShapeDiagnostics(item.asserted_by, `${path}.asserted_by`, ASSERTED_BY_FIELDS, [...ASSERTED_BY_FIELDS], diagnostics)) {
      validateSafeId(item.asserted_by.component_id, `${path}.asserted_by.component_id`, diagnostics);
      validateSafeId(item.asserted_by.stage_id, `${path}.asserted_by.stage_id`, diagnostics);
    }
    validateReferences(item.evidence_refs, `${path}.evidence_refs`, diagnostics, { requireHash: true });
    if (isDenseArray(item.evidence_refs) && item.evidence_refs.length === 0) diagnostics.push(diagnostic("discrepancy_evidence_missing", "discrepancy must cite content-bound counterevidence", { path, discrepancy_id: item.discrepancy_id }));
    validateSafeId(item.owner, `${path}.owner`, diagnostics);
    if (!new Set(["open", "resolved"]).has(item.status)) diagnostics.push(diagnostic("discrepancy_status_invalid", "discrepancy status must be open or resolved", { path, discrepancy_id: item.discrepancy_id }));
    if (item.status === "open") {
      if (item.resolution !== null) diagnostics.push(diagnostic("open_discrepancy_has_resolution", "an open discrepancy cannot have a resolution", { path, discrepancy_id: item.discrepancy_id }));
    } else if (item.status === "resolved") {
      if (!addShapeDiagnostics(item.resolution, `${path}.resolution`, RESOLUTION_FIELDS, ["basis", "rationale"], diagnostics)) continue;
      if (!new Set(["authoritative_source", "observed_evidence", "decision"]).has(item.resolution.basis)) diagnostics.push(diagnostic("discrepancy_resolution_invalid", "resolution basis is unsupported", { path, discrepancy_id: item.discrepancy_id }));
      validateNonEmptyString(item.resolution.rationale, `${path}.resolution.rationale`, diagnostics);
      if (item.resolution.basis === "decision") {
        validateSafeId(item.resolution.decision_ref, `${path}.resolution.decision_ref`, diagnostics);
        if (context.decisionIds && !context.decisionIds.has(item.resolution.decision_ref)) diagnostics.push(diagnostic("decision_ref_unknown", "discrepancy resolution references an unknown decision", { path, discrepancy_id: item.discrepancy_id, decision_ref: item.resolution.decision_ref }));
      }
      if (item.resolution.basis !== "decision" && item.resolution.decision_ref != null) diagnostics.push(diagnostic("discrepancy_resolution_decision_unexpected", "decision_ref is only valid for a decision resolution", { path, discrepancy_id: item.discrepancy_id }));
      if (item.resolution.evidence_refs !== undefined) validateReferences(item.resolution.evidence_refs, `${path}.resolution.evidence_refs`, diagnostics, { requireHash: true });
      if (new Set(["authoritative_source", "observed_evidence"]).has(item.resolution.basis)
          && (!isDenseArray(item.resolution.evidence_refs) || item.resolution.evidence_refs.length === 0)) {
        diagnostics.push(diagnostic("resolution_evidence_missing", "source- or evidence-based resolution requires content-bound evidence", { path, discrepancy_id: item.discrepancy_id }));
      }
    }
  }
  requireCanonicalCollection(values, label, normalizeDiscrepancy, diagnostics);
  return diagnostics;
}

function mergeDiscrepancies(...groups) {
  const merged = new Map();
  for (const raw of groups.flat()) {
    const item = normalizeDiscrepancy(raw);
    if (isPlainObject(item) && item.discrepancy_id) merged.set(item.discrepancy_id, item);
  }
  return sortCanonical([...merged.values()]);
}

function verifySourceBundle(bundle, diagnostics) {
  if (!addShapeDiagnostics(bundle, "capsule.source_bundle", SOURCE_BUNDLE_FIELDS, [...SOURCE_BUNDLE_FIELDS], diagnostics)) return;
  if (bundle.schema_version !== SOURCE_BUNDLE_SCHEMA) diagnostics.push(diagnostic("source_bundle_schema_invalid", `source bundle schema must be ${SOURCE_BUNDLE_SCHEMA}`));
  if (!isDenseArray(bundle.artifacts)) diagnostics.push(diagnostic("source_bundle_artifacts_invalid", "source bundle artifacts must be a dense array"));
  else {
    requireCanonicalCollection(bundle.artifacts, "capsule.source_bundle.artifacts", normalizeSourceArtifact, diagnostics);
    const locators = new Set();
    for (let index = 0; index < bundle.artifacts.length; index += 1) {
      const artifact = bundle.artifacts[index];
      validateReference(artifact, `capsule.source_bundle.artifacts[${index}]`, diagnostics, { sourceArtifact: true, requireHash: true });
      if (!isPlainObject(artifact)) continue;
      for (const field of ["artifact_id", "path", "uri"]) {
        if (typeof artifact[field] !== "string" || !artifact[field]) continue;
        const key = `${field}:${artifact[field]}`;
        if (locators.has(key)) diagnostics.push(diagnostic("source_artifact_duplicate", "source bundle artifact locators must be unique", { path: `capsule.source_bundle.artifacts[${index}].${field}` }));
        locators.add(key);
      }
    }
  }
  if (!isSha256(bundle.bundle_hash) || !hashMatches(bundle, "bundle_hash")) diagnostics.push(diagnostic("source_bundle_hash_invalid", "source bundle hash does not match its contents"));
}

function verifyClaimSourceBindings(claims, bundle, label) {
  const diagnostics = [];
  const artifacts = isPlainObject(bundle) && isDenseArray(bundle.artifacts)
    ? bundle.artifacts.filter(isPlainObject)
    : [];
  for (let claimIndex = 0; claimIndex < (isDenseArray(claims) ? claims.length : 0); claimIndex += 1) {
    const claim = claims[claimIndex];
    if (!isPlainObject(claim) || !Object.prototype.hasOwnProperty.call(AUTHORITY_RANK, claim.authority)) continue;
    const contentBound = AUTHORITY_RANK[claim.authority] >= AUTHORITY_RANK.captured;
    const refs = isDenseArray(claim.source_refs) ? claim.source_refs : [];
    const resolvedRefs = new Set();
    if (contentBound && artifacts.length === 0) diagnostics.push(diagnostic("source_bundle_empty", "captured or higher-authority claims require a content-bound source bundle", { path: `${label}[${claimIndex}]`, claim_id: claim.claim_id || null }));
    for (let refIndex = 0; refIndex < refs.length; refIndex += 1) {
      const ref = refs[refIndex];
      if (!isPlainObject(ref)) continue;
      const path = `${label}[${claimIndex}].source_refs[${refIndex}]`;
      if (contentBound && !isSha256(ref.sha256)) diagnostics.push(diagnostic("claim_source_hash_missing", "captured or higher-authority claim sources require a SHA-256 hash", { path, claim_id: claim.claim_id || null }));
      const locatorFields = referenceLocatorFields(ref);
      const match = sourceArtifactForReference(ref, bundle);
      if (!match) {
        if (contentBound) diagnostics.push(diagnostic("claim_source_unknown", "claim source is not present in the sealed source bundle", { path, claim_id: claim.claim_id || null }));
        continue;
      }
      const canonicalField = typeof match.artifact_id === "string" && match.artifact_id
        ? "artifact_id"
        : typeof match.path === "string" && match.path ? "path" : "uri";
      if (locatorFields.length !== 1 || locatorFields[0] !== canonicalField) diagnostics.push(diagnostic("claim_source_locator_noncanonical", "claim source must use the source artifact's canonical locator", { path, claim_id: claim.claim_id || null }));
      for (const [field, code, description] of [
        ["revision", "claim_source_revision_mismatch", "revision"],
        ["kind", "claim_source_kind_mismatch", "kind"],
        ["sha256", "claim_source_hash_mismatch", "hash"]
      ]) {
        const refHas = Object.prototype.hasOwnProperty.call(ref, field);
        const artifactHas = Object.prototype.hasOwnProperty.call(match, field);
        if (refHas !== artifactHas || refHas && ref[field] !== match[field]) {
          diagnostics.push(diagnostic(code, `claim source ${description} does not match its sealed source artifact`, { path, claim_id: claim.claim_id || null }));
        }
      }
      const artifactIndex = artifacts.indexOf(match);
      const resolvedIdentity = canonical({
        artifact_index: artifactIndex,
        locator: ref.locator || null,
        revision: ref.revision || match.revision || null,
        sha256: ref.sha256 || null
      });
      if (resolvedRefs.has(resolvedIdentity)) diagnostics.push(diagnostic("claim_source_alias_duplicate", "multiple claim references resolve to the same source artifact location", { path, claim_id: claim.claim_id || null }));
      resolvedRefs.add(resolvedIdentity);
    }
  }
  return diagnostics;
}

function verifyHistory(history, diagnostics) {
  if (!isDenseArray(history)) {
    diagnostics.push(diagnostic("history_invalid", "capsule.history must be an array"));
    return;
  }
  let previousHead = null;
  for (let index = 0; index < history.length; index += 1) {
    const path = `capsule.history[${index}]`;
    const item = history[index];
    if (!addShapeDiagnostics(item, path, HISTORY_FIELDS, [...HISTORY_FIELDS], diagnostics)) continue;
    requireCanonicalForm(item, normalizeHistoryEntry(item), path, diagnostics);
    validateSafeId(item.component_id, `${path}.component_id`, diagnostics);
    validateSafeId(item.stage_id, `${path}.stage_id`, diagnostics);
    for (const field of ["input_semantic_head", "transition_hash", "verification_hash"]) {
      if (!isSha256(item[field])) diagnostics.push(diagnostic("history_hash_invalid", `${path}.${field} must be a SHA-256 hash`, { path: `${path}.${field}` }));
    }
    if (previousHead && item.input_semantic_head === previousHead) {
      // A transition hash is not the next semantic head, so equality here is a useful
      // indication of accidental history duplication rather than a chain rule.
      diagnostics.push(diagnostic("history_entry_duplicate", `${path} duplicates the preceding transition identity`, { path }));
    }
    previousHead = item.input_semantic_head;
  }
}

function verifyCapsuleUnchecked(capsule) {
  const diagnostics = [];
  if (!addShapeDiagnostics(capsule, "capsule", CAPSULE_FIELDS, CAPSULE_REQUIRED, diagnostics)) return { ok: false, diagnostics };
  if (capsule.schema_version !== CAPSULE_SCHEMA || capsule.schema_revision !== 1) diagnostics.push(diagnostic("capsule_schema_invalid", "semantic capsule schema is unsupported"));
  if (capsule.protocol_version !== PROTOCOL_VERSION) diagnostics.push(diagnostic("capsule_protocol_unsupported", "semantic capsule protocol version is unsupported", { protocol_version: capsule.protocol_version || null }));
  if (capsule.protocol_fingerprint !== PROTOCOL_FINGERPRINT) diagnostics.push(diagnostic("capsule_protocol_fingerprint_mismatch", "semantic capsule ruleset fingerprint is unsupported", { protocol_fingerprint: capsule.protocol_fingerprint || null }));
  validateSafeId(capsule.request_id, "capsule.request_id", diagnostics);
  if (!new Set(["orchestrated", "standalone_bootstrap", "imported"]).has(capsule.root_origin)) diagnostics.push(diagnostic("root_origin_invalid", "root_origin is unsupported"));
  if (!Object.prototype.hasOwnProperty.call(CLOSURE_SCOPE_RANK, capsule.closure_scope)) diagnostics.push(diagnostic("closure_scope_invalid", "closure_scope must be global, local, or partial"));
  if (capsule.closure_scope === "global" && capsule.root_origin !== "orchestrated") diagnostics.push(diagnostic("global_scope_origin_invalid", "global semantic closure requires an orchestrated root"));
  if (!isSha256(capsule.semantic_head) || !hashMatches(capsule, "semantic_head")) diagnostics.push(diagnostic("semantic_head_invalid", "semantic capsule hash does not match its contents"));
  verifySourceBundle(capsule.source_bundle, diagnostics);
  diagnostics.push(...verifyClaimSet(capsule.claims, "capsule.claims"));
  diagnostics.push(...verifyClaimSourceBindings(capsule.claims, capsule.source_bundle, "capsule.claims"));
  if (!isDenseArray(capsule.claims) || capsule.claims.length === 0) diagnostics.push(diagnostic("root_claims_empty", "semantic capsule contains no claims"));
  diagnostics.push(...verifyDecisions(capsule.decisions, "capsule.decisions"));
  const claimIds = new Set(isDenseArray(capsule.claims) ? capsule.claims.filter(isPlainObject).map(item => normalizedId(item.claim_id)).filter(Boolean) : []);
  const decisionIds = new Set(isDenseArray(capsule.decisions) ? capsule.decisions.map(decisionId).filter(Boolean) : []);
  diagnostics.push(...verifyDiscrepancies(capsule.discrepancies, "capsule.discrepancies", { claimIds, decisionIds }));
  verifyHistory(capsule.history, diagnostics);
  if (addShapeDiagnostics(capsule.policy, "capsule.policy", POLICY_FIELDS, [...POLICY_FIELDS], diagnostics)) {
    for (const field of POLICY_FIELDS) {
      if (capsule.policy[field] !== true) diagnostics.push(diagnostic("policy_relaxed", `capsule.policy.${field} must remain enabled`, { field }));
    }
  }
  const capabilities = validateStringArray(capsule.required_capabilities, "capsule.required_capabilities", diagnostics);
  const capabilitySet = new Set(capabilities.filter(item => typeof item === "string"));
  if (capabilities.length !== REQUIRED_CAPABILITIES.length
      || capabilitySet.size !== REQUIRED_CAPABILITIES.length
      || REQUIRED_CAPABILITIES.some(item => !capabilitySet.has(item))) {
    diagnostics.push(diagnostic("required_capabilities_invalid", "semantic capsule required capabilities do not match the protocol"));
  }
  if (isDenseArray(capsule.required_capabilities)) requireCanonicalForm(
    capsule.required_capabilities,
    [...REQUIRED_CAPABILITIES],
    "capsule.required_capabilities",
    diagnostics
  );
  return { ok: diagnostics.every(item => !item.blocking), diagnostics };
}

function verifyCapsule(capsule) {
  try {
    return verifyCapsuleUnchecked(capsule);
  } catch {
    return {
      ok: false,
      diagnostics: [diagnostic(
        "capsule_input_invalid",
        "semantic capsule input cannot be represented as a canonical contract"
      )]
    };
  }
}

function transitionEnvelope(options = {}) {
  const allowed = new Set([
    "capsule", "request_id", "component_id", "stage_id", "input_semantic_head", "closure_scope",
    "records", "output_claims", "created_records", "decisions", "discrepancies", "artifact_refs", "artifact_bindings"
  ]);
  assertBuilderOptions(options, allowed, "transitionEnvelope");
  const capsule = isPlainObject(options.capsule) ? options.capsule : {};
  return seal({
    schema_version: TRANSITION_SCHEMA,
    schema_revision: 1,
    protocol_version: PROTOCOL_VERSION,
    protocol_fingerprint: PROTOCOL_FINGERPRINT,
    request_id: normalizedId(options.request_id !== undefined ? options.request_id : capsule.request_id),
    component_id: normalizedId(options.component_id),
    stage_id: normalizedId(options.stage_id),
    input_semantic_head: normalizedId(options.input_semantic_head || capsule.semantic_head),
    closure_scope: options.closure_scope !== undefined
      ? normalizedId(options.closure_scope)
      : capsule.closure_scope !== undefined ? normalizedId(capsule.closure_scope) : "local",
    records: normalizeArrayOption(options.records, normalizeTransitionRecord),
    output_claims: normalizeArrayOption(options.output_claims, value => normalizeClaimAgainstBundle(value, capsule.source_bundle)),
    created_records: normalizeArrayOption(options.created_records, normalizeCreatedRecord),
    decisions: normalizeArrayOption(options.decisions, normalizeDecision),
    discrepancies: normalizeArrayOption(options.discrepancies, normalizeDiscrepancy),
    artifact_refs: options.artifact_refs === undefined
      ? [] : isDenseArray(options.artifact_refs) ? sortedStrings(options.artifact_refs) : options.artifact_refs,
    artifact_bindings: options.artifact_bindings === undefined
      ? [] : isDenseArray(options.artifact_bindings) ? normalizeReferences(options.artifact_bindings) : options.artifact_bindings,
    transition_hash: null
  }, "transition_hash");
}

function createTransition(capsule, options = {}) {
  const transition = transitionEnvelope({ ...options, capsule });
  const verification = verifyTransition(capsule, transition);
  if (!verification.ok) throw contractError("semantic_transition_invalid", "semantic transition is invalid", verification.diagnostics);
  return transition;
}

function discrepancyIdentity(value) {
  if (!isPlainObject(value)) return null;
  return Object.fromEntries(
    ["discrepancy_id", "claim_ids", "conflict_type", "asserted_by", "owner"]
      .filter(field => Object.prototype.hasOwnProperty.call(value, field))
      .map(field => [field, value[field]])
  );
}

function verifyTransitionUnchecked(capsule, transition, options = {}) {
  const diagnostics = [...verifyCapsule(capsule).diagnostics];
  if (!isPlainObject(options)) diagnostics.push(diagnostic("verification_options_invalid", "verification options must be a plain object"));
  else {
    for (const field of Object.keys(options).sort(compareText)) {
      if (!new Set(["evidence_status", "projection_status"]).has(field)) diagnostics.push(diagnostic("verification_option_unknown", `verification option ${field} is not allowed`, { field }));
    }
  }
  if (!addShapeDiagnostics(transition, "transition", TRANSITION_FIELDS, TRANSITION_REQUIRED, diagnostics)) return buildVerification(capsule, transition, diagnostics, options);
  if (transition.schema_version !== TRANSITION_SCHEMA || transition.schema_revision !== 1) diagnostics.push(diagnostic("transition_schema_invalid", "semantic transition schema is unsupported"));
  if (transition.protocol_version !== PROTOCOL_VERSION) diagnostics.push(diagnostic("transition_protocol_unsupported", "semantic transition protocol version is unsupported"));
  if (transition.protocol_fingerprint !== PROTOCOL_FINGERPRINT) diagnostics.push(diagnostic("transition_protocol_fingerprint_mismatch", "semantic transition ruleset fingerprint is unsupported"));
  validateSafeId(transition.request_id, "transition.request_id", diagnostics);
  if (!isPlainObject(capsule) || transition.request_id !== capsule.request_id) diagnostics.push(diagnostic("transition_request_mismatch", "transition request identity does not match its semantic capsule"));
  validateSafeId(transition.component_id, "transition.component_id", diagnostics);
  validateSafeId(transition.stage_id, "transition.stage_id", diagnostics);
  if (!isPlainObject(capsule) || transition.input_semantic_head !== capsule.semantic_head) diagnostics.push(diagnostic("transition_input_stale", "transition is not bound to the current semantic head"));
  if (!Object.prototype.hasOwnProperty.call(CLOSURE_SCOPE_RANK, transition.closure_scope)) diagnostics.push(diagnostic("transition_closure_scope_invalid", "transition closure_scope must be global, local, or partial"));
  else if (isPlainObject(capsule) && Object.prototype.hasOwnProperty.call(CLOSURE_SCOPE_RANK, capsule.closure_scope) && CLOSURE_SCOPE_RANK[transition.closure_scope] > CLOSURE_SCOPE_RANK[capsule.closure_scope]) diagnostics.push(diagnostic("closure_scope_escalation", "a stage cannot promote knowledge to a broader closure scope"));
  if (!isSha256(transition.transition_hash) || !hashMatches(transition, "transition_hash")) diagnostics.push(diagnostic("transition_hash_invalid", "transition hash does not match its contents"));

  diagnostics.push(...verifyClaimSet(transition.output_claims, "transition.output_claims"));
  diagnostics.push(...verifyClaimSourceBindings(transition.output_claims, capsule && capsule.source_bundle, "transition.output_claims"));
  diagnostics.push(...verifyDecisions(transition.decisions, "transition.decisions"));
  validateArtifactRefs(transition.artifact_refs, "transition.artifact_refs", diagnostics);
  const declaredArtifactRefs = new Set(isDenseArray(transition.artifact_refs)
    ? transition.artifact_refs.filter(value => typeof value === "string") : []);
  if (isDenseArray(transition.artifact_refs)) requireCanonicalForm(
    transition.artifact_refs,
    sortedStrings(transition.artifact_refs),
    "transition.artifact_refs",
    diagnostics
  );
  validateArtifactBindings(transition.artifact_bindings, transition.artifact_refs, "transition.artifact_bindings", diagnostics);

  const inputClaims = new Map((isDenseArray(capsule && capsule.claims) ? capsule.claims : [])
    .filter(isPlainObject)
    .map(normalizeClaim)
    .filter(claim => !new Set(["rejected", "not_applicable"]).has(claim.status))
    .map(claim => [claim.claim_id, claim]));
  const outputClaims = new Map((isDenseArray(transition.output_claims) ? transition.output_claims : [])
    .filter(isPlainObject).map(normalizeClaim).map(claim => [claim.claim_id, claim]));
  for (const [outputId, outputClaim] of outputClaims) {
    if (new Set(["rejected", "not_applicable"]).has(outputClaim.status)) diagnostics.push(diagnostic("transition_output_status_invalid", "terminal claims must not appear in active transition output", { output_claim_id: outputId, status: outputClaim.status }));
  }
  const capsuleDecisions = isDenseArray(capsule && capsule.decisions) ? capsule.decisions : [];
  const transitionDecisions = isDenseArray(transition.decisions) ? transition.decisions : [];
  const decisionIds = new Set([...capsuleDecisions, ...transitionDecisions].map(decisionId).filter(Boolean));
  const capsuleDecisionIds = new Set(capsuleDecisions.map(decisionId).filter(Boolean));
  for (const decision of transitionDecisions) {
    if (capsuleDecisionIds.has(decisionId(decision))) diagnostics.push(diagnostic("decision_id_duplicate", "transition decision_id already exists in the capsule", { decision_ref: decisionId(decision) }));
  }

  const records = isDenseArray(transition.records) ? transition.records : [];
  if (!isDenseArray(transition.records)) diagnostics.push(diagnostic("records_invalid", "transition.records must be a dense array"));
  const recordsByInput = new Map();
  const outputSources = new Map();
  for (let index = 0; index < records.length; index += 1) {
    const path = `transition.records[${index}]`;
    const raw = records[index];
    if (!addShapeDiagnostics(raw, path, RECORD_FIELDS, ["input_claim_id", "disposition", "output_claim_ids", "rationale"], diagnostics)) continue;
    const record = normalizeTransitionRecord(raw);
    requireCanonicalForm(raw, record, path, diagnostics);
    validateSafeId(record.input_claim_id, `${path}.input_claim_id`, diagnostics);
    validateNonEmptyString(record.rationale, `${path}.rationale`, diagnostics);
    const outputIds = validateStringArray(record.output_claim_ids, `${path}.output_claim_ids`, diagnostics, { safeIds: true });
    if (!inputClaims.has(record.input_claim_id)) diagnostics.push(diagnostic("transition_input_claim_unknown", "transition references an unknown input claim", { path, claim_id: record.input_claim_id || null }));
    if (recordsByInput.has(record.input_claim_id)) diagnostics.push(diagnostic("transition_input_claim_duplicate", "input claim has more than one disposition", { path, claim_id: record.input_claim_id }));
    recordsByInput.set(record.input_claim_id, record);
    if (!DISPOSITIONS.has(record.disposition)) diagnostics.push(diagnostic("transition_disposition_invalid", "claim disposition is unsupported", { path, claim_id: record.input_claim_id, disposition: record.disposition || null }));
    if (record.decision_ref != null) validateSafeId(record.decision_ref, `${path}.decision_ref`, diagnostics);
    if (record.decision_ref && !decisionIds.has(record.decision_ref)) diagnostics.push(diagnostic("decision_ref_unknown", "transition record references an unknown decision", { path, claim_id: record.input_claim_id, decision_ref: record.decision_ref }));
    if (DECISION_REQUIRED_DISPOSITIONS.has(record.disposition) && !record.decision_ref) diagnostics.push(diagnostic("semantic_change_without_decision", `${record.disposition} requires an evidence-bound explicit decision`, { path, claim_id: record.input_claim_id, disposition: record.disposition }));
    if (record.artifact_refs !== undefined) {
      const artifactRefs = validateArtifactRefs(record.artifact_refs, `${path}.artifact_refs`, diagnostics);
      for (const artifactRef of artifactRefs) {
        if (typeof artifactRef === "string" && !declaredArtifactRefs.has(artifactRef)) diagnostics.push(diagnostic(
          "artifact_ref_unbound",
          "transition record artifact_refs must be declared in the hash-bound transition artifact manifest",
          { path: `${path}.artifact_refs`, value: artifactRef }
        ));
      }
    }
    for (const outputId of outputIds) {
      if (!outputClaims.has(outputId)) diagnostics.push(diagnostic("transition_output_claim_missing", "record references a missing output claim", { path, claim_id: record.input_claim_id, output_claim_id: outputId }));
      if (!outputSources.has(outputId)) outputSources.set(outputId, []);
      outputSources.get(outputId).push(record.input_claim_id);
    }
    if (new Set(["preserved", "refined", "merged"]).has(record.disposition) && outputIds.length !== 1) diagnostics.push(diagnostic("transition_mapping_invalid", `${record.disposition} requires exactly one output claim`, { path, claim_id: record.input_claim_id }));
    if (record.disposition === "split" && outputIds.length < 2) diagnostics.push(diagnostic("transition_mapping_invalid", "split requires at least two output claims", { path, claim_id: record.input_claim_id }));
    if (TERMINAL_DISPOSITIONS.has(record.disposition) && outputIds.length) diagnostics.push(diagnostic("terminal_disposition_has_output", "rejected or not_applicable claims cannot remain active", { path, claim_id: record.input_claim_id }));
    if (RETAINED_DISPOSITIONS.has(record.disposition)) {
      if (outputIds.length !== 1 || outputIds[0] !== record.input_claim_id) diagnostics.push(diagnostic("retained_claim_identity_changed", `${record.disposition} claim must retain exactly the same claim_id`, { path, claim_id: record.input_claim_id }));
      else if (inputClaims.has(record.input_claim_id) && outputClaims.has(record.input_claim_id) && canonical(semanticClaimView(inputClaims.get(record.input_claim_id))) !== canonical(semanticClaimView(outputClaims.get(record.input_claim_id)))) diagnostics.push(diagnostic("retained_claim_semantics_changed", `${record.disposition} claim changed semantic fields`, { path, claim_id: record.input_claim_id }));
    }
    if (TERMINAL_DISPOSITIONS.has(record.disposition) && inputClaims.has(record.input_claim_id)
        && AUTHORITY_RANK[inputClaims.get(record.input_claim_id).authority] >= AUTHORITY_RANK.authoritative
        && !record.decision_ref) {
      diagnostics.push(diagnostic("authoritative_terminal_without_decision", "terminating an authoritative claim requires an explicit decision", { path, claim_id: record.input_claim_id }));
    }
  }
  requireCanonicalCollection(records, "transition.records", normalizeTransitionRecord, diagnostics);
  for (const inputId of inputClaims.keys()) {
    if (!recordsByInput.has(inputId)) diagnostics.push(diagnostic("silent_claim_drop", "input claim has no explicit disposition", { claim_id: inputId }));
  }
  for (const [outputId, sources] of outputSources) {
    const sourceRecords = sources.map(source => recordsByInput.get(source)).filter(Boolean);
    if (sources.length > 1 && sourceRecords.some(record => record.disposition !== "merged")) diagnostics.push(diagnostic("ambiguous_output_provenance", "an output with multiple source claims requires merged dispositions", { output_claim_id: outputId }));
    if (sourceRecords.some(record => record.disposition === "merged") && sources.length < 2) diagnostics.push(diagnostic("merge_source_missing", "merged output requires at least two source claims", { output_claim_id: outputId }));
  }

  const created = isDenseArray(transition.created_records) ? transition.created_records : [];
  if (!isDenseArray(transition.created_records)) diagnostics.push(diagnostic("created_records_invalid", "transition.created_records must be a dense array"));
  const createdByOutput = new Map();
  for (let index = 0; index < created.length; index += 1) {
    const path = `transition.created_records[${index}]`;
    const raw = created[index];
    if (!addShapeDiagnostics(raw, path, CREATED_RECORD_FIELDS, ["output_claim_id", "source_claim_ids", "rationale"], diagnostics)) continue;
    const item = normalizeCreatedRecord(raw);
    requireCanonicalForm(raw, item, path, diagnostics);
    validateSafeId(item.output_claim_id, `${path}.output_claim_id`, diagnostics);
    validateNonEmptyString(item.rationale, `${path}.rationale`, diagnostics);
    const sources = validateStringArray(item.source_claim_ids, `${path}.source_claim_ids`, diagnostics, { safeIds: true });
    if (createdByOutput.has(item.output_claim_id)) diagnostics.push(diagnostic("created_claim_duplicate", "created claim has duplicate provenance records", { path, output_claim_id: item.output_claim_id }));
    createdByOutput.set(item.output_claim_id, item);
    if (!outputClaims.has(item.output_claim_id)) diagnostics.push(diagnostic("created_output_missing", "created record references a missing output claim", { path, output_claim_id: item.output_claim_id }));
    if (outputSources.has(item.output_claim_id)) diagnostics.push(diagnostic("output_provenance_ambiguous", "output claim cannot be both transformed and independently created", { path, output_claim_id: item.output_claim_id }));
    if (!sources.length && !item.decision_ref) diagnostics.push(diagnostic("created_claim_unjustified", "new claim requires source_claim_ids or a decision_ref", { path, output_claim_id: item.output_claim_id }));
    for (const source of sources) if (!inputClaims.has(source)) diagnostics.push(diagnostic("created_claim_source_unknown", "created claim references an unknown source claim", { path, output_claim_id: item.output_claim_id, claim_id: source }));
    if (item.decision_ref != null) validateSafeId(item.decision_ref, `${path}.decision_ref`, diagnostics);
    if (item.decision_ref && !decisionIds.has(item.decision_ref)) diagnostics.push(diagnostic("decision_ref_unknown", "created claim references an unknown decision", { path, output_claim_id: item.output_claim_id, decision_ref: item.decision_ref }));
    if (outputClaims.has(item.output_claim_id)
        && AUTHORITY_RANK[outputClaims.get(item.output_claim_id).authority] >= AUTHORITY_RANK.captured
        && !item.decision_ref) {
      diagnostics.push(diagnostic("created_claim_decision_missing", "new captured or higher-authority claim requires an evidence-bound explicit decision", { path, output_claim_id: item.output_claim_id }));
    }
    if (item.artifact_refs !== undefined) {
      const artifactRefs = validateArtifactRefs(item.artifact_refs, `${path}.artifact_refs`, diagnostics);
      for (const artifactRef of artifactRefs) {
        if (typeof artifactRef === "string" && !declaredArtifactRefs.has(artifactRef)) diagnostics.push(diagnostic(
          "artifact_ref_unbound",
          "created-record artifact_refs must be declared in the hash-bound transition artifact manifest",
          { path: `${path}.artifact_refs`, value: artifactRef }
        ));
      }
    }
  }
  requireCanonicalCollection(created, "transition.created_records", normalizeCreatedRecord, diagnostics);
  for (const outputId of outputClaims.keys()) {
    if (!outputSources.has(outputId) && !createdByOutput.has(outputId)) diagnostics.push(diagnostic("orphan_output_claim", "output claim has no transformation or creation provenance", { output_claim_id: outputId }));
  }

  for (const [outputId, outputClaim] of outputClaims) {
    const mappedSources = (outputSources.get(outputId) || []).map(id => inputClaims.get(id)).filter(Boolean);
    const createdRecord = createdByOutput.get(outputId);
    const createdSources = (createdRecord && createdRecord.source_claim_ids || []).map(id => inputClaims.get(id)).filter(Boolean);
    const sources = [...mappedSources, ...createdSources];
    const ranks = sources.map(claim => AUTHORITY_RANK[claim.authority]).filter(Number.isInteger);
    const maxAuthority = ranks.length ? Math.max(...ranks) : null;
    const outputAuthority = AUTHORITY_RANK[outputClaim.authority];
    const mappedDecision = (outputSources.get(outputId) || []).some(id => Boolean(recordsByInput.get(id) && recordsByInput.get(id).decision_ref));
    const hasDecision = mappedDecision || Boolean(createdRecord && createdRecord.decision_ref);
    if (new Set(ranks).size > 1 && !hasDecision) diagnostics.push(diagnostic("mixed_authority_without_decision", "combining claims with different authority requires an explicit decision", { output_claim_id: outputId }));
    if (maxAuthority !== null && outputAuthority !== maxAuthority && !hasDecision) diagnostics.push(diagnostic("silent_authority_change", "output claim authority differs from its sources without an explicit decision", { output_claim_id: outputId, authority: outputClaim.authority }));
    if (maxAuthority === null && Number.isInteger(outputAuthority) && !hasDecision) diagnostics.push(diagnostic("silent_authority_change", "created claim has no source authority or explicit decision", { output_claim_id: outputId, authority: outputClaim.authority }));
  }

  const allClaimIds = new Set([...inputClaims.keys(), ...outputClaims.keys()]);
  diagnostics.push(...verifyDiscrepancies(transition.discrepancies, "transition.discrepancies", { claimIds: allClaimIds, decisionIds }));
  const capsuleDiscrepancies = new Map((isDenseArray(capsule && capsule.discrepancies) ? capsule.discrepancies : [])
    .filter(item => isPlainObject(item) && typeof item.discrepancy_id === "string" && item.discrepancy_id)
    .map(item => [item.discrepancy_id, item]));
  for (const item of isDenseArray(transition.discrepancies) ? transition.discrepancies.filter(isPlainObject) : []) {
    const previous = capsuleDiscrepancies.get(item.discrepancy_id);
    if (!previous) continue;
    if (canonical(discrepancyIdentity(previous)) !== canonical(discrepancyIdentity(item))) diagnostics.push(diagnostic("discrepancy_identity_changed", "a discrepancy update cannot change its semantic identity", { discrepancy_id: item.discrepancy_id }));
    if (previous.status === "resolved" && item.status !== "resolved") diagnostics.push(diagnostic("discrepancy_reopened", "a resolved discrepancy cannot be reopened", { discrepancy_id: item.discrepancy_id }));
  }
  for (const [inputId, record] of recordsByInput) {
    if (record.disposition === "conflicted") {
      const allDiscrepancies = mergeDiscrepancies(capsule && capsule.discrepancies || [], transition.discrepancies || []);
      if (!allDiscrepancies.some(item => item.status === "open" && item.claim_ids.includes(inputId))) diagnostics.push(diagnostic("conflicted_claim_discrepancy_missing", "conflicted claim requires an open discrepancy", { claim_id: inputId }));
    }
  }
  return buildVerification(capsule, transition, diagnostics, options);
}

function verifyTransition(capsule, transition, options = {}) {
  try {
    return verifyTransitionUnchecked(capsule, transition, options);
  } catch {
    // Verifiers are an untrusted-input boundary. If a hostile value cannot even
    // participate in canonical JSON (for example undefined, Infinity, a cycle,
    // or a throwing accessor), return a well-formed blocked report rather than
    // propagating a serialization exception.
    return buildVerification(null, null, [diagnostic(
      "verification_input_invalid",
      "semantic verification input cannot be represented as a canonical contract"
    )]);
  }
}

function buildVerification(capsule, transition, diagnostics, options = {}) {
  const verificationOptions = isPlainObject(options) ? options : {};
  const evidenceStatus = "not_assessed";
  const projectionStatus = "not_assessed";
  if (verificationOptions.evidence_status !== undefined && !EVIDENCE_STATUSES.has(String(verificationOptions.evidence_status))) diagnostics.push(diagnostic("evidence_status_invalid", "evidence_status is unsupported"));
  if (verificationOptions.projection_status !== undefined && !PROJECTION_STATUSES.has(String(verificationOptions.projection_status))) diagnostics.push(diagnostic("projection_status_invalid", "projection_status is unsupported"));
  if (EVIDENCE_STATUSES.has(String(verificationOptions.evidence_status)) && verificationOptions.evidence_status !== "not_assessed") diagnostics.push(diagnostic(
    "evidence_status_unbound",
    "caller-supplied evidence status is advisory until an identity-bound Gate result is consumed",
    {},
    false
  ));
  if (PROJECTION_STATUSES.has(String(verificationOptions.projection_status)) && verificationOptions.projection_status !== "not_assessed") diagnostics.push(diagnostic(
    "projection_status_unbound",
    "caller-supplied projection status is advisory until an identity-bound Gate result is consumed",
    {},
    false
  ));
  const reportDiagnostics = normalizeDiagnostics(diagnostics);
  const blocking = reportDiagnostics.filter(item => item.blocking);
  const records = isDenseArray(transition && transition.records) ? transition.records : [];
  const unresolvedRecords = records.filter(record => isPlainObject(record) && !CLOSED_DISPOSITIONS.has(record.disposition));
  const deferredClaims = (isDenseArray(transition && transition.output_claims) ? transition.output_claims : [])
    .filter(claim => isPlainObject(claim) && claim.status === "deferred");
  const closureUnresolved = unresolvedRecords.length > 0 || deferredClaims.length > 0;
  const discrepancies = mergeDiscrepancies(capsule && capsule.discrepancies || [], transition && transition.discrepancies || []);
  const openDiscrepancies = discrepancies.filter(item => item.status !== "resolved");
  // Failure reports are themselves sealed contracts. Never copy attacker-owned
  // objects, arrays, undefined values, or non-finite numbers into their binding
  // fields: malformed input must produce a blocked report, not make verification
  // throw while trying to serialize that report.
  const reportComponentId = isPlainObject(transition)
    && typeof transition.component_id === "string"
    && integrityEnvelope.SAFE_ID.test(transition.component_id) ? transition.component_id : null;
  const reportStageId = isPlainObject(transition)
    && typeof transition.stage_id === "string"
    && integrityEnvelope.SAFE_ID.test(transition.stage_id) ? transition.stage_id : null;
  const reportRequestId = isPlainObject(capsule)
    && isPlainObject(transition)
    && typeof capsule.request_id === "string"
    && typeof transition.request_id === "string"
    && integrityEnvelope.SAFE_ID.test(capsule.request_id)
    && transition.request_id === capsule.request_id ? capsule.request_id : null;
  const reportSemanticHead = isPlainObject(capsule) && isSha256(capsule.semantic_head)
    ? capsule.semantic_head : null;
  const reportTransitionHash = isPlainObject(transition) && isSha256(transition.transition_hash)
    ? transition.transition_hash : null;
  const reportClosureScope = isPlainObject(transition)
    && Object.prototype.hasOwnProperty.call(CLOSURE_SCOPE_RANK, transition.closure_scope)
    ? transition.closure_scope
    : isPlainObject(capsule) && Object.prototype.hasOwnProperty.call(CLOSURE_SCOPE_RANK, capsule.closure_scope)
      ? capsule.closure_scope
      : "partial";
  const report = seal({
    schema_version: VERIFICATION_SCHEMA,
    schema_revision: 1,
    protocol_version: PROTOCOL_VERSION,
    protocol_fingerprint: PROTOCOL_FINGERPRINT,
    request_id: reportRequestId,
    component_id: reportComponentId,
    stage_id: reportStageId,
    semantic_head: reportSemanticHead,
    transition_hash: reportTransitionHash,
    closure_scope: reportClosureScope,
    integrity_status: reportRequestId === null
      || reportComponentId === null
      || reportStageId === null
      || reportSemanticHead === null
      || reportTransitionHash === null
      || reportDiagnostics.some(item => new Set(["semantic_head_invalid", "source_bundle_hash_invalid", "transition_hash_invalid", "transition_input_stale"]).has(item.code))
      ? "failed" : "verified",
    schema_status: reportDiagnostics.some(item => new Set(["unknown_field", "required_field_missing", "object_invalid"]).has(item.code) || /(?:schema|protocol|_invalid)$/.test(item.code)) ? "failed" : "conformant",
    semantic_closure: blocking.length ? "failed" : closureUnresolved ? "partial" : "full",
    authority_status: reportDiagnostics.some(item => new Set([
      "silent_authority_change", "authoritative_terminal_without_decision", "mixed_authority_without_decision"
    ]).has(item.code)) ? "violated" : "preserved",
    projection_status: projectionStatus,
    discrepancy_status: openDiscrepancies.length ? "open" : discrepancies.length ? "resolved" : "clean",
    evidence_status: evidenceStatus,
    // This pure semantic layer can block a release, but it cannot authorize one.
    // Eligibility belongs to an identity-bound Gate/result consumer that verifies
    // the actual evidence and projection artifacts.
    release_status: blocking.length || closureUnresolved || openDiscrepancies.length
      ? "blocked"
      : "provisional",
    diagnostics: reportDiagnostics,
    report_hash: null
  }, "report_hash");
  return { ok: blocking.length === 0, diagnostics: reportDiagnostics, report };
}

function verifyVerificationReportUnchecked(report) {
  const diagnostics = [];
  if (!addShapeDiagnostics(report, "verification", REPORT_FIELDS, [...REPORT_FIELDS], diagnostics)) return { ok: false, diagnostics };
  if (report.schema_version !== VERIFICATION_SCHEMA || report.schema_revision !== 1) diagnostics.push(diagnostic("verification_schema_invalid", "semantic verification schema is unsupported"));
  if (report.protocol_version !== PROTOCOL_VERSION || report.protocol_fingerprint !== PROTOCOL_FINGERPRINT) diagnostics.push(diagnostic("verification_protocol_invalid", "semantic verification protocol is unsupported"));
  for (const [field, value] of [["request_id", report.request_id], ["component_id", report.component_id], ["stage_id", report.stage_id]]) {
    if (value !== null) validateSafeId(value, `verification.${field}`, diagnostics);
  }
  for (const [field, value] of [["semantic_head", report.semantic_head], ["transition_hash", report.transition_hash]]) {
    if (value !== null && !isSha256(value)) diagnostics.push(diagnostic("verification_binding_invalid", `verification.${field} must be null or a SHA-256 hash`, { path: `verification.${field}` }));
  }
  const enums = [
    ["closure_scope", new Set(Object.keys(CLOSURE_SCOPE_RANK))],
    ["integrity_status", INTEGRITY_STATUSES],
    ["schema_status", SCHEMA_STATUSES],
    ["semantic_closure", SEMANTIC_CLOSURES],
    ["authority_status", AUTHORITY_STATUSES],
    ["projection_status", PROJECTION_STATUSES],
    ["discrepancy_status", DISCREPANCY_STATUSES],
    ["evidence_status", EVIDENCE_STATUSES],
    ["release_status", RELEASE_STATUSES]
  ];
  for (const [field, allowed] of enums) {
    if (!allowed.has(report[field])) diagnostics.push(diagnostic("verification_status_invalid", `verification.${field} is unsupported`, { path: `verification.${field}`, status: report[field] }));
  }
  if (!isDenseArray(report.diagnostics)) diagnostics.push(diagnostic("verification_diagnostics_invalid", "verification.diagnostics must be a dense array"));
  else {
    const diagnosticIdentities = new Set();
    for (let index = 0; index < report.diagnostics.length; index += 1) {
      const path = `verification.diagnostics[${index}]`;
      const item = report.diagnostics[index];
      if (!addShapeDiagnostics(item, path, DIAGNOSTIC_FIELDS, ["code", "message", "blocking"], diagnostics)) continue;
      requireCanonicalForm(item, normalizeDiagnostic(item), path, diagnostics);
      try {
        const identity = canonical(normalizeDiagnostic(item));
        if (diagnosticIdentities.has(identity)) diagnostics.push(diagnostic("verification_diagnostic_duplicate", "verification diagnostics must be unique", { path }));
        diagnosticIdentities.add(identity);
      } catch {
        diagnostics.push(diagnostic("verification_diagnostic_detail_invalid", `${path} is not canonical JSON`, { path }));
      }
      validateSafeId(item.code, `${path}.code`, diagnostics);
      validateNonEmptyString(item.message, `${path}.message`, diagnostics);
      if (typeof item.blocking !== "boolean") diagnostics.push(diagnostic("verification_diagnostic_blocking_invalid", `${path}.blocking must be boolean`, { path: `${path}.blocking` }));
      for (const field of Object.keys(item)) {
        if (new Set(["code", "message", "blocking"]).has(field)) continue;
        const value = item[field];
        if (!new Set(["string", "number", "boolean"]).has(typeof value)
            || (typeof value === "string" && !value.trim())
            || (typeof value === "number" && !Number.isFinite(value))) {
          diagnostics.push(diagnostic("verification_diagnostic_detail_invalid", `${path}.${field} must be a non-null JSON primitive`, { path: `${path}.${field}` }));
        }
      }
    }
    try { requireCanonicalForm(report.diagnostics, normalizeDiagnostics(report.diagnostics), "verification.diagnostics", diagnostics); }
    catch { diagnostics.push(diagnostic("canonical_form_invalid", "verification.diagnostics cannot be canonically normalized", { path: "verification.diagnostics" })); }
  }
  const hasBlockingDiagnostics = isDenseArray(report.diagnostics)
    && report.diagnostics.some(item => isPlainObject(item) && item.blocking === true);
  const bindingsComplete = report.request_id !== null
    && report.component_id !== null
    && report.stage_id !== null
    && report.semantic_head !== null
    && report.transition_hash !== null;
  if (!bindingsComplete && report.integrity_status !== "failed") diagnostics.push(diagnostic(
    "verification_integrity_inconsistent",
    "integrity_status must be failed when report identity bindings are incomplete"
  ));
  const closureBlocked = !bindingsComplete
    || hasBlockingDiagnostics
    || report.semantic_closure !== "full"
    || report.authority_status !== "preserved"
    || report.discrepancy_status === "open"
    || report.integrity_status !== "verified"
    || report.schema_status !== "conformant"
    || report.evidence_status === "failed"
    || report.projection_status === "failed";
  if (closureBlocked && report.release_status !== "blocked") diagnostics.push(diagnostic("verification_release_inconsistent", "release_status must be blocked while semantic closure is incomplete or invalid"));
  if (!closureBlocked && report.release_status === "blocked") diagnostics.push(diagnostic("verification_release_inconsistent", "release_status cannot be blocked without a blocking closure condition"));
  if (report.release_status === "provisional" && closureBlocked) diagnostics.push(diagnostic("verification_provisional_invalid", "provisional release does not match its closure inputs"));
  if (!isSha256(report.report_hash) || !hashMatches(report, "report_hash")) diagnostics.push(diagnostic("verification_hash_invalid", "semantic verification hash does not match its contents"));
  return { ok: diagnostics.length === 0, diagnostics };
}

function verifyVerificationReport(report) {
  try {
    return verifyVerificationReportUnchecked(report);
  } catch {
    return {
      ok: false,
      diagnostics: [diagnostic(
        "verification_report_input_invalid",
        "semantic verification report cannot be represented as a canonical contract"
      )]
    };
  }
}

function applyTransition(capsule, transition, options = {}) {
  const verification = verifyTransition(capsule, transition, options);
  if (!verification.ok) throw contractError("semantic_transition_invalid", "cannot apply an invalid semantic transition", verification.diagnostics);
  return createCapsule({
    request_id: capsule.request_id,
    root_origin: capsule.root_origin,
    closure_scope: transition.closure_scope,
    source_bundle: capsule.source_bundle,
    claims: transition.output_claims,
    decisions: [...capsule.decisions, ...transition.decisions],
    discrepancies: mergeDiscrepancies(capsule.discrepancies, transition.discrepancies),
    history: [...capsule.history, {
      component_id: transition.component_id,
      stage_id: transition.stage_id,
      input_semantic_head: transition.input_semantic_head,
      transition_hash: transition.transition_hash,
      verification_hash: verification.report.report_hash
    }],
    policy: capsule.policy
  });
}

function semanticArtifactMetadata(artifact = {}) {
  const fields = [
    "authority", "sensitivity", "signal_id", "signal_type", "disposition",
    "intent_closure", "semantic_classification_required", "applicability_scope",
    "request_id", "semantic_head", "semantic_closure", "closure_scope", "policy_profile",
    "required_claims", "required_capabilities"
  ];
  return Object.fromEntries(fields.filter(field => artifact[field] !== undefined).map(field => [field, artifact[field]]));
}

module.exports = {
  CAPSULE_SCHEMA,
  TRANSITION_SCHEMA,
  VERIFICATION_SCHEMA,
  SOURCE_BUNDLE_SCHEMA,
  PROTOCOL_VERSION,
  PROTOCOL_CONTRACT,
  PROTOCOL_FINGERPRINT,
  DISPOSITIONS: new Set(DISPOSITIONS),
  CLOSED_DISPOSITIONS: new Set(CLOSED_DISPOSITIONS),
  AUTHORITY_RANK,
  DEFAULT_POLICY,
  stable,
  canonical,
  sha,
  seal,
  claimId,
  normalizeClaim,
  normalizeDiscrepancy,
  verifyClaimSet,
  verifyDiscrepancies,
  mergeDiscrepancies,
  createCapsule,
  bootstrapCapsule,
  verifyCapsule,
  transitionEnvelope,
  createTransition,
  verifyTransition,
  verifyVerificationReport,
  applyTransition,
  semanticArtifactMetadata
};
