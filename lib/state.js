#!/usr/bin/env node
// state.js — workspace state.json 读写/推进/重入判定（VeriPilot workspace protocol）
// 用法:
//   node lib/state.js get <req-dir>
//   node lib/state.js advance <req-dir> <phase S1..S7> <status running|done|failed|awaiting_human> [--input <file>] [--error <msg>]
//   node lib/state.js resume <req-dir>        # 输出 "resume from Sx"（重入定位）
//   node lib/state.js init <req-dir> <req_id> <type R1..R5> <target_project>
const fs = require("fs"), path = require("path"), crypto = require("crypto");
const workspaceReadme = require("./workspace-readme.js");
const pilotRelations = require("./pilot-relations.js");
const projectRevision = require("./project-revision.js");
const qaBinding = require("./qa-binding.js");
const irIntegrity = require("./ir-integrity.js");
const approvalIntegrity = require("./approval-integrity.js");
const workflowIntegrity = require("./workflow-integrity.js");
const statusIntegrity = require("./status-integrity.js");
const visualIntegrity = require("./visual-integrity.js");
const traceIntegrity = require("./trace-integrity.js");
const safeArtifacts = require("./safe-artifacts.js");

const HELP = `state.js — workspace state machine helper
  get <req-dir>
  init <req-dir> <req_id> <type> <target_project>
  advance <req-dir> <phase> <status> [--input <file>] [--error <msg>]
  resume <req-dir>    -> prints "resume from Sx"
Atomic writes use randomized exclusive temporary files, fsync, and rename.`;

const PHASES = ["S1","S2","S3","S4","S5","S6","S7"];
const STATUSES = ["running", "done", "failed", "awaiting_human"];
// 阶段 -> 该阶段的产物（产物存在 = 阶段已产出）
const ARTIFACT = { S1: "IR.md", S2: "SR.md", S3: "kit-map.md", S4: "PRD.md", S7: "prd-status.md" };

