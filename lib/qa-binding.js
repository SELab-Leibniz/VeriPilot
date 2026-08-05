#!/usr/bin/env node
// qa-binding.js - stable per-milestone QA evidence revision.
const crypto = require("crypto");
const fs = require("fs");
const statusIntegrity = require("./status-integrity.js");
const safeArtifacts = require("./safe-artifacts.js");
const WORKFLOW_CONTRACT_FILES = ["IR.md", "SR.md", "kit-map.md", "PilotPlan.md", "relations.json", "PRD.md"];

function sha256(value) {
  return crypto.createHash("sha256").update(value).digest("hex");
}
function compareCodeUnits(left, right) {
  return left < right ? -1 : left > right ? 1 : 0;
}
function splitRow(line) {
  return line.trim().replace(/^\|/, "").replace(/\|$/, "").split("|").map(cell => cell.trim());
}
function statusRowsFromText(text, srs) {
  const wanted = new Set((srs || []).map(sr => String(sr).toUpperCase()));
  const lines = String(text || "").split(/\r?\n/);
  const selected = [];
  for (let i = 0; i < lines.length - 1; i += 1) {
    if (!lines[i].trim().startsWith("|") || !lines[i + 1].trim().startsWith("|")) continue;
    const headers = splitRow(lines[i]);
    const srColumn = headers.findIndex(header => /^(?:sr|requirement(?: id)?|需求(?:编号|ID)?)$/i.test(header.replace(/[`*_]/g, "").trim()));
    if (srColumn < 0 || !splitRow(lines[i + 1]).every(cell => /^:?-{3,}:?$/.test(cell))) continue;
    const matching = [];
    for (let row = i + 2; row < lines.length && lines[row].trim().startsWith("|"); row += 1) {
      const cells = splitRow(lines[row]);
      const normalized = String(cells[srColumn] || "").replace(/[`*_]/g, "").trim().toUpperCase();
      if (wanted.has(normalized)) matching.push(cells.join("|"));
    }
    if (matching.length) selected.push(headers.join("|"), splitRow(lines[i + 1]).join("|"), ...matching);
  }
  return selected;
}
function statusRows(reqDir, srs) {
  const status = statusIntegrity.readStatusFile(reqDir);
  if (!status.ok) {
    if (status.missing) return [];
    throw new Error(status.reason);
  }
  return statusRowsFromText(status.text, srs);
}
function traceRecords(text, name, milestone) {
  return String(text || "").split(/\r?\n/).map((line, index) => ({ line, index }))
    .filter(item => item.line.trim()).map(item => {
      let record;
      try { record = JSON.parse(item.line); }
      catch { throw new Error(`${name} line ${item.index + 1} is invalid JSON`); }
      if (!record || typeof record !== "object" || Array.isArray(record)) {
        throw new Error(`${name} line ${item.index + 1} is not a JSON object`);
      }
      return record;
    }).filter(record => String(record.milestone || "").toUpperCase() === String(milestone || "").toUpperCase());
}
function finishEvidenceRevision(entries) {
  entries.sort((left, right) => compareCodeUnits(left.name, right.name));
  const digest = crypto.createHash("sha256");
  for (const entry of entries) digest.update(entry.name).update("\0").update(entry.hash).update("\n");
  return {
    algorithm: "sha256-milestone-evidence-v1",
    hash: digest.digest("hex"),
    entry_count: entries.length
  };
}
function workflowContractRevision(reqDir) {
  const entries = WORKFLOW_CONTRACT_FILES.map(name => {
    const loaded = safeArtifacts.readRequestRootFileIfExists(reqDir, name, name);
    if (!loaded.exists) {
      throw new Error(`workflow contract file is missing or unsafe: ${name}`);
    }
    const text = loaded.text.replace(/^\uFEFF/, "");
    return { name, hash: sha256(text) };
  });
  const digest = crypto.createHash("sha256");
  for (const entry of entries) digest.update(entry.name).update("\0").update(entry.hash).update("\n");
  return {
    algorithm: "sha256-workflow-contract-v1",
    hash: digest.digest("hex"),
    file_count: entries.length,
    components: Object.fromEntries(entries.map(entry => [entry.name, entry.hash]))
  };
}
function workflowContractRevisionFromSnapshots(snapshots) {
  const map = snapshots instanceof Map ? snapshots : new Map(Object.entries(snapshots || {}));
  const entries = WORKFLOW_CONTRACT_FILES.map(name => {
    const snapshot = map.get(name);
    if (!snapshot || !Buffer.isBuffer(snapshot.buffer)) {
      throw new Error(`workflow contract snapshot is missing: ${name}`);
    }
    return { name, hash: sha256(snapshot.text.replace(/^\uFEFF/, "")) };
  });
  const digest = crypto.createHash("sha256");
  for (const entry of entries) digest.update(entry.name).update("\0").update(entry.hash).update("\n");
  return {
    algorithm: "sha256-workflow-contract-v1",
    hash: digest.digest("hex"),
    file_count: entries.length,
    components: Object.fromEntries(entries.map(entry => [entry.name, entry.hash]))
  };
}
function milestoneEvidenceRevision(reqDir, milestone, srs = []) {
  const reqRoot = safeArtifacts.requestRoot(reqDir);
  const id = String(milestone || "").toLowerCase();
  const entries = [];
  const artifactRoot = safeArtifacts.artifactRootIfExists(reqRoot);
  if (artifactRoot.exists) {
    for (const entry of fs.readdirSync(artifactRoot.root, { withFileTypes: true })) {
      if (!entry.isFile() || entry.isSymbolicLink()) continue;
      const lower = entry.name.toLowerCase();
      if (!lower.startsWith(`${id}-`) && !lower.startsWith(`milestone-${id}-`)) continue;
      const loaded = safeArtifacts.readArtifactFileIfExists(reqRoot, entry.name, entry.name);
      if (!loaded.exists) throw new Error(`milestone evidence changed while it was being read: ${entry.name}`);
      entries.push({ name: `artifacts/${entry.name}`, hash: sha256(loaded.buffer) });
    }
    for (const name of ["skill-calls.jsonl", "agent-calls.jsonl", "capability-calls.jsonl", "evidence-provenance.jsonl"]) {
      const loaded = safeArtifacts.readArtifactFileIfExists(reqRoot, name, name);
      if (!loaded.exists) continue;
      const records = traceRecords(loaded.text, name, milestone);
      if (records.length) entries.push({ name: `artifacts/${name}#${milestone}`, hash: sha256(records.map(record => JSON.stringify(record)).join("\n")) });
    }
  }
  const rows = statusRows(reqRoot, srs);
  if (rows.length) entries.push({ name: `prd-status.md#${milestone}`, hash: sha256(rows.join("\n")) });
  return finishEvidenceRevision(entries);
}

function milestoneEvidenceRevisionFromSnapshots(milestone, srs, snapshots, statusText) {
  const id = String(milestone || "").toLowerCase();
  const entries = [];
  const map = snapshots instanceof Map ? snapshots : new Map(Object.entries(snapshots || {}));
  for (const [name, snapshot] of map.entries()) {
    if (!snapshot || !Buffer.isBuffer(snapshot.buffer)) continue;
    const lower = String(name).toLowerCase();
    if (lower.startsWith(`${id}-`) || lower.startsWith(`milestone-${id}-`)) {
      entries.push({ name: `artifacts/${name}`, hash: sha256(snapshot.buffer) });
    }
  }
  for (const name of ["skill-calls.jsonl", "agent-calls.jsonl", "capability-calls.jsonl", "evidence-provenance.jsonl"]) {
    const snapshot = map.get(name);
    if (!snapshot) continue;
    const records = traceRecords(snapshot.text, name, milestone);
    if (records.length) entries.push({ name: `artifacts/${name}#${milestone}`, hash: sha256(records.map(record => JSON.stringify(record)).join("\n")) });
  }
  const rows = statusRowsFromText(statusText, srs);
  if (rows.length) entries.push({ name: `prd-status.md#${milestone}`, hash: sha256(rows.join("\n")) });
  return finishEvidenceRevision(entries);
}

module.exports = {
  milestoneEvidenceRevision,
  milestoneEvidenceRevisionFromSnapshots,
  workflowContractRevision,
  workflowContractRevisionFromSnapshots
};
