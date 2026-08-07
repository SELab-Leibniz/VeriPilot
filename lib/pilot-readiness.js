#!/usr/bin/env node
// pilot-readiness.js - preflight checks before entering a VeriPilot loop phase.
// Exit 0 = ready or warnings only, 1 = missing required prerequisites.
const fs = require("fs");
const path = require("path");
const crypto = require("crypto");
const pilotRelations = require("./pilot-relations.js");
const approvalIntegrity = require("./approval-integrity.js");
const pilotReview = require("./pilot-review.js");
const projectLock = require("./lock.js");
const workspaceConfig = require("./workspace-config.js");
const granularityIntegrity = require("./granularity-integrity.js");
const safeArtifacts = require("./safe-artifacts.js");

const HELP = `pilot-readiness.js - VeriPilot phase readiness preflight
  node lib/pilot-readiness.js <req-dir> --phase plan|selection|contract|build|qa [--milestone M1] [--project <project>] [--json]

Checks upstream artifacts before entering a phase so /pilot can surface missing
PRD/plan/status/evidence early instead of discovering them after a failing step.

--json emits schema_version veripilot.readiness.v1 for trace visualizers.`;

const [,, reqDir, ...rest] = process.argv;
if (!reqDir || reqDir === "--help" || reqDir === "-h") {
  console.log(HELP);
  process.exit(0);
}

function arg(name, fallback = null) {
  const i = rest.indexOf(name);
  return i >= 0 ? rest[i + 1] : fallback;
}
function hasFlag(name) { return rest.includes(name); }
function file(name) { return path.join(reqDir, name); }
function exists(name) { return fs.existsSync(file(name)); }
function readText(name) { return fs.readFileSync(file(name), "utf8").replace(/^\uFEFF/, ""); }
function hashText(text) {
  return crypto.createHash("sha256").update(String(text).replace(/^\uFEFF/, "")).digest("hex").slice(0, 16);
}
function readJson(name) {
  const label = name === "pilot-state.json" ? "authoritative pilot state" : `authoritative ${name}`;
  const loaded = safeArtifacts.readRequestRootJsonObjectIfExists(reqDir, name, label);
  return loaded.exists ? loaded.value : null;
}
function readArtifactJson(name) {
  const p = safeArtifactPath(name);
  if (!p) return { exists: false, value: null, error: null };
  try {
    return { exists: true, value: JSON.parse(fs.readFileSync(p, "utf8").replace(/^\uFEFF/, "")), error: null };
  } catch (e) {
    return { exists: true, value: null, error: e.message };
  }
}
function isInside(parent, child) {
  const rel = path.relative(path.resolve(parent), path.resolve(child));
  return rel === "" || (rel !== ".." && !rel.startsWith(`..${path.sep}`) && !path.isAbsolute(rel));
}
function safeArtifactPath(name) {
  if (!name || path.basename(name) !== name) return null;
  const dir = file("artifacts");
  try {
    const dirStat = fs.lstatSync(dir);
    if (!dirStat.isDirectory() || dirStat.isSymbolicLink()) return null;
    const realDir = fs.realpathSync(dir);
    const candidate = path.join(realDir, name);
    const stat = fs.lstatSync(candidate);
    if (!stat.isFile() || stat.isSymbolicLink()) return null;
    const real = fs.realpathSync(candidate);
    return isInside(realDir, real) ? real : null;
  } catch {
    return null;
  }
}
function artifactNames() {
  const dir = file("artifacts");
  if (!fs.existsSync(dir)) return [];
  try { return fs.readdirSync(dir).filter(name => Boolean(safeArtifactPath(name))); }
  catch { return []; }
}
function lowerMilestonePrefix(milestone) {
  return milestone ? `${String(milestone).toLowerCase()}-` : "";
}
function addMissing(out, item, reason, nextAction) {
  out.missing.push({ item, reason, next_action: nextAction });
}
function addWarning(out, item, reason, nextAction) {
  out.warnings.push({ item, reason, next_action: nextAction });
}
function requireFile(out, name, reason, nextAction) {
  if (!exists(name)) addMissing(out, name, reason, nextAction);
}
function runNode(args) {
  const r = require("child_process").spawnSync(process.execPath, args, { encoding: "utf8" });
  return { ok: r.status === 0, output: `${r.stdout || ""}${r.stderr || ""}`.trim() };
}
function needsIrMachineReview() {
  return exists("IR.md") || exists("ir-state.json");
}
function requireMachineReview(out, loop) {
  const status = pilotReview.reviewStatus(reqDir, loop);
  if (status.status !== "approved" || status.approval_recomputed !== true || status.stale
      || !Array.isArray(status.missing_artifacts) || status.missing_artifacts.length) {
    addMissing(out, `machine review ${loop}`,
      status.stale
        ? `reviewed artifacts changed after approval (reviewed=${status.reviewed_artifact_hash} current=${status.artifact_hash})`
        : status.missing_artifacts && status.missing_artifacts.length
          ? `machine review is missing artifacts: ${status.missing_artifacts.join(", ")}`
          : `machine review status is ${status.status}`,
      `rerun pilot-review.js start/prompts/record/check for ${loop}`);
  }
}
function requireMachineReviews(out, loops) {
  for (const loop of loops) requireMachineReview(out, loop);
}
function requireGranularityChoice(out) {
  const check = granularityIntegrity.inspect(reqDir);
  if (!check.ok) addMissing(out, "granularity choice", check.reason,
    "declare the planned granularity and record it with pilot-evidence.js granularity-choice");
}
function inspectProject(projectPath) {
  if (!projectPath) return { status: "missing", path: null, reason: "target project path is not recorded" };
  const full = path.resolve(projectPath);
  if (!fs.existsSync(full)) {
    return {
      status: "external_project_missing",
      path: full,
      reason: "target directory does not exist yet",
      next_action: "create or select a HarmonyOS project with an external project/toolchain adapter"
    };
  }
  const st = fs.statSync(full);
  if (!st.isDirectory()) return { status: "invalid", path: full, reason: "target path is not a directory" };
  if (fs.existsSync(path.join(full, "build-profile.json5"))) {
    return { status: "harmony", path: full, reason: "build-profile.json5 present" };
  }
  const nonGit = fs.readdirSync(full, { withFileTypes: true }).filter(entry => !workspaceConfig.shouldIgnoreProjectEntry(entry.name));
  if (nonGit.length === 0) {
    return {
      status: "external_project_missing",
      path: full,
      reason: "target directory is empty or contains only .git",
      next_action: "initialize it with an external HarmonyOS project adapter before build_loop"
    };
  }
  return {
    status: "invalid_non_harmony",
    path: full,
    reason: `target directory has files but no build-profile.json5: ${nonGit.map(entry => entry.name).join(", ")}`,
    next_action: "ask the user for a clean PROJECT_PATH or an existing HarmonyOS project root"
  };
}

