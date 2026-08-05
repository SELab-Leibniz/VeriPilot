"use strict";

const crypto = require("crypto");
const { TextDecoder } = require("util");
const {
  SAFE_ID,
  canonicalJson,
  isPlainObject,
  safeRelativePath
} = require("../integrity-envelope.js");

const MILESTONE_PLAN_SCHEMA_VERSION = "veripilot.milestones.v0.2";
const PLANNING_READY_SCHEMA_VERSION = "veripilot.planning-ready.v0.2";
const PLANNING_VALIDATION_REQUEST_SCHEMA_VERSION = "veripilot.planning-validation-request.v0.2";
const PLANNING_VALIDATION_RESULT_SCHEMA_VERSION = "veripilot.planning-validation-result.v0.2";
const PLANNING_SUBJECT = "stage-3-planning";

const SHA256_DIGEST = /^[a-f0-9]{64}$/;
const ATTEMPT_ID = /^attempt-[0-9]{3,}$/;
const VALIDATION_CALL_ID = /^validation-call-[0-9]{3,}$/;
const MILESTONE_ID = /^M[1-9][0-9]*$/;
const SR_ID = /^SR-[A-Za-z0-9][A-Za-z0-9._-]*$/;
const MAX_REFERENCE_LENGTH = 512;
const MAX_PLAN_BYTES = 4 * 1024 * 1024;
const MAX_CONTRACT_ERRORS = 64;
const MAX_DIAGNOSTIC_TEXT = 512;

class ExperimentalMilestonePlanContractError extends Error {
  constructor(message, errors = []) {
    super(message);
    this.name = "ExperimentalMilestonePlanContractError";
    this.code = "ERR_VERIPILOT_EXPERIMENTAL_MILESTONE_PLAN_CONTRACT";
    this.errors = errors.map((error) => ({ ...error }));
  }
}

class ExperimentalPlanningIdentityError extends ExperimentalMilestonePlanContractError {
  constructor(message, errors = []) {
    super(message, errors);
    this.name = "ExperimentalPlanningIdentityError";
    this.code = "ERR_VERIPILOT_EXPERIMENTAL_PLANNING_IDENTITY";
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
    if (!allowed.has(key)) add(errors, `${path}.${key}`, "is not allowed", "unknown-field");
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

function validateIdentifier(value, pattern, path, errors, label) {
  if (typeof value !== "string" || !SAFE_ID.test(value) || !pattern.test(value)) {
    add(errors, path, `must be a valid ${label}`);
    return false;
  }
  return true;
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
  const { minItems = 0, pattern = null, label = "identifier" } = options;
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
    if (pattern && (!SAFE_ID.test(entry) || !pattern.test(entry))) add(errors, entryPath, `must be a valid ${label}`);
    if (seen.has(entry)) add(errors, entryPath, `duplicates ${JSON.stringify(entry)}`, "duplicate");
    seen.add(entry);
  });
  return Array.from({ length: value.length }, (_, index) => value[index]);
}

function throwIfInvalid(label, errors, ErrorType = ExperimentalMilestonePlanContractError) {
  if (!errors.length) return;
  const summary = errors.map((error) => `${error.path}: ${error.message}`).join("; ");
  throw new ErrorType(`Invalid experimental ${label}: ${summary}`, errors);
}

function planBytes(input) {
  if (typeof input !== "string" && !Buffer.isBuffer(input)) {
    throw new ExperimentalMilestonePlanContractError(
      "Invalid experimental Milestone plan JSON input: must be a string or Buffer",
      [{ code: "invalid-input", path: "$", message: "must be a string or Buffer" }]
    );
  }
  const bytes = Buffer.isBuffer(input) ? Buffer.from(input) : Buffer.from(input, "utf8");
  if (bytes.length > MAX_PLAN_BYTES) {
    throw new ExperimentalMilestonePlanContractError(
      `Invalid experimental Milestone plan JSON input: exceeds ${MAX_PLAN_BYTES} bytes`,
      [{ code: "input-too-large", path: "$", message: `must not exceed ${MAX_PLAN_BYTES} bytes` }]
    );
  }
  return bytes;
}

