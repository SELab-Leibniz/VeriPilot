#!/usr/bin/env node
// pilot-evidence.js - create/copy normalized evidence artifacts for /pilot QA.
// Exit 0 = evidence written, 1 = invalid input/write failure.
const fs = require("fs");
const path = require("path");
const workspaceReadme = require("./workspace-readme.js");
const pilotProtocol = require("./pilot-protocol.js");

const HELP = `pilot-evidence.js - VeriPilot evidence artifact helper
  node lib/pilot-evidence.js summary <req-dir> --milestone <milestone> --text "..."
  node lib/pilot-evidence.js screenshot <req-dir> --milestone <milestone> --source <png|jpg|webp>
  node lib/pilot-evidence.js test-result <req-dir> --milestone <milestone> (--source <file>|--text "...")
  node lib/pilot-evidence.js human-confirmation <req-dir> --milestone <milestone> --action approve --text "..."
  node lib/pilot-evidence.js visual-deferral <req-dir> --milestone <milestone> --mode final --text "..."
  node lib/pilot-evidence.js review-note <req-dir> --milestone <milestone> --reviewer veripilot-review --text "..."
  node lib/pilot-evidence.js granularity-choice <req-dir> --mode <user|auto> --selected <coarse|normal|fine> [--recommended <coarse|normal|fine>] [--reason "..."] [--source "..."]
  node lib/pilot-evidence.js skill-call <req-dir> --skill <name> --phase <ir_generation_loop|plan_loop|selection_loop|contract_loop|build_loop|qa_loop> --reason "..." [--milestone GATE-IR|Mx] [--sr SR-1] [--subtask "..."] [--turn-id "..."] [--turn-index N] [--agent "..."] [--input "..."] [--output "..."]
  node lib/pilot-evidence.js agent-call <req-dir> --agent <name> --phase <build_loop|qa_loop|external> --reason "..." [--milestone <milestone>] [--sr SR-1] [--subtask "..."] [--turn-id "..."] [--turn-index N] [--status <ok|failed|blocked>] [--input "..."] [--output "..."]
  node lib/pilot-evidence.js capability-call <req-dir> --capability <id> --command <name> --phase <build_loop|qa_loop|external> --status <ok|failed> [--exit-code N] [--milestone <milestone>] [--project <path>] [--artifacts "..."]
  node lib/pilot-evidence.js copy <req-dir> --type hap_artifact|signed_hap|build_log|verify_output --source <file> [--milestone <milestone>]

Writes normalized files under <req-dir>/artifacts/ so pilot-qa.js can verify:
  stage_task_summary, app_screenshot, test_results, human_confirmation_answers,
  visual_deferral, review_notes, milestone granularity_choice, skill_calls, agent_calls,
  hap_artifact, signed_hap (legacy alias), build_log, verify_output.`;

const [,, cmd, reqDir, ...rest] = process.argv;
if (!cmd || cmd === "--help" || cmd === "-h" || !reqDir) {
  console.log(HELP);
  process.exit(0);
}

function arg(name, fallback = null) {
  const i = rest.indexOf(name);
  return i >= 0 ? rest[i + 1] : fallback;
}
function ensureDir(p) { fs.mkdirSync(p, { recursive: true }); }
function safeMilestone() {
  const result = pilotProtocol.validateTraceMilestone(arg("--milestone", "M1"));
  if (!result.ok) throw new Error(result.reason);
  return result.milestone;
}
function writeAtomic(p, text) {
  fs.writeFileSync(p + ".tmp", text);
  fs.renameSync(p + ".tmp", p);
}
function copyFile(source, dest) {
  if (!source) throw new Error("--source required");
  if (!fs.existsSync(source)) throw new Error(`source not found: ${source}`);
  fs.copyFileSync(source, dest);
}
function extOf(source, fallback) {
  const ext = source ? path.extname(source) : "";
  return ext || fallback;
}
function artifactPath(name) {
  const dir = path.join(reqDir, "artifacts");
  ensureDir(dir);
  return path.join(dir, name);
}
function humanConfirmationArtifactName(milestone) {
  return milestone === "GATE-IR"
    ? "gate-ir-human-confirmation.md"
    : `milestone-${milestone.toLowerCase()}-human-confirmation.md`;
}
function timestamp() { return new Date().toISOString(); }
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

