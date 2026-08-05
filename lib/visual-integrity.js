#!/usr/bin/env node
// visual-integrity.js - independently validate QA-bound runtime screenshot proof.
const crypto = require("crypto");
const fs = require("fs");
const path = require("path");
const binaryEvidence = require("./binary-evidence.js");
const buildIntegrity = require("./build-integrity.js");
const pilotRelations = require("./pilot-relations.js");
const uiAssertionIntegrity = require("./ui-assertion-integrity.js");
const safeArtifacts = require("./safe-artifacts.js");

function sha256(buffer) { return crypto.createHash("sha256").update(buffer).digest("hex"); }
function samePath(left, right) {
  try { return fs.realpathSync(left) === fs.realpathSync(right); }
  catch { return false; }
}
function safeArtifact(reqDir, destination, snapshots = null) {
  if (!/^artifacts\/[A-Za-z0-9][A-Za-z0-9._-]*$/.test(String(destination || ""))) return null;
  if (snapshots && snapshots.has(destination)) return snapshots.get(destination);
  try {
    const loaded = safeArtifacts.readArtifactFileIfExists(
      reqDir,
      String(destination).slice("artifacts/".length),
      destination
    );
    const snapshot = loaded.exists ? loaded : null;
    if (snapshots) snapshots.set(destination, snapshot);
    return snapshot;
  } catch {
    if (snapshots) snapshots.set(destination, null);
    return null;
  }
}
function fields(text) {
  const out = {};
  for (const line of String(text || "").split(/\r?\n/)) {
    const match = line.match(/^([A-Za-z][A-Za-z ]+):\s*(.*?)\s*$/);
    if (match) out[match[1].toLowerCase()] = match[2];
  }
  return out;
}
function readJsonlStrict(text, name) {
  return String(text || "").split(/\r?\n/).map((line, index) => ({ line, index }))
    .filter(item => item.line.trim()).map(item => {
      let value;
      try { value = JSON.parse(item.line); }
      catch { throw new Error(`${name} line ${item.index + 1} is invalid JSON`); }
      if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error(`${name} line ${item.index + 1} is not an object`);
      return value;
    });
}
function inspectBoundVisual(reqDir, milestone, binding, context) {
  const snapshots = new Map();
  const artifact = destination => safeArtifact(reqDir, destination, snapshots);
  const build = buildIntegrity.inspectLatestBuild(reqDir, milestone, {
    project: context.project,
    approvedPlanHash: context.planHash,
    prdHash: context.prdHash,
    projectSourceHash: context.projectSourceHash
  });
  if (!build.ok || binding.latest_build_run_id !== build.runId
      || JSON.stringify([...(binding.latest_build_evidence_hashes || [])].sort()) !== JSON.stringify(build.evidenceHashes)) {
    return { ok: false, reason: `QA visual binding does not match the latest validated build: ${build.reason || "build binding mismatch"}` };
  }
  const evidence = Array.isArray(binding.visual_evidence) ? binding.visual_evidence : [];
  if (!evidence.length) return { ok: false, reason: "visual evidence binding is missing" };
  const normalized = [];
  for (const item of evidence) {
    const file = artifact(item && item.destination);
    if (!file || !/^[a-f0-9]{64}$/i.test(String(item && item.sha256 || "")) || sha256(file.buffer) !== item.sha256
        || !binaryEvidence.inspectEvidenceBuffer(file.buffer, "app_screenshot", file.file).ok
        || ![`${String(milestone).toLowerCase()}-`, `milestone-${String(milestone).toLowerCase()}-`]
          .some(prefix => path.basename(file.file).toLowerCase().startsWith(prefix))) {
      return { ok: false, reason: `bound screenshot is missing, unsafe, invalid, or changed: ${item && item.destination || "unknown"}` };
    }
    normalized.push(`${path.basename(file.file)}=${item.sha256}`);
  }
  normalized.sort();
  const proof = binding.visual_provenance || {};
  if (proof.mode === "human") {
    const file = artifact(proof.destination);
    if (!file || !/^[a-f0-9]{64}$/i.test(String(proof.sha256 || "")) || sha256(file.buffer) !== proof.sha256) {
      return { ok: false, reason: "bound human visual confirmation is missing or changed" };
    }
    const value = fields(file.text.replace(/^\uFEFF/, ""));
    const recorded = String(value["screenshot hashes"] || "").split(/\s*,\s*/).filter(Boolean).sort();
    if (String(value.action || "").toLowerCase() !== "approve"
        || String(value["confirmed by"] || "").toLowerCase() !== "user"
        || value["approved plan hash"] !== context.planHash
        || value["prd hash"] !== context.prdHash
        || value["project source hash"] !== context.projectSourceHash
        || value["project source algorithm"] !== context.projectSourceAlgorithm
        || value["latest build run id"] !== build.runId
        || JSON.stringify(String(value["latest build evidence hashes"] || "").split(/\s*,\s*/).filter(Boolean).sort()) !== JSON.stringify(build.evidenceHashes)
        || !samePath(value.project, context.project)
        || JSON.stringify(recorded) !== JSON.stringify(normalized)) {
      return { ok: false, reason: "bound human visual confirmation does not match the final workflow/project/screenshots" };
    }
    return { ok: true };
  }
  if (proof.mode === "runner" && proof.run_id) {
    let calls;
    try {
      const log = artifact("artifacts/capability-calls.jsonl");
      if (!log) throw new Error("capability-calls.jsonl is missing or unsafe");
      calls = readJsonlStrict(log.text, "capability-calls.jsonl");
    }
    catch (error) { return { ok: false, reason: error.message }; }
    const call = calls.find(item => item.run_id === proof.run_id);
    const runtime = calls.find(item => item.run_id === proof.runtime_run_id);
    const assertionCall = calls.find(item => item.run_id === proof.assertion_run_id);
    const buildCall = calls.find(item => item.run_id === proof.build_run_id);
    const buildIndex = calls.indexOf(buildCall);
    const runtimeIndex = calls.indexOf(runtime);
    const assertionIndex = calls.indexOf(assertionCall);
    const screenshotIndex = calls.indexOf(call);
    const proofIds = [proof.build_run_id, proof.runtime_run_id, proof.assertion_run_id, proof.run_id];
    const uniqueProofIds = proofIds.every(id => typeof id === "string" && id.trim())
      && new Set(proofIds).size === proofIds.length
      && proofIds.every(id => calls.filter(item => item && item.run_id === id).length === 1);
    const validation = call && call.output_validation || {};
    const archived = call && Array.isArray(call.archived_evidence) ? call.archived_evidence : [];
    const archivedScreenshots = archived.filter(item => item && item.ok === true && item.type === "app_screenshot")
      .map(item => `${path.basename(String(item.destination || ""))}=${item.sha256}`).sort();
    const boundCall = (candidate, command) => {
      const check = candidate && candidate.output_validation || {};
      const workflow = candidate && candidate.workflow_binding || {};
      return candidate && candidate.record_source === "capability-runner" && String(candidate.command || "").toLowerCase() === command
        && String(candidate.milestone || "").toUpperCase() === String(milestone).toUpperCase()
        && String(candidate.status || "").toLowerCase() === "ok" && String(candidate.adapter_status || "").toLowerCase() === "ok"
        && Number(candidate.exit_code) === 0 && check.ok === true
        && check.expected_schema === "veripilot.adapter_result.v1" && check.actual_schema === "veripilot.adapter_result.v1"
        && samePath(candidate.project, context.project) && workflow.approved_plan_hash === context.planHash
        && workflow.prd_hash === context.prdHash && workflow.project_source_hash === context.projectSourceHash
        && workflow.project_source_algorithm === context.projectSourceAlgorithm;
    };
    const intact = (candidate, type) => (candidate && Array.isArray(candidate.archived_evidence) ? candidate.archived_evidence : []).filter(item => {
      if (!item || item.ok !== true || item.type !== type || !/^[a-f0-9]{64}$/i.test(String(item.sha256 || ""))) return false;
      const file = artifact(item.destination);
      return Boolean(file) && sha256(file.buffer) === item.sha256;
    });
    const assertion = assertionCall && assertionCall.adapter_summary && assertionCall.adapter_summary.ui_assertion;
    const expected = String(assertion && assertion.expected || "").trim();
    let prd = "";
    try {
      const loadedPrd = safeArtifacts.readRequestRootFileIfExists(reqDir, "PRD.md", "PRD.md");
      if (loadedPrd.exists
          && crypto.createHash("sha256").update(loadedPrd.text.replace(/^\uFEFF/, "")).digest("hex").slice(0, 16) === context.prdHash) {
        prd = loadedPrd.text;
      }
    } catch {}
    let milestoneSrs = [];
    try {
      const loadedRelations = safeArtifacts.readRequestRootFileIfExists(reqDir, "relations.json", "relations.json");
      const loadedPlan = safeArtifacts.readRequestRootFileIfExists(reqDir, "PilotPlan.md", "PilotPlan.md");
      const loadedSr = safeArtifacts.readRequestRootFileIfExists(reqDir, "SR.md", "SR.md");
      if (!loadedRelations.exists) throw new Error("relations.json is missing");
      if (!loadedPlan.exists) throw new Error("PilotPlan.md is missing");
      if (!loadedSr.exists) throw new Error("SR.md is missing");
      const graph = JSON.parse(loadedRelations.text.replace(/^\uFEFF/, ""));
      const checked = pilotRelations.validateGraph(graph, reqDir, {
        planText: loadedPlan.text,
        srText: loadedSr.text,
        relationsPresent: true
      });
      if (!checked.ok) throw new Error("relations.json is invalid");
      const relationInfo = pilotRelations.milestoneInfoFromGraph(checked.graph);
      milestoneSrs = relationInfo[String(milestone).toUpperCase()]
        ? relationInfo[String(milestone).toUpperCase()].contains_srs
        : [];
    } catch {}
    const scopedExpectation = uiAssertionIntegrity.inspectScopedExpectation(prd, milestone, milestoneSrs, expected);
    const layoutMatches = intact(assertionCall, "verify_output").some(item => {
      const file = artifact(item.destination);
      try { return file.text.toLocaleLowerCase().includes(expected.toLocaleLowerCase()); }
      catch { return false; }
    });
    const latestIndex = command => {
      let found = -1;
      calls.forEach((item, index) => {
        if (item && item.record_source === "capability-runner" && String(item.command || "").toLowerCase() === command
            && String(item.milestone || "").toUpperCase() === String(milestone).toUpperCase()) found = index;
      });
      return found;
    };
    if (!uniqueProofIds || !call || call.record_source !== "capability-runner" || String(call.command || "").toLowerCase() !== "screenshot"
        || String(call.milestone || "").toUpperCase() !== String(milestone).toUpperCase()
        || String(call.status || "").toLowerCase() !== "ok" || String(call.adapter_status || "").toLowerCase() !== "ok" || Number(call.exit_code) !== 0
        || validation.ok !== true || validation.expected_schema !== "veripilot.adapter_result.v1"
        || validation.actual_schema !== "veripilot.adapter_result.v1" || !samePath(call.project, context.project)
        || !call.workflow_binding || call.workflow_binding.approved_plan_hash !== context.planHash
        || call.workflow_binding.prd_hash !== context.prdHash
        || call.workflow_binding.project_source_hash !== context.projectSourceHash
        || call.workflow_binding.project_source_algorithm !== context.projectSourceAlgorithm
        || proof.build_run_id !== build.runId || buildIndex < 0 || runtimeIndex <= buildIndex
        || assertionIndex <= runtimeIndex || screenshotIndex <= assertionIndex
        || latestIndex("build") !== buildIndex || latestIndex("run") !== runtimeIndex
        || latestIndex("dump-layout") !== assertionIndex || latestIndex("screenshot") !== screenshotIndex
        || !boundCall(runtime, "run") || !intact(runtime, "test_results").length
        || !boundCall(assertionCall, "dump-layout") || !assertion || assertion.required !== true || assertion.matched !== true
        || !scopedExpectation.ok || !layoutMatches
        || JSON.stringify(archivedScreenshots) !== JSON.stringify(normalized)) {
      return { ok: false, reason: "bound runner screenshot call does not match the final workflow/project/screenshots" };
    }
    return { ok: true };
  }
  return { ok: false, reason: "visual provenance is neither a bound human confirmation nor a runner screenshot call" };
}

module.exports = { inspectBoundVisual };