function assertUniqueObjectKeys(text) {
  const stack = [];
  for (let index = 0; index < text.length;) {
    const character = text[index];
    if (/\s/.test(character)) {
      index += 1;
      continue;
    }
    if (character === "{") {
      stack.push({ type: "object", expectingKey: true, keys: new Set() });
      index += 1;
      continue;
    }
    if (character === "[") {
      stack.push({ type: "array" });
      index += 1;
      continue;
    }
    if (character === "}" || character === "]") {
      stack.pop();
      index += 1;
      continue;
    }
    if (character === ",") {
      const frame = stack[stack.length - 1];
      if (frame && frame.type === "object") frame.expectingKey = true;
      index += 1;
      continue;
    }
    if (character === ":") {
      index += 1;
      continue;
    }
    if (character === '"') {
      const start = index;
      index += 1;
      while (index < text.length) {
        if (text[index] === "\\") {
          index += 2;
          continue;
        }
        if (text[index] === '"') {
          index += 1;
          break;
        }
        index += 1;
      }
      const frame = stack[stack.length - 1];
      if (frame && frame.type === "object" && frame.expectingKey) {
        const key = JSON.parse(text.slice(start, index));
        if (frame.keys.has(key)) {
          throw new ExperimentalMilestonePlanContractError(
            "Invalid experimental Milestone plan JSON input: duplicate object key",
            [{ code: "duplicate-key", path: "$", message: `duplicate object key ${JSON.stringify(key).slice(0, MAX_DIAGNOSTIC_TEXT)}` }]
          );
        }
        frame.keys.add(key);
        frame.expectingKey = false;
      }
      continue;
    }
    while (index < text.length && !/[\s,\]}]/.test(text[index])) index += 1;
  }
}

function digestMilestonePlan(input) {
  const bytes = planBytes(input);
  parseAndValidateMilestonePlan(bytes);
  // The planning envelope binds the exact frozen file bytes. Formatting or key
  // order changes therefore invalidate the digest even when parsed semantics
  // remain equivalent.
  return crypto.createHash("sha256").update(bytes).digest("hex");
}

function detectCycle(ids, dependencies, path, errors) {
  const state = new Map();
  for (const root of ids) {
    if (state.get(root) === 2) continue;
    state.set(root, 1);
    const stack = [{ id: root, dependencies: dependencies.get(root) || [], next: 0 }];
    while (stack.length) {
      const frame = stack[stack.length - 1];
      if (frame.next >= frame.dependencies.length) {
        state.set(frame.id, 2);
        stack.pop();
        continue;
      }
      const dependency = frame.dependencies[frame.next];
      frame.next += 1;
      if (!dependencies.has(dependency)) continue;
      const dependencyState = state.get(dependency) || 0;
      if (dependencyState === 0) {
        state.set(dependency, 1);
        stack.push({ id: dependency, dependencies: dependencies.get(dependency) || [], next: 0 });
        continue;
      }
      if (dependencyState === 1) {
        const start = stack.findIndex((entry) => entry.id === dependency);
        const previewLimit = 16;
        const preview = stack.slice(start, start + previewLimit).map((entry) => entry.id);
        const omitted = stack.length - start - preview.length;
        const signature = `${preview.join(" -> ")}${omitted > 0 ? ` -> ... (${omitted} more)` : ` -> ${dependency}`}`;
        add(errors, path, `dependency cycle detected: ${signature}`, "dependency-cycle");
        return;
      }
    }
  }
}

function validateExpectedVeriKit(entry, path, errors, milestoneSrIds) {
  const fields = new Set(["kit", "purpose", "sr_ids"]);
  if (!isPlainObject(entry)) {
    add(errors, path, "must be an object");
    return;
  }
  rejectUnknown(entry, fields, path, errors);
  requireFields(entry, fields, path, errors);
  validateSafeId(entry.kit, `${path}.kit`, errors, "VeriKit id");
  validateNonEmptyString(entry.purpose, `${path}.purpose`, errors);
  const srIds = validateUniqueStringArray(entry.sr_ids, `${path}.sr_ids`, errors, {
    minItems: 1,
    pattern: SR_ID,
    label: "SR id"
  });
  for (const srId of srIds) {
    if (!milestoneSrIds.has(srId)) {
      add(errors, `${path}.sr_ids`, `${srId} is not owned by this Milestone`, "ownership-mismatch");
    }
  }
}

