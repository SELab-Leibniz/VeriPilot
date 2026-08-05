#!/usr/bin/env node
// pilot-evidence.js - create/copy normalized evidence artifacts for /pilot QA.
// Exit 0 = evidence written, 1 = invalid input/write failure.
const fs = require("fs");
const path = require("path");
const crypto = require("crypto");
const workspaceReadme = require("./workspace-readme.js");
const pilotProtocol = require("./pilot-protocol.js");
const binaryEvidence = require("./binary-evidence.js");
const projectRevision = require("./project-revision.js");
const buildIntegrity = require("./build-integrity.js");
const safeArtifacts = require("./safe-artifacts.js");
const autoRunIntegrity = require("./auto-run-integrity.js");

const HELP = `pilot-evidence.js - VeriPilot evidence artifact helper
  node lib/pilot-evidence.js summary <req-dir> --milestone <milestone> --text "..."
  node lib/pilot-evidence.js screenshot <req-dir> --milestone <milestone> --source <png|jpg>
  node lib/pilot-evidence.js test-result <req-dir> --milestone <milestone> (--source <file>|--text "...")
  node lib/pilot-evidence.js human-confirmation <req-dir> --milestone <milestone> --action approve --text "..."
  node lib/pilot-evidence.js visual-deferral <req-dir> --milestone <milestone> --mode final --confirmed-by user --text "..."
  node lib/pilot-evidence.js review-note <req-dir> --milestone <milestone> --reviewer veripilot-review --text "..."
  node lib/pilot-evidence.js granularity-choice <req-dir> --mode <user|auto> --selected <coarse|normal|fine> [--recommended <coarse|normal|fine>] [--reason "..."] [--source "..."]
  node lib/pilot-evidence.js skill-call <req-dir> --skill <name> --phase <ir_generation_loop|plan_loop|selection_loop|contract_loop|build_loop|qa_loop> --reason "..." [--milestone GATE-IR|Mx] [--sr SR-1] [--subtask "..."] [--turn-id "..."] [--turn-index N] [--agent "..."] [--input "..."] [--output "..."]
  node lib/pilot-evidence.js agent-call <req-dir> --agent <name> --phase <build_loop|qa_loop|external> --reason "..." [--milestone <milestone>] [--sr SR-1] [--subtask "..."] [--turn-id "..."] [--turn-index N] [--status <ok|failed|blocked>] [--input "..."] [--output "..."]
  node lib/pilot-evidence.js capability-call <req-dir> --capability <id> --command <name> --phase <build_loop|qa_loop|external> --status <ok|failed> [--exit-code N] [--milestone <milestone>] [--project <path>] [--artifacts "..."]
  node lib/pilot-evidence.js copy <req-dir> --type hap_artifact|build_log|verify_output --source <file> [--milestone <milestone>]

Writes normalized files under <req-dir>/artifacts/ so pilot-qa.js can verify:
  stage_task_summary, app_screenshot, test_results, human_confirmation_answers,
  visual_deferral, review_notes, milestone granularity_choice, skill_calls, agent_calls,
  hap_artifact, build_log, verify_output. A signed_hap label is not accepted
  because package structure alone cannot prove cryptographic signature validity.`;

const [,, cmd, reqDir, ...rest] = process.argv;
if (!cmd || cmd === "--help" || cmd === "-h" || !reqDir) {
  console.log(HELP);
  process.exit(0);
}

