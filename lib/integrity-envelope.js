#!/usr/bin/env node
// integrity-envelope.js - deterministic, fail-closed helpers for sealed contracts.
"use strict";

const crypto = require("crypto");

const RAW_SHA256 = /^[a-f0-9]{64}$/;
const TAGGED_SHA256 = /^sha256:[a-f0-9]{64}$/;
const SAFE_ID = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/;
const WORKFLOW_COMPONENTS = Object.freeze([
  "IR.md",
  "SR.md",
  "kit-map.md",
  "PilotPlan.md",
  "relations.json",
  "PRD.md"
]);

function stringMatches(value, pattern) {
  return typeof value === "string" && pattern.test(value);
}

function isRawSha256(value) {
  return stringMatches(value, RAW_SHA256);
}

function isTaggedSha256(value) {
  return stringMatches(value, TAGGED_SHA256);
}

function isSafeId(value) {
  return stringMatches(value, SAFE_ID);
}

function isPlainObject(value) {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

function isDenseArray(value) {
  if (!Array.isArray(value)) return false;
  const keys = Object.keys(value);
  return keys.length === value.length && keys.every((key, index) => key === String(index));
}

function stable(value) {
  if (value === null || typeof value === "string" || typeof value === "boolean") return value;
  if (typeof value === "number") {
    if (!Number.isFinite(value)) throw new TypeError("canonical JSON does not support non-finite numbers");
    return value;
  }
  if (Array.isArray(value)) {
    if (!isDenseArray(value)) throw new TypeError("canonical JSON requires dense arrays without extra properties");
    return value.map((entry, index) => {
      if (entry === undefined) {
        throw new TypeError(`canonical JSON does not support missing or undefined values at index ${index}`);
      }
      return stable(entry);
    });
  }
  if (!isPlainObject(value)) throw new TypeError("canonical JSON requires plain objects");
  const result = Object.create(null);
  for (const key of Object.keys(value).sort()) {
    if (value[key] === undefined) throw new TypeError(`canonical JSON does not support undefined field: ${key}`);
    result[key] = stable(value[key]);
  }
  return result;
}

function canonicalJson(value) {
  return JSON.stringify(stable(value));
}

function sha256(value) {
  if (!Buffer.isBuffer(value) && typeof value !== "string") throw new TypeError("sha256 input must be a string or Buffer");
  const bytes = Buffer.isBuffer(value) ? value : Buffer.from(value, "utf8");
  return `sha256:${crypto.createHash("sha256").update(bytes).digest("hex")}`;
}

function hashObject(value) {
  return sha256(canonicalJson(value));
}

function compareCodeUnits(left, right) {
  const a = String(left);
  const b = String(right);
  return a < b ? -1 : a > b ? 1 : 0;
}

function diagnosticDetail(value) {
  if (typeof value === "string") return value;
  if (value === null) return "null";
  if (["number", "boolean", "bigint", "undefined", "symbol"].includes(typeof value)) {
    try { return String(value); } catch { return "<invalid>"; }
  }
  return "<invalid>";
}

function deepFreeze(value, seen = new WeakSet()) {
  if (!value || typeof value !== "object" || seen.has(value)) return value;
  seen.add(value);
  for (const child of Object.values(value)) deepFreeze(child, seen);
  if (!Object.isFrozen(value)) Object.freeze(value);
  return value;
}

function sealed(value, hashField) {
  const base = cloneCanonical({ ...value, [hashField]: null });
  return deepFreeze(cloneCanonical({ ...base, [hashField]: hashObject(base) }));
}

function hashMatches(value, hashField) {
  if (!isPlainObject(value) || !isTaggedSha256(value[hashField])) return false;
  try { return value[hashField] === hashObject({ ...value, [hashField]: null }); }
  catch { return false; }
}

function exactKeys(value, allowed, required, label) {
  const diagnostics = [];
  if (!isPlainObject(value)) return [`${label}_not_object`];
  const permitted = new Set(allowed);
  const present = new Set(Object.keys(value));
  for (const key of present) if (!permitted.has(key)) diagnostics.push(`unknown_field:${label}.${key}`);
  for (const key of required) if (!present.has(key)) diagnostics.push(`missing_field:${label}.${key}`);
  return diagnostics;
}

function throwDiagnostics(code, label, diagnostics) {
  if (!diagnostics.length) return;
  const error = new Error(`${label} invalid: ${diagnostics.join(", ")}`);
  error.code = code;
  error.diagnostics = [...diagnostics];
  throw error;
}

function normalizedStrings(values, label, options = {}) {
  if (!Array.isArray(values)) throw Object.assign(new TypeError(`${label} must be an array`), { code: "array_required" });
  if (!isDenseArray(values)) throw Object.assign(new TypeError(`${label} must be a dense array without extra properties`), { code: "array_invalid" });
  const normalized = Array.from({ length: values.length }, (_, index) => {
    const value = values[index];
    if (typeof value !== "string" || !value.trim()) {
      throw Object.assign(new TypeError(`${label}[${index}] must be a non-empty string`), { code: "string_required" });
    }
    const item = value.trim();
    if (options.pattern && !options.pattern.test(item)) {
      throw Object.assign(new TypeError(`${label}[${index}] has an invalid value`), { code: "string_invalid" });
    }
    return item;
  });
  const unique = new Set(normalized);
  if (unique.size !== normalized.length) {
    throw Object.assign(new TypeError(`${label} must not contain duplicates`), { code: "duplicate_value" });
  }
  return [...unique].sort(compareCodeUnits);
}

function sortedUnique(values) {
  return isDenseArray(values)
    && values.every(value => typeof value === "string" && value.length > 0)
    && new Set(values).size === values.length
    && values.every((value, index) => index === 0 || compareCodeUnits(values[index - 1], value) < 0);
}

function validIsoTimestamp(value) {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{3})?Z$/.test(value)) return false;
  const time = Date.parse(value);
  if (!Number.isFinite(time)) return false;
  const canonical = new Date(time).toISOString();
  return value.includes(".") ? value === canonical : value === canonical.replace(".000Z", "Z");
}