function validateMilestonePlan(plan) {
  if (!isPlainObject(plan)) {
    throw new ExperimentalMilestonePlanContractError("Invalid experimental Milestone plan: must be an object", [
      { code: "invalid", path: "$", message: "must be an object" }
    ]);
  }
  const errors = [];
  const topFields = new Set(["schema_version", "implementation_order", "milestones", "srs"]);
  rejectUnknown(plan, topFields, "$", errors);
  requireFields(plan, topFields, "$", errors);
  if (plan.schema_version !== MILESTONE_PLAN_SCHEMA_VERSION) {
    add(errors, "$.schema_version", `must be ${MILESTONE_PLAN_SCHEMA_VERSION}`);
  }
  const order = validateUniqueStringArray(plan.implementation_order, "$.implementation_order", errors, {
    minItems: 1,
    pattern: MILESTONE_ID,
    label: "Milestone id"
  });
  const milestonesDense = validateDenseArray(plan.milestones, "$.milestones", []);
  if (!Array.isArray(plan.milestones)) add(errors, "$.milestones", "must be an array");
  else {
    validateDenseArray(plan.milestones, "$.milestones", errors);
    if (milestonesDense && !plan.milestones.length) add(errors, "$.milestones", "must contain at least 1 item");
  }
  const srsDense = validateDenseArray(plan.srs, "$.srs", []);
  if (!Array.isArray(plan.srs)) add(errors, "$.srs", "must be an array");
  else {
    validateDenseArray(plan.srs, "$.srs", errors);
    if (srsDense && !plan.srs.length) add(errors, "$.srs", "must contain at least 1 item");
  }

  const milestoneIds = [];
  const milestonesById = new Map();
  const milestoneIndex = new Map();
  const milestoneDependencies = new Map();
  const srOwnerFromMilestones = new Map();
  if (milestonesDense) {
    plan.milestones.forEach((milestone, index) => {
      const path = `$.milestones[${index}]`;
      const fields = new Set(["id", "sr_ids", "depends_on", "acceptance_goals", "expected_verikit"]);
      if (!isPlainObject(milestone)) {
        add(errors, path, "must be an object");
        return;
      }
      rejectUnknown(milestone, fields, path, errors);
      requireFields(milestone, fields, path, errors);
      const idValid = validateIdentifier(milestone.id, MILESTONE_ID, `${path}.id`, errors, "Milestone id");
      const isFirstId = idValid && !milestonesById.has(milestone.id);
      if (idValid && !isFirstId) add(errors, `${path}.id`, `duplicates ${milestone.id}`, "duplicate");
      if (isFirstId) {
        milestoneIds.push(milestone.id);
        milestonesById.set(milestone.id, milestone);
        milestoneIndex.set(milestone.id, index);
      }
      const srIds = validateUniqueStringArray(milestone.sr_ids, `${path}.sr_ids`, errors, {
        minItems: 1,
        pattern: SR_ID,
        label: "SR id"
      });
      for (const srId of srIds) {
        if (srOwnerFromMilestones.has(srId)) {
          add(errors, `${path}.sr_ids`, `${srId} is assigned to more than one Milestone`, "duplicate-ownership");
        } else if (idValid) {
          srOwnerFromMilestones.set(srId, milestone.id);
        }
      }
      const dependencies = validateUniqueStringArray(milestone.depends_on, `${path}.depends_on`, errors, {
        pattern: MILESTONE_ID,
        label: "Milestone id"
      });
      // `depends_on` is reserved for hard blocking dependencies. Advisory and
      // soft relations stay in the local relation model and never block this DAG.
      if (isFirstId) milestoneDependencies.set(milestone.id, dependencies);
      validateUniqueStringArray(milestone.acceptance_goals, `${path}.acceptance_goals`, errors, { minItems: 1 });
      if (!Array.isArray(milestone.expected_verikit)) {
        add(errors, `${path}.expected_verikit`, "must be an array");
      } else if (validateDenseArray(milestone.expected_verikit, `${path}.expected_verikit`, errors)) {
        const ownedSrIds = new Set(srIds);
        const seenKits = new Set();
        milestone.expected_verikit.forEach((entry, kitIndex) => {
          const kitPath = `${path}.expected_verikit[${kitIndex}]`;
          validateExpectedVeriKit(entry, kitPath, errors, ownedSrIds);
          if (isPlainObject(entry) && typeof entry.kit === "string" && entry.kit.trim()) {
            if (seenKits.has(entry.kit)) add(errors, `${kitPath}.kit`, `duplicates ${entry.kit}`, "duplicate");
            seenKits.add(entry.kit);
          }
        });
      }
    });
  }

  const srIds = [];
  const srsById = new Map();
  const srIndex = new Map();
  const srDependencies = new Map();
  if (srsDense) {
    plan.srs.forEach((sr, index) => {
      const path = `$.srs[${index}]`;
      const fields = new Set(["id", "milestone_id", "depends_on"]);
      if (!isPlainObject(sr)) {
        add(errors, path, "must be an object");
        return;
      }
      rejectUnknown(sr, fields, path, errors);
      requireFields(sr, fields, path, errors);
      const idValid = validateIdentifier(sr.id, SR_ID, `${path}.id`, errors, "SR id");
      const isFirstId = idValid && !srsById.has(sr.id);
      if (idValid && !isFirstId) add(errors, `${path}.id`, `duplicates ${sr.id}`, "duplicate");
      if (isFirstId) {
        srIds.push(sr.id);
        srsById.set(sr.id, sr);
        srIndex.set(sr.id, index);
      }
      validateIdentifier(sr.milestone_id, MILESTONE_ID, `${path}.milestone_id`, errors, "Milestone id");
      const dependencies = validateUniqueStringArray(sr.depends_on, `${path}.depends_on`, errors, {
        pattern: SR_ID,
        label: "SR id"
      });
      if (isFirstId) srDependencies.set(sr.id, dependencies);
    });
  }

  const orderSet = new Set(order);
  const milestoneSet = new Set(milestoneIds);
  if (
    order.length !== milestoneIds.length ||
    order.some((id) => !milestoneSet.has(id)) ||
    milestoneIds.some((id) => !orderSet.has(id))
  ) {
    add(errors, "$.implementation_order", "must contain every Milestone exactly once", "order-coverage");
  }
  const orderIndex = new Map(order.map((id, index) => [id, index]));
  for (const [milestoneId, dependencies] of milestoneDependencies) {
    const path = `$.milestones[${milestoneIndex.get(milestoneId)}].depends_on`;
    for (const dependency of dependencies) {
      if (!milestonesById.has(dependency)) add(errors, path, `${dependency} does not exist`, "missing-reference");
      else if (dependency === milestoneId) add(errors, path, "cannot depend on itself", "self-dependency");
      else if (
        orderIndex.has(milestoneId) &&
        orderIndex.has(dependency) &&
        orderIndex.get(dependency) >= orderIndex.get(milestoneId)
      ) {
        add(errors, "$.implementation_order", `${dependency} must precede dependent ${milestoneId}`, "dependency-order");
      }
    }
  }

  for (const srId of srIds) {
    const sr = srsById.get(srId);
    const index = srIndex.get(srId);
    if (!milestonesById.has(sr.milestone_id)) {
      add(errors, `$.srs[${index}].milestone_id`, `${sr.milestone_id} does not exist`, "missing-reference");
    }
    const owner = srOwnerFromMilestones.get(srId);
    if (!owner) {
      add(errors, `$.srs[${index}].milestone_id`, `${srId} is not listed by a Milestone`, "missing-ownership");
    } else if (owner !== sr.milestone_id) {
      add(errors, `$.srs[${index}].milestone_id`, `conflicts with Milestone ownership ${owner}`, "ownership-mismatch");
    }
    for (const dependency of srDependencies.get(srId) || []) {
      if (!srsById.has(dependency)) {
        add(errors, `$.srs[${index}].depends_on`, `${dependency} does not exist`, "missing-reference");
      } else if (dependency === srId) {
        add(errors, `$.srs[${index}].depends_on`, "cannot depend on itself", "self-dependency");
      } else {
        const dependencyOwner = srsById.get(dependency).milestone_id;
        if (
          orderIndex.has(sr.milestone_id) &&
          orderIndex.has(dependencyOwner) &&
          orderIndex.get(dependencyOwner) > orderIndex.get(sr.milestone_id)
        ) {
          add(
            errors,
            "$.implementation_order",
            `${dependencyOwner} must not follow ${sr.milestone_id} because ${srId} depends on ${dependency}`,
            "dependency-order"
          );
        }
      }
    }
  }
  for (const [srId, owner] of srOwnerFromMilestones) {
    if (!srsById.has(srId)) {
      add(errors, `$.milestones[${milestoneIndex.get(owner)}].sr_ids`, `${srId} has no SR record`, "missing-reference");
    }
  }

  detectCycle(milestoneIds, milestoneDependencies, "$.milestones", errors);
  detectCycle(srIds, srDependencies, "$.srs", errors);
  throwIfInvalid("Milestone plan", errors);
  return true;
}

