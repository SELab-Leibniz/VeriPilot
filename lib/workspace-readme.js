#!/usr/bin/env node
// workspace-readme.js - generate the user-facing README.md for a request workspace.
// Exit 0 = README written, 1 = invalid input/write failure.
const fs = require("fs");
const path = require("path");
const pilotProtocol = require("./pilot-protocol.js");
const safeArtifacts = require("./safe-artifacts.js");

const HELP = `workspace-readme.js - maintain a request workspace README
  node lib/workspace-readme.js update <req-dir> [--milestone M1] [--json]

Writes <req-dir>/README.md from templates/workspace/request-readme.md.
The README is a generated navigation entrypoint for humans; state JSON/JSONL
files remain the machine source of truth.`;

const PROTOCOL = "veripilot.workspace_readme.v1";

function repoRoot() {
  return path.resolve(__dirname, "..");
}

function templatePath() {
  return path.join(repoRoot(), "templates", "workspace", "request-readme.md");
}

function readTextIfExists(file) {
  try { return fs.readFileSync(file, "utf8").replace(/^\uFEFF/, ""); }
  catch { return ""; }
}

function readStateIfExists(reqDir, name) {
  const loaded = safeArtifacts.readRequestRootJsonObjectIfExists(reqDir, name, name);
  return loaded.exists ? loaded.value : null;
}

function readRequestTextIfExists(reqDir, name) {
  const loaded = safeArtifacts.readRequestRootFileIfExists(reqDir, name, name);
  return loaded.exists ? loaded.text.replace(/^\uFEFF/, "") : "";
}

function writeAtomic(file, text) {
  safeArtifacts.writeFileAtomic(file, text);
}

function markdownCell(value) {
  return String(value === null || value === undefined ? "" : value)
    .replace(/\r?\n/g, " ")
    .replace(/\|/g, "\\|")
    .trim() || "none";
}

function relPath(name) {
  return name.replace(/\\/g, "/");
}

function statusFor(reqDir, relativePath, generatedNow = false) {
  if (generatedNow) return "generated";
  return fs.existsSync(path.join(reqDir, relativePath)) ? "present" : "missing";
}

function table(headers, rows) {
  const out = [];
  out.push(`| ${headers.join(" | ")} |`);
  out.push(`| ${headers.map(() => "---").join(" | ")} |`);
  for (const row of rows) out.push(`| ${row.map(markdownCell).join(" | ")} |`);
  return out.join("\n");
}

function parseQaDecision(reqDir) {
  const qa = readRequestTextIfExists(reqDir, "qa-report.md");
  const m = qa.match(/^Decision:\s*(.+)$/mi);
  return m ? m[1].trim() : "not_run";
}