function hashFile(f) { return crypto.createHash("sha256").update(fs.readFileSync(f)).digest("hex").slice(0,16); }
function hashText(text) { return crypto.createHash("sha256").update(String(text).replace(/^\uFEFF/, "")).digest("hex").slice(0,16); }
function statePath(dir) { return path.join(dir, "state.json"); }
function readAuthoritativeJson(dir, name, label) {
  return safeArtifacts.readRequestRootJsonObjectIfExists(dir, name, label);
}
function readStateSnapshot(dir) {
  const loaded = readAuthoritativeJson(dir, "state.json", "authoritative workflow state");
  if (!loaded.exists) throw new Error("state.json is missing");
  return loaded;
}
function readState(dir) {
  return readStateSnapshot(dir).value;
}
function writeState(dir, s, expectedSnapshot = undefined) {
  // Revalidate here as well as at command read sites so init and any future
  // direct caller cannot replace malformed or unsafe authoritative state.
  if (expectedSnapshot === undefined) {
    readAuthoritativeJson(dir, "state.json", "authoritative workflow state");
  }
  s.updated_at = new Date().toISOString();
  const text = JSON.stringify(s, null, 2);
  if (expectedSnapshot === undefined) safeArtifacts.writeRequestRootAtomic(dir, "state.json", text);
  else safeArtifacts.writeRequestRootAtomicIfUnchanged(
    dir,
    "state.json",
    text,
    expectedSnapshot,
    "authoritative workflow state"
  );
  refreshReadme(dir);
}
function refreshReadme(dir) {
  try { workspaceReadme.updateReadme(dir); }
  catch {}
}
function irGate(dir) {
  return irIntegrity.inspectGate(dir);
}
function ensureCanAdvance(dir, phase) {
  if (PHASES.indexOf(phase) < PHASES.indexOf("S2")) return;
  const gate = irGate(dir);
  if (!gate.ok) {
    throw new Error(`cannot advance to ${phase}: ${gate.reason}; explicit IR approval is required first`);
  }
}
function visualDebtIsResolved(debt) {
  const status = String(debt && debt.status || "").toLowerCase();
  return ["resolved", "cleared", "runtime_screenshot_present"].includes(status);
}
function outstandingVisualDebts(pilot) {
  const debts = {};
  const perMilestone = pilot && pilot.visual_acceptance_debts;
  if (perMilestone && typeof perMilestone === "object" && !Array.isArray(perMilestone)) {
    for (const [id, debt] of Object.entries(perMilestone)) {
      if (debt && typeof debt === "object" && !visualDebtIsResolved(debt)) {
        debts[String(debt.milestone || id).toUpperCase()] = debt;
      }
    }
  }
  // Older pilot-state files stored one scalar debt. Continue to block on it
  // until pilot-qa migrates it into visual_acceptance_debts or resolves it.
  const legacy = pilot && pilot.visual_acceptance_debt;
  if (legacy && typeof legacy === "object" && !Array.isArray(legacy) && !visualDebtIsResolved(legacy)) {
    const id = String(legacy.milestone || pilot.current_milestone || "UNSCOPED").toUpperCase();
    if (!debts[id]) debts[id] = legacy;
  }
  return debts;
}
function pilotCompletionStatus(dir) {
  let loadedPilot;
  try { loadedPilot = readAuthoritativeJson(dir, "pilot-state.json", "authoritative pilot state"); }
  catch (error) { return { ok: false, reason: error.message }; }
  if (!loadedPilot.exists) return { ok: false, reason: "pilot-state.json is missing" };
  const pilot = loadedPilot.value;
  const contractSnapshots = new Map();
  try {
    for (const name of ["IR.md", "SR.md", "kit-map.md", "PilotPlan.md", "relations.json", "PRD.md"]) {
      const loaded = safeArtifacts.readRequestRootFileIfExists(dir, name, name);
      if (!loaded.exists) return { ok: false, reason: `${name} is missing` };
      contractSnapshots.set(name, loaded);
    }
  } catch (error) {
    return { ok: false, reason: error.message };
  }
  const contractRevision = qaBinding.workflowContractRevisionFromSnapshots(contractSnapshots);
  const confirmedIr = irGate(dir);
  if (!confirmedIr.ok) return { ok: false, reason: confirmedIr.reason };
  const currentPlanHash = hashText(contractSnapshots.get("PilotPlan.md").text);
  const planApproval = approvalIntegrity.inspectPlanApproval(dir, pilot, currentPlanHash);
  if (!planApproval.ok || (pilot.current_plan_hash && pilot.current_plan_hash !== currentPlanHash)) {
    return { ok: false, reason: planApproval.reason || "PilotPlan.md is not currently approved" };
  }
  const preBuildIntegrity = workflowIntegrity.inspectPreBuild(dir);
  if (!preBuildIntegrity.ok) {
    const failed = preBuildIntegrity.checks.filter(check => !check.ok).map(check => check.name);
    return { ok: false, reason: `workflow integrity gate failed: ${failed.join(", ")}` };
  }
  let relationCheck;
  try {
    const graph = JSON.parse(contractSnapshots.get("relations.json").text.replace(/^\uFEFF/, ""));
    relationCheck = pilotRelations.validateGraph(graph, dir, {
      planText: contractSnapshots.get("PilotPlan.md").text,
      srText: contractSnapshots.get("SR.md").text,
      relationsPresent: true
    });
  } catch (error) {
    return { ok: false, reason: `relations graph is invalid: ${error.message}` };
  }
  if (!relationCheck.ok) return { ok: false, reason: `relations graph is invalid: ${relationCheck.errors.join("; ")}` };
  const plannedMilestones = Object.keys(pilotRelations.milestoneInfoFromGraph(relationCheck.graph)).sort();
  if (!plannedMilestones.length) return { ok: false, reason: "current PilotPlan has no milestones" };
  const traceGate = traceIntegrity.inspect(dir, plannedMilestones);
  if (!traceGate.ok) return { ok: false, reason: `authoritative trace log is invalid: ${traceGate.errors.join("; ")}` };
  const milestones = pilot.milestones && typeof pilot.milestones === "object" && !Array.isArray(pilot.milestones) ? pilot.milestones : {};
  if (!Object.keys(milestones).length) return { ok: false, reason: "pilot-state has no milestone acceptance records" };
  const recordedMilestones = Object.keys(milestones).sort();
  const missingMilestones = plannedMilestones.filter(id => !recordedMilestones.includes(id));
  const staleMilestones = recordedMilestones.filter(id => !plannedMilestones.includes(id));
  if (missingMilestones.length || staleMilestones.length) {
    return {
      ok: false,
      reason: [
        missingMilestones.length ? `missing milestone(s): ${missingMilestones.join(", ")}` : "",
        staleMilestones.length ? `stale milestone(s): ${staleMilestones.join(", ")}` : ""
      ].filter(Boolean).join("; ")
    };
  }
  const badMilestones = Object.entries(milestones)
    .filter(([, value]) => String(value && value.status || "").toLowerCase() !== "accepted")
    .map(([id, value]) => `${id}/${value && value.status || "unknown"}`);
  if (badMilestones.length) {
    return { ok: false, reason: `milestone(s) not accepted: ${badMilestones.join(", ")}` };
  }
  const statusGate = statusIntegrity.inspectFile(dir, plannedMilestones.flatMap(id =>
    (milestones[id] && (milestones[id].srs || milestones[id].contains_srs)) || []));
  if (!statusGate.ok) {
    return { ok: false, reason: statusGate.blocker
      ? "prd-status.md contains an unresolved external/manual blocker"
      : `prd-status.md is not passing for: ${statusGate.missing.join(", ")}` };
  }
  const currentPrdHash = hashText(contractSnapshots.get("PRD.md").text);
  const bindings = [];
  let loadedWorkflow;
  try { loadedWorkflow = readAuthoritativeJson(dir, "state.json", "authoritative workflow state"); }
  catch (error) { return { ok: false, reason: error.message }; }
  const workflowState = loadedWorkflow.exists ? loadedWorkflow.value : null;
  if (!workflowState || !workflowState.target_project) {
    return { ok: false, reason: "state.json has no canonical target_project" };
  }
  let canonicalProject;
  try { canonicalProject = fs.realpathSync(workflowState.target_project); }
  catch (error) { return { ok: false, reason: `target_project cannot be resolved: ${error.message}` }; }
  for (const id of plannedMilestones) {
    const milestone = milestones[id] || {};
    const binding = milestone.qa_acceptance_binding;
    if (!binding || binding.schema_version !== "veripilot.qa_acceptance_binding.v1") {
      return { ok: false, reason: `${id} has no QA acceptance binding` };
    }
    if (binding.decision !== "accepted"
        || String(milestone.visual_acceptance || "").toLowerCase() !== "runtime_screenshot_present") {
      return { ok: false, reason: `${id} still requires non-deferred runtime visual acceptance` };
    }
    let boundProject;
    try { boundProject = fs.realpathSync(binding.project); }
    catch (error) { return { ok: false, reason: `${id} QA-bound project cannot be resolved: ${error.message}` }; }
    if (boundProject !== canonicalProject) {
      return { ok: false, reason: `${id} QA binding targets a different project than state.json target_project` };
    }
    if (binding.approved_plan_hash !== currentPlanHash || binding.prd_hash !== currentPrdHash) {
      return { ok: false, reason: `${id} QA binding does not match the current plan/PRD` };
    }
    if (binding.workflow_contract_algorithm !== contractRevision.algorithm
        || binding.workflow_contract_hash !== contractRevision.hash
        || binding.workflow_contract_file_count !== contractRevision.file_count
        || JSON.stringify(binding.workflow_contract_components || null) !== JSON.stringify(contractRevision.components)) {
      return { ok: false, reason: `${id} QA binding does not match the current workflow contract` };
    }
    let evidence;
    try { evidence = qaBinding.milestoneEvidenceRevision(dir, id, milestone.srs || milestone.contains_srs || []); }
    catch (error) { return { ok: false, reason: `${id} evidence cannot be validated: ${error.message}` }; }
    if (binding.evidence_algorithm !== evidence.algorithm
        || binding.evidence_hash !== evidence.hash
        || binding.evidence_entry_count !== evidence.entry_count) {
      return { ok: false, reason: `${id} QA evidence changed after acceptance` };
    }
    bindings.push({ id, binding });
  }
  const latest = bindings.sort((left, right) =>
    Date.parse(right.binding.accepted_at || "") - Date.parse(left.binding.accepted_at || ""))[0];
  if (!latest || !latest.binding.project || !fs.existsSync(canonicalProject)) {
    return { ok: false, reason: "latest QA-bound project is missing" };
  }
  let sourceRevision;
  try { sourceRevision = projectRevision.projectSourceRevision(canonicalProject, { requestDir: dir }); }
  catch (error) { return { ok: false, reason: `latest QA-bound project cannot be validated: ${error.message}` }; }
  if (latest.binding.project_source_algorithm !== sourceRevision.algorithm
      || latest.binding.project_source_hash !== sourceRevision.hash) {
    return { ok: false, reason: `project source changed after ${latest.id} acceptance` };
  }
  for (const { id, binding } of bindings) {
    if (binding.project_source_algorithm !== sourceRevision.algorithm || binding.project_source_hash !== sourceRevision.hash) {
      return { ok: false, reason: `${id} QA binding predates the final project source revision` };
    }
    const visual = visualIntegrity.inspectBoundVisual(dir, id, binding, {
      planHash: currentPlanHash,
      prdHash: currentPrdHash,
      project: canonicalProject,
      projectSourceHash: sourceRevision.hash,
      projectSourceAlgorithm: sourceRevision.algorithm
    });
    if (!visual.ok) return { ok: false, reason: `${id} visual acceptance is invalid: ${visual.reason}` };
  }
  const finalMilestoneGates = workflowIntegrity.inspectMilestones(dir, canonicalProject, plannedMilestones);
  if (!finalMilestoneGates.ok) {
    const failed = finalMilestoneGates.checks.filter(check => !check.ok).map(check => check.name);
    return { ok: false, reason: `final milestone regression gate failed: ${failed.join(", ")}` };
  }
  const visualDebts = outstandingVisualDebts(pilot);
  const visualDebtIds = Object.keys(visualDebts).sort();
  if (visualDebtIds.length) {
    return { ok: false, reason: `visual acceptance debt remains for: ${visualDebtIds.join(", ")}` };
  }
  const stage = String(pilot.stage || "").toLowerCase();
  const loop = String(pilot.current_loop || "").toLowerCase();
  const gate = String(pilot.gate_status || "").toLowerCase();
  if (!["qa_accepted", "accepted", "done"].includes(stage)
      || !["ready_to_advance", "complete", "done"].includes(gate)
      || (loop === "qa_loop" && gate === "awaiting_user")
      || pilot.last_blocker) {
    return { ok: false, reason: `pilot-state is not final: stage=${pilot.stage || "unknown"} gate=${pilot.gate_status || "unknown"}` };
  }
  let currentContract;
  try { currentContract = qaBinding.workflowContractRevision(dir); }
  catch (error) { return { ok: false, reason: error.message }; }
  if (currentContract.hash !== contractRevision.hash
      || currentContract.file_count !== contractRevision.file_count
      || JSON.stringify(currentContract.components) !== JSON.stringify(contractRevision.components)) {
    return { ok: false, reason: "workflow contract changed during final completion validation" };
  }
  for (const { id, binding } of bindings) {
    let currentEvidence;
    try {
      const milestone = milestones[id] || {};
      currentEvidence = qaBinding.milestoneEvidenceRevision(dir, id, milestone.srs || milestone.contains_srs || []);
    } catch (error) {
      return { ok: false, reason: `${id} evidence changed during final completion validation: ${error.message}` };
    }
    if (binding.evidence_algorithm !== currentEvidence.algorithm
        || binding.evidence_hash !== currentEvidence.hash
        || binding.evidence_entry_count !== currentEvidence.entry_count) {
      return { ok: false, reason: `${id} evidence changed during final completion validation` };
    }
  }
  let currentSource;
  try { currentSource = projectRevision.projectSourceRevision(canonicalProject, { requestDir: dir }); }
  catch (error) { return { ok: false, reason: `project source changed during final completion validation: ${error.message}` }; }
  if (currentSource.algorithm !== sourceRevision.algorithm || currentSource.hash !== sourceRevision.hash) {
    return { ok: false, reason: "project source changed during final completion validation" };
  }
  return {
    ok: true,
    pilotStateSnapshot: loadedPilot,
    workflowStateSnapshot: loadedWorkflow
  };
}