function parseAndValidateMilestonePlan(input) {
  const bytes = planBytes(input);
  let plan;
  let text;
  try {
    text = new TextDecoder("utf-8", { fatal: true }).decode(bytes).replace(/^\uFEFF/, "");
    plan = JSON.parse(text);
  } catch (error) {
    throw new ExperimentalMilestonePlanContractError("Invalid experimental Milestone plan: malformed JSON", [
      { code: "invalid-json", path: "$", message: error.message }
    ]);
  }
  assertUniqueObjectKeys(text);
  validateMilestonePlan(plan);
  return plan;
}

function validatePlanningIdentity(value, schemaVersion, fields, label) {
  if (!isPlainObject(value)) {
    throw new ExperimentalMilestonePlanContractError(`Invalid experimental ${label}: must be an object`, [
      { code: "invalid", path: "$", message: "must be an object" }
    ]);
  }
  const errors = [];
  rejectUnknown(value, fields, "$", errors);
  requireFields(value, fields, "$", errors);
  if (value.schema_version !== schemaVersion) add(errors, "$.schema_version", `must be ${schemaVersion}`);
  validateSafeId(value["request-id"], "$.request-id", errors, "request id");
  if (value.subject !== PLANNING_SUBJECT) add(errors, "$.subject", `must be ${PLANNING_SUBJECT}`);
  if (
    typeof value["attempt-id"] !== "string" ||
    !SAFE_ID.test(value["attempt-id"]) ||
    !ATTEMPT_ID.test(value["attempt-id"])
  ) {
    add(errors, "$.attempt-id", "must be attempt-NNN with at least three digits");
  }
  if (typeof value["plan-digest"] !== "string" || !SHA256_DIGEST.test(value["plan-digest"])) {
    add(errors, "$.plan-digest", "must be a 64-character lowercase SHA-256 digest");
  }
  return errors;
}

