#!/usr/bin/env node
// pilot-review.js - bounded machine review subloop for pre-build VeriPilot documents.
// Exit 0 = command completed or approved check passed, 1 = invalid input or unmet check.
const fs = require("fs");
const path = require("path");
const crypto = require("crypto");
const workspaceConfig = require("./workspace-config.js");

const DEFAULT_MACHINE_REVIEW_LIMIT = 3;
const REVIEW_LOCK_WAIT_MS = 30000;
const REVIEW_LOCK_STALE_MS = 120000;
const SCHEMA_VERSION = "veripilot.machine_review.v1";
const EVENT_SCHEMA_VERSION = "veripilot.review_event.v1";
const PRE_BUILD_LOOPS = [
  "IR_generation_loop",
  "plan_loop",
  "selection_loop",
  "contract_loop"
];
const REVIEW_ROLES = [
  "doc_author",
  "domain_reviewer",
  "contract_architect",
  "critic_verifier"
];
const ROLE_AGENT_NAMES = {
  doc_author: "veripilot-doc-author",
  domain_reviewer: "veripilot-domain-reviewer",
  contract_architect: "veripilot-contract-architect",
  critic_verifier: "veripilot-critic-verifier"
};
const ROLE_CAN_EDIT = {
  doc_author: true,
  domain_reviewer: false,
  contract_architect: false,
  critic_verifier: false
};
const ROLE_PREREQUISITES = {
  doc_author: [],
  domain_reviewer: ["doc_author"],
  contract_architect: ["doc_author"],
  critic_verifier: ["doc_author", "domain_reviewer", "contract_architect"]
};
const FINAL_VERDICTS = new Set(["approve", "iterate", "ask_human", "blocked"]);
const TRIGGERS = new Set(["initial", "feedback", "resume", "drift"]);

const LOOP_ARTIFACTS = {
  IR_generation_loop: ["IR.md"],
  plan_loop: ["SR.md", "PilotPlan.md", "relations.json", "artifacts/granularity-choice.json"],
  selection_loop: ["SR.md", "PilotPlan.md", "relations.json", "kit-map.md"],
  contract_loop: ["SR.md", "PilotPlan.md", "relations.json", "kit-map.md", "PRD.md"]
};

const HELP = `pilot-review.js - VeriPilot pre-build machine review helper
  node lib/pilot-review.js config --workspace <workspace-dir> --machine-review-limit <k>
  node lib/pilot-review.js start <req-dir> --loop <IR_generation_loop|plan_loop|selection_loop|contract_loop> [--trigger initial|feedback|resume|drift] [--limit <k>]
  node lib/pilot-review.js record <req-dir> --loop <loop> --role <doc_author|domain_reviewer|contract_architect|critic_verifier> --agent <agent-id-from-prompt> --verdict <approve|iterate|ask_human|blocked> [--text "..."] [--findings "..."]
  node lib/pilot-review.js prompts <req-dir> --loop <loop> [--json]
  node lib/pilot-review.js next <req-dir> --loop <loop>
  node lib/pilot-review.js status <req-dir> --loop <loop> [--json]
  node lib/pilot-review.js check <req-dir> --loop <loop> [--json]

The machine review subloop is intentionally limited to the four loops before
build_loop. Default limit is 3, configurable globally or per start command.
Each role must be run by its own Task/subagent using the prompt file generated
under artifacts/machine-review/. The helper rejects missing, reused, or
out-of-order agent records and serializes concurrent record writes through a
workspace lock. Any non-approve role verdict dominates the iteration rollup:
critic_verifier cannot override an unresolved iterate, ask_human, or blocked
record. It does not replace user gates or deterministic checks such as
contract-check, pilot-check, or ir-lifecycle.`;