function parsePlanMilestones(reqDir) {
  const plan = readRequestTextIfExists(reqDir, "PilotPlan.md");
  return [...plan.matchAll(/^###\s+(M\d+)\b.*$/gmi)].map(m => m[1].toUpperCase());
}

function firstValue(...values) {
  for (const value of values) {
    if (value !== null && value !== undefined && String(value).trim()) return value;
  }
  return null;
}

function currentWorkspaceStatus(reqDir, options = {}) {
  const state = readStateIfExists(reqDir, "state.json") || {};
  const irState = readStateIfExists(reqDir, "ir-state.json") || {};
  const pilotState = readStateIfExists(reqDir, "pilot-state.json") || {};
  const milestones = Object.keys(pilotState.milestones || {});
  const planMilestones = parsePlanMilestones(reqDir);
  const milestone = String(firstValue(
    options.milestone,
    pilotState.current_milestone,
    milestones[0],
    planMilestones[0],
    "M1"
  )).toUpperCase();
  const phase = firstValue(
    pilotState.current_loop && `${pilotState.current_loop}${pilotState.stage ? " / " + pilotState.stage : ""}`,
    state.phase && `${state.phase}${state.status ? " / " + state.status : ""}`,
    irState.current_loop && `${irState.current_loop}${irState.confirmation_status ? " / " + irState.confirmation_status : ""}`,
    "unknown"
  );
  const gate = firstValue(pilotState.gate_status, irState.gate_status, state.status, "unknown");
  const targetProject = firstValue(pilotState.project, pilotState.target_project, state.target_project, irState.target_project, "not_recorded");
  const blocker = firstValue(
    pilotState.last_blocker && (pilotState.last_blocker.message || pilotState.last_blocker.type),
    state.last_error,
    "none"
  );
  const qaDecision = parseQaDecision(reqDir);
  const reqId = firstValue(state.req_id, pilotState.req_id, path.basename(path.resolve(reqDir)));
  return {
    reqId,
    targetProject,
    phase,
    gate,
    milestone,
    qaDecision,
    blocker,
    nextCommand: nextCommand(reqDir, qaDecision, irState)
  };
}

function nextCommand(reqDir, qaDecision, irState) {
  if (!fs.existsSync(path.join(reqDir, "IR.md"))) return pilotProtocol.formatPilotCommand("<request>");
  const irStatus = String(irState.confirmation_status || "").toLowerCase();
  if (irStatus && !["confirmed", "auto_confirmed"].includes(irStatus)) {
    return pilotProtocol.formatPilotCommand("approve");
  }
  if (qaDecision === "rejected") return pilotProtocol.formatPilotCommand("back", { backLoop: "build_loop" });
  if (qaDecision === "accepted" || qaDecision === "visual_deferred") return pilotProtocol.formatPilotCommand("approve");
  return pilotProtocol.formatPilotCommand("resume");
}

function humanFilesTable(reqDir) {
  const rows = [
    ["README.md", "Navigation entrypoint", statusFor(reqDir, "README.md", true)],
    ["IR.md", "User intent and product/technical readiness", statusFor(reqDir, "IR.md")],
    ["SR.md", "Functional requirement decomposition", statusFor(reqDir, "SR.md")],
    ["PilotPlan.md", "Milestone plan and user-reviewed planning SSOT", statusFor(reqDir, "PilotPlan.md")],
    ["kit-map.md", "Kit selection and dispatch notes", statusFor(reqDir, "kit-map.md")],
    ["PRD.md", "Implementation contract SSOT", statusFor(reqDir, "PRD.md")],
    ["prd-status.md", "Per-SR acceptance status", statusFor(reqDir, "prd-status.md")],
    ["qa-report.md", "Milestone QA decision and evidence summary", statusFor(reqDir, "qa-report.md")],
    ["assumptions.md", "Assumptions and inference notes", statusFor(reqDir, "assumptions.md")]
  ];
  return table(["File", "Purpose", "Status"], rows);
}

function machineFilesTable(reqDir) {
  const rows = [
    ["ir-state.json", "IR confirmation, hash, review gate state", statusFor(reqDir, "ir-state.json")],
    ["state.json", "Legacy pipeline phase/status state", statusFor(reqDir, "state.json")],
    ["pilot-state.json", "Pilot loop, milestone, gate, and blocker state", statusFor(reqDir, "pilot-state.json")],
    ["relations.json", "Machine-readable milestone/SR relation graph", statusFor(reqDir, "relations.json")],
    ["artifacts/granularity-choice.json", "Milestone granularity decision record", statusFor(reqDir, "artifacts/granularity-choice.json")],
    ["artifacts/skill-calls.jsonl", "Actual Skill invocation trace", statusFor(reqDir, "artifacts/skill-calls.jsonl")],
    ["artifacts/agent-calls.jsonl", "Build/QA agent work trace", statusFor(reqDir, "artifacts/agent-calls.jsonl")],
    ["artifacts/capability-calls.jsonl", "External adapter invocation trace", statusFor(reqDir, "artifacts/capability-calls.jsonl")]
  ];
  return table(["File", "Contract", "Status"], rows);
}

function countFilesRecursive(dir) {
  let count = 0;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const child = path.join(dir, entry.name);
    if (entry.isDirectory()) count += countFilesRecursive(child);
    else if (entry.isFile()) count += 1;
  }
  return count;
}

function classifyArtifact(name, isDirectory = false) {
  const lower = name.toLowerCase();
  if (isDirectory) {
    if (lower.includes("machine-review")) return "machine_review";
    if (lower.includes("external")) return "external_outputs";
    if (lower.includes("screenshot")) return "screenshots";
    return "artifact_directory";
  }
  if (/\.hap$/i.test(name)) return "hap_artifact";
  if (/(build|compile).*\.(log|txt)$/i.test(name)) return "build_log";
  if (/(verify|signature|sign).*\.(log|txt|json)$/i.test(name)) return "verify_output";
  if (/(screenshot|screen|ui).*\.(png|jpg|jpeg)$/i.test(name)) return "app_screenshot";
  if (/(test|qa|result|report).*\.(log|txt|json|xml|md)$/i.test(name)) return "test_results";
  if (/(stage|phase|milestone|task).*summary.*\.(md|txt|json)$/i.test(name)) return "stage_task_summary";
  if (/(human|confirmation|confirm|answer|approval|user).*\.(md|txt|json)$/i.test(name)) return "human_confirmation_answers";
  if (/(visual|runtime).*(deferral|defer|debt|manual).*\.(md|txt|json)$/i.test(name)) return "visual_deferral";
  if (/(review|audit).*(note|notes|report).*\.(md|txt|json)$/i.test(name)) return "review_notes";
  if (/\.jsonl$/i.test(name)) return "trace_jsonl";
  if (/\.json$/i.test(name)) return "state_json";
  return "other";
}

function evidenceTable(reqDir) {
  const artifactsDir = path.join(reqDir, "artifacts");
  if (!fs.existsSync(artifactsDir)) {
    return table(["Evidence Class", "Path", "Status"], [["none", "artifacts/", "missing"]]);
  }
  const artifactsStat = fs.lstatSync(artifactsDir);
  if (!artifactsStat.isDirectory() || artifactsStat.isSymbolicLink()) {
    throw new Error("artifacts directory must be a regular non-symlink directory");
  }
  const reqRoot = safeArtifacts.requestRoot(reqDir);
  if (path.dirname(fs.realpathSync(artifactsDir)) !== reqRoot) {
    throw new Error("artifacts directory escapes request directory");
  }
  const rows = [];
  for (const entry of fs.readdirSync(artifactsDir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
    const artifactPath = path.join(artifactsDir, entry.name);
    if (entry.isDirectory()) {
      rows.push([classifyArtifact(entry.name, true), relPath(`artifacts/${entry.name}/`), `${countFilesRecursive(artifactPath)} file(s)`]);
    } else if (entry.isFile()) {
      rows.push([classifyArtifact(entry.name), relPath(`artifacts/${entry.name}`), "present"]);
    }
  }
  if (!rows.length) rows.push(["none", "artifacts/", "empty"]);
  const visible = rows.slice(0, 40);
  if (rows.length > visible.length) visible.push(["more", `artifacts/`, `${rows.length - visible.length} more item(s)`]);
  return table(["Evidence Class", "Path", "Status"], visible);
}

function renderTemplate(template, values) {
  return template.replace(/\{\{([A-Z0-9_]+)\}\}/g, (_, key) => {
    return Object.prototype.hasOwnProperty.call(values, key) ? values[key] : "";
  });
}

function buildReadme(reqDir, options = {}) {
  const status = currentWorkspaceStatus(reqDir, options);
  const template = readTextIfExists(templatePath()) || fallbackTemplate();
  return renderTemplate(template, {
    REQ_ID: status.reqId,
    GENERATED_AT: new Date().toISOString(),
    TARGET_PROJECT: status.targetProject,
    CURRENT_PHASE: status.phase,
    CURRENT_GATE: status.gate,
    CURRENT_MILESTONE: status.milestone,
    QA_DECISION: status.qaDecision,
    BLOCKING_GAP: status.blocker,
    NEXT_COMMAND: status.nextCommand,
    HUMAN_FILES_TABLE: humanFilesTable(reqDir),
    MACHINE_FILES_TABLE: machineFilesTable(reqDir),
    EVIDENCE_TABLE: evidenceTable(reqDir)
  });
}

function fallbackTemplate() {
  return `# {{REQ_ID}} Workspace

Protocol: ${PROTOCOL}
Generated At: {{GENERATED_AT}}

## Current Status

| Field | Value |
|---|---|
| Request | {{REQ_ID}} |
| Target Project | {{TARGET_PROJECT}} |
| Phase / Loop | {{CURRENT_PHASE}} |
| Gate | {{CURRENT_GATE}} |
| Milestone | {{CURRENT_MILESTONE}} |
| QA Decision | {{QA_DECISION}} |
| Blocking Gap | {{BLOCKING_GAP}} |
| Next Command | \`{{NEXT_COMMAND}}\` |

## Human-Facing Files

{{HUMAN_FILES_TABLE}}

## Machine State

{{MACHINE_FILES_TABLE}}

## Evidence Artifacts

{{EVIDENCE_TABLE}}
`;
}

function updateReadme(reqDir, options = {}) {
  if (!reqDir) throw new Error("req-dir required");
  fs.mkdirSync(reqDir, { recursive: true });
  const out = path.join(reqDir, "README.md");
  const text = buildReadme(reqDir, options);
  writeAtomic(out, text);
  return out;
}

function arg(args, name, fallback = null) {
  const i = args.indexOf(name);
  return i >= 0 ? args[i + 1] : fallback;
}

function main() {
  const [,, cmd, reqDir, ...rest] = process.argv;
  if (!cmd || cmd === "--help" || cmd === "-h") {
    console.log(HELP);
    return;
  }
  if (cmd !== "update") throw new Error(`unknown command: ${cmd}`);
  const out = updateReadme(reqDir, { milestone: arg(rest, "--milestone") });
  if (rest.includes("--json")) {
    console.log(JSON.stringify({ schema_version: PROTOCOL, readme: out }, null, 2));
  } else {
    console.log(out);
  }
}

if (require.main === module) {
  try {
    main();
  } catch (e) {
    console.error("workspace-readme.js error:", e.message);
    process.exit(1);
  }
}

module.exports = {
  PROTOCOL,
  buildReadme,
  updateReadme
};