function validatePlanningReady(value) {
  const fields = new Set([
    "schema_version",
    "signal",
    "request-id",
    "subject",
    "attempt-id",
    "plan-digest",
    "affected-milestones"
  ]);
  const errors = validatePlanningIdentity(value, PLANNING_READY_SCHEMA_VERSION, fields, "PLANNING_READY");
  if (value.signal !== "PLANNING_READY") add(errors, "$.signal", "must be PLANNING_READY");
  validateUniqueStringArray(value["affected-milestones"], "$.affected-milestones", errors, {
    pattern: MILESTONE_ID,
    label: "Milestone id"
  });
  throwIfInvalid("PLANNING_READY", errors);
  return true;
}

function validatePlanningValidationRequest(value) {
  const fields = new Set([
    "schema_version",
    "request-id",
    "subject",
    "attempt-id",
    "validation-call-id",
    "validator_ref",
    "plan_ref",
    "snapshot_ref",
    "plan-digest"
  ]);
  const errors = validatePlanningIdentity(
    value,
    PLANNING_VALIDATION_REQUEST_SCHEMA_VERSION,
    fields,
    "planning validation request"
  );
  if (
    typeof value["validation-call-id"] !== "string" ||
    !SAFE_ID.test(value["validation-call-id"]) ||
    !VALIDATION_CALL_ID.test(value["validation-call-id"])
  ) {
    add(errors, "$.validation-call-id", "must be validation-call-NNN with at least three digits");
  }
  validateSafeId(value.validator_ref, "$.validator_ref", errors, "validator reference");
  validateRelativeReference(value.plan_ref, "$.plan_ref", errors);
  validateRelativeReference(value.snapshot_ref, "$.snapshot_ref", errors);
  throwIfInvalid("planning validation request", errors);
  return true;
}