function resume(dir) {
  // 重入规则（workspace-spec §重入）: 半写(.tmp)视为未完成；按管线序找第一个缺失产物;
  // state.json 的 phase/status 做交叉校验，取更保守者（更早的阶段）。
  for (const ph of ["S1","S2","S3","S4"]) {
    const a = path.join(dir, ARTIFACT[ph]);
    if (!fs.existsSync(a) || fs.existsSync(a + ".tmp")) return ph; // 该阶段产物缺/半写 -> 从该阶段重跑
  }
  // S1-S4 产物齐: 看 state 与 prd-status
  let st = null; try { st = readState(dir); } catch (e) { return "S5"; }
  if (st.status === "done" && st.phase === "S7") return pilotCompletionStatus(dir).ok ? "done" : "S7";
  if (!fs.existsSync(path.join(dir, ARTIFACT.S7))) {
    // S4 之后未到 S7: 若 state 停在 S4 done 或更早 -> S5；S5/S6 -> 原阶段重入
    if (st.phase === "S5" || st.phase === "S6") return st.phase;
    return "S5";
  }
  return st.phase || "S7";
}

const [,, cmd, dir, ...rest] = process.argv;
if (!cmd || cmd === "--help" || cmd === "-h") { console.log(HELP); process.exit(0); }
try {
  if (cmd === "get") {
    console.log(JSON.stringify(readState(dir), null, 2));
  } else if (cmd === "init") {
    const [req_id, type, target] = rest;
    fs.mkdirSync(dir, { recursive: true });
    const initialStateSnapshot = readAuthoritativeJson(dir, "state.json", "authoritative workflow state");
    writeState(dir, { req_id, type, phase: "S1", status: "running", attempt: 1,
      inputs_hash: null, target_project: target || null, updated_at: null, last_error: null }, initialStateSnapshot);
    console.log("initialized", statePath(dir));
  } else if (cmd === "advance") {
    const [phase, status] = rest;
    if (!PHASES.includes(phase)) throw new Error("bad phase: " + phase);
    if (!STATUSES.includes(status)) throw new Error("bad status: " + status);
    ensureCanAdvance(dir, phase);
    const initialStateSnapshot = readStateSnapshot(dir);
    const s = initialStateSnapshot.value;
    if (s.phase === phase && s.status === "failed" && status === "running") s.attempt = (s.attempt||1) + 1;
    s.phase = phase; s.status = status;
    const iIdx = rest.indexOf("--input");
    if (iIdx >= 0 && rest[iIdx+1]) s.inputs_hash = hashFile(rest[iIdx+1]);
    const eIdx = rest.indexOf("--error");
    s.last_error = eIdx >= 0 ? rest.slice(eIdx+1).join(" ") : null;
    let completion = null;
    if (phase === "S7" && status === "done") {
      completion = pilotCompletionStatus(dir);
      if (!completion.ok) throw new Error(`cannot mark S7/done: ${completion.reason}`);
    }
    if (completion) {
      safeArtifacts.withRequestRootWriteLock(dir, () => {
        if (!safeArtifacts.fileSnapshotsEqual(initialStateSnapshot, completion.workflowStateSnapshot)) {
          throw new Error("cannot mark S7/done: authoritative workflow state changed during completion validation");
        }
        safeArtifacts.assertRequestRootFileSnapshotUnchanged(
          dir,
          "pilot-state.json",
          completion.pilotStateSnapshot,
          "authoritative pilot state"
        );
        writeState(dir, s, initialStateSnapshot);
      });
    } else {
      writeState(dir, s, initialStateSnapshot);
    }
    console.log(`state -> ${phase}/${status}`);
  } else if (cmd === "resume") {
    const r = resume(dir);
    console.log(r === "done" ? "done (nothing to resume)" : `resume from ${r}`);
  } else { console.error("unknown command: " + cmd); console.log(HELP); process.exit(1); }
} catch (e) { console.error("state.js error:", e.message); process.exit(1); }
