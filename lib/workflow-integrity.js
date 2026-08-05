#!/usr/bin/env node
// workflow-integrity.js - authoritative pre-build document/review gates.
const path = require("path");
const { spawnSync } = require("child_process");
const irIntegrity = require("./ir-integrity.js");
const pilotReview = require("./pilot-review.js");
const granularityIntegrity = require("./granularity-integrity.js");

const REVIEW_LOOPS = ["IR_generation_loop", "plan_loop", "selection_loop", "contract_loop"];

function runScript(script, args) {
  const result = spawnSync(process.execPath, [path.join(__dirname, script), ...args], {
    cwd: path.resolve(__dirname, ".."),
    encoding: "utf8",
    shell: false
  });
  return {
    ok: result.status === 0,
    status: result.status,
    output: `${result.stdout || ""}${result.stderr || ""}`.trim()
  };
}
function inspectPreBuild(reqDir) {
  const checks = [];
  const ir = irIntegrity.inspectGate(reqDir);
  checks.push({ name: "IR confirmation integrity", ok: ir.ok, reason: ir.ok ? "" : ir.reason });
  const granularity = granularityIntegrity.inspect(reqDir);
  checks.push({ name: "milestone granularity integrity", ok: granularity.ok, reason: granularity.ok ? "" : granularity.reason });
  for (const loop of REVIEW_LOOPS) {
    let status;
    try { status = pilotReview.reviewStatus(reqDir, loop); }
    catch (error) {
      checks.push({ name: `machine review ${loop}`, ok: false, reason: error.message });
      continue;
    }
    const ok = status.status === "approved" && status.approval_recomputed === true
      && !status.stale && status.revision_bound
      && Array.isArray(status.missing_artifacts) && status.missing_artifacts.length === 0;
    checks.push({
      name: `machine review ${loop}`,
      ok,
      reason: ok ? "" : `status=${status.status}; recomputed=${status.approval_recomputed}; stale=${status.stale}; revision_bound=${status.revision_bound}; missing=${(status.missing_artifacts || []).join(",") || "none"}`
    });
  }
  const contract = runScript("contract-check.js", [reqDir]);
  checks.push({ name: "PRD contract integrity", ok: contract.ok, reason: contract.ok ? "" : contract.output });
  const consistency = runScript("pilot-check.js", [reqDir]);
  checks.push({ name: "PilotPlan/SR/PRD consistency", ok: consistency.ok, reason: consistency.ok ? "" : consistency.output });
  return { ok: checks.every(check => check.ok), checks };
}
function inspectMilestones(reqDir, project, milestones) {
  const checks = [];
  for (const milestone of milestones) {
    const gate = runScript("static-gate.js", [reqDir, "--project", project, "--milestone", milestone]);
    checks.push({ name: `static gate ${milestone}`, ok: gate.ok, reason: gate.ok ? "" : gate.output });
  }
  return { ok: checks.every(check => check.ok), checks };
}

module.exports = { REVIEW_LOOPS, runScript, inspectPreBuild, inspectMilestones };
