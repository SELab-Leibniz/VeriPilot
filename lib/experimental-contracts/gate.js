"use strict";

const {
  SAFE_ID,
  canonicalJson,
  isPlainObject,
  safeRelativePath,
  sha256
} = require("../integrity-envelope.js");

const GATE_REQUEST_SCHEMA_VERSION = "veripilot.gate-request.v0.2";
const GATE_RESULT_SCHEMA_VERSION = "veripilot.gate-result.v0.2";

const GATE_RESULTS = Object.freeze([
  "PASSED",
  "REVISION_REQUIRED",
  "BLOCKED"
]);
const METRIC_CONCLUSIONS = Object.freeze(["PASSED", "FAILED", "BLOCKED"]);
const ARTIFACT_METRICS = Object.freeze([
  "Artifact Completeness",
  "Artifact Consistency",
  "Constraint Compliance"
]);
const MILESTONE_METRICS = Object.freeze([
  "Task Completeness",
  "Task Compliance"
]);
const STAGE_3_EXIT_METRICS = Object.freeze([
  "Task Completeness",
  "Task Compliance",
  "VeriKit Recall"
]);
const IDENTITY_FIELDS = Object.freeze([
  "request-id",
  "subject",
  "attempt-id",
  "gate-call-id"
]);

const MILESTONE_SUBJECT = /^milestone:(M[1-9][0-9]*)$/;
const SHA256_DIGEST = /^[a-f0-9]{64}$/;
const MAX_REFERENCE_LENGTH = 512;
const MAX_CONTRACT_ERRORS = 64;
const MAX_DIAGNOSTIC_TEXT = 512;
const REQUEST_FIELDS = new Set([
  "schema_version",
  ...IDENTITY_FIELDS,
  "gate_ref",
  "required_metrics",
  "input_refs",
  "input_digest"
]);
const RESULT_FIELDS = new Set([
  "schema_version",
  ...IDENTITY_FIELDS,
  "request_digest",
  "result",
  "metrics",
  "issues",
  "revision_targets",
  "revision_items",
  "blocked_on",
  "warnings"
]);
const METRIC_FIELDS = new Set(["name", "conclusion", "basis"]);
const REVISION_ITEM_FIELDS = new Set(["id", "issue", "targets"]);

class ExperimentalGateContractError extends Error {
  constructor(message, errors = []) {
    super(message);
    this.name = "ExperimentalGateContractError";
    this.code = "ERR_VERIPILOT_EXPERIMENTAL_GATE_CONTRACT";
    this.errors = errors.map((error) => ({ ...error }));
  }
}

class ExperimentalGateIdentityError extends ExperimentalGateContractError {
  constructor(message, errors = []) {
    super(message, errors);
    this.name = "ExperimentalGateIdentityError";
    this.code = "ERR_VERIPILOT_EXPERIMENTAL_GATE_IDENTITY";
  }
}

function hasOwn(value, field) {
  return Object.prototype.hasOwnProperty.call(value, field);
}

function add(errors, path, message, code = "invalid") {
  if (errors.length >= MAX_CONTRACT_ERRORS) return;
  const bounded = value => {
    const text = String(value);
    return text.length <= MAX_DIAGNOSTIC_TEXT ? text : `${text.slice(0, MAX_DIAGNOSTIC_TEXT - 3)}...`;
  };
  errors.push({ code: bounded(code), path: bounded(path), message: bounded(message) });
}

function rejectUnknown(value, allowed, path, errors) {
  if (!isPlainObject(value)) return;
  for (const key of Object.keys(value)) {
    if (!allowed.has(key)) {
      const forbiddenScore = isForbiddenScoringFieldName(key);
      add(
        errors,
        `${path}.${key}`,
        forbiddenScore ? "aggregate scoring fields are forbidden" : "is not allowed",
        forbiddenScore ? "forbidden-score" : "unknown-field"
      );
    }
  }
}

function requireFields(value, fields, path, errors) {
  if (!isPlainObject(value)) return;
  for (const field of fields) {
    if (!hasOwn(value, field)) add(errors, `${path}.${field}`, "is required", "missing-field");
  }
}

function validateNonEmptyString(value, path, errors) {
  if (typeof value !== "string" || !value.trim()) {
    add(errors, path, "must be a non-empty string");
    return false;
  }
  return true;
}

function validateDenseArray(value, path, errors) {
  if (!Array.isArray(value)) return false;
  const keys = Object.keys(value);
  const dense = keys.length === value.length && keys.every((key, index) => key === String(index));
  if (!dense) add(errors, path, "must be a dense array without extra properties");
  return dense;
}

