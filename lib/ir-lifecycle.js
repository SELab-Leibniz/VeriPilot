#!/usr/bin/env node
// ir-lifecycle.js - deterministic lifecycle helper for IR_generation_loop.
// Exit 0 = ready/operation succeeded, 1 = validation or lifecycle failure.
const fs = require("fs");
const path = require("path");
const workspaceReadme = require("./workspace-readme.js");
const pilotProtocol = require("./pilot-protocol.js");
const irIntegrity = require("./ir-integrity.js");
const safeArtifacts = require("./safe-artifacts.js");
const STATE_SNAPSHOT = Symbol("authoritativeIrStateSnapshot");
let lastIrStateSnapshot;
const autoRunIntegrity = require("./auto-run-integrity.js");

const HELP = `ir-lifecycle.js - IR_generation_loop state and confirmation helper
  node lib/ir-lifecycle.js status <req-dir> [--json] [--write]
  node lib/ir-lifecycle.js init <req-dir> [--status draft|needs_clarification|needs_review] [--source "..."] [--project <path>]
  node lib/ir-lifecycle.js confirm <req-dir> [--auto] [--actor <name>] [--approval-command "/veripilot:pilot approve"]
  node lib/ir-lifecycle.js feedback <req-dir> --text "..."

IR_generation_loop turns fuzzy user input into a reviewable IR.md before
plan_loop. Confirmed or auto_confirmed IR is allowed to enter plan_loop.
Direct edits after confirmation are detected as drift and return to IR review.
In interactive mode, confirmation must come from an explicit approve command;
re-running the base /veripilot:pilot request is not approval.`;

const [,, cmd, reqDir, ...rest] = process.argv;
if (!cmd || cmd === "--help" || cmd === "-h" || !reqDir) {
  console.log(HELP);
  process.exit(0);
}

const { SCHEMA, READY_STATUSES, VALID_STATUSES } = irIntegrity;