function now() { return new Date().toISOString(); }
function compactTime() { return now().replace(/[-:.]/g, "").replace("T", "-").replace("Z", "Z"); }
function arg(rest, name, fallback = null) {
  const i = rest.indexOf(name);
  return i >= 0 && rest[i + 1] && !String(rest[i + 1]).startsWith("--") ? rest[i + 1] : fallback;
}
function hasFlag(rest, name) { return rest.includes(name); }
function positiveInt(value, fallback = null) {
  if (value === null || value === undefined || value === "") return fallback;
  const n = Number(value);
  return Number.isInteger(n) && n > 0 ? n : fallback;
}
function normalizeLoop(loop) {
  const raw = String(loop || "").trim();
  const found = PRE_BUILD_LOOPS.find(name => name.toLowerCase() === raw.toLowerCase());
  if (!found) throw new Error(`--loop must be one of: ${PRE_BUILD_LOOPS.join(", ")}`);
  return found;
}
function normalizeRole(role) {
  const raw = String(role || "").trim().toLowerCase();
  if (!REVIEW_ROLES.includes(raw)) throw new Error(`--role must be one of: ${REVIEW_ROLES.join(", ")}`);
  return raw;
}
function normalizeAgent(agent) {
  const raw = String(agent || "").trim();
  if (!raw) throw new Error("--agent <agent-id-from-prompt> is required; each review role must run as a distinct Task/subagent");
  return raw;
}
function normalizeVerdict(verdict) {
  const raw = String(verdict || "").trim().toLowerCase();
  if (!FINAL_VERDICTS.has(raw)) throw new Error(`--verdict must be one of: ${[...FINAL_VERDICTS].join(", ")}`);
  return raw;
}
function normalizeTrigger(trigger) {
  const raw = String(trigger || "initial").trim().toLowerCase();
  if (!TRIGGERS.has(raw)) throw new Error(`--trigger must be one of: ${[...TRIGGERS].join(", ")}`);
  return raw;
}
function safeLoopFilePart(loop) {
  return loop.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
}
function reqFile(reqDir, name) { return path.join(reqDir, name); }
function artifactDir(reqDir) { return path.join(reqDir, "artifacts"); }
function eventPath(reqDir) { return path.join(artifactDir(reqDir), "veripilot-review-events.jsonl"); }
function notesPath(reqDir, loop) { return path.join(artifactDir(reqDir), `${safeLoopFilePart(loop)}-review-notes.md`); }
function reviewRunDir(reqDir, loop, runId, iteration) {
  return path.join(artifactDir(reqDir), "machine-review", safeLoopFilePart(loop), runId, `iteration-${iteration}`);
}
function reviewLockDir(reqDir) { return path.join(artifactDir(reqDir), "machine-review"); }
function reviewLockPath(reqDir) { return path.join(reviewLockDir(reqDir), ".pilot-review.lock"); }
function configPath(workspaceDir) { return path.join(workspaceDir, "veripilot-review-config.json"); }
function workspaceForReq(reqDir) { return workspaceConfig.workspaceForReq(reqDir); }
function readJsonFile(file, fallback) {
  try { return JSON.parse(fs.readFileSync(file, "utf8").replace(/^\uFEFF/, "")); }
  catch { return fallback; }
}
function writeAtomic(file, text) {
  fs.writeFileSync(file + ".tmp", text);
  fs.renameSync(file + ".tmp", file);
}
function writeJsonAtomic(file, obj) {
  obj.updated_at = now();
  writeAtomic(file, JSON.stringify(obj, null, 2));
}
function ensureArtifacts(reqDir) { fs.mkdirSync(artifactDir(reqDir), { recursive: true }); }
function sleepMs(ms) {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}
function safeUnlink(file) {
  try { fs.unlinkSync(file); }
  catch (e) { if (e.code !== "ENOENT") throw e; }
}
function readLockInfo(file) {
  try { return JSON.parse(fs.readFileSync(file, "utf8")); }
  catch { return null; }
}
function lockIsStale(file, info) {
  const createdAt = info && Date.parse(info.created_at);
  if (createdAt && Date.now() - createdAt > REVIEW_LOCK_STALE_MS) return true;
  try {
    const stat = fs.statSync(file);
    return Date.now() - stat.mtimeMs > REVIEW_LOCK_STALE_MS;
  } catch {
    return false;
  }
}
function withReviewLock(reqDir, fn) {
  ensureArtifacts(reqDir);
  fs.mkdirSync(reviewLockDir(reqDir), { recursive: true });
  const lockFile = reviewLockPath(reqDir);
  const started = Date.now();
  let fd = null;
  while (true) {
    try {
      fd = fs.openSync(lockFile, "wx");
      fs.writeFileSync(fd, JSON.stringify({
        schema_version: "veripilot.machine_review_lock.v1",
        created_at: now(),
        pid: process.pid
      }, null, 2));
      break;
    } catch (e) {
      if (e.code !== "EEXIST") throw e;
      const info = readLockInfo(lockFile);
      if (lockIsStale(lockFile, info)) {
        safeUnlink(lockFile);
        continue;
      }
      if (Date.now() - started > REVIEW_LOCK_WAIT_MS) {
        throw new Error(`machine review state is busy; retry after the active writer releases ${lockFile}`);
      }
      sleepMs(50);
    }
  }
  try {
    return fn();
  } finally {
    if (fd !== null) fs.closeSync(fd);
    safeUnlink(lockFile);
  }
}
function appendEvent(reqDir, event) {
  ensureArtifacts(reqDir);
  const record = {
    schema_version: EVENT_SCHEMA_VERSION,
    generated_at: now(),
    ...event
  };
  fs.appendFileSync(eventPath(reqDir), JSON.stringify(record) + "\n");
}
function appendNote(reqDir, loop, lines) {
  ensureArtifacts(reqDir);
  const p = notesPath(reqDir, loop);
  const body = [
    `## ${now()} ${loop}`,
    "",
    ...lines,
    ""
  ].join("\n");
  fs.appendFileSync(p, body + "\n");
}
function statePath(reqDir, loop) {
  if (loop === "IR_generation_loop") return reqFile(reqDir, "ir-state.json");
  return reqFile(reqDir, "pilot-state.json");
}
function readState(reqDir, loop) {
  const p = statePath(reqDir, loop);
  const fallback = loop === "IR_generation_loop"
    ? { schema_version: "veripilot.ir_state.v1", current_loop: "ir_generation_loop" }
    : { flow: "pilot-v1" };
  return { path: p, state: readJsonFile(p, fallback) };
}
function writeState(file, state) { writeJsonAtomic(file, state); }
function readGlobalConfig(reqDirOrWorkspace) {
  const target = reqDirOrWorkspace || workspaceConfig.resolveWorkspaceRoot();
  const direct = configPath(target);
  const parent = configPath(workspaceForReq(target));
  return readJsonFile(direct, readJsonFile(parent, {}));
}
function defaultLimit(reqDir, state = {}) {
  const envLimit = positiveInt(process.env.VERIPILOT_MACHINE_REVIEW_LIMIT);
  const cfg = readGlobalConfig(reqDir);
  return positiveInt(
    state.veripilot_machine_review_limit_default
      || state.machine_review_limit_default
      || cfg.machine_review_limit
      || cfg.limit
      || envLimit,
    DEFAULT_MACHINE_REVIEW_LIMIT
  );
}
function hashLoopArtifacts(reqDir, loop) {
  const h = crypto.createHash("sha256");
  const files = LOOP_ARTIFACTS[loop] || [];
  const present = [];
  const missing = [];
  for (const name of files) {
    const p = reqFile(reqDir, name);
    h.update(`\nFILE:${name}\n`);
    if (fs.existsSync(p)) {
      present.push(name);
      h.update(fs.readFileSync(p));
    } else {
      missing.push(name);
      h.update("<missing>");
    }
  }
  return {
    hash: h.digest("hex").slice(0, 16),
    files,
    present,
    missing
  };
}
function ensureMachineReviews(state) {
  state.machine_reviews = state.machine_reviews && typeof state.machine_reviews === "object"
    ? state.machine_reviews
    : {};
  return state.machine_reviews;
}
function currentIteration(review) {
  return (review.iterations || []).find(item => item.iteration === review.current_iteration)
    || (review.iterations || [])[review.iterations.length - 1]
    || null;
}
function newIteration(iteration, artifact) {
  return {
    iteration,
    started_at: now(),
    completed_at: null,
    artifact_hash: artifact.hash,
    artifact_files: artifact.present,
    missing_artifacts: artifact.missing,
    agent_tasks: {},
    roles_completed: [],
    records: []
  };
}
function expectedAgentId(review, role) {
  return `${ROLE_AGENT_NAMES[role]}:${review.run_id}:i${review.current_iteration}`;
}
function rolePrompt(reqDir, loop, review, iteration, role, task) {
  const artifactList = (iteration.artifact_files || []).length ? iteration.artifact_files.join(", ") : "none";
  const missingList = (iteration.missing_artifacts || []).length ? iteration.missing_artifacts.join(", ") : "none";
  const prereqs = (ROLE_PREREQUISITES[role] || []).length ? ROLE_PREREQUISITES[role].join(", ") : "none";
  return [
    `# VeriPilot Machine Review Role: ${role}`,
    "",
    `Agent name: ${task.agent_name}`,
    `Agent id: ${task.agent_id}`,
    `Loop: ${loop}`,
    `Run: ${review.run_id}`,
    `Iteration: ${iteration.iteration}/${review.limit}`,
    `Request dir: ${reqDir}`,
    `Can edit current loop artifacts: ${task.can_edit ? "yes" : "no"}`,
    `Must run after roles: ${prereqs}`,
    "",
    "## Isolation Contract",
    "",
    "- Run this role in its own Task/subagent context.",
    "- Do not reuse another review role's agent id.",
    "- Read only repository/workspace context needed for this role.",
    "- If this role cannot honestly approve, record iterate, ask_human, or blocked.",
    "- Any non-approve record is unresolved until a later iteration; critic_verifier cannot override it in the same iteration.",
    "- Deterministic checks still own hard gates; this review adds independent judgement.",
    "",
    "## Current Artifacts",
    "",
    `- artifact_hash: ${iteration.artifact_hash}`,
    `- present: ${artifactList}`,
    `- missing: ${missingList}`,
    "",
    "## Role Focus",
    "",
    roleFocus(loop, role),
    "",
    "## Required Record Command",
    "",
    "Run exactly one record command for this role after review:",
    "",
    "```powershell",
    `node lib/pilot-review.js record ${reqDir} --loop ${loop} --role ${role} --agent "${task.agent_id}" --verdict <approve|iterate|ask_human|blocked> --text "<concise conclusion>" --findings "<specific findings or none>"`,
    "```",
    ""
  ].join("\n");
}
function roleFocus(loop, role) {
  const common = {
    doc_author: "- Produce or revise only the current loop document set; if the revision is complete, record approve and summarize what changed. Use iterate only when another machine revision pass is still required.",
    domain_reviewer: "- Review product completeness, domain journey closure, permissions, external dependencies, and acceptance coverage.",
    contract_architect: "- Review cross-document consistency, relation graph semantics, file mapping shape, and build boundary safety.",
    critic_verifier: "- Read the role records and artifacts, then verify the final rollup for this iteration. Do not approve over any unresolved non-approve role record."
  };
  const loopSpecific = {
    IR_generation_loop: "IR focus: product closure, derived/open assumptions, sensitive permissions, Coverage Checklist, and format parity.",
    plan_loop: "Plan focus: SR independence, milestone containment, relation semantics, user-visible PilotPlan clarity.",
    selection_loop: "Selection focus: actual VeriKit recall evidence, chosen/rejected Kit reasons, recipe conflicts, sensitive capability handling.",
    contract_loop: "Contract focus: PRD four-part contract, machine-readable file mappings, PilotPlan/SR/kit-map/relations consistency."
  };
  return `${common[role]}\n- ${loopSpecific[loop] || "Review this loop's current artifacts."}`;
}
function writeAgentPrompts(reqDir, loop, review, iteration) {
  const dir = reviewRunDir(reqDir, loop, review.run_id, iteration.iteration);
  fs.mkdirSync(dir, { recursive: true });
  const tasks = {};
  for (const role of REVIEW_ROLES) {
    const task = {
      role,
      agent_name: ROLE_AGENT_NAMES[role],
      agent_id: `${ROLE_AGENT_NAMES[role]}:${review.run_id}:i${iteration.iteration}`,
      can_edit: ROLE_CAN_EDIT[role],
      prerequisites: ROLE_PREREQUISITES[role],
      prompt_file: path.join(dir, `${role}.md`)
    };
    fs.writeFileSync(task.prompt_file, rolePrompt(reqDir, loop, review, iteration, role, task));
    tasks[role] = task;
  }
  iteration.agent_tasks = tasks;
  return tasks;
}
function completedRoleSet(iteration) {
  return new Set((iteration.records || []).map(r => r.role));
}
function validateRolePrerequisites(iteration, role) {
  const completed = completedRoleSet(iteration);
  const missing = (ROLE_PREREQUISITES[role] || []).filter(r => !completed.has(r));
  if (missing.length) throw new Error(`${role} cannot record before prerequisite role(s): ${missing.join(", ")}`);
}
function validateDistinctAgent(iteration, role, agent) {
  const duplicateRole = (iteration.records || []).find(r => r.role === role);
  if (duplicateRole) throw new Error(`${role} already recorded for iteration ${iteration.iteration}`);
  const reused = (iteration.records || []).find(r => r.agent_id === agent && r.role !== role);
  if (reused) throw new Error(`agent ${agent} already recorded role ${reused.role}; each review role must use a distinct Task/subagent`);
}
function validateExpectedAgent(review, iteration, role, agent) {
  const task = iteration.agent_tasks && iteration.agent_tasks[role];
  const expected = task ? task.agent_id : `${ROLE_AGENT_NAMES[role]}:${review.run_id}:i${iteration.iteration}`;
  if (agent !== expected) throw new Error(`--agent must match generated prompt agent id for ${role}: ${expected}`);
}
function conciseRecord(record) {
  return {
    role: record.role,
    verdict: record.verdict,
    agent_id: record.agent_id,
    text: record.text || "",
    findings: record.findings || ""
  };
}
function iterationVerdictRollup(iteration) {
  const records = iteration && Array.isArray(iteration.records) ? iteration.records : [];
  const nonApprove = records.filter(record => record.verdict !== "approve");
  const pick = (...verdicts) => {
    const wanted = new Set(verdicts);
    return nonApprove.filter(record => wanted.has(record.verdict));
  };
  const blocked = pick("blocked");
  const askHuman = pick("ask_human");
  const iterate = pick("iterate");
  const finalVerdict = blocked.length ? "blocked"
    : askHuman.length ? "ask_human"
      : iterate.length ? "iterate"
        : "approve";
  return {
    final_verdict: finalVerdict,
    non_approve_records: nonApprove.map(conciseRecord),
    blocked_records: blocked.map(conciseRecord),
    ask_human_records: askHuman.map(conciseRecord),
    iterate_records: iterate.map(conciseRecord),
    all_roles_approved: finalVerdict === "approve"
  };
}
function pendingRoles(iteration) {
  const completed = completedRoleSet(iteration);
  return REVIEW_ROLES.filter(role => !completed.has(role));
}
function syncMachineReviewStatus(state, review) {
  state.machine_review_status = {
    loop: review.loop,
    status: review.status,
    run_id: review.run_id,
    iteration: review.current_iteration,
    limit: review.limit,
    final_verdict: review.final_verdict,
    next_action: review.next_action
  };
}
function setReviewBlocker(state, stateFile, review) {
  if (!stateFile.endsWith("pilot-state.json")) return;
  const blocking = ["blocked", "limit_reached", "awaiting_human", "needs_iteration", "stale"];
  if (blocking.includes(review.status)) {
    state.last_blocker = {
      type: `machine_review_${review.status}`,
      loop: review.loop,
      message: review.next_action,
      run_id: review.run_id,
      iteration: review.current_iteration,
      final_verdict: review.final_verdict || null
    };
  } else if (review.status === "approved"
      && state.last_blocker
      && String(state.last_blocker.type || "").startsWith("machine_review_")
      && state.last_blocker.loop === review.loop) {
    state.last_blocker = null;
  }
}
function completeIterationFromRollup(review, iteration, rollup) {
  iteration.completed_at = now();
  iteration.verdict_rollup = rollup;
  review.final_verdict = rollup.final_verdict;
  review.unresolved_records = rollup.non_approve_records;
  if (rollup.final_verdict === "approve") {
    review.status = "approved";
    review.completed_at = now();
    review.next_action = "show the existing user gate; machine review does not replace approve";
  } else if (rollup.final_verdict === "iterate") {
    if (review.current_iteration >= review.limit) {
      review.status = "limit_reached";
      review.completed_at = now();
      review.final_verdict = "limit_reached";
      review.next_action = "show best document version and unresolved findings to the user";
    } else {
      review.status = "needs_iteration";
      review.next_action = "revise current loop artifacts, then run pilot-review.js next";
    }
  } else if (rollup.final_verdict === "ask_human") {
    review.status = "awaiting_human";
    review.completed_at = now();
    review.next_action = "stop at user gate with high-impact questions";
  } else if (rollup.final_verdict === "blocked") {
    review.status = "blocked";
    review.completed_at = now();
    review.next_action = "fix deterministic blocker before continuing";
  }
}
function startedReview(reqDir, loop, options = {}) {
  return withReviewLock(reqDir, () => {
    const { path: p, state } = readState(reqDir, loop);
    const reviews = ensureMachineReviews(state);
    const existing = reviews[loop];
    if (existing && ["running", "needs_iteration"].includes(existing.status)) {
      throw new Error(`machine review already ${existing.status} for ${loop}; finish it before starting another run`);
    }
    const limit = positiveInt(options.limit, defaultLimit(reqDir, state));
    const trigger = normalizeTrigger(options.trigger || "initial");
    const artifact = hashLoopArtifacts(reqDir, loop);
    const runId = options.runId || `vpr-${safeLoopFilePart(loop)}-${compactTime()}`;
    const review = {
      schema_version: SCHEMA_VERSION,
      loop,
      run_id: runId,
      trigger,
      status: "running",
      started_at: now(),
      completed_at: null,
      limit,
      current_iteration: 1,
      artifact_hash: artifact.hash,
      artifact_files: artifact.present,
      missing_artifacts: artifact.missing,
      roles_required: REVIEW_ROLES,
      final_verdict: null,
      unresolved_records: [],
      next_action: "collect machine review role verdicts",
      iterations: [newIteration(1, artifact)]
    };
    const iteration = currentIteration(review);
    writeAgentPrompts(reqDir, loop, review, iteration);
    reviews[loop] = review;
    state.veripilot_machine_review_limit_default = limit;
    syncMachineReviewStatus(state, review);
    setReviewBlocker(state, p, review);
    writeState(p, state);
    appendEvent(reqDir, {
      event: "machine_review_start",
      loop,
      run_id: runId,
      trigger,
      limit,
      artifact_hash: artifact.hash,
      missing_artifacts: artifact.missing
    });
    appendNote(reqDir, loop, [
      `Run: ${runId}`,
      `Trigger: ${trigger}`,
      `Limit: ${limit}`,
      `Artifact Hash: ${artifact.hash}`,
      `Missing Artifacts: ${artifact.missing.length ? artifact.missing.join(", ") : "none"}`,
      `Roles: ${REVIEW_ROLES.join(", ")}`,
      `Agent Prompts: ${Object.values(iteration.agent_tasks).map(t => t.prompt_file).join(", ")}`
    ]);
    return { state, review };
  });
}
function applyRecord(reqDir, loop, options = {}) {
  return withReviewLock(reqDir, () => {
    const { path: p, state } = readState(reqDir, loop);
    const reviews = ensureMachineReviews(state);
    const review = reviews[loop];
    if (!review) throw new Error(`machine review not started for ${loop}`);
    if (!["running", "needs_iteration"].includes(review.status)) {
      throw new Error(`machine review is ${review.status}; start or next before recording more roles`);
    }
    if (review.status === "needs_iteration") {
      throw new Error("machine review needs next iteration; run `pilot-review.js next` after revising artifacts");
    }
    const role = normalizeRole(options.role);
    const agent = normalizeAgent(options.agent);
    const verdict = normalizeVerdict(options.verdict);
    const iteration = currentIteration(review);
    if (!iteration) throw new Error("current review iteration missing");
    validateRolePrerequisites(iteration, role);
    validateDistinctAgent(iteration, role, agent);
    validateExpectedAgent(review, iteration, role, agent);
    const artifact = hashLoopArtifacts(reqDir, loop);
    review.artifact_hash = artifact.hash;
    review.artifact_files = artifact.present;
    review.missing_artifacts = artifact.missing;
    iteration.artifact_hash = artifact.hash;
    iteration.artifact_files = artifact.present;
    iteration.missing_artifacts = artifact.missing;
    const record = {
      at: now(),
      iteration: review.current_iteration,
      role,
      agent_id: agent,
      agent_name: ROLE_AGENT_NAMES[role],
      verdict,
      text: options.text || "",
      findings: options.findings || ""
    };
    iteration.records.push(record);
    iteration.roles_completed = [...new Set([...(iteration.roles_completed || []), role])];

    if (role === "critic_verifier") {
      completeIterationFromRollup(review, iteration, iterationVerdictRollup(iteration));
    } else if (verdict === "blocked") {
      review.status = "blocked";
      review.completed_at = now();
      review.final_verdict = "blocked";
      review.unresolved_records = [conciseRecord(record)];
      review.next_action = "fix blocker raised by reviewer before continuing";
    } else {
      const unresolved = iterationVerdictRollup(iteration).non_approve_records;
      review.status = "running";
      review.final_verdict = null;
      review.unresolved_records = unresolved;
      review.next_action = unresolved.length
        ? "continue collecting reviewer verdicts; unresolved non-approve records will drive the final rollup"
        : "continue collecting reviewer verdicts";
    }

    syncMachineReviewStatus(state, review);
    setReviewBlocker(state, p, review);
    reviews[loop] = review;
    writeState(p, state);
    appendEvent(reqDir, {
      event: "machine_review_role_verdict",
      loop,
      run_id: review.run_id,
      iteration: review.current_iteration,
      role,
      agent_id: agent,
      agent_name: ROLE_AGENT_NAMES[role],
      verdict,
      effective_verdict: review.final_verdict,
      status: review.status,
      artifact_hash: artifact.hash,
      unresolved_records: review.unresolved_records || []
    });
    appendNote(reqDir, loop, [
      `Run: ${review.run_id}`,
      `Iteration: ${review.current_iteration}/${review.limit}`,
      `Role: ${role}`,
      `Agent: ${agent}`,
      `Verdict: ${verdict}`,
      `Effective Verdict: ${review.final_verdict || "pending"}`,
      `Status: ${review.status}`,
      `Text: ${record.text || "none"}`,
      `Findings: ${record.findings || "none"}`,
      `Unresolved Records: ${(review.unresolved_records || []).length ? review.unresolved_records.map(r => `${r.role}/${r.verdict}`).join(", ") : "none"}`,
      `Next Action: ${review.next_action}`
    ]);
    return { state, review, record };
  });
}
function advanceIteration(reqDir, loop) {
  return withReviewLock(reqDir, () => {
    const { path: p, state } = readState(reqDir, loop);
    const reviews = ensureMachineReviews(state);
    const review = reviews[loop];
    if (!review) throw new Error(`machine review not started for ${loop}`);
    if (review.status !== "needs_iteration") throw new Error(`machine review status is ${review.status}, not needs_iteration`);
    if (review.current_iteration >= review.limit) throw new Error("machine review limit already reached");
    const previousHash = review.artifact_hash || null;
    const artifact = hashLoopArtifacts(reqDir, loop);
    if (previousHash && artifact.hash === previousHash) {
      throw new Error("current loop artifacts have not changed since the failed iteration; revise them before starting next review iteration");
    }
    review.current_iteration += 1;
    review.status = "running";
    review.final_verdict = null;
    review.unresolved_records = [];
    review.next_action = "collect machine review role verdicts";
    review.artifact_hash = artifact.hash;
    review.artifact_files = artifact.present;
    review.missing_artifacts = artifact.missing;
    review.iterations.push(newIteration(review.current_iteration, artifact));
    const iteration = currentIteration(review);
    writeAgentPrompts(reqDir, loop, review, iteration);
    syncMachineReviewStatus(state, review);
    setReviewBlocker(state, p, review);
    reviews[loop] = review;
    writeState(p, state);
    appendEvent(reqDir, {
      event: "machine_review_iteration_start",
      loop,
      run_id: review.run_id,
      iteration: review.current_iteration,
      limit: review.limit,
      artifact_hash: artifact.hash,
      previous_artifact_hash: previousHash,
      missing_artifacts: artifact.missing
    });
    appendNote(reqDir, loop, [
      `Run: ${review.run_id}`,
      `Iteration: ${review.current_iteration}/${review.limit}`,
      `Artifact Hash: ${artifact.hash}`,
      `Previous Artifact Hash: ${previousHash || "none"}`,
      `Missing Artifacts: ${artifact.missing.length ? artifact.missing.join(", ") : "none"}`,
      `Agent Prompts: ${Object.values(iteration.agent_tasks).map(t => t.prompt_file).join(", ")}`
    ]);
    return { state, review };
  });
}
function reviewStatus(reqDir, loop) {
  const { state } = readState(reqDir, loop);
  const review = ensureMachineReviews(state)[loop] || null;
  const artifact = hashLoopArtifacts(reqDir, loop);
  const stale = Boolean(review && review.artifact_hash && review.artifact_hash !== artifact.hash);
  const iteration = review ? currentIteration(review) : null;
  const effectiveStatus = review && review.status === "approved" && stale ? "stale" : review ? review.status : "not_started";
  return {
    schema_version: "veripilot.machine_review_status.v1",
    generated_at: now(),
    req_dir: reqDir,
    loop,
    status: effectiveStatus,
    stored_status: review ? review.status : "not_started",
    run_id: review ? review.run_id : null,
    iteration: review ? review.current_iteration : 0,
    limit: review ? review.limit : defaultLimit(reqDir, state),
    final_verdict: review ? review.final_verdict : null,
    next_action: review ? review.next_action : "start machine review subloop",
    artifact_hash: artifact.hash,
    reviewed_artifact_hash: review ? review.artifact_hash : null,
    stale,
    missing_artifacts: artifact.missing,
    agent_tasks: iteration ? (iteration.agent_tasks || {}) : {},
    records: iteration ? (iteration.records || []) : [],
    pending_roles: iteration ? pendingRoles(iteration) : REVIEW_ROLES,
    unresolved_records: review ? (review.unresolved_records || []) : [],
    verdict_rollup: iteration ? (iteration.verdict_rollup || iterationVerdictRollup(iteration)) : null,
    notes: fs.existsSync(notesPath(reqDir, loop)) ? notesPath(reqDir, loop) : null
  };
}
function markReviewStale(reqDir, loop) {
  return withReviewLock(reqDir, () => {
    const { path: p, state } = readState(reqDir, loop);
    const reviews = ensureMachineReviews(state);
    const review = reviews[loop];
    if (!review) return null;
    const artifact = hashLoopArtifacts(reqDir, loop);
    if (review.status === "approved" && review.artifact_hash && review.artifact_hash !== artifact.hash) {
      review.status = "stale";
      review.final_verdict = "stale";
      review.completed_at = now();
      review.unresolved_records = [{
        role: "system",
        verdict: "stale",
        agent_id: "pilot-review.js",
        text: "reviewed artifacts changed after approval",
        findings: `reviewed=${review.artifact_hash} current=${artifact.hash}`
      }];
      review.next_action = "restart machine review for the changed loop artifacts";
      syncMachineReviewStatus(state, review);
      setReviewBlocker(state, p, review);
      reviews[loop] = review;
      writeState(p, state);
      appendEvent(reqDir, {
        event: "machine_review_stale",
        loop,
        run_id: review.run_id,
        iteration: review.current_iteration,
        reviewed_artifact_hash: review.artifact_hash,
        artifact_hash: artifact.hash,
        status: review.status
      });
      appendNote(reqDir, loop, [
        `Run: ${review.run_id}`,
        `Iteration: ${review.current_iteration}/${review.limit}`,
        "Status: stale",
        `Reviewed Artifact Hash: ${review.artifact_hash}`,
        `Current Artifact Hash: ${artifact.hash}`,
        `Next Action: ${review.next_action}`
      ]);
    }
    return { state, review };
  });
}
function checkApproved(reqDir, loop) {
  const status = reviewStatus(reqDir, loop);
  if (status.stale) markReviewStale(reqDir, loop);
  const ok = status.status === "approved" && !status.stale;
  return {
    ...status,
    ok,
    failure: ok ? null : status.status === "approved" && status.stale
      ? "reviewed artifacts changed after approval"
      : `machine review status is ${status.status}`
  };
}
function printStatus(out, json) {
  if (json) {
    console.log(JSON.stringify(out, null, 2));
    return;
  }
  console.log("VeriPilot Machine Review");
  console.log(`- loop: ${out.loop}`);
  console.log(`- status: ${out.status}`);
  console.log(`- run: ${out.run_id || "none"}`);
  console.log(`- iteration: ${out.iteration}/${out.limit}`);
  console.log(`- final_verdict: ${out.final_verdict || "none"}`);
  console.log(`- artifact_hash: ${out.artifact_hash}`);
  if (out.reviewed_artifact_hash) console.log(`- reviewed_artifact_hash: ${out.reviewed_artifact_hash}`);
  console.log(`- stale: ${out.stale}`);
  if (out.missing_artifacts && out.missing_artifacts.length) console.log(`- missing_artifacts: ${out.missing_artifacts.join(", ")}`);
  if (out.pending_roles && out.pending_roles.length) console.log(`- pending_roles: ${out.pending_roles.join(", ")}`);
  if (out.unresolved_records && out.unresolved_records.length) console.log(`- unresolved_records: ${out.unresolved_records.map(r => `${r.role}/${r.verdict}`).join(", ")}`);
  if (out.agent_tasks && Object.keys(out.agent_tasks).length) {
    console.log("- agent_prompts:");
    for (const task of Object.values(out.agent_tasks)) console.log(`  - ${task.role}: ${task.agent_name} / ${task.agent_id} / ${task.prompt_file}`);
  }
  if (out.notes) console.log(`- notes: ${out.notes}`);
  console.log(`- next_action: ${out.next_action}`);
  if (out.failure) console.log(`- failure: ${out.failure}`);
}