try {
  if (!fs.existsSync(reqDir)) throw new Error(`req-dir not found: ${reqDir}`);
  const phase = String(arg("--phase", "")).toLowerCase();
  if (!phase) throw new Error("--phase required");
  const state = readJson("pilot-state.json") || {};
  const milestone = String(arg("--milestone", state.current_milestone || "M1")).toUpperCase();
  const project = arg("--project", state.project || state.target_project || workspaceConfig.resolveProjectRoot());
  const out = {
    schema_version: "veripilot.readiness.v1",
    generated_at: new Date().toISOString(),
    req_dir: reqDir,
    phase,
    milestone,
    project,
    ok: true,
    missing: [],
    warnings: [],
    project_status: inspectProject(project),
    next_action: "continue",
    user_visible_summary: ""
  };
  const relationCheck = fs.existsSync(file("PilotPlan.md"))
    ? pilotRelations.validateGraph(pilotRelations.loadGraph(reqDir), reqDir)
    : null;
  const currentPlanHash = exists("PilotPlan.md") ? hashText(readText("PilotPlan.md")) : null;
  const approvedPlanHash = state.approved_plan_hash || null;
  const livePlanDrift = Boolean(approvedPlanHash && currentPlanHash && approvedPlanHash !== currentPlanHash);

  if (phase === "plan") {
    requireFile(out, "IR.md", "planning needs the user requirement input", "create or import IR.md before decomposition");
    if (exists("ir-state.json")) {
      const ir = runNode([path.join(__dirname, "ir-lifecycle.js"), "status", reqDir, "--json"]);
      if (!ir.ok) addMissing(out, "IR confirmation", ir.output, "return to IR_generation_loop and confirm or revise IR.md");
    }
    if (!project) addWarning(out, "project", "target project path is not recorded", "pass --project or record project in pilot-state.json");
    else if (out.project_status.status === "init_candidate") {
      addWarning(out, "PROJECT_PATH", out.project_status.reason, out.project_status.next_action);
    } else if (out.project_status.status !== "harmony") {
      addWarning(out, "PROJECT_PATH", out.project_status.reason, out.project_status.next_action || "choose a HarmonyOS project root");
    }
  } else if (phase === "selection") {
    requireFile(out, "SR.md", "Kit selection needs decomposed SRs", "run sr-decomposition and confirm milestone granularity first");
    requireFile(out, "PilotPlan.md", "selection should follow the approved milestone plan", "generate PilotPlan.md with dependencies, priority, and order");
    if (!exists("relations.json")) addMissing(out, "relations.json", "selection needs normalized contains/requires/soft relation edges", "write relations.json using veripilot.relations.v1 before proceeding");
    if (relationCheck && !relationCheck.ok) addMissing(out, "relations.json", relationCheck.errors.join("; "), "fix normalized relationship graph");
  } else if (phase === "contract") {
    requireFile(out, "SR.md", "PRD synthesis needs SR acceptance anchors", "finish SR.md first");
    requireFile(out, "kit-map.md", "PRD synthesis needs VeriKit dispatch decisions", "run selection_loop and record kit-map.md first");
    requireFile(out, "PilotPlan.md", "PRD must align to the planned milestones", "create PilotPlan.md first");
    requireFile(out, "relations.json", "PRD synthesis needs normalized contains/requires/soft relation edges", "write and validate relations.json first");
    if (relationCheck && !relationCheck.ok) addMissing(out, "relations.json", relationCheck.errors.join("; "), "fix normalized relationship graph");
  } else if (phase === "build") {
    requireFile(out, "PilotPlan.md", "build needs milestone/SR scope", "run plan_loop first");
    requireFile(out, "SR.md", "build must cross-check PRD SR mappings", "restore or regenerate SR.md before build");
    requireFile(out, "PRD.md", "build must read the approved implementation contract", "run contract_loop and write PRD.md first");
    requireFile(out, "kit-map.md", "build must show Kit dispatch reason and references", "run selection_loop and record kit-map.md first");
    requireFile(out, "relations.json", "build requires normalized relation graph for dependency gates", "write and validate relations.json first");
    if (relationCheck && !relationCheck.ok) addMissing(out, "relations.json", relationCheck.errors.join("; "), "fix normalized relationship graph");
    if (relationCheck && relationCheck.ok) {
      const info = pilotRelations.milestoneInfoFromGraph(relationCheck.graph);
      const mine = new Set([milestone, ...(((info[milestone] || {}).contains_srs) || [])]);
      const unresolved = (relationCheck.graph.edges || []).filter(edge => edge.type === "conflicts_with"
        && !String(edge.resolution || "").trim()
        && (mine.has(String(edge.from || "").toUpperCase()) || mine.has(String(edge.to || "").toUpperCase())));
      if (unresolved.length) {
        addMissing(out, "relations conflicts_with",
          `unresolved conflicts_with affecting ${milestone}: ${unresolved.map(edge => `${edge.from} -> ${edge.to}`).join("; ")}`,
          "resolve the conflict in plan_loop (revise the plan/relations or record the approved handling in the edge's resolution field) before build");
      }
    }
    if (exists("PRD.md") && exists("SR.md")) {
      const contract = runNode([path.join(__dirname, "contract-check.js"), reqDir]);
      if (!contract.ok) addMissing(out, "PRD contract", contract.output, "fix PRD.md in contract_loop before build");
    }
    if (state.approved_plan_hash && (state.plan_drift || livePlanDrift)) {
      addMissing(out, "PilotPlan.md",
        livePlanDrift ? `approved plan hash changed (approved=${approvedPlanHash} current=${currentPlanHash})` : "approved plan drift is recorded",
        "resolve plan drift before build");
    }
    if (state.approved_prd_hash && state.prd_drift) addMissing(out, "PRD.md", "approved PRD drift is recorded", "resolve PRD drift before build");
    if (!project) {
      addMissing(out, "PROJECT_PATH", "build needs a target HarmonyOS project path", "pass --project or record project in pilot-state.json");
    } else if (out.project_status.status === "init_candidate") {
      addMissing(out, "PROJECT_PATH initialization", out.project_status.reason, out.project_status.next_action);
    } else if (out.project_status.status !== "harmony") {
      addMissing(out, "PROJECT_PATH", out.project_status.reason, out.project_status.next_action || "choose a HarmonyOS project root");
    }
    if (project && out.project_status.status === "harmony") {
      const lock = projectLock.inspectLock(project);
      const expectedReqId = path.basename(path.resolve(reqDir));
      if (lock.status !== "held") {
        addMissing(out, "PROJECT_PATH lock",
          lock.reason || `project lock status is ${lock.status}`,
          `acquire the project lock for request ${expectedReqId} before build readiness`);
      } else if (!lock.lock || lock.lock.req_id !== expectedReqId) {
        addMissing(out, "PROJECT_PATH lock ownership",
          `project lock belongs to request ${lock.lock && lock.lock.req_id || "unknown"}, expected ${expectedReqId}`,
          "release the other request's lock and acquire it for the current request");
      }
    }
    if (project && out.project_status.status === "harmony" && exists("PilotPlan.md") && exists("PRD.md")) {
      const scope = runNode([path.join(__dirname, "pilot-scope.js"), reqDir, "--project", project, "--milestone", milestone]);
      if (!scope.ok) addMissing(out, "milestone scope", scope.output, "remove future milestone implementation or split it into the correct milestone gate");
    }
  } else if (phase === "qa") {
    requireFile(out, "PilotPlan.md", "QA needs milestone/SR scope", "restore PilotPlan.md");
    requireFile(out, "PRD.md", "QA static gate needs PRD acceptance anchors", "finish PRD.md before QA");
    requireFile(out, "prd-status.md", "QA needs implementation status by SR", "write prd-status.md during build");
    requireFile(out, "relations.json", "QA trace needs normalized relation graph", "write and validate relations.json first");
    if (relationCheck && !relationCheck.ok) addMissing(out, "relations.json", relationCheck.errors.join("; "), "fix normalized relationship graph");
    const prefix = lowerMilestonePrefix(milestone);
    const artifacts = artifactNames().filter(name => !prefix || name.toLowerCase().startsWith(prefix));
    if (!artifacts.length) addMissing(out, `artifacts/${prefix || ""}*`, "QA needs current milestone evidence", "archive build, verify, summary, test, and visual evidence first");
    if (!artifacts.some(name => /\.hap$/i.test(name))) addWarning(out, `${prefix}*.hap`, "HAP evidence is not visible for this milestone", "copy a built HAP via pilot-evidence.js as hap_artifact");
    if (!artifacts.some(name => /(screenshot|screen|ui).*\.(png|jpg|jpeg)$/i.test(name) && !/preview/i.test(name))) addWarning(out, `${prefix}*screenshot*`, "runtime app screenshot evidence is not visible for this milestone", "capture a real device/emulator PNG or sequential JPEG screenshot");
  } else {
    throw new Error(`unknown --phase: ${phase}`);
  }

  if (["selection", "contract", "build", "qa"].includes(phase)) {
    requireGranularityChoice(out);
    const approval = approvalIntegrity.inspectPlanApproval(reqDir, state, currentPlanHash);
    if (!approval.ok) addMissing(out, "PilotPlan approval", approval.reason,
      "run pilot-check.js <req-dir> --approve-plan --approval-command \"/veripilot:pilot approve\" only after deterministic plan validation passes and the user explicitly approves");
  }
  if (["selection", "contract", "build", "qa"].includes(phase)
      && state.approved_plan_hash && (state.plan_drift || livePlanDrift)
      && !out.missing.some(item => item.item === "PilotPlan.md")) {
    addMissing(out, "PilotPlan.md",
      livePlanDrift
        ? `approved plan hash changed (approved=${approvedPlanHash} current=${currentPlanHash})`
        : "approved plan drift is recorded in pilot-state.json",
      "resolve plan drift before continuing");
  }
  const upstreamMachineReviews = [];
  if (needsIrMachineReview()) upstreamMachineReviews.push("IR_generation_loop");
  if (phase === "plan") {
    requireMachineReviews(out, upstreamMachineReviews);
  } else if (phase === "selection") {
    requireMachineReviews(out, [...upstreamMachineReviews, "plan_loop"]);
  } else if (phase === "contract") {
    requireMachineReviews(out, [...upstreamMachineReviews, "plan_loop", "selection_loop"]);
  } else if (["build", "qa"].includes(phase)) {
    requireMachineReviews(out, [
      ...upstreamMachineReviews,
      "plan_loop",
      "selection_loop",
      "contract_loop"
    ]);
  }

  out.ok = out.missing.length === 0;
  out.next_action = out.ok
    ? (out.warnings.length ? "continue_with_warnings" : "continue")
    : out.missing[0].next_action;
  out.user_visible_summary = out.ok
    ? `Readiness ${phase}/${milestone}: ready${out.warnings.length ? ` with ${out.warnings.length} warning(s)` : ""}.`
    : `Readiness ${phase}/${milestone}: blocked by ${out.missing.map(x => x.item).join(", ")}.`;

  if (hasFlag("--json")) {
    console.log(JSON.stringify(out, null, 2));
  } else {
    console.log("VeriPilot Readiness");
    console.log(`- phase: ${phase}`);
    console.log(`- milestone: ${milestone}`);
    console.log(`- ok: ${out.ok}`);
    if (out.missing.length) {
      console.log("- missing:");
      for (const item of out.missing) console.log(`  - ${item.item}: ${item.reason}; next=${item.next_action}`);
    }
    if (out.warnings.length) {
      console.log("- warnings:");
      for (const item of out.warnings) console.log(`  - ${item.item}: ${item.reason}; next=${item.next_action}`);
    }
    console.log(`- next_action: ${out.next_action}`);
    console.log(`- summary: ${out.user_visible_summary}`);
  }
  process.exit(out.ok ? 0 : 1);
} catch (e) {
  console.error("pilot-readiness.js error:", e.message);
  process.exit(1);
}
