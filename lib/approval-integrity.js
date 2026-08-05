#!/usr/bin/env node
// approval-integrity.js - validate explicit PilotPlan approval proof.
const path = require("path");
const pilotProtocol = require("./pilot-protocol.js");
const autoRunIntegrity = require("./auto-run-integrity.js");
const safeArtifacts = require("./safe-artifacts.js");
function fields(text) {
  const out = {};
  for (const line of String(text || "").split(/\r?\n/)) {
    const match = line.match(/^([A-Za-z][A-Za-z ]+):\s*(.*?)\s*$/);
    if (match) out[match[1].toLowerCase()] = match[2];
  }
  return out;
}
function inspectPlanApproval(reqDir, state, currentPlanHash) {
  if (!state || state.approved_plan_hash !== currentPlanHash || state.plan_drift) {
    return { ok: false, reason: "PilotPlan.md is not currently approved" };
  }
  const approval = state.plan_approval;
  if (!approval || approval.schema_version !== "veripilot.plan_approval.v1"
      || approval.plan_hash !== currentPlanHash
      || !approval.approved_at || !Number.isFinite(Date.parse(approval.approved_at))) {
    return { ok: false, reason: "PilotPlan approval metadata is missing, stale, or invalid" };
  }
  if (approval.mode === "auto") {
    const run = state.veripilot_auto;
    const provenance = autoRunIntegrity.inspectAction(reqDir, run, approval.approved_at, {
      expectedRunId: approval.auto_run_id
    });
    if (!approval.auto_run_id || !provenance.ok) {
      return { ok: false, reason: `PilotPlan auto approval is not bound to its auto-run interval${provenance.ok ? "" : `: ${provenance.reason}`}` };
    }
    return { ok: true, mode: "auto" };
  }
  const request = path.basename(path.resolve(reqDir));
  if (approval.mode !== "human" || approval.approved_by !== "user"
      || !pilotProtocol.isExplicitPilotApprove(approval.approval_command, request)) {
    return { ok: false, reason: "PilotPlan approval has no valid explicit human approval command" };
  }
  let loadedProof;
  try {
    loadedProof = safeArtifacts.readArtifactFileIfExists(
      reqDir,
      "gate-plan-human-confirmation.md",
      "PilotPlan human approval artifact"
    );
  } catch (error) {
    return { ok: false, reason: error.message };
  }
  if (!loadedProof.exists) return { ok: false, reason: "PilotPlan human approval artifact is missing or unsafe" };
  const proof = fields(loadedProof.text.replace(/^\uFEFF/, ""));
  if (String(proof.action || "").toLowerCase() !== "approve"
      || proof.request !== request
      || proof["plan hash"] !== currentPlanHash
      || proof["approved at"] !== approval.approved_at
      || proof.actor !== approval.approved_by
      || proof["approval command"] !== approval.approval_command) {
    return { ok: false, reason: "PilotPlan human approval artifact does not match pilot-state.json" };
  }
  return { ok: true, mode: "human" };
}

module.exports = { inspectPlanApproval };