function validateSafeId(value, path, errors, label = "identifier") {
  if (typeof value !== "string" || !SAFE_ID.test(value)) {
    add(errors, path, `must be a bounded safe ${label} (1-128 ASCII identifier characters)`);
    return false;
  }
  return true;
}

function validateRelativeReference(value, path, errors) {
  if (
    typeof value !== "string" ||
    value.length > MAX_REFERENCE_LENGTH ||
    value.trim() !== value ||
    /[\u0000-\u001f\u007f]/.test(value) ||
    !safeRelativePath(value)
  ) {
    add(errors, path, "must be a canonical relative reference without traversal, NUL, or backslashes");
    return false;
  }
  return true;
}

function validateUniqueStringArray(value, path, errors, options = {}) {
  const { minItems = 0 } = options;
  if (!Array.isArray(value)) {
    add(errors, path, "must be an array");
    return [];
  }
  if (!validateDenseArray(value, path, errors)) return [];
  if (value.length < minItems) add(errors, path, `must contain at least ${minItems} item(s)`);
  const seen = new Set();
  value.forEach((entry, index) => {
    const entryPath = `${path}[${index}]`;
    if (!validateNonEmptyString(entry, entryPath, errors)) return;
    if (seen.has(entry)) add(errors, entryPath, `duplicates ${JSON.stringify(entry)}`, "duplicate");
    seen.add(entry);
  });
  return Array.from({ length: value.length }, (_, index) => value[index]);
}

function normalizedFieldName(field) {
  return String(field).replace(/[-_\s]/g, "").toLowerCase();
}

function isForbiddenScoringFieldName(field) {
  const normalized = normalizedFieldName(field);
  return normalized === "score"
    || normalized.endsWith("score")
    || normalized.endsWith("scores")
    || normalized === "weightedaverage"
    || normalized === "rating"
    || normalized === "grade"
    || normalized === "points";
}

function subjectKind(subject) {
  if (subject === "stage-1") return { kind: "stage-1" };
  if (subject === "stage-2") return { kind: "stage-2" };
  if (subject === "stage-3-exit") return { kind: "stage-3-exit" };
  const match = typeof subject === "string" ? subject.match(MILESTONE_SUBJECT) : null;
  return match ? { kind: "milestone", milestoneId: match[1] } : null;
}

function requiredMetricsForSubject(subject) {
  const parsed = subjectKind(subject);
  if (!parsed) return null;
  if (parsed.kind === "stage-1" || parsed.kind === "stage-2") return [...ARTIFACT_METRICS];
  if (parsed.kind === "milestone") return [...MILESTONE_METRICS];
  return [...STAGE_3_EXIT_METRICS];
}

function validateIdentity(value, path, errors) {
  for (const field of IDENTITY_FIELDS) validateSafeId(value[field], `${path}.${field}`, errors, field);
  if (typeof value.subject === "string" && value.subject.trim() && !subjectKind(value.subject)) {
    add(
      errors,
      `${path}.subject`,
      "must be stage-1, stage-2, stage-3-exit, or milestone:M[1-9][0-9]*"
    );
  }
}

function validateExactMetricSet(actual, expected, path, errors) {
  if (!validateDenseArray(actual, path, errors)) return;
  const missing = expected.filter((metric) => !actual.includes(metric));
  const unexpected = actual.filter((metric) => !expected.includes(metric));
  if (actual.length !== expected.length || missing.length || unexpected.length) {
    add(errors, path, `must contain exactly: ${expected.join(", ")}`, "metric-set-mismatch");
  }
}

function throwIfInvalid(label, errors, ErrorType = ExperimentalGateContractError) {
  if (!errors.length) return;
  const summary = errors.map((error) => `${error.path}: ${error.message}`).join("; ");
  throw new ErrorType(`Invalid experimental Gate ${label}: ${summary}`, errors);
}

