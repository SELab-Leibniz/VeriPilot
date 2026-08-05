#!/usr/bin/env node
// revision-manifest.js - sealed entry manifests for local aggregate revisions.
"use strict";

const crypto = require("crypto");
const integrity = require("./integrity-envelope.js");

const PROJECT_MANIFEST_SCHEMA = "veripilot.project_revision_manifest.v1";
const EVIDENCE_MANIFEST_SCHEMA = "veripilot.evidence_revision_manifest.v1";

function strictInput(value, allowed, required, label, code) {
  integrity.throwDiagnostics(code, label, integrity.exactKeys(value, allowed, required, label));
}

function aggregate(entries) {
  if (!integrity.isDenseArray(entries)) throw new TypeError("revision entries must be a dense array without extra properties");
  const digest = crypto.createHash("sha256");
  for (const entry of entries) digest.update(entry.path).update("\0").update(entry.sha256).update("\n");
  return digest.digest("hex");
}

function evidenceKey(value) {
  if (!integrity.safeRelativePath(value)) return false;
  if (value.startsWith("artifacts/") || value === "prd-status.md") return true;
  return /^prd-status\.md#[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/.test(value);
}

function normalizeEntries(values, label, pathValidator) {
  if (!Array.isArray(values)) throw Object.assign(new TypeError(`${label} must be an array`), { code: "revision_manifest_entries_invalid" });
  if (!integrity.isDenseArray(values)) throw Object.assign(new TypeError(`${label} must be a dense array without extra properties`), { code: "revision_manifest_entries_invalid" });
  const entries = Array.from({ length: values.length }, (_, index) => {
    const entry = values[index];
    strictInput(entry, ["path", "sha256"], ["path", "sha256"], `${label}[${index}]`, "revision_manifest_entry_invalid");
    if (!pathValidator(entry.path)) throw Object.assign(new TypeError(`${label}[${index}].path is invalid`), { code: "revision_manifest_path_invalid" });
    if (!integrity.isRawSha256(entry.sha256)) throw Object.assign(new TypeError(`${label}[${index}].sha256 is invalid`), { code: "revision_manifest_hash_invalid" });
    return { path: entry.path, sha256: entry.sha256 };
  }).sort((left, right) => integrity.compareCodeUnits(left.path, right.path));
  if (new Set(entries.map(entry => entry.path.toLowerCase())).size !== entries.length) {
    throw Object.assign(new Error(`${label} contains duplicate or case-conflicting paths`), { code: "revision_manifest_entry_duplicate" });
  }
  return entries;
}

function createProjectManifest(input = {}) {
  strictInput(input, ["revision", "entries"], ["revision", "entries"], "project_manifest_input", "project_manifest_invalid");
  integrity.throwDiagnostics("project_revision_invalid", "project revision", integrity.diagnosticsForProjectRevision(input.revision));
  const entries = normalizeEntries(input.entries, "project_manifest.entries", integrity.safeRelativePath);
  if (input.revision.file_count !== entries.length || input.revision.hash !== aggregate(entries)) {
    throw Object.assign(new Error("project manifest does not reproduce its project revision"), { code: "project_manifest_revision_mismatch" });
  }
  const value = integrity.sealed({
    schema_version: PROJECT_MANIFEST_SCHEMA,
    schema_revision: 1,
    revision: integrity.cloneCanonical(input.revision),
    entries
  }, "manifest_hash");
  integrity.throwDiagnostics("project_manifest_invalid", "project manifest", diagnosticsForProjectManifest(value));
  return value;
}

function createEvidenceManifest(input = {}) {
  strictInput(input, ["revision", "entries"], ["revision", "entries"], "evidence_manifest_input", "evidence_manifest_invalid");
  integrity.throwDiagnostics("evidence_revision_invalid", "evidence revision", integrity.diagnosticsForEvidenceRevision(input.revision));
  const entries = normalizeEntries(input.entries, "evidence_manifest.entries", evidenceKey);
  if (input.revision.entry_count !== entries.length || input.revision.hash !== aggregate(entries)) {
    throw Object.assign(new Error("evidence manifest does not reproduce its milestone evidence revision"), { code: "evidence_manifest_revision_mismatch" });
  }
  const value = integrity.sealed({
    schema_version: EVIDENCE_MANIFEST_SCHEMA,
    schema_revision: 1,
    revision: integrity.cloneCanonical(input.revision),
    entries
  }, "manifest_hash");
  integrity.throwDiagnostics("evidence_manifest_invalid", "evidence manifest", diagnosticsForEvidenceManifest(value));
  return value;
}