function arg(name, fallback = null) {
  const i = rest.indexOf(name);
  return i >= 0 ? rest[i + 1] : fallback;
}
function isInside(parent, child) {
  const rel = path.relative(path.resolve(parent), path.resolve(child));
  return rel === "" || (!rel.startsWith("..") && !path.isAbsolute(rel));
}
function rejectSymlink(p, label) {
  try {
    if (fs.lstatSync(p).isSymbolicLink()) throw new Error(`${label} must not be a symlink: ${p}`);
  } catch (error) {
    if (error && error.code === "ENOENT") return;
    throw error;
  }
}
function artifactsDir() {
  fs.mkdirSync(reqDir, { recursive: true });
  rejectSymlink(reqDir, "request directory");
  const reqRoot = fs.realpathSync(reqDir);
  const dir = path.join(reqRoot, "artifacts");
  rejectSymlink(dir, "artifacts directory");
  fs.mkdirSync(dir, { recursive: true });
  const realDir = fs.realpathSync(dir);
  if (!isInside(reqRoot, realDir)) throw new Error("artifacts directory escapes request directory");
  return realDir;
}
function safeDestination(p) {
  const dir = artifactsDir();
  const resolved = path.resolve(p);
  if (!isInside(dir, resolved) || path.dirname(resolved) !== dir) {
    throw new Error(`artifact destination escapes artifacts directory: ${p}`);
  }
  rejectSymlink(resolved, "artifact destination");
  return resolved;
}
function safeMilestone() {
  const result = pilotProtocol.validateTraceMilestone(arg("--milestone", "M1"));
  if (!result.ok) throw new Error(result.reason);
  return result.milestone;
}
function writeAtomic(p, text) {
  const dest = safeDestination(p);
  const temp = `${dest}.tmp-${process.pid}-${crypto.randomBytes(8).toString("hex")}`;
  const fd = fs.openSync(temp, "wx", 0o600);
  try {
    fs.writeFileSync(fd, text, "utf8");
    fs.fsyncSync(fd);
  } finally {
    fs.closeSync(fd);
  }
  try {
    rejectSymlink(dest, "artifact destination");
    fs.renameSync(temp, dest);
  } catch (error) {
    try { fs.unlinkSync(temp); } catch {}
    throw error;
  }
}
function copyFile(source, dest) {
  if (!source) throw new Error("--source required");
  const sourcePath = path.resolve(source);
  if (!fs.existsSync(sourcePath) || !fs.statSync(sourcePath).isFile()) throw new Error(`source file not found: ${source}`);
  if (fs.lstatSync(sourcePath).isSymbolicLink()) throw new Error(`source file must not be a symlink: ${source}`);
  const output = safeDestination(dest);
  const temp = `${output}.tmp-${process.pid}-${crypto.randomBytes(8).toString("hex")}`;
  fs.copyFileSync(sourcePath, temp, fs.constants.COPYFILE_EXCL);
  try {
    rejectSymlink(output, "artifact destination");
    fs.renameSync(temp, output);
  } catch (error) {
    try { fs.unlinkSync(temp); } catch {}
    throw error;
  }
}
function evidenceFileKind(source) {
  const fd = fs.openSync(source, "r");
  const header = Buffer.alloc(12);
  let bytes = 0;
  try { bytes = fs.readSync(fd, header, 0, header.length, 0); }
  finally { fs.closeSync(fd); }
  const data = header.subarray(0, bytes);
  if (data.length >= 4
      && data[0] === 0x50 && data[1] === 0x4b
      && [[0x03, 0x04], [0x05, 0x06], [0x07, 0x08]].some(pair => data[2] === pair[0] && data[3] === pair[1])) return "zip";
  if (data.length >= 8 && data.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return "png";
  if (data.length >= 3 && data[0] === 0xff && data[1] === 0xd8 && data[2] === 0xff) return "jpeg";
  if (data.length >= 12 && data.subarray(0, 4).toString("ascii") === "RIFF" && data.subarray(8, 12).toString("ascii") === "WEBP") return "webp";
  return "unknown";
}
function assertEvidenceFormat(source, type) {
  if (!source) throw new Error("--source required");
  const sourcePath = path.resolve(source);
  if (!fs.existsSync(sourcePath) || !fs.statSync(sourcePath).isFile()) throw new Error(`source file not found: ${source}`);
  const inspected = binaryEvidence.inspectEvidenceFile(sourcePath, type);
  if (!inspected.ok) throw new Error(`${type} source is invalid: ${inspected.reason}`);
}
function appendRecord(p, record) {
  const dest = safeDestination(p);
  safeArtifacts.appendFileVerified(dest, JSON.stringify(record) + "\n", "evidence JSONL append target");
}
function extOf(source, fallback) {
  const ext = source ? path.extname(source) : "";
  return ext || fallback;
}
function artifactPath(name) {
  if (!/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(String(name || ""))) throw new Error(`unsafe artifact name: ${name}`);
  return path.join(artifactsDir(), name);
}
function humanConfirmationArtifactName(milestone) {
  return milestone === "GATE-IR"
    ? "gate-ir-human-confirmation.md"
    : `milestone-${milestone.toLowerCase()}-human-confirmation.md`;
}
function timestamp() { return new Date().toISOString(); }
function hashText(text) {
  return crypto.createHash("sha256").update(String(text).replace(/^\uFEFF/, "")).digest("hex").slice(0, 16);
}
function meaningfulText(value, flag) {
  const text = String(value || "").trim();
  if (text.length < 3 || /^no\b.*\bprovided\.?$/i.test(text) || /^(?:none|n\/?a|unknown)$/i.test(text)) {
    throw new Error(`${flag} must contain an explicit, meaningful human response`);
  }
  return text;
}
function sha256File(file) {
  return crypto.createHash("sha256").update(fs.readFileSync(file)).digest("hex");
}
function currentWorkflowBinding(milestone, options = {}) {
  const planPath = path.join(reqDir, "PilotPlan.md");
  const prdPath = path.join(reqDir, "PRD.md");
  const loadedState = safeArtifacts.readRequestRootJsonObjectIfExists(
    reqDir,
    "pilot-state.json",
    "authoritative pilot state"
  );
  if (!loadedState.exists || !fs.existsSync(planPath) || !fs.existsSync(prdPath)) {
    throw new Error("human QA evidence requires pilot-state.json, PilotPlan.md, and PRD.md");
  }
  const state = loadedState.value;
  const planHash = hashText(fs.readFileSync(planPath, "utf8").replace(/^\uFEFF/, ""));
  const prdHash = hashText(fs.readFileSync(prdPath, "utf8").replace(/^\uFEFF/, ""));
  if (!state.approved_plan_hash || state.approved_plan_hash !== planHash || state.plan_drift) {
    throw new Error("PilotPlan.md must be currently approved before recording human QA evidence");
  }
  let stateProject = null;
  const loadedWorkflowState = safeArtifacts.readRequestRootJsonObjectIfExists(
    reqDir,
    "state.json",
    "authoritative workflow state"
  );
  if (loadedWorkflowState.exists) stateProject = loadedWorkflowState.value.target_project || null;
  const project = fs.realpathSync(path.resolve(arg("--project", stateProject || reqDir)));
  const source = projectRevision.projectSourceRevision(project, { requestDir: reqDir });
  const screenshots = [];
  const dir = artifactsDir();
  const prefix = `${String(milestone || "").toLowerCase()}-`;
  const milestonePrefix = `milestone-${String(milestone || "").toLowerCase()}-`;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const lower = entry.name.toLowerCase();
    if (!entry.isFile() || entry.isSymbolicLink() || (!lower.startsWith(prefix) && !lower.startsWith(milestonePrefix))
        || /preview/i.test(entry.name) || !/\.(?:png|jpe?g)$/i.test(entry.name)) continue;
    const file = path.join(dir, entry.name);
    if (binaryEvidence.inspectEvidenceFile(file, "app_screenshot").ok) {
      screenshots.push(`${entry.name}=${sha256File(file)}`);
    }
  }
  screenshots.sort();
  if (options.requireScreenshot && !screenshots.length) {
    throw new Error("human QA confirmation requires a current archived runtime screenshot; record screenshot evidence first");
  }
  const binding = {
    approvedPlanHash: planHash,
    prdHash,
    project,
    projectSourceHash: source.hash,
    projectSourceAlgorithm: source.algorithm,
    screenshotHashes: screenshots
  };
  if (options.requireBuild) {
    const build = buildIntegrity.inspectLatestBuild(reqDir, milestone, binding);
    if (!build.ok) throw new Error(`human QA confirmation requires the latest validated runner build: ${build.reason}`);
    binding.latestBuildRunId = build.runId;
    binding.latestBuildEvidenceHashes = build.evidenceHashes;
  }
  return binding;
}
function recordEvidenceProvenance(out, type, milestone) {
  if (rest.includes("--runner-archive")) return;
  const binding = currentWorkflowBinding(milestone);
  const record = {
    schema_version: "veripilot.evidence_provenance.v1",
    generated_at: timestamp(),
    milestone,
    type,
    destination: `artifacts/${path.basename(out)}`,
    sha256: sha256File(out),
    project: binding.project,
    workflow_binding: {
      approved_plan_hash: binding.approvedPlanHash,
      prd_hash: binding.prdHash,
      project_source_hash: binding.projectSourceHash,
      project_source_algorithm: binding.projectSourceAlgorithm
    }
  };
  appendRecord(artifactPath("evidence-provenance.jsonl"), record);
}
function refreshReadme() {
  try { workspaceReadme.updateReadme(reqDir, { milestone: safeMilestone() }); }
  catch {}
}
function finish(out) {
  refreshReadme();
  console.log(out);
  process.exit(0);
}
function normalizeChoice(value, field) {
  const choice = String(value || "").toLowerCase();
  if (!["coarse", "normal", "fine"].includes(choice)) throw new Error(`${field} must be coarse, normal, or fine`);
  return choice;
}
function safeArchiveId() {
  const raw = arg("--archive-id", "");
  return raw ? String(raw).replace(/[^A-Za-z0-9_-]/g, "").slice(0, 24) : "";
}