try {
  const milestone = safeMilestone();
  if (cmd === "summary") {
    const text = arg("--text", "");
    const body = [
      `# ${milestone} Stage Task Summary`,
      "",
      `Generated At: ${timestamp()}`,
      "",
      text || "No summary text provided."
    ].join("\n") + "\n";
    const out = artifactPath(`${milestone.toLowerCase()}-milestone-summary.md`);
    writeAtomic(out, body);
    finish(out);
  }

  if (cmd === "screenshot") {
    const source = arg("--source");
    const ext = extOf(source, ".png").toLowerCase();
    if (!/^\.(png|jpg|jpeg|webp)$/.test(ext)) throw new Error("screenshot source must be png/jpg/jpeg/webp");
    const out = artifactPath(`${milestone.toLowerCase()}-app-screenshot${ext}`);
    copyFile(source, out);
    finish(out);
  }

  if (cmd === "test-result") {
    const source = arg("--source");
    const text = arg("--text");
    const out = artifactPath(`${milestone.toLowerCase()}-test-result${source ? extOf(source, ".log") : ".log"}`);
    if (source) copyFile(source, out);
    else writeAtomic(out, `${text || "No test result text provided."}\n`);
    finish(out);
  }

  if (cmd === "human-confirmation") {
    const action = arg("--action", "unknown");
    const text = arg("--text", "");
    const body = [
      `# ${milestone} Human Confirmation`,
      "",
      `Generated At: ${timestamp()}`,
      `Action: ${action}`,
      "",
      text || "No confirmation text provided."
    ].join("\n") + "\n";
    const out = artifactPath(humanConfirmationArtifactName(milestone));
    writeAtomic(out, body);
    finish(out);
  }

  if (cmd === "visual-deferral") {
    const mode = arg("--mode", "final");
    const text = arg("--text", "");
    if (!["final", "manual_final"].includes(mode)) throw new Error("--mode must be final or manual_final");
    const body = [
      `# ${milestone} Visual Evidence Deferral`,
      "",
      `Generated At: ${timestamp()}`,
      `Mode: final_manual_runtime_acceptance`,
      "",
      text || "Human approved deferring runtime screenshot and visual acceptance to final DevEco Studio/manual QA."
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
    const record = {
      schema_version: "veripilot.granularity_choice.v1",
      generated_at: timestamp(),
      mode,
      selected,
      recommended: recommendedRaw ? normalizeChoice(recommendedRaw, "--recommended") : null,
      source: arg("--source", mode === "auto" ? "auto_selected_recommended" : "user_selection"),
      reason: arg("--reason", "")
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
    fs.appendFileSync(out, JSON.stringify(record) + "\n");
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
    fs.appendFileSync(out, JSON.stringify(record) + "\n");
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
    fs.appendFileSync(out, JSON.stringify(record) + "\n");
    finish(out);
  }

  if (cmd === "copy") {
    const type = arg("--type");
    const source = arg("--source");
    const map = {
      hap_artifact: `${milestone.toLowerCase()}-entry-default-hap-artifact${extOf(source, ".hap")}`,
      signed_hap: `${milestone.toLowerCase()}-entry-default-signed${extOf(source, ".hap")}`,
      build_log: `${milestone.toLowerCase()}-build${extOf(source, ".log")}`,
      verify_output: `${milestone.toLowerCase()}-verify-output${extOf(source, ".log")}`
    };
    if (!map[type]) throw new Error("--type must be hap_artifact, signed_hap, build_log, or verify_output");
    const out = artifactPath(map[type]);
    copyFile(source, out);
    finish(out);
  }

  throw new Error(`unknown command: ${cmd}`);
} catch (e) {
  console.error("pilot-evidence.js error:", e.message);
  process.exit(1);
}