function validateGateRequest(request) {
  if (!isPlainObject(request)) {
    throw new ExperimentalGateContractError("Invalid experimental Gate request: must be an object", [
      { code: "invalid", path: "$", message: "must be an object" }
    ]);
  }
  const errors = [];
  rejectUnknown(request, REQUEST_FIELDS, "$", errors);
  requireFields(request, REQUEST_FIELDS, "$", errors);
  if (request.schema_version !== GATE_REQUEST_SCHEMA_VERSION) {
    add(errors, "$.schema_version", `must be ${GATE_REQUEST_SCHEMA_VERSION}`);
  }
  validateIdentity(request, "$", errors);
  validateSafeId(request.gate_ref, "$.gate_ref", errors, "Gate reference");
  validateUniqueStringArray(request.required_metrics, "$.required_metrics", errors, { minItems: 1 });
  const expectedMetrics = requiredMetricsForSubject(request.subject);
  if (expectedMetrics) validateExactMetricSet(request.required_metrics, expectedMetrics, "$.required_metrics", errors);
  const inputRefs = validateUniqueStringArray(request.input_refs, "$.input_refs", errors, { minItems: 1 });
  inputRefs.forEach((reference, index) => validateRelativeReference(reference, `$.input_refs[${index}]`, errors));
  if (typeof request.input_digest !== "string" || !SHA256_DIGEST.test(request.input_digest)) {
    add(errors, "$.input_digest", "must be a 64-character lowercase SHA-256 digest");
  }
  throwIfInvalid("request", errors);
  return true;
}

function buildGateRequest(fields) {
  if (!isPlainObject(fields)) {
    throw new ExperimentalGateContractError("Invalid experimental Gate request builder: fields must be an object", [
      { code: "invalid", path: "$", message: "must be an object" }
    ]);
  }
  const request = {
    ...fields,
    schema_version: GATE_REQUEST_SCHEMA_VERSION
  };
  if (!hasOwn(fields, "required_metrics")) {
    request.required_metrics = requiredMetricsForSubject(fields.subject);
  } else if (validateDenseArray(fields.required_metrics, "$.required_metrics", [])) {
    request.required_metrics = [...fields.required_metrics];
  }
  if (validateDenseArray(fields.input_refs, "$.input_refs", [])) request.input_refs = [...fields.input_refs];
  validateGateRequest(request);
  return request;
}

function validateBasis(value, path, errors) {
  if (typeof value === "string" && value.trim()) return;
  if (Array.isArray(value)) {
    validateUniqueStringArray(value, path, errors, { minItems: 1 });
    return;
  }
  add(errors, path, "must be a non-empty string or array of unique non-empty strings");
}

function validateMetrics(metrics, subject, errors) {
  if (!Array.isArray(metrics)) {
    add(errors, "$.metrics", "must be an array");
    return;
  }
  if (!validateDenseArray(metrics, "$.metrics", errors)) return;
  if (!metrics.length) add(errors, "$.metrics", "must not be empty");
  const names = [];
  const seenNames = new Set();
  const duplicateNames = new Set();
  metrics.forEach((metric, index) => {
    const path = `$.metrics[${index}]`;
    if (!isPlainObject(metric)) {
      add(errors, path, "must be an object");
      return;
    }
    rejectUnknown(metric, METRIC_FIELDS, path, errors);
    requireFields(metric, METRIC_FIELDS, path, errors);
    if (validateNonEmptyString(metric.name, `${path}.name`, errors)) {
      names.push(metric.name);
      if (seenNames.has(metric.name)) duplicateNames.add(metric.name);
      seenNames.add(metric.name);
    }
    if (!METRIC_CONCLUSIONS.includes(metric.conclusion)) {
      add(errors, `${path}.conclusion`, `must be one of ${METRIC_CONCLUSIONS.join(", ")}`);
    }
    validateBasis(metric.basis, `${path}.basis`, errors);
  });
  for (const duplicate of duplicateNames) {
    add(errors, "$.metrics", `contains duplicate metric ${JSON.stringify(duplicate)}`, "duplicate");
  }
  const expectedMetrics = requiredMetricsForSubject(subject);
  if (expectedMetrics) validateExactMetricSet(names, expectedMetrics, "$.metrics", errors);
}

function isLegalRevisionTarget(subject, target) {
  if (typeof target !== "string" || !target.trim()) return false;
  const parsed = subjectKind(subject);
  if (!parsed) return false;
  if (parsed.kind === "stage-1") return target === "stage-1";
  if (parsed.kind === "stage-2") return target === "stage-1" || target === "stage-2";
  if (parsed.kind === "milestone") return target === "planning" || target === subject;
  return target === "planning" || MILESTONE_SUBJECT.test(target);
}

function arraysEqual(left, right) {
  return left.length === right.length && left.every((entry, index) => entry === right[index]);
}

