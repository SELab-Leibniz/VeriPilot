#!/usr/bin/env node
// state.js — workspace state.json 读写/推进/重入判定（VeriPilot workspace protocol）
// 用法:
//   node lib/state.js get <req-dir>
//   node lib/state.js advance <req-dir> <phase S1..S7> <status running|done|failed|awaiting_human> [--input <file>] [--error <msg>]
//   node lib/state.js resume <req-dir>        # 输出 "resume from Sx"（重入定位）
//   node lib/state.js init <req-dir> <req_id> <type R1..R5> <target_project>
const fs = require("fs"), path = require("path"), crypto = require("crypto");
const workspaceReadme = require("./workspace-readme.js");

const HELP = `state.js — workspace state machine helper
  get <req-dir>
  init <req-dir> <req_id> <type> <target_project>
  advance <req-dir> <phase> <status> [--input <file>] [--error <msg>]
  resume <req-dir>    -> prints "resume from Sx"
Atomic writes (.tmp -> rename).`;

const PHASES = ["S1","S2","S3","S4","S5","S6","S7"];
// 阶段 -> 该阶段的产物（产物存在 = 阶段已产出）
const ARTIFACT = { S1: "IR.md", S2: "SR.md", S3: "kit-map.md", S4: "PRD.md", S7: "prd-status.md" };

function hashFile(f) { return crypto.createHash("sha256").update(fs.readFileSync(f)).digest("hex").slice(0,16); }
function hashTextFile(f) { return crypto.createHash("sha256").update(fs.readFileSync(f, "utf8").replace(/^\uFEFF/, "")).digest("hex").slice(0,16); }
function statePath(dir) { return path.join(dir, "state.json"); }
function readState(dir) { return JSON.parse(fs.readFileSync(statePath(dir), "utf8")); }
function readJsonIfExists(file) {
  try { return JSON.parse(fs.readFileSync(file, "utf8").replace(/^\uFEFF/, "")); }
  catch { return null; }
}
function writeState(dir, s) {
  s.updated_at = new Date().toISOString();
  const p = statePath(dir);
  fs.writeFileSync(p + ".tmp", JSON.stringify(s, null, 2));
  fs.renameSync(p + ".tmp", p);
  refreshReadme(dir);
}
function refreshReadme(dir) {
  try { workspaceReadme.updateReadme(dir); }
  catch {}
}
function irGate(dir) {
  const irStatePath = path.join(dir, "ir-state.json");
  if (!fs.existsSync(irStatePath)) return { exists: false, ok: true };
  const state = readJsonIfExists(irStatePath);
  if (!state) return { exists: true, ok: false, reason: "ir-state.json is invalid" };
  const status = String(state.confirmation_status || "").toLowerCase();
  if (!["confirmed", "auto_confirmed"].includes(status)) {
    return { exists: true, ok: false, reason: `IR confirmation_status is ${status || "missing"}` };
  }
  const irPath = path.join(dir, "IR.md");
  if (fs.existsSync(irPath) && state.confirmed_ir_hash && hashTextFile(irPath) !== state.confirmed_ir_hash) {
    return { exists: true, ok: false, reason: "IR.md changed after confirmation" };
  }
  return { exists: true, ok: true };
}
function ensureCanAdvance(dir, phase) {
  if (PHASES.indexOf(phase) < PHASES.indexOf("S2")) return;
  const gate = irGate(dir);
  if (gate.exists && !gate.ok) {
    throw new Error(`cannot advance to ${phase}: ${gate.reason}; explicit IR approval is required first`);
  }
}
function pilotCompletionStatus(dir) {
  const pilot = readJsonIfExists(path.join(dir, "pilot-state.json"));
  if (!pilot) return { ok: true };
  const milestones = pilot.milestones && typeof pilot.milestones === "object" ? pilot.milestones : {};
  const badMilestones = Object.entries(milestones)
    .filter(([, value]) => !["accepted", "done"].includes(String(value && value.status || "").toLowerCase()))
    .map(([id, value]) => `${id}/${value && value.status || "unknown"}`);
  if (badMilestones.length) {
    return { ok: false, reason: `milestone(s) not accepted: ${badMilestones.join(", ")}` };
  }
  const stage = String(pilot.stage || "").toLowerCase();
  const loop = String(pilot.current_loop || "").toLowerCase();
  const gate = String(pilot.gate_status || "").toLowerCase();
  if (["qa_failed", "rejected", "failed", "awaiting_human"].includes(stage)
      || (loop === "qa_loop" && gate === "awaiting_user")
      || pilot.last_blocker) {
    return { ok: false, reason: `pilot-state is not final: stage=${pilot.stage || "unknown"} gate=${pilot.gate_status || "unknown"}` };
  }
  return { ok: true };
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
    writeState(dir, { req_id, type, phase: "S1", status: "running", attempt: 1,
      inputs_hash: null, target_project: target || null, updated_at: null, last_error: null });
    console.log("initialized", statePath(dir));
  } else if (cmd === "advance") {
    const [phase, status] = rest;
    if (!PHASES.includes(phase)) throw new Error("bad phase: " + phase);
    ensureCanAdvance(dir, phase);
    const s = readState(dir);
    if (s.phase === phase && s.status === "failed" && status === "running") s.attempt = (s.attempt||1) + 1;
    s.phase = phase; s.status = status;
    const iIdx = rest.indexOf("--input");
    if (iIdx >= 0 && rest[iIdx+1]) s.inputs_hash = hashFile(rest[iIdx+1]);
    const eIdx = rest.indexOf("--error");
    s.last_error = eIdx >= 0 ? rest.slice(eIdx+1).join(" ") : null;
    writeState(dir, s);
    console.log(`state -> ${phase}/${status}`);
  } else if (cmd === "resume") {
    const r = resume(dir);
    console.log(r === "done" ? "done (nothing to resume)" : `resume from ${r}`);
  } else { console.error("unknown command: " + cmd); console.log(HELP); process.exit(1); }
} catch (e) { console.error("state.js error:", e.message); process.exit(1); }