function canonicalTimestamp(value) {
  return validIsoTimestamp(value) ? new Date(Date.parse(value)).toISOString() : null;
}

function isCanonicalTimestamp(value) {
  return typeof value === "string" && canonicalTimestamp(value) === value;
}

function safeRelativePath(value, prefix = null) {
  if (typeof value !== "string" || !value || value.length > 512 || value !== value.trim()
      || value.includes("\\") || /[\u0000-\u001f\u007f<>:"|?*]/.test(value)) return false;
  if (value.startsWith("/") || /^[A-Za-z]:/.test(value)) return false;
  const segments = value.split("/");
  if (segments.some(segment => !segment || segment.length > 255 || segment !== segment.trim()
      || segment === "." || segment === ".." || segment.endsWith(".")
      || /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(segment))) return false;
  return !prefix || segments[0] === prefix;
}

function diagnosticsForEvidenceRef(value, label = "evidence_ref") {
  const diagnostics = exactKeys(value, ["path", "sha256"], ["path", "sha256"], label);
  if (!isPlainObject(value)) return diagnostics;
  if (!safeRelativePath(value.path, "artifacts")) diagnostics.push(`${label}_path_invalid`);
  if (!isRawSha256(value.sha256)) diagnostics.push(`${label}_hash_invalid`);
  return diagnostics;
}

function diagnosticsForProjectFileBinding(value, label = "project_file") {
  const diagnostics = exactKeys(value, ["path", "sha256"], ["path", "sha256"], label);
  if (!isPlainObject(value)) return diagnostics;
  if (!safeRelativePath(value.path)) diagnostics.push(`${label}_path_invalid`);
  if (!isRawSha256(value.sha256)) diagnostics.push(`${label}_hash_invalid`);
  return diagnostics;
}

function diagnosticsForProjectRevision(value, label = "project_revision") {
  const diagnostics = exactKeys(value, ["algorithm", "hash", "file_count"], ["algorithm", "hash", "file_count"], label);
  if (!isPlainObject(value)) return diagnostics;
  if (value.algorithm !== "sha256-path-content-v1") diagnostics.push(`${label}_algorithm_invalid`);
  if (!isRawSha256(value.hash)) diagnostics.push(`${label}_hash_invalid`);
  if (!Number.isSafeInteger(value.file_count) || value.file_count < 0) diagnostics.push(`${label}_file_count_invalid`);
  return diagnostics;
}

function diagnosticsForEvidenceRevision(value, label = "evidence_revision") {
  const diagnostics = exactKeys(value, ["algorithm", "hash", "entry_count"], ["algorithm", "hash", "entry_count"], label);
  if (!isPlainObject(value)) return diagnostics;
  if (value.algorithm !== "sha256-milestone-evidence-v1") diagnostics.push(`${label}_algorithm_invalid`);
  if (!isRawSha256(value.hash)) diagnostics.push(`${label}_hash_invalid`);
  if (!Number.isSafeInteger(value.entry_count) || value.entry_count < 0) diagnostics.push(`${label}_entry_count_invalid`);
  return diagnostics;
}

function workflowRevisionHash(components) {
  const digest = crypto.createHash("sha256");
  for (const name of WORKFLOW_COMPONENTS) digest.update(name).update("\0").update(components[name]).update("\n");
  return digest.digest("hex");
}

function diagnosticsForWorkflowRevision(value, label = "workflow_revision") {
  const diagnostics = exactKeys(
    value,
    ["algorithm", "hash", "file_count", "components"],
    ["algorithm", "hash", "file_count", "components"],
    label
  );
  if (!isPlainObject(value)) return diagnostics;
  if (value.algorithm !== "sha256-workflow-contract-v1") diagnostics.push(`${label}_algorithm_invalid`);
  if (!isRawSha256(value.hash)) diagnostics.push(`${label}_hash_invalid`);
  if (value.file_count !== WORKFLOW_COMPONENTS.length) diagnostics.push(`${label}_file_count_invalid`);
  diagnostics.push(...exactKeys(value.components, WORKFLOW_COMPONENTS, WORKFLOW_COMPONENTS, `${label}.components`));
  if (isPlainObject(value.components)) {
    for (const name of WORKFLOW_COMPONENTS) {
      if (!isRawSha256(value.components[name])) diagnostics.push(`${label}_component_hash_invalid:${name}`);
    }
    if (!diagnostics.some(item => item.includes("component") || item.endsWith("_hash_invalid"))
        && value.hash !== workflowRevisionHash(value.components)) {
      diagnostics.push(`${label}_aggregate_hash_invalid`);
    }
  }
  return diagnostics;
}

function cloneCanonical(value) {
  return JSON.parse(canonicalJson(value));
}

module.exports = {
  RAW_SHA256,
  TAGGED_SHA256,
  SAFE_ID,
  WORKFLOW_COMPONENTS,
  canonicalTimestamp,
  canonicalJson,
  cloneCanonical,
  compareCodeUnits,
  deepFreeze,
  diagnosticDetail,
  diagnosticsForEvidenceRef,
  diagnosticsForEvidenceRevision,
  diagnosticsForProjectFileBinding,
  diagnosticsForProjectRevision,
  diagnosticsForWorkflowRevision,
  exactKeys,
  hashMatches,
  hashObject,
  isDenseArray,
  isRawSha256,
  isSafeId,
  isTaggedSha256,
  isPlainObject,
  isCanonicalTimestamp,
  normalizedStrings,
  safeRelativePath,
  sealed,
  sha256,
  sortedUnique,
  stable,
  stringMatches,
  throwDiagnostics,
  validIsoTimestamp,
  workflowRevisionHash
};