function arg(name, fallback = null) {
  const i = rest.indexOf(name);
  return i >= 0 && rest[i + 1] && !String(rest[i + 1]).startsWith("--") ? rest[i + 1] : fallback;
}
function hasFlag(name) { return rest.includes(name); }
function file(name) { return path.join(reqDir, name); }
function readText(name) { return fs.readFileSync(file(name), "utf8").replace(/^\uFEFF/, ""); }
function exists(name) { return fs.existsSync(file(name)); }
function hashText(text) { return irIntegrity.hashText(text); }
function now() { return new Date().toISOString(); }
function reqId() { return path.basename(path.resolve(reqDir)); }
function explicitApprovalCommand() {
  return arg("--approval-command", process.env.VERIPILOT_APPROVAL_COMMAND || null);
}
function isExplicitApprovalCommand(command) {
  return pilotProtocol.isExplicitPilotApprove(command, reqId());
}
function writeIrHumanConfirmation(state, irHash, approvalCommand) {
  const text = [
    "# Human Confirmation",
    "",
    "Gate: IR_generation_loop",
    "Action: approve",
    `Request: ${reqId()}`,
    `IR Hash: ${irHash}`,
    `Approved At: ${state.confirmed_at}`,
    `Actor: ${state.confirmed_by || "user"}`,
    `Approval Command: ${approvalCommand}`,
    ""
  ].join("\n");
  safeArtifacts.writeRootAtomic(reqDir, "gate-ir-human-confirmation.md", text);
}
function writeJsonAtomic(name, obj) {
  obj.updated_at = now();
  const label = name === "ir-state.json" ? "authoritative IR state" : `${name} JSON state`;
  const expectedSnapshot = obj && obj[STATE_SNAPSHOT] || lastIrStateSnapshot
    || safeArtifacts.readRequestRootJsonObjectIfExists(reqDir, name, label);
  safeArtifacts.writeRequestRootAtomicIfUnchanged(
    reqDir,
    name,
    JSON.stringify(obj, null, 2),
    expectedSnapshot,
    label
  );
  refreshReadme();
}
function refreshReadme() {
  try { workspaceReadme.updateReadme(reqDir); }
  catch {}
}
function readState() {
  const loaded = safeArtifacts.readRequestRootJsonObjectIfExists(
    reqDir,
    "ir-state.json",
    "authoritative IR state"
  );
  lastIrStateSnapshot = loaded;
  if (!loaded.exists) return null;
  Object.defineProperty(loaded.value, STATE_SNAPSHOT, { value: loaded, enumerable: false });
  return loaded.value;
}
function readPilotState() {
  const loaded = safeArtifacts.readRequestRootJsonObjectIfExists(
    reqDir,
    "pilot-state.json",
    "authoritative pilot state"
  );
  return loaded.exists ? loaded.value : null;
}
function normalizeStatus(value) {
  const raw = String(value || "").trim().toLowerCase();
  if (!raw) return null;
  if (/auto[_ -]?confirmed|自动确认|自動確認/.test(raw)) return "auto_confirmed";
  if (/confirmed|approved|已确认|已確認/.test(raw)) return "confirmed";
  if (/needs[_ -]?clarification|澄清/.test(raw)) return "needs_clarification";
  if (/needs[_ -]?review|drift|复审|覆审|複審/.test(raw)) return "needs_review";
  if (/draft|初稿|草稿/.test(raw)) return "draft";
  return VALID_STATUSES.has(raw) ? raw : null;
}
function inlineStatus(ir) {
  const m = ir.match(/(?:^|[>\-\s])(?:Status|状态|狀態)\s*[:：]\s*([^\n]+)/mi);
  return m ? normalizeStatus(m[1]) : null;
}
function validateIr(ir) { return irIntegrity.validateIr(ir); }
function baseState(status, irHash) {
  return {
    schema_version: SCHEMA,
    current_loop: "ir_generation_loop",
    confirmation_status: status,
    current_ir_hash: irHash,
    confirmed_ir_hash: READY_STATUSES.has(status) ? irHash : null,
    gate_status: READY_STATUSES.has(status) ? "approved" : "awaiting_user",
    last_user_action: null,
    next_options: READY_STATUSES.has(status) ? ["continue_to_plan_loop"] : ["approve", "feedback", "edit", "auto"],
    feedback_log: [],
    last_transition: null,
    updated_at: null
  };
}
function evaluate(write) {
  if (!exists("IR.md")) {
    return {
      schema_version: "veripilot.ir_status.v1",
      ok: false,
      req_dir: reqDir,
      status: "missing",
      current_ir_hash: null,
      drift: false,
      missing: ["IR.md"],
      next_action: "create IR.md in IR_generation_loop"
    };
  }
  const ir = readText("IR.md");
  const irHash = hashText(ir);
  const validation = validateIr(ir);
  let state = readState();
  const status = normalizeStatus(state && state.confirmation_status) || inlineStatus(ir) || "draft";
  const confirmedHash = state && state.confirmed_ir_hash || null;
  const drift = Boolean(confirmedHash && confirmedHash !== irHash);
  let ready = READY_STATUSES.has(status) && validation.ok && !drift;
  const missing = [...validation.missing];
  if (!READY_STATUSES.has(status)) missing.push(`confirmation_status:${status}`);
  if (drift) missing.push("confirmed_ir_hash drift");
  if (ready) {
    const integrity = irIntegrity.inspectGate(reqDir);
    ready = integrity.ok;
    if (!integrity.ok) missing.push(`confirmation_integrity:${integrity.reason}`);
  }
  if (write && state) {
    state.current_ir_hash = irHash;
    if (drift) {
      state.confirmation_status = "needs_review";
      state.current_loop = "ir_generation_loop";
      state.gate_status = "awaiting_user";
      state.next_options = ["approve", "feedback", "edit", "auto"];
      state.last_transition = {
        from: "plan_loop",
        to: "ir_generation_loop",
        reason: "IR.md changed after confirmation",
        action: "review-direct-edit",
        user_visible: true,
        approved_by_user: false
      };
    }
    writeJsonAtomic("ir-state.json", state);
  }
  return {
    schema_version: "veripilot.ir_status.v1",
    ok: ready,
    req_dir: reqDir,
    status: drift ? "needs_review" : status,
    current_ir_hash: irHash,
    confirmed_ir_hash: confirmedHash,
    drift,
    missing,
    next_action: ready ? "continue_to_plan_loop" : "review or confirm IR.md in IR_generation_loop"
  };
}
function printStatus(out) {
  if (hasFlag("--json")) {
    console.log(JSON.stringify(out, null, 2));
    return;
  }
  console.log("IR Lifecycle");
  console.log(`- status: ${out.status}`);
  console.log(`- ok: ${out.ok}`);
  console.log(`- current_ir_hash: ${out.current_ir_hash || "none"}`);
  if (out.confirmed_ir_hash) console.log(`- confirmed_ir_hash: ${out.confirmed_ir_hash}`);
  console.log(`- drift: ${out.drift}`);
  if (out.missing.length) {
    console.log("- missing:");
    for (const item of out.missing) console.log(`  - ${item}`);
  }
  console.log(`- next_action: ${out.next_action}`);
}