try {
  const milestone = safeMilestone();
  if (cmd === "summary") {
    const text = meaningfulText(arg("--text", ""), "--text");
    const body = [
      `# ${milestone} Stage Task Summary`,
      "",
      `Generated At: ${timestamp()}`,
      "",
      text
    ].join("\n") + "\n";
    const out = artifactPath(`${milestone.toLowerCase()}-milestone-summary.md`);
    writeAtomic(out, body);
    recordEvidenceProvenance(out, "stage_task_summary", milestone);
    finish(out);
  }

  if (cmd === "screenshot") {
    const source = arg("--source");
    const ext = extOf(source, ".png").toLowerCase();
    if (!/^\.(png|jpg|jpeg)$/.test(ext)) throw new Error("screenshot source must be png/jpg/jpeg; WebP is not accepted without a bundled decoder");
    assertEvidenceFormat(source, "app_screenshot");
    const archiveId = safeArchiveId();
    const out = artifactPath(`${milestone.toLowerCase()}-app-screenshot${archiveId ? `-${archiveId}` : ""}${ext}`);
    copyFile(source, out);
    recordEvidenceProvenance(out, "app_screenshot", milestone);
    finish(out);
  }

  if (cmd === "test-result") {
    const source = arg("--source");
    const text = arg("--text");
    const archiveId = safeArchiveId();
    const out = artifactPath(`${milestone.toLowerCase()}-test-result${archiveId ? `-${archiveId}` : ""}${source ? extOf(source, ".log") : ".log"}`);
    if (source) copyFile(source, out);
    else writeAtomic(out, `${text || "No test result text provided."}\n`);
    recordEvidenceProvenance(out, "test_results", milestone);
    finish(out);
  }

  if (cmd === "human-confirmation") {
    const action = String(arg("--action", "")).toLowerCase();
    if (action !== "approve") throw new Error("--action approve is required for QA confirmation evidence");
    const text = meaningfulText(arg("--text", ""), "--text");
    const binding = currentWorkflowBinding(milestone, { requireScreenshot: true, requireBuild: true });
    const body = [
      `# ${milestone} Human Confirmation`,
      "",
      `Generated At: ${timestamp()}`,
      `Action: ${action}`,
      "Confirmed By: user",
      `Approved Plan Hash: ${binding.approvedPlanHash}`,
      `PRD Hash: ${binding.prdHash}`,
      `Project: ${binding.project}`,
      `Project Source Hash: ${binding.projectSourceHash}`,
      `Project Source Algorithm: ${binding.projectSourceAlgorithm}`,
      `Latest Build Run ID: ${binding.latestBuildRunId}`,
      `Latest Build Evidence Hashes: ${binding.latestBuildEvidenceHashes.join(", ")}`,
      `Screenshot Hashes: ${binding.screenshotHashes.join(", ")}`,
      "",
      text
    ].join("\n") + "\n";
    const out = artifactPath(humanConfirmationArtifactName(milestone));
    writeAtomic(out, body);
    finish(out);
  }

  if (cmd === "visual-deferral") {
    const mode = arg("--mode", "final");
    const confirmedBy = String(arg("--confirmed-by", "")).toLowerCase();
    if (confirmedBy !== "user") throw new Error("--confirmed-by user is required for visual deferral");
    const text = meaningfulText(arg("--text", ""), "--text");
    if (!["final", "manual_final"].includes(mode)) throw new Error("--mode must be final or manual_final");
    const binding = currentWorkflowBinding(milestone);
    const body = [
      `# ${milestone} Visual Evidence Deferral`,
      "",
      `Generated At: ${timestamp()}`,
      `Mode: final_manual_runtime_acceptance`,
      "Action: approve",
      "Confirmed By: user",
      `Approved Plan Hash: ${binding.approvedPlanHash}`,
      `PRD Hash: ${binding.prdHash}`,
      `Project: ${binding.project}`,
      `Project Source Hash: ${binding.projectSourceHash}`,
      `Project Source Algorithm: ${binding.projectSourceAlgorithm}`,
      "Screenshot Hashes: none",
      "",
      text
    ].join("\n") + "\n";
    const out = artifactPath(`${milestone.toLowerCase()}-visual-deferral.md`);
    writeAtomic(out, body);
    finish(out);
  }

  if (cmd === "review-note") {
    const reviewer = arg("--reviewer", "veripilot-review");
    const text = arg("--text", "");
    const body = [
      `# ${milestone} VeriPilot Review Note`,
      "",
      `Generated At: ${timestamp()}`,
      `Reviewer: ${reviewer}`,
      `Scope: independent review notes; final QA decision remains pilot-qa.js`,
      "",
      text || "No review note text provided."
    ].join("\n") + "\n";
    const out = artifactPath(`${milestone.toLowerCase()}-review-notes.md`);
    writeAtomic(out, body);
    finish(out);
  }

  if (cmd === "granularity-choice") {
    const mode = String(arg("--mode", "user")).toLowerCase();
    if (!["user", "auto"].includes(mode)) throw new Error("--mode must be user or auto");
    const selected = normalizeChoice(arg("--selected"), "--selected");
    const recommendedRaw = arg("--recommended", "");
    const recommended = recommendedRaw ? normalizeChoice(recommendedRaw, "--recommended") : null;
    const reason = meaningfulText(arg("--reason", ""), "--reason");
    const srPath = path.join(reqDir, "SR.md");
    const planPath = path.join(reqDir, "PilotPlan.md");
    if (!fs.existsSync(srPath) || !fs.existsSync(planPath)) throw new Error("granularity choice requires current SR.md and PilotPlan.md");
    const generatedAt = timestamp();
    let confirmedBy = null;
    let autoRunId = null;
    if (mode === "user") {
      confirmedBy = String(arg("--confirmed-by", "")).toLowerCase();
      if (confirmedBy !== "user") throw new Error("user granularity choice requires --confirmed-by user");
    } else {
      const loadedState = safeArtifacts.readRequestRootJsonObjectIfExists(
        reqDir,
        "pilot-state.json",
        "authoritative pilot state"
      );
      const state = loadedState.exists ? loadedState.value : null;
      const run = state && state.veripilot_auto;
      if (!run || run.schema_version !== "veripilot.auto_run.v1" || run.status !== "running" || !run.run_id) {
        throw new Error("auto granularity choice requires an active pilot-auto run");
      }
      const provenance = autoRunIntegrity.inspectAction(reqDir, run, generatedAt, {
        requireRunning: true,
        expectedRunId: run.run_id
      });
      if (!provenance.ok) throw new Error(`auto granularity choice requires a verified active pilot-auto run: ${provenance.reason}`);
      if (!recommended || selected !== recommended) throw new Error("auto granularity choice must select the explicit recommendation");
      autoRunId = run.run_id;
    }
    const record = {
      schema_version: "veripilot.granularity_choice.v1",
      generated_at: generatedAt,
      mode,
      selected,
      recommended,
      source: mode === "auto" ? "auto_selected_recommended" : "explicit_user_selection",
      reason,
      confirmed_by: confirmedBy,
      auto_run_id: autoRunId,
      sr_hash: hashText(fs.readFileSync(srPath, "utf8")),
      plan_hash: hashText(fs.readFileSync(planPath, "utf8"))
    };
    const out = artifactPath("granularity-choice.json");
    writeAtomic(out, JSON.stringify(record, null, 2) + "\n");
    finish(out);
  }

  if (cmd === "skill-call") {
    const skill = arg("--skill");
    const phase = arg("--phase", "unknown");
    const reason = arg("--reason", "");
    const sr = arg("--sr", "");
    const subtask = arg("--subtask", sr || "");
    const turnId = arg("--turn-id", "");
    const turnIndexRaw = arg("--turn-index", "");
    if (!skill) throw new Error("--skill required");
    const record = {
      schema_version: "veripilot.skill_call.v1",
      generated_at: timestamp(),
      milestone,
      sr,
      subtask,
      turn_id: turnId,
      turn_index: turnIndexRaw === "" ? null : Number(turnIndexRaw),
      agent: arg("--agent", "main"),
      phase,
      skill,
      reason,
      input: arg("--input", ""),
      output: arg("--output", "")
    };
    const out = artifactPath("skill-calls.jsonl");
    appendRecord(out, record);
    finish(out);
  }

  if (cmd === "agent-call") {
    const phase = arg("--phase", "build_loop");
    const sr = arg("--sr", "");
    const subtask = arg("--subtask", sr || "");
    const turnId = arg("--turn-id", "");
    const turnIndexRaw = arg("--turn-index", "");
    const record = {
      schema_version: "veripilot.agent_call.v1",
      generated_at: timestamp(),
      milestone,
      sr,
      subtask,
      turn_id: turnId,
      turn_index: turnIndexRaw === "" ? null : Number(turnIndexRaw),
      agent: arg("--agent", "harmony-app-builder"),
      phase,
      status: arg("--status", "ok"),
      reason: arg("--reason", ""),
      input: arg("--input", ""),
      output: arg("--output", "")
    };
    const out = artifactPath("agent-calls.jsonl");
    appendRecord(out, record);
    finish(out);
  }

  if (cmd === "capability-call") {
    const capability = arg("--capability");
    const command = arg("--command");
    if (!capability) throw new Error("--capability required");
    if (!command) throw new Error("--command required");
    const exitCodeRaw = arg("--exit-code", "");
    const record = {
      schema_version: "veripilot.capability_call.v1",
      record_source: "manual",
      output_validation: { ok: false, reason: "manual record; not runner-validated" },
      generated_at: timestamp(),
      milestone,
      phase: arg("--phase", "external"),
      capability,
      command,
      status: arg("--status", "unknown"),
      exit_code: exitCodeRaw === "" ? null : Number(exitCodeRaw),
      project: arg("--project", ""),
      artifacts: arg("--artifacts", "")
    };
    const out = artifactPath("capability-calls.jsonl");
    appendRecord(out, record);
    finish(out);
  }

  if (cmd === "copy") {
    const type = arg("--type");
    const source = arg("--source");
    const archiveId = safeArchiveId();
    const sourceBase = source ? path.basename(source).replace(/[^A-Za-z0-9._-]/g, "-") : "artifact";
    const sourceExt = extOf(source, type === "hap_artifact" ? ".hap" : ".log");
    const sourceStem = path.basename(sourceBase, path.extname(sourceBase)).slice(0, 80) || "artifact";
    const map = {
      hap_artifact: archiveId ? `${milestone.toLowerCase()}-hap-${sourceStem}-${archiveId}${sourceExt}` : `${milestone.toLowerCase()}-entry-default-hap-artifact${extOf(source, ".hap")}`,
      build_log: archiveId ? `${milestone.toLowerCase()}-build-${sourceStem}-${archiveId}${sourceExt}` : `${milestone.toLowerCase()}-build${extOf(source, ".log")}`,
      verify_output: archiveId ? `${milestone.toLowerCase()}-verify-output-${sourceStem}-${archiveId}${sourceExt}` : `${milestone.toLowerCase()}-verify-output${extOf(source, ".log")}`
    };
    if (!map[type]) throw new Error("--type must be hap_artifact, build_log, or verify_output; signed_hap is not accepted without an external signature verifier");
    if (type === "hap_artifact") assertEvidenceFormat(source, type);
    const out = artifactPath(map[type]);
    copyFile(source, out);
    recordEvidenceProvenance(out, type, milestone);
    finish(out);
  }

  throw new Error(`unknown command: ${cmd}`);
} catch (e) {
  console.error("pilot-evidence.js error:", e.message);
  process.exit(1);
}
