#!/usr/bin/env node
// build-integrity.js - validate the latest source-bound capability-runner build.
const fs = require("fs");
const crypto = require("crypto");
const binaryEvidence = require("./binary-evidence.js");
const safeArtifacts = require("./safe-artifacts.js");

function canonicalSamePath(left, right) {
  try { return fs.realpathSync(left) === fs.realpathSync(right); }
  catch { return false; }
}

function sha256Buffer(buffer) {
  return crypto.createHash("sha256").update(buffer).digest("hex");
}

function looksSuccessfulBuildLog(text) {
  text = String(text || "").replace(/^\uFEFF/, "");
  if (/COMPILE RESULT\s*:\s*FAIL|BUILD FAILED|hvigor ERROR|ArkTS Compiler Error|\b(?:error|fatal|panic|exception)\b|exit(?:_code|\s+code)?\s*[=:]\s*(?!0\b)\d+|status\s*:\s*failed/i.test(text)) return false;
  return /BUILD SUCCESS|COMPILE RESULT\s*:\s*SUCCESS|exit(?:_code|\s+code)?\s*[=:]\s*0\b|assembleHap|Finished\s*:/i.test(text);
}

function readCalls(reqDir, milestone) {
  let loaded;
  try { loaded = safeArtifacts.readArtifactFileIfExists(reqDir, "capability-calls.jsonl", "capability call log"); }
  catch (error) { return { ok: false, calls: [], reason: error.message }; }
  if (!loaded.exists) return { ok: false, calls: [], reason: "artifacts/capability-calls.jsonl is missing or unsafe" };
  const calls = [];
  const lines = loaded.text.split(/\r?\n/);
  for (let index = 0; index < lines.length; index += 1) {
    if (!lines[index].trim()) continue;
    let record;
    try { record = JSON.parse(lines[index]); }
    catch { return { ok: false, calls: [], reason: `capability-calls.jsonl line ${index + 1} is invalid JSON` }; }
    if (!record || typeof record !== "object" || Array.isArray(record)) {
      return { ok: false, calls: [], reason: `capability-calls.jsonl line ${index + 1} is not a JSON object` };
    }
    if (String(record.milestone || "").toUpperCase() === String(milestone || "").toUpperCase()) calls.push(record);
  }
  return { ok: true, calls, reason: "" };
}

function buildAttempts(calls) {
  return calls.filter(call => String(call && call.phase || "").toLowerCase() === "build_loop"
    && String(call && call.command || "").toLowerCase() === "build"
    && call && call.record_source === "capability-runner");
}

function validateBuild(reqDir, call, binding, milestone) {
  const fail = reason => ({ ok: false, reason, call, runId: null, evidenceHashes: [] });
  if (!call) return fail("no capability-runner build attempt is recorded");
  if (call.schema_version !== "veripilot.capability_call.v1") return fail("latest build has an invalid schema_version");
  if (typeof call.run_id !== "string" || !call.run_id.trim()) return fail("latest build has no run_id");
  if (String(call.milestone || "").toUpperCase() !== String(milestone || "").toUpperCase()) return fail("latest build milestone does not match");
  if (String(call.status || "").toLowerCase() !== "ok"
      || String(call.adapter_status || "").toLowerCase() !== "ok"
      || Number(call.exit_code) !== 0) return fail("latest build did not finish successfully");
  const validation = call.output_validation || {};
  if (validation.ok !== true || validation.expected_schema !== "veripilot.adapter_result.v1"
      || validation.actual_schema !== "veripilot.adapter_result.v1") return fail("latest build adapter output was not schema-validated");
  if (!canonicalSamePath(call.project, binding.project)) return fail("latest build targets a different project");
  const workflow = call.workflow_binding || {};
  if (workflow.approved_plan_hash !== binding.approvedPlanHash
      || workflow.prd_hash !== binding.prdHash
      || workflow.project_source_hash !== binding.projectSourceHash
      || workflow.project_source_algorithm !== "sha256-path-content-v1") {
    return fail("latest build is not bound to the current workflow/source revision");
  }
  const declared = new Set(Array.isArray(call.evidence) ? call.evidence : []);
  if (!declared.has("build_log") || !declared.has("hap_artifact")) return fail("latest build did not declare build_log and hap_artifact evidence");
  const archived = Array.isArray(call.archived_evidence) ? call.archived_evidence : [];
  const hashes = [];
  const destinations = new Set();
  for (const type of ["build_log", "hap_artifact"]) {
    const matches = archived.filter(item => item && item.ok === true && item.type === type
      && String(item.milestone || "").toUpperCase() === String(milestone || "").toUpperCase());
    if ((type === "build_log" && matches.length !== 1) || (type === "hap_artifact" && matches.length < 1)) {
      return fail(type === "build_log"
        ? "latest build must archive exactly one build_log"
        : "latest build must archive at least one hap_artifact");
    }
    for (const item of matches) {
      if (!/^artifacts\/[A-Za-z0-9][A-Za-z0-9._-]*$/.test(String(item.destination || ""))
          || !/^[a-f0-9]{64}$/i.test(String(item.sha256 || ""))) return fail(`latest build ${type} metadata is invalid`);
      if (destinations.has(item.destination)) return fail(`latest build repeats archived destination ${item.destination}`);
      destinations.add(item.destination);
      const name = item.destination.slice("artifacts/".length);
      if (!name.toLowerCase().startsWith(`${String(milestone || "").toLowerCase()}-`)) return fail(`latest build ${type} is not milestone-scoped`);
      let artifact;
      try { artifact = safeArtifacts.readArtifactFileIfExists(reqDir, name, `${type} evidence`); }
      catch (error) { return fail(error.message); }
      if (!artifact.exists || sha256Buffer(artifact.buffer) !== item.sha256) return fail(`latest build ${type} hash does not match the archived file`);
      if (type === "build_log" && !looksSuccessfulBuildLog(artifact.text)) return fail("latest archived build log is not successful");
      if (type === "hap_artifact") {
        const inspected = binaryEvidence.inspectEvidenceBuffer(artifact.buffer, "hap_artifact", artifact.file);
        if (!inspected.ok || inspected.sha256 !== item.sha256) return fail("latest archived HAP is invalid");
      }
      hashes.push(`${item.destination}=${item.sha256}`);
    }
  }
  return { ok: true, reason: "", call, runId: call.run_id, evidenceHashes: hashes.sort() };
}

function inspectLatestBuild(reqDir, milestone, binding) {
  const read = readCalls(reqDir, milestone);
  if (!read.ok) return { ok: false, reason: read.reason, call: null, runId: null, evidenceHashes: [] };
  const attempts = buildAttempts(read.calls);
  const latest = attempts.length ? attempts[attempts.length - 1] : null;
  return validateBuild(reqDir, latest, binding, milestone);
}

module.exports = { readCalls, buildAttempts, validateBuild, inspectLatestBuild };