function validateRevisionItems(result, errors) {
  if (!hasOwn(result, "revision_items")) return;
  if (!Array.isArray(result.revision_items)) {
    add(errors, "$.revision_items", "must be an array");
    return;
  }
  if (!validateDenseArray(result.revision_items, "$.revision_items", errors)) return;
  const ids = new Set();
  const issues = [];
  const seenIssues = new Set();
  const targetUnion = [];
  const seenTargets = new Set();
  result.revision_items.forEach((item, index) => {
    const path = `$.revision_items[${index}]`;
    if (!isPlainObject(item)) {
      add(errors, path, "must be an object");
      return;
    }
    rejectUnknown(item, REVISION_ITEM_FIELDS, path, errors);
    requireFields(item, REVISION_ITEM_FIELDS, path, errors);
    if (validateNonEmptyString(item.id, `${path}.id`, errors)) {
      if (ids.has(item.id)) add(errors, `${path}.id`, `duplicates ${JSON.stringify(item.id)}`, "duplicate");
      ids.add(item.id);
    }
    if (validateNonEmptyString(item.issue, `${path}.issue`, errors)) {
      issues.push(item.issue);
      if (seenIssues.has(item.issue)) add(errors, `${path}.issue`, `duplicates ${JSON.stringify(item.issue)}`, "duplicate");
      seenIssues.add(item.issue);
    }
    const targets = validateUniqueStringArray(item.targets, `${path}.targets`, errors, { minItems: 1 });
    if (!validateDenseArray(item.targets, `${path}.targets`, [])) return;
    const hasPlanning = targets.includes("planning");
    const hasMilestone = targets.some((target) => MILESTONE_SUBJECT.test(String(target)));
    if (hasPlanning && hasMilestone) {
      add(errors, `${path}.targets`, "cannot mix planning and milestone targets in one revision item");
    }
    targets.forEach((target, targetIndex) => {
      if (!isLegalRevisionTarget(result.subject, target)) {
        add(errors, `${path}.targets[${targetIndex}]`, `is not a legal revision target for ${result.subject}`);
      }
      if (typeof target === "string" && target.trim() && !seenTargets.has(target)) {
        seenTargets.add(target);
        targetUnion.push(target);
      }
    });
  });
  if (validateDenseArray(result.issues, "$.issues", []) && !arraysEqual(issues, result.issues)) {
    add(errors, "$.revision_items", "issues must match $.issues exactly and in the same order");
  }
  if (validateDenseArray(result.revision_targets, "$.revision_targets", []) && !arraysEqual(targetUnion, result.revision_targets)) {
    add(errors, "$.revision_targets", "must equal the first-seen union of revision_items targets");
  }
}

function validateOutcomeSemantics(result, errors) {
  if (!GATE_RESULTS.includes(result.result) || !validateDenseArray(result.metrics, "$.metrics", [])) return;
  const conclusions = result.metrics.filter(isPlainObject).map((metric) => metric.conclusion);
  const issues = validateDenseArray(result.issues, "$.issues", []) ? result.issues : [];
  const revisionTargets = validateDenseArray(result.revision_targets, "$.revision_targets", []) ? result.revision_targets : [];
  const revisionItems = validateDenseArray(result.revision_items, "$.revision_items", []) ? result.revision_items : [];
  const blockedOn = validateDenseArray(result.blocked_on, "$.blocked_on", []) ? result.blocked_on : [];

  if (result.result === "PASSED") {
    if (conclusions.some((conclusion) => conclusion !== "PASSED")) {
      add(errors, "$.metrics", "PASSED requires every metric conclusion to be PASSED");
    }
    if (issues.length) add(errors, "$.issues", "PASSED cannot contain issues");
    if (revisionTargets.length) add(errors, "$.revision_targets", "PASSED cannot contain revision targets");
    if (revisionItems.length) add(errors, "$.revision_items", "PASSED cannot contain revision items");
    if (blockedOn.length) add(errors, "$.blocked_on", "PASSED cannot contain blocked-on conditions");
    return;
  }

  if (result.result === "REVISION_REQUIRED") {
    if (!issues.length) add(errors, "$.issues", "REVISION_REQUIRED requires explicit issues");
    if (!revisionTargets.length) {
      add(errors, "$.revision_targets", "REVISION_REQUIRED requires at least one revision target");
    }
    if (result.subject === "stage-3-exit" && !revisionItems.length) {
      add(errors, "$.revision_items", "Stage 3 Exit REVISION_REQUIRED requires at least one revision item");
    }
    if (!conclusions.includes("FAILED")) {
      add(errors, "$.metrics", "REVISION_REQUIRED requires at least one FAILED metric");
    }
    if (conclusions.includes("BLOCKED")) {
      add(errors, "$.metrics", "REVISION_REQUIRED cannot contain a BLOCKED metric");
    }
    if (blockedOn.length) {
      add(errors, "$.blocked_on", "REVISION_REQUIRED cannot contain blocked-on conditions");
    }
    revisionTargets.forEach((target, index) => {
      if (!isLegalRevisionTarget(result.subject, target)) {
        add(errors, `$.revision_targets[${index}]`, `is not a legal revision target for ${result.subject}`);
      }
    });
    return;
  }

  if (!blockedOn.length) add(errors, "$.blocked_on", "BLOCKED requires at least one blocked-on condition");
  if (!conclusions.includes("BLOCKED")) add(errors, "$.metrics", "BLOCKED requires at least one BLOCKED metric");
  if (conclusions.includes("FAILED")) {
    add(errors, "$.metrics", "BLOCKED cannot contain a FAILED metric; known failures require REVISION_REQUIRED");
  }
  if (issues.length) add(errors, "$.issues", "BLOCKED cannot contain revision issues");
  if (revisionTargets.length) add(errors, "$.revision_targets", "BLOCKED cannot contain revision targets");
  if (revisionItems.length) add(errors, "$.revision_items", "BLOCKED cannot contain revision items");
}