try {
  fs.mkdirSync(reqDir, { recursive: true });
  if (cmd === "status") {
    const out = evaluate(hasFlag("--write"));
    printStatus(out);
    process.exit(out.ok ? 0 : 1);
  }

  if (cmd === "init") {
    const status = normalizeStatus(arg("--status", "draft"));
    if (!VALID_STATUSES.has(status)) throw new Error(`bad --status: ${status}`);
    if (READY_STATUSES.has(status)) {
      throw new Error("init cannot create a confirmed IR gate; initialize draft and use confirm with explicit human approval or verified --auto mode");
    }
    const irHash = exists("IR.md") ? hashText(readText("IR.md")) : null;
    const state = baseState(status, irHash);
    state.source = arg("--source", null);
    state.target_project = arg("--project", null);
    state.mode = arg("--mode", "interactive");
    if (String(state.mode).toLowerCase() === "auto") {
      const pilotState = readPilotState();
      const run = pilotState && pilotState.veripilot_auto;
      if (!run || run.schema_version !== "veripilot.auto_run.v1" || run.status !== "running" || !run.run_id) {
        throw new Error("--mode auto requires an active pilot-auto.js run created by the entrypoint");
      }
      state.auto_run_id = run.run_id;
      state.auto_started_at = run.started_at;
    }
    writeJsonAtomic("ir-state.json", state);
    console.log(`initialized ${file("ir-state.json")}`);
    process.exit(0);
  }

  if (cmd === "confirm") {
    const out = evaluate(false);
    const structuralMissing = out.missing.filter(item =>
      !String(item).startsWith("confirmation_status:") &&
      !String(item).startsWith("confirmation_integrity:") &&
      item !== "confirmed_ir_hash drift"
    );
    if (structuralMissing.length) {
      printStatus(out);
      process.exit(1);
    }
    const irHash = out.current_ir_hash;
    const auto = hasFlag("--auto");
    const state = readState() || baseState("draft", irHash);
    const mode = String(state.mode || "interactive").toLowerCase();
    const approvalCommand = explicitApprovalCommand();
    if (auto && mode !== "auto") {
      throw new Error("auto IR confirmation is only allowed when ir-state.json mode is auto; use /veripilot:pilot --auto from the entrypoint to create an auto run");
    }
    if (!auto && !isExplicitApprovalCommand(approvalCommand)) {
      throw new Error(`non-auto IR confirmation requires explicit approve command: ${pilotProtocol.approvalCommandHelp(reqId())}; re-running /veripilot:pilot with the original request is not approval`);
    }
    const confirmedAt = now();
    if (auto) {
      const pilotState = readPilotState();
      const run = pilotState && pilotState.veripilot_auto;
      const provenance = state.auto_run_id && state.auto_started_at
        ? autoRunIntegrity.inspectAction(reqDir, run, confirmedAt, {
          requireRunning: true,
          expectedRunId: state.auto_run_id,
          expectedStartedAt: state.auto_started_at
        })
        : { ok: false, reason: "IR state has no bound auto run" };
      if (!provenance.ok) throw new Error(`auto IR confirmation requires its matching currently running auto run: ${provenance.reason}`);
    }
    state.confirmation_status = auto ? "auto_confirmed" : "confirmed";
    state.current_loop = "plan_loop";
    state.gate_status = "approved";
    state.last_user_action = auto ? "auto_confirm" : "approve";
    state.current_ir_hash = irHash;
    state.confirmed_ir_hash = irHash;
    state.confirmed_at = confirmedAt;
    state.confirmed_by = arg("--actor", auto ? "auto" : "user");
    state.approval_mode = auto ? "auto" : "human";
    if (!auto) state.approval_command = approvalCommand;
    else delete state.approval_command;
    state.next_options = ["continue_to_plan_loop"];
    state.last_transition = {
      from: "ir_generation_loop",
      to: "plan_loop",
      reason: auto ? "IR auto-confirmed with assumptions recorded" : "IR confirmed by user",
      action: auto ? "auto-confirm-ir" : "confirm-ir",
      user_visible: true,
      approved_by_user: !auto
    };
    if (!auto) writeIrHumanConfirmation(state, irHash, approvalCommand);
    writeJsonAtomic("ir-state.json", state);
    console.log(`IR ${state.confirmation_status}: ${irHash}`);
    process.exit(0);
  }

  if (cmd === "feedback") {
    const text = arg("--text", "");
    if (!text) throw new Error("--text required");
    const irHash = exists("IR.md") ? hashText(readText("IR.md")) : null;
    const state = readState() || baseState("draft", irHash);
    state.confirmation_status = "draft";
    state.current_loop = "ir_generation_loop";
    state.gate_status = "awaiting_user";
    state.last_user_action = "feedback";
    state.current_ir_hash = irHash;
    state.next_options = ["approve", "feedback", "edit", "auto"];
    state.feedback_log = Array.isArray(state.feedback_log) ? state.feedback_log : [];
    state.feedback_log.push({ at: now(), text, ir_hash_before_update: irHash });
    state.last_transition = {
      from: state.last_transition && state.last_transition.to || "ir_generation_loop",
      to: "ir_generation_loop",
      reason: "user feedback requires localized IR revision",
      action: "feedback",
      user_visible: true,
      approved_by_user: false
    };
    writeJsonAtomic("ir-state.json", state);
    console.log(`feedback recorded: ${file("ir-state.json")}`);
    process.exit(0);
  }

  throw new Error(`unknown command: ${cmd}`);
} catch (e) {
  console.error("ir-lifecycle.js error:", e.message);
  process.exit(1);
}