function validatePlanningValidationResult(value) {
  const fields = new Set([
    "schema_version",
    "request-id",
    "subject",
    "attempt-id",
    "validation-call-id",
    "plan-digest",
    "request_digest",
    "status",
    "errors"
  ]);
  const errors = validatePlanningIdentity(
    value,
    PLANNING_VALIDATION_RESULT_SCHEMA_VERSION,
    fields,
    "planning validation result"
  );
  if (
    typeof value["validation-call-id"] !== "string" ||
    !SAFE_ID.test(value["validation-call-id"]) ||
    !VALIDATION_CALL_ID.test(value["validation-call-id"])
  ) {
    add(errors, "$.validation-call-id", "must be validation-call-NNN with at least three digits");
  }
  if (typeof value.request_digest !== "string" || !SHA256_DIGEST.test(value.request_digest)) {
    add(errors, "$.request_digest", "must be a 64-character lowercase SHA-256 digest");
  }
  if (!["valid", "invalid", "unavailable"].includes(value.status)) {
    add(errors, "$.status", "must be valid, invalid, or unavailable");
  }
  if (!Array.isArray(value.errors)) {
    add(errors, "$.errors", "must be an array");
  } else if (validateDenseArray(value.errors, "$.errors", errors)) {
    value.errors.forEach((entry, index) => {
      const path = `$.errors[${index}]`;
      const fields = new Set(["code", "path", "message"]);
      if (!isPlainObject(entry)) {
        add(errors, path, "must be an object");
        return;
      }
      rejectUnknown(entry, fields, path, errors);
      requireFields(entry, fields, path, errors);
      validateNonEmptyString(entry.code, `${path}.code`, errors);
      validateNonEmptyString(entry.path, `${path}.path`, errors);
      validateNonEmptyString(entry.message, `${path}.message`, errors);
    });
  }
  if (value.status === "valid" && validateDenseArray(value.errors, "$.errors", []) && value.errors.length) {
    add(errors, "$.errors", "must be empty when status is valid");
  }
  if (["invalid", "unavailable"].includes(value.status) && validateDenseArray(value.errors, "$.errors", []) && !value.errors.length) {
    add(errors, "$.errors", "must explain invalid or unavailable status");
  }
  throwIfInvalid("planning validation result", errors);
  return true;
}

function planningValidationRequestDigest(request) {
  validatePlanningValidationRequest(request);
  return crypto.createHash("sha256").update(canonicalJson(request)).digest("hex");
}

function assertMatchingPlanningValidationIdentity(request, result) {
  validatePlanningValidationRequest(request);
  validatePlanningValidationResult(result);
  const expectedRequestDigest = planningValidationRequestDigest(request);
  const fields = ["request-id", "subject", "attempt-id", "validation-call-id", "plan-digest"];
  const mismatches = fields.filter((field) => request[field] !== result[field]);
  if (result.request_digest !== expectedRequestDigest) mismatches.push("request_digest");
  if (mismatches.length) {
    const errors = mismatches.map((field) => ({
      code: "identity-mismatch",
      path: `$.${field}`,
      message: `expected ${JSON.stringify(field === "request_digest" ? expectedRequestDigest : request[field])}, received ${JSON.stringify(result[field])}`
    }));
    const error = new ExperimentalPlanningIdentityError(
      `Experimental planning validation identity mismatch: ${mismatches.join(", ")}`,
      errors
    );
    error.expected = { ...Object.fromEntries(fields.map(field => [field, request[field]])), request_digest: expectedRequestDigest };
    error.actual = { ...Object.fromEntries(fields.map(field => [field, result[field]])), request_digest: result.request_digest };
    throw error;
  }
  return true;
}

module.exports = {
  MILESTONE_PLAN_SCHEMA_VERSION,
  PLANNING_READY_SCHEMA_VERSION,
  PLANNING_VALIDATION_REQUEST_SCHEMA_VERSION,
  PLANNING_VALIDATION_RESULT_SCHEMA_VERSION,
  PLANNING_SUBJECT,
  MAX_PLAN_BYTES,
  ExperimentalMilestonePlanContractError,
  ExperimentalPlanningIdentityError,
  canonicalJson,
  digestMilestonePlan,
  validateMilestonePlan,
  parseAndValidateMilestonePlan,
  validatePlanningReady,
  validatePlanningValidationRequest,
  validatePlanningValidationResult,
  planningValidationRequestDigest,
  assertMatchingPlanningValidationIdentity
};