function diagnosticsForEntries(entries, label, pathValidator) {
  const diagnostics = [];
  if (!Array.isArray(entries)) return [`${label}_not_array`];
  if (!integrity.isDenseArray(entries)) return [`${label}_not_dense`];
  const paths = new Set();
  let previous = null;
  Array.from({ length: entries.length }, (_, index) => entries[index]).forEach((entry, index) => {
    const entryLabel = `${label}[${index}]`;
    diagnostics.push(...integrity.exactKeys(entry, ["path", "sha256"], ["path", "sha256"], entryLabel));
    if (!integrity.isPlainObject(entry)) return;
    if (!pathValidator(entry.path)) diagnostics.push(`${entryLabel}_path_invalid`);
    if (!integrity.isRawSha256(entry.sha256)) diagnostics.push(`${entryLabel}_hash_invalid`);
    if (typeof entry.path === "string") {
      const folded = entry.path.toLowerCase();
      if (paths.has(folded)) diagnostics.push(`${label}_path_duplicate`);
      paths.add(folded);
      if (previous !== null && integrity.compareCodeUnits(previous, entry.path) >= 0) diagnostics.push(`${label}_not_canonical`);
      previous = entry.path;
    }
  });
  return diagnostics;
}

function diagnosticsForProjectManifest(value) {
  const keys = ["schema_version", "schema_revision", "revision", "entries", "manifest_hash"];
  const diagnostics = integrity.exactKeys(value, keys, keys, "project_manifest");
  if (!integrity.isPlainObject(value)) return diagnostics;
  if (value.schema_version !== PROJECT_MANIFEST_SCHEMA || value.schema_revision !== 1) diagnostics.push("project_manifest_schema_invalid");
  if (!integrity.hashMatches(value, "manifest_hash")) diagnostics.push("project_manifest_hash_invalid");
  const revisionDiagnostics = integrity.diagnosticsForProjectRevision(value.revision, "project_manifest.revision");
  diagnostics.push(...revisionDiagnostics);
  const entryDiagnostics = diagnosticsForEntries(value.entries, "project_manifest.entries", integrity.safeRelativePath);
  diagnostics.push(...entryDiagnostics);
  if (!revisionDiagnostics.length && !entryDiagnostics.length
      && (value.revision.file_count !== value.entries.length || value.revision.hash !== aggregate(value.entries))) diagnostics.push("project_manifest_revision_mismatch");
  return [...new Set(diagnostics)];
}

function diagnosticsForEvidenceManifest(value) {
  const keys = ["schema_version", "schema_revision", "revision", "entries", "manifest_hash"];
  const diagnostics = integrity.exactKeys(value, keys, keys, "evidence_manifest");
  if (!integrity.isPlainObject(value)) return diagnostics;
  if (value.schema_version !== EVIDENCE_MANIFEST_SCHEMA || value.schema_revision !== 1) diagnostics.push("evidence_manifest_schema_invalid");
  if (!integrity.hashMatches(value, "manifest_hash")) diagnostics.push("evidence_manifest_hash_invalid");
  const revisionDiagnostics = integrity.diagnosticsForEvidenceRevision(value.revision, "evidence_manifest.revision");
  diagnostics.push(...revisionDiagnostics);
  const entryDiagnostics = diagnosticsForEntries(value.entries, "evidence_manifest.entries", evidenceKey);
  diagnostics.push(...entryDiagnostics);
  if (!revisionDiagnostics.length && !entryDiagnostics.length
      && (value.revision.entry_count !== value.entries.length || value.revision.hash !== aggregate(value.entries))) diagnostics.push("evidence_manifest_revision_mismatch");
  return [...new Set(diagnostics)];
}

function contains(manifest, ref) {
  return Boolean(
    manifest && integrity.isDenseArray(manifest.entries) && integrity.isPlainObject(ref)
    && manifest.entries.some(entry => entry.path === ref.path && entry.sha256 === ref.sha256)
  );
}

module.exports = {
  PROJECT_MANIFEST_SCHEMA,
  EVIDENCE_MANIFEST_SCHEMA,
  aggregate,
  contains,
  createProjectManifest,
  createEvidenceManifest,
  diagnosticsForProjectManifest,
  diagnosticsForEvidenceManifest,
  evidenceKey
};