function runCli() {
  const [,, cmd, target, ...rest] = process.argv;
  if (!cmd || cmd === "--help" || cmd === "-h") {
    console.log(HELP);
    process.exit(0);
  }
  try {
    if (cmd === "config") {
      const args = [target, ...rest].filter(Boolean);
      const workspace = arg(args, "--workspace", target && !String(target).startsWith("--") ? target : workspaceConfig.resolveWorkspaceRoot());
      const limit = positiveInt(arg(rest, "--machine-review-limit", arg(rest, "--limit")));
      if (!limit) throw new Error("--machine-review-limit <positive integer> required");
      fs.mkdirSync(workspace, { recursive: true });
      const cfg = readJsonFile(configPath(workspace), {});
      cfg.machine_review_limit = limit;
      cfg.updated_at = now();
      writeAtomic(configPath(workspace), JSON.stringify(cfg, null, 2));
      console.log(`pilot-review config: machine_review_limit=${limit}`);
      return;
    }
    const reqDir = target;
    if (!reqDir) throw new Error("<req-dir> required");
    if (cmd === "start") {
      const loop = normalizeLoop(arg(rest, "--loop"));
      const { review } = startedReview(reqDir, loop, {
        trigger: arg(rest, "--trigger", "initial"),
        limit: positiveInt(arg(rest, "--limit")),
        runId: arg(rest, "--run-id")
      });
      console.log(`pilot-review: started loop=${loop} run=${review.run_id} limit=${review.limit}`);
      return;
    }
    if (cmd === "record") {
      const loop = normalizeLoop(arg(rest, "--loop"));
      const { review, record } = applyRecord(reqDir, loop, {
        role: arg(rest, "--role"),
        agent: arg(rest, "--agent"),
        verdict: arg(rest, "--verdict"),
        text: arg(rest, "--text", ""),
        findings: arg(rest, "--findings", "")
      });
      console.log(`pilot-review: recorded ${record.role}/${record.verdict} by ${record.agent_id}; status=${review.status}; iteration=${review.current_iteration}/${review.limit}`);
      return;
    }
    if (cmd === "prompts") {
      const loop = normalizeLoop(arg(rest, "--loop"));
      const out = reviewStatus(reqDir, loop);
      if (hasFlag(rest, "--json")) {
        console.log(JSON.stringify(out.agent_tasks || {}, null, 2));
      } else if (out.agent_tasks && Object.keys(out.agent_tasks).length) {
        for (const task of Object.values(out.agent_tasks)) {
          console.log(`${task.role}: ${task.agent_name} / ${task.agent_id} / ${task.prompt_file}`);
        }
      } else {
        console.log("pilot-review: no prompts; start machine review first");
      }
      return;
    }
    if (cmd === "next") {
      const loop = normalizeLoop(arg(rest, "--loop"));
      const { review } = advanceIteration(reqDir, loop);
      console.log(`pilot-review: next iteration ${review.current_iteration}/${review.limit} for ${loop}`);
      return;
    }
    if (cmd === "status") {
      const loop = normalizeLoop(arg(rest, "--loop"));
      printStatus(reviewStatus(reqDir, loop), hasFlag(rest, "--json"));
      return;
    }
    if (cmd === "check") {
      const loop = normalizeLoop(arg(rest, "--loop"));
      const out = checkApproved(reqDir, loop);
      printStatus(out, hasFlag(rest, "--json"));
      process.exit(out.ok ? 0 : 1);
    }
    throw new Error(`unknown command: ${cmd}`);
  } catch (e) {
    console.error("pilot-review.js error:", e.message);
    process.exit(1);
  }
}

module.exports = {
  DEFAULT_MACHINE_REVIEW_LIMIT,
  PRE_BUILD_LOOPS,
  REVIEW_ROLES,
  ROLE_AGENT_NAMES,
  checkApproved,
  reviewStatus,
  startedReview,
  applyRecord,
  advanceIteration,
  hashLoopArtifacts,
  markReviewStale,
  iterationVerdictRollup
};

if (require.main === module) runCli();