function validateGateResult(result) {
  if (!isPlainObject(result)) {
    throw new ExperimentalGateContractError("Invalid experimental Gate result: must be an object", [
      { code: "invalid", path: "$", message: "must be an object" }
    ]);
  }
  const errors = [];
  rejectUnknown(result, RESULT_FIELDS, "$", errors);
  requireFields(result, new Set([
    "schema_version",
    ...IDENTITY_FIELDS,
    "request_digest",
    "result",
    "metrics"
  ]), "$", errors);
  if (result.schema_version !== GATE_RESULT_SCHEMA_VERSION) {
    add(errors, "$.schema_version", `must be ${GATE_RESULT_SCHEMA_VERSION}`);
  }
  validateIdentity(result, "$", errors);
  if (typeof result.request_digest !== "string" || !SHA256_DIGEST.test(result.request_digest)) {
    add(errors, "$.request_digest", "must be a 64-character lowercase SHA-256 digest");
  }
  if (!GATE_RESULTS.includes(result.result)) {
    add(errors, "$.result", `must be one of ${GATE_RESULTS.join(", ")}`);
  }
  validateMetrics(result.metrics, result.subject, errors);
  for (const field of ["issues", "revision_targets", "blocked_on", "warnings"]) {
    if (hasOwn(result, field)) validateUniqueStringArray(result[field], `$.${field}`, errors);
  }
  validateRevisionItems(result, errors);
  validateOutcomeSemantics(result, errors);
  throwIfInvalid("result", errors);
  return true;
}

function identityOf(value) {
  return Object.fromEntries(IDENTITY_FIELDS.map((field) => [field, value[field]]));
}

function gateRequestDigest(request) {
  validateGateRequest(request);
  return sha256(canonicalJson(request)).slice("sha256:".length);
}

function assertMatchingGateIdentity(request, result) {
  validateGateRequest(request);
  validateGateResult(result);
  const expectedRequestDigest = gateRequestDigest(request);
  const mismatches = IDENTITY_FIELDS.filter((field) => request[field] !== result[field]);
  if (result.request_digest !== expectedRequestDigest) mismatches.push("request_digest");
  if (mismatches.length) {
    const errors = mismatches.map((field) => ({
      code: "identity-mismatch",
      path: `$.${field}`,
      message: `expected ${JSON.stringify(field === "request_digest" ? expectedRequestDigest : request[field])}, received ${JSON.stringify(result[field])}`
    }));
    const error = new ExperimentalGateIdentityError(
      `Experimental Gate result identity mismatch: ${mismatches.join(", ")}`,
      errors
    );
    error.expected = { ...identityOf(request), request_digest: expectedRequestDigest };
    error.actual = { ...identityOf(result), request_digest: result.request_digest };
    throw error;
  }
  return true;
}

module.exports = {
  GATE_REQUEST_SCHEMA_VERSION,
  GATE_RESULT_SCHEMA_VERSION,
  GATE_RESULTS,
  METRIC_CONCLUSIONS,
  ARTIFACT_METRICS,
  MILESTONE_METRICS,
  STAGE_3_EXIT_METRICS,
  IDENTITY_FIELDS,
  ExperimentalGateContractError,
  ExperimentalGateIdentityError,
  buildGateRequest,
  gateRequestDigest,
  validateGateRequest,
  validateGateResult,
  assertMatchingGateIdentity,
  requiredMetricsForSubject,
  isLegalRevisionTarget
};
