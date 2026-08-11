#!/usr/bin/env node
// pilot-review.js - bounded machine review subloop for pre-build VeriPilot documents.
// Exit 0 = command completed or approved check passed, 1 = invalid input or unmet check.
const fs = require("fs");
const path = require("path");
const crypto = require("crypto");
const workspaceConfig = require("./workspace-config.js");
const safeArtifacts = require("./safe-artifacts.js");
const loopPreflight = require("./loop-preflight.js");
const changeClass = require("./artifact-change-class.js");
const STATE_SNAPSHOT = Symbol("authoritativeStateSnapshot");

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
  node lib/pilot-review.js record <req-dir> --loop <loop> --role <doc_author|domain_reviewer|contract_architect|critic_verifier> --agent <agent-id-from-prompt> --verdict <approve|iterate|ask_human|blocked> --text "..." [--findings "...|none"]
  node lib/pilot-review.js prompts <req-dir> --loop <loop> [--json]
  node lib/pilot-review.js next <req-dir> --loop <loop>
  node lib/pilot-review.js status <req-dir> --loop <loop> [--json]
  node lib/pilot-review.js check <req-dir> --loop <loop> [--json]
  node lib/pilot-review.js revalidate <req-dir> --loop <loop>

The machine review subloop is intentionally limited to the four loops before
build_loop. Default limit is 3, configurable globally or per start command.
Each role must be run by its own Task/subagent using the prompt file generated
under artifacts/machine-review/. The helper rejects missing, reused, or
out-of-order agent records and serializes concurrent record writes through a
workspace lock. Any non-approve role verdict dominates the iteration rollup:
critic_verifier cannot override an unresolved iterate, ask_human, or blocked
record. It does not replace user gates or deterministic checks such as
contract-check, pilot-check, or ir-lifecycle. Deterministic preflight must pass
before a review starts or iterates. When an approved artifact changes, revalidate
classifies the revision: bookkeeping edits (evidence anchors, scoping text,
heading numbering, table formatting) re-bind the existing approval, while any
change to the artifact's meaning requires start --trigger drift.`;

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
function meaningfulReviewText(value) {
  const text = String(value || "").trim();
  return text.length >= 3
    && !/^(?:none|n\/?a|unknown|ok|pass|approved?|no\b.*\bprovided|placeholder|todo|tbd)[.!]?$/i.test(text);
}
function normalizeReviewText(value) {
  const text = String(value || "").trim();
  if (!meaningfulReviewText(text)) throw new Error("--text must contain a specific, meaningful reviewer conclusion");
  return text;
}
function normalizeFindings(value) {
  const text = String(value === null || value === undefined || value === "" ? "none" : value).trim();
  if (/^(?:none|no findings)[.!]?$/i.test(text)) return "none";
  if (!meaningfulReviewText(text)) throw new Error("--findings must contain specific findings or explicit none");
  return text;
}
function normalizeTrigger(trigger) {
  const raw = String(trigger || "initial").trim().toLowerCase();
  if (!TRIGGERS.has(raw)) throw new Error(`--trigger must be one of: ${[...TRIGGERS].join(", ")}`);
  return raw;
}
function safeLoopFilePart(loop) {
  return loop.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
}
function isSafeRunId(runId) {
  const raw = String(runId || "");
  return raw.length > 0 && raw.length <= 128 && raw !== "." && raw !== ".."
    && /^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(raw);
}
function normalizeRunId(runId) {
  const raw = String(runId || "").trim();
  if (!isSafeRunId(raw)) throw new Error("--run-id must use 1-128 safe letters, digits, dots, underscores, or hyphens");
  return raw;
}
function safeNestedArtifactDir(reqDir, segments, create = false) {
  let current = safeArtifacts.root(reqDir);
  let missingParent = false;
  for (const segment of segments) {
    if (!/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(String(segment || "")) || segment === "." || segment === "..") {
      throw new Error(`unsafe machine-review path segment: ${segment}`);
    }
    const next = path.join(current, segment);
    if (missingParent) {
      current = next;
      continue;
    }
    try {
      const stat = fs.lstatSync(next);
      if (!stat.isDirectory() || stat.isSymbolicLink()) throw new Error(`machine-review path must be a regular non-symlink directory: ${next}`);
      const real = fs.realpathSync(next);
      if (path.dirname(real) !== current) throw new Error(`machine-review path escapes its parent: ${next}`);
      current = real;
    } catch (error) {
      if (!error || error.code !== "ENOENT") throw error;
      if (!create) {
        missingParent = true;
        current = next;
        continue;
      }
      fs.mkdirSync(next, { mode: 0o700 });
      const stat = fs.lstatSync(next);
      if (!stat.isDirectory() || stat.isSymbolicLink()) throw new Error(`machine-review path must be a regular non-symlink directory: ${next}`);
      current = fs.realpathSync(next);
    }
  }
  return current;
}
function reqFile(reqDir, name) { return path.join(reqDir, name); }
function artifactDir(reqDir) { return safeArtifacts.root(reqDir); }
function eventPath(reqDir) { return safeArtifacts.rootFile(reqDir, "veripilot-review-events.jsonl"); }
function notesPath(reqDir, loop) { return safeArtifacts.rootFile(reqDir, `${safeLoopFilePart(loop)}-review-notes.md`); }
function reviewRunDir(reqDir, loop, runId, iteration, create = false) {
  return safeNestedArtifactDir(reqDir, ["machine-review", safeLoopFilePart(loop), normalizeRunId(runId), `iteration-${iteration}`], create);
}
function reviewLockDir(reqDir, create = false) { return safeNestedArtifactDir(reqDir, ["machine-review"], create); }
function reviewLockPath(reqDir) { return path.join(reviewLockDir(reqDir, true), ".pilot-review.lock"); }
function configPath(workspaceDir) { return path.join(workspaceDir, "veripilot-review-config.json"); }
function workspaceForReq(reqDir) { return workspaceConfig.workspaceForReq(reqDir); }
function readJsonFile(file, fallback) {
  try { return JSON.parse(fs.readFileSync(file, "utf8").replace(/^\uFEFF/, "")); }
  catch { return fallback; }
}
function writeAtomic(file, text) {
  safeArtifacts.writeFileAtomic(file, text);
}
function writePromptAtomic(file, text) {
  safeArtifacts.rejectExistingSymlink(file);
  try {
    const existing = fs.lstatSync(file);
    if (!existing.isFile() || existing.isSymbolicLink()) throw new Error(`review prompt must be a regular non-symlink file: ${file}`);
  } catch (error) {
    if (!error || error.code !== "ENOENT") throw error;
  }
  const temp = path.join(path.dirname(file), `.${path.basename(file)}.tmp-${process.pid}-${crypto.randomBytes(8).toString("hex")}`);
  const fd = fs.openSync(temp, "wx", 0o600);
  try {
    fs.writeFileSync(fd, text, "utf8");
    fs.fsyncSync(fd);
  } finally { fs.closeSync(fd); }
  try {
    safeArtifacts.rejectExistingSymlink(file);
    fs.renameSync(temp, file);
  } catch (error) {
    try { fs.unlinkSync(temp); } catch {}
    throw error;
  }
}
function writeJsonAtomic(file, obj) {
  obj.updated_at = now();
  writeAtomic(file, JSON.stringify(obj, null, 2));
}
function ensureArtifacts(reqDir) { return artifactDir(reqDir); }
function sleepMs(ms) {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}
function safeUnlink(file) {
  try { fs.unlinkSync(file); }
  catch (e) { if (e.code !== "ENOENT") throw e; }
}
function readLockInfo(file) {
  let fd = null;
  try {
    fd = fs.openSync(file, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW || 0));
    if (!fs.fstatSync(fd).isFile()) return null;
    return JSON.parse(fs.readFileSync(fd, "utf8"));
  } catch { return null; }
  finally { if (fd !== null) fs.closeSync(fd); }
}
function lockIsStale(file, info) {
  const createdAt = info && Date.parse(info.created_at);
  if (createdAt && Date.now() - createdAt > REVIEW_LOCK_STALE_MS) return true;
  try {
    const stat = fs.lstatSync(file);
    if (stat.isSymbolicLink() || !stat.isFile()) return true;
    return Date.now() - stat.mtimeMs > REVIEW_LOCK_STALE_MS;
  } catch {
    return false;
  }
}
function withReviewLock(reqDir, fn) {
  ensureArtifacts(reqDir);
  reviewLockDir(reqDir, true);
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
  const record = {
    schema_version: EVENT_SCHEMA_VERSION,
    generated_at: now(),
    ...event
  };
  safeArtifacts.appendRoot(reqDir, path.basename(eventPath(reqDir)), JSON.stringify(record) + "\n");
}
function appendNote(reqDir, loop, lines) {
  const p = notesPath(reqDir, loop);
  const body = [
    `## ${now()} ${loop}`,
    "",
    ...lines,
    ""
  ].join("\n");
  safeArtifacts.appendRoot(reqDir, path.basename(p), body + "\n");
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
  const loaded = safeArtifacts.readRequestRootJsonObjectIfExists(
    reqDir,
    path.basename(p),
    loop === "IR_generation_loop" ? "authoritative IR state" : "authoritative pilot state"
  );
  const state = loaded.exists ? loaded.value : fallback;
  Object.defineProperty(state, STATE_SNAPSHOT, { value: loaded, enumerable: false });
  return { path: p, state };
}
function writeState(file, state) {
  const expectedSnapshot = state && state[STATE_SNAPSHOT];
  if (!expectedSnapshot) {
    safeArtifacts.readJsonObjectIfExists(file, "authoritative review state");
    writeJsonAtomic(file, state);
    return;
  }
  state.updated_at = now();
  safeArtifacts.writeFileAtomicIfUnchanged(
    file,
    JSON.stringify(state, null, 2),
    expectedSnapshot,
    "authoritative review state"
  );
}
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
  // Per-file meaning digests let a later revision be classified as bookkeeping
  // or agreement without keeping a copy of the reviewed text.
  const meaningDigests = {};
  for (const name of files) {
    const p = reqFile(reqDir, name);
    h.update(`\nFILE:${name}\n`);
    let read;
    try { read = safeArtifacts.readRegularFileIfExists(p, `${loop} review artifact ${name}`); }
    catch (error) {
      if (error && error.code === "ENOENT") read = { exists: false };
      else throw error;
    }
    if (read.exists) {
      present.push(name);
      h.update(read.text);
      meaningDigests[name] = crypto.createHash("sha256")
        .update(changeClass.meaningDigest(read.text, name)).digest("hex").slice(0, 16);
    } else {
      missing.push(name);
      h.update("<missing>");
      meaningDigests[name] = "<missing>";
    }
  }
  return {
    hash: h.digest("hex").slice(0, 16),
    files,
    present,
    missing,
    meaning_digests: meaningDigests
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
    // The hash the generated prompts quote. Prompts are what the agents were
    // actually told, so this never moves - a mechanical revalidation advances
    // artifact_hash while prompt provenance stays truthful.
    prompt_artifact_hash: artifact.hash,
    artifact_files: artifact.present,
    missing_artifacts: artifact.missing,
    meaning_digests: artifact.meaning_digests || {},
    agent_tasks: {},
    roles_completed: [],
    records: []
  };
}
// A revision whose meaning digests are unchanged altered bookkeeping only:
// anchors, scoping parentheticals, heading numbering, table formatting. Such a
// change re-binds the existing approval after the deterministic checks pass,
// instead of spending four agents re-reading an unchanged agreement.
function revalidateApproval(reqDir, loop) {
  assertDeterministicPreflight(reqDir, loop);
  return withReviewLock(reqDir, () => {
    const { path: p, state } = readState(reqDir, loop);
    const reviews = ensureMachineReviews(state);
    const review = reviews[loop];
    if (!review) throw new Error(`machine review not started for ${loop}`);
    // A review that went stale purely because the artifact hash moved is still
    // revalidatable: whether that move mattered is exactly what classification
    // decides. Any other status means the approval was never earned.
    const wasApproved = review.status === "approved"
      || (review.status === "stale" && review.final_verdict === "stale" && review.approved_before_stale === true);
    if (!wasApproved) {
      throw new Error(`machine review for ${loop} is ${review.status}, not approved; only an approved review can be revalidated`);
    }
    const iteration = currentIteration(review);
    const reviewedDigests = (iteration && iteration.meaning_digests) || review.meaning_digests || null;
    if (!reviewedDigests || !Object.keys(reviewedDigests).length) {
      throw new Error(`approval for ${loop} predates change classification; re-run machine review with start --trigger drift`);
    }
    // Reviewer verdicts that were never bound to one revision are a different,
    // unrecoverable problem: only a hash-only staleness can be revalidated.
    const staleRecords = Array.isArray(review.unresolved_records) ? review.unresolved_records : [];
    if (staleRecords.some(record => /not bound to one artifact revision/i.test(String(record.text || "")))) {
      throw new Error(`machine review for ${loop} has verdicts spanning revisions; re-run machine review with start --trigger drift`);
    }
    const artifact = hashLoopArtifacts(reqDir, loop);
    const reviewedHash = (iteration && iteration.artifact_hash) || review.artifact_hash || null;
    if (reviewedHash === artifact.hash) {
      return { state, review, changed: false, class: "mechanical", reason: "artifacts are unchanged since approval" };
    }
    const changedFiles = Object.keys(artifact.meaning_digests)
      .filter(name => artifact.meaning_digests[name] !== reviewedDigests[name]);
    if (changedFiles.length) {
      throw new Error(`semantic revision in ${changedFiles.join(", ")}: meaning changed, so ${loop} must be re-reviewed with start --trigger drift`);
    }
    review.artifact_hash = artifact.hash;
    review.artifact_files = artifact.present;
    review.missing_artifacts = artifact.missing;
    review.meaning_digests = artifact.meaning_digests;
    if (iteration) {
      iteration.artifact_hash = artifact.hash;
      iteration.artifact_files = artifact.present;
      iteration.missing_artifacts = artifact.missing;
      iteration.meaning_digests = artifact.meaning_digests;
    }
    // Restore the approval this revision never invalidated.
    review.status = "approved";
    review.final_verdict = "approve";
    review.unresolved_records = [];
    review.next_action = "show the existing user gate; machine review does not replace approve";
    delete review.approved_before_stale;
    review.revalidations = Array.isArray(review.revalidations) ? review.revalidations : [];
    review.revalidations.push({
      change_class: "mechanical",
      from_artifact_hash: reviewedHash,
      to_artifact_hash: artifact.hash,
      revalidated_at: now(),
      basis: "meaning digests unchanged and deterministic preflight passed"
    });
    syncMachineReviewStatus(state, review);
    setReviewBlocker(state, p, review);
    writeState(p, state);
    appendEvent(reqDir, {
      event: "machine_review_revalidated",
      loop,
      run_id: review.run_id,
      change_class: "mechanical",
      from_artifact_hash: reviewedHash,
      to_artifact_hash: artifact.hash
    });
    appendNote(reqDir, loop, [
      "Revalidation: mechanical revision",
      `From Artifact Hash: ${reviewedHash}`,
      `To Artifact Hash: ${artifact.hash}`,
      "Basis: meaning digests unchanged (anchors, scoping text, formatting, heading numbering) and deterministic preflight passed"
    ]);
    return { state, review, changed: true, class: "mechanical", from: reviewedHash, to: artifact.hash };
  });
}
// Reviewer records keep the hash each agent actually read; a mechanical
// revalidation adds the new hash to the chain rather than rewriting history, so
// binding checks stay truthful while the approval follows the artifact forward.
function boundArtifactHashes(review, currentHash) {
  const bound = new Set([currentHash].filter(Boolean));
  for (const entry of Array.isArray(review && review.revalidations) ? review.revalidations : []) {
    if (entry && entry.from_artifact_hash) bound.add(entry.from_artifact_hash);
    if (entry && entry.to_artifact_hash) bound.add(entry.to_artifact_hash);
  }
  return bound;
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
    `- artifact_hash: ${iteration.prompt_artifact_hash || iteration.artifact_hash}`,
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
  const dir = reviewRunDir(reqDir, loop, review.run_id, iteration.iteration, true);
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
    writePromptAtomic(task.prompt_file, rolePrompt(reqDir, loop, review, iteration, role, task));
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
    artifact_hash: record.artifact_hash || null,
    text: record.text || "",
    findings: record.findings || ""
  };
}
function iterationVerdictRollup(iteration) {
  const records = iteration && Array.isArray(iteration.records) ? iteration.records : [];
  const roleCounts = new Map(REVIEW_ROLES.map(role => [role, 0]));
  for (const record of records) {
    if (roleCounts.has(record.role)) roleCounts.set(record.role, roleCounts.get(record.role) + 1);
  }
  const allRolesPresent = records.length === REVIEW_ROLES.length
    && REVIEW_ROLES.every(role => roleCounts.get(role) === 1);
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
        : allRolesPresent ? "approve" : "pending";
  return {
    final_verdict: finalVerdict,
    non_approve_records: nonApprove.map(conciseRecord),
    blocked_records: blocked.map(conciseRecord),
    ask_human_records: askHuman.map(conciseRecord),
    iterate_records: iterate.map(conciseRecord),
    all_roles_approved: allRolesPresent && finalVerdict === "approve"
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
function invalidateReviewRevision(reqDir, loop, stateFile, state, review, artifact, reason) {
  const iteration = currentIteration(review);
  const reviewedHash = iteration && iteration.artifact_hash || review.artifact_hash || null;
  // Remember that this approval was fully earned before the artifact moved, so a
  // later classification can tell "approved, then edited" from "never approved".
  review.approved_before_stale = review.status === "approved" || review.final_verdict === "approve";
  review.status = "stale";
  review.final_verdict = "stale";
  review.completed_at = now();
  review.unresolved_records = [{
    role: "system",
    verdict: "stale",
    agent_id: "pilot-review.js",
    artifact_hash: reviewedHash,
    text: reason,
    findings: `reviewed=${reviewedHash || "none"} current=${artifact.hash}`
  }];
  review.next_action = "restart machine review for the current loop artifact revision";
  syncMachineReviewStatus(state, review);
  setReviewBlocker(state, stateFile, review);
  ensureMachineReviews(state)[loop] = review;
  writeState(stateFile, state);
  appendEvent(reqDir, {
    event: "machine_review_stale",
    loop,
    run_id: review.run_id,
    iteration: review.current_iteration,
    reviewed_artifact_hash: reviewedHash,
    artifact_hash: artifact.hash,
    reason,
    status: review.status
  });
  appendNote(reqDir, loop, [
    `Run: ${review.run_id}`,
    `Iteration: ${review.current_iteration}/${review.limit}`,
    "Status: stale",
    `Reason: ${reason}`,
    `Reviewed Artifact Hash: ${reviewedHash || "none"}`,
    `Current Artifact Hash: ${artifact.hash}`,
    `Next Action: ${review.next_action}`
  ]);
  return review;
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
// Machine review only ever binds to deterministically valid artifacts: the cheap
// reproducible checks run first so review rounds are never spent on defects a
// checker already knows about, and an approval can never be invalidated later by
// a format rule that was knowable up front.
function assertDeterministicPreflight(reqDir, loop) {
  const preflight = loopPreflight.inspect(reqDir, loop);
  if (!preflight.ok) {
    throw new Error(`deterministic preflight failed for ${loop}: ${loopPreflight.failureSummary(preflight)}`);
  }
  return preflight;
}
function startedReview(reqDir, loop, options = {}) {
  assertDeterministicPreflight(reqDir, loop);
  return withReviewLock(reqDir, () => {
    const { path: p, state } = readState(reqDir, loop);
    const reviews = ensureMachineReviews(state);
    const existing = reviews[loop];
    const artifact = hashLoopArtifacts(reqDir, loop);
    const existingIteration = existing ? currentIteration(existing) : null;
    const existingHash = existingIteration && existingIteration.artifact_hash
      || existing && existing.artifact_hash
      || null;
    const existingDrifted = Boolean(existingHash && existingHash !== artifact.hash);
    if (existing && (existing.status === "needs_iteration"
        || (existing.status === "running" && !existingDrifted))) {
      throw new Error(`machine review already ${existing.status} for ${loop}; finish it before starting another run`);
    }
    const limit = positiveInt(options.limit, defaultLimit(reqDir, state));
    const trigger = normalizeTrigger(options.trigger || "initial");
    const runId = normalizeRunId(options.runId || `vpr-${safeLoopFilePart(loop)}-${compactTime()}`);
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
    const text = normalizeReviewText(options.text);
    const findings = normalizeFindings(options.findings);
    const iteration = currentIteration(review);
    if (!iteration) throw new Error("current review iteration missing");
    validateRolePrerequisites(iteration, role);
    validateDistinctAgent(iteration, role, agent);
    validateExpectedAgent(review, iteration, role, agent);
    const artifact = hashLoopArtifacts(reqDir, loop);
    if (artifact.hash !== iteration.artifact_hash) {
      if ((iteration.records || []).length) {
        invalidateReviewRevision(
          reqDir,
          loop,
          p,
          state,
          review,
          artifact,
          "current loop artifacts changed after reviewer verdicts were recorded"
        );
        throw new Error("current loop artifacts changed during review; recorded verdicts were invalidated and a new review run is required");
      }
      const previousHash = iteration.artifact_hash;
      review.artifact_hash = artifact.hash;
      review.artifact_files = artifact.present;
      review.missing_artifacts = artifact.missing;
      iteration.artifact_hash = artifact.hash;
      iteration.artifact_files = artifact.present;
      iteration.missing_artifacts = artifact.missing;
      writeAgentPrompts(reqDir, loop, review, iteration);
      appendEvent(reqDir, {
        event: "machine_review_artifact_rebased",
        loop,
        run_id: review.run_id,
        iteration: review.current_iteration,
        previous_artifact_hash: previousHash,
        artifact_hash: artifact.hash
      });
    }
    const record = {
      at: now(),
      iteration: review.current_iteration,
      role,
      agent_id: agent,
      agent_name: ROLE_AGENT_NAMES[role],
      artifact_hash: iteration.artifact_hash,
      verdict,
      text,
      findings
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
      artifact_hash: record.artifact_hash,
      unresolved_records: review.unresolved_records || []
    });
    appendNote(reqDir, loop, [
      `Run: ${review.run_id}`,
      `Iteration: ${review.current_iteration}/${review.limit}`,
      `Role: ${role}`,
      `Agent: ${agent}`,
      `Verdict: ${verdict}`,
      `Artifact Hash: ${record.artifact_hash}`,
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
  assertDeterministicPreflight(reqDir, loop);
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

function sameOrderedValues(actual, expected) {
  return Array.isArray(actual) && actual.length === expected.length
    && actual.every((value, index) => value === expected[index]);
}

function sameValueSet(actual, expected) {
  return Array.isArray(actual) && actual.length === expected.length
    && new Set(actual).size === expected.length
    && expected.every(value => actual.includes(value));
}

function strictCurrentIteration(review) {
  if (!review || !Array.isArray(review.iterations) || !Number.isInteger(review.current_iteration)) return null;
  const matches = review.iterations.filter(iteration => iteration && iteration.iteration === review.current_iteration);
  return matches.length === 1 ? matches[0] : null;
}

function recomputeApprovalIntegrity(reqDir, loop, review, iteration, artifact) {
  const errors = [];
  const fail = message => errors.push(message);
  if (!review) {
    fail("machine review is not started");
    return { approved: false, errors, rollup: null };
  }
  if (review.schema_version !== SCHEMA_VERSION) fail(`review schema_version must be ${SCHEMA_VERSION}`);
  if (review.loop !== loop) fail("review loop does not match the requested loop");
  const safeRunId = isSafeRunId(review.run_id);
  if (!safeRunId) fail("review run_id is missing or unsafe");
  if (!Number.isInteger(review.limit) || review.limit < 1
      || !Number.isInteger(review.current_iteration) || review.current_iteration < 1
      || review.current_iteration > review.limit) fail("review iteration/limit metadata is invalid");
  if (!sameOrderedValues(review.roles_required, REVIEW_ROLES)) fail("review roles_required does not match the four-role schema");
  if (!iteration) {
    fail("review has no unique current iteration");
    return { approved: false, errors, rollup: null };
  }
  if (iteration.iteration !== review.current_iteration) fail("iteration does not match review.current_iteration");
  if (artifact.missing.length > 0) fail(`required loop artifacts are missing: ${artifact.missing.join(", ")}`);
  if (review.artifact_hash !== artifact.hash || iteration.artifact_hash !== artifact.hash) {
    fail("review and current iteration are not bound to the current artifact hash");
  }
  if (!sameOrderedValues(review.artifact_files, artifact.present)
      || !sameOrderedValues(iteration.artifact_files, artifact.present)
      || !sameOrderedValues(review.missing_artifacts, artifact.missing)
      || !sameOrderedValues(iteration.missing_artifacts, artifact.missing)) {
    fail("review artifact file inventory does not match the current loop artifacts");
  }

  const tasks = iteration.agent_tasks && typeof iteration.agent_tasks === "object" && !Array.isArray(iteration.agent_tasks)
    ? iteration.agent_tasks : {};
  if (!sameValueSet(Object.keys(tasks), REVIEW_ROLES)) fail("current iteration does not define exactly the four required agent tasks");
  let promptDir = null;
  if (safeRunId && Number.isInteger(review.current_iteration) && review.current_iteration > 0) {
    try { promptDir = reviewRunDir(reqDir, loop, review.run_id, review.current_iteration); }
    catch (error) { fail(`machine-review prompt path is unsafe: ${error.message}`); }
  }
  const taskAgentIds = [];
  for (const role of REVIEW_ROLES) {
    const task = tasks[role];
    const expectedId = `${ROLE_AGENT_NAMES[role]}:${review.run_id}:i${review.current_iteration}`;
    const expectedPrompt = promptDir ? path.join(promptDir, `${role}.md`) : null;
    if (!task || task.role !== role || task.agent_name !== ROLE_AGENT_NAMES[role]
        || task.agent_id !== expectedId || task.can_edit !== ROLE_CAN_EDIT[role]
        || !sameOrderedValues(task.prerequisites, ROLE_PREREQUISITES[role])
        || !expectedPrompt || task.prompt_file !== expectedPrompt) {
      fail(`agent task for ${role} does not match its generated role contract`);
      continue;
    }
    taskAgentIds.push(task.agent_id);
    try {
      const prompt = safeArtifacts.readRegularFileIfExists(expectedPrompt, `agent prompt for ${role}`);
      if (!prompt.exists) fail(`agent prompt for ${role} is missing`);
      else if (prompt.text !== rolePrompt(reqDir, loop, review, iteration, role, task)) {
        fail(`agent prompt for ${role} does not match its deterministic role contract`);
      }
    } catch (error) { fail(`agent prompt for ${role} is unsafe: ${error.message}`); }
  }
  if (taskAgentIds.length !== REVIEW_ROLES.length || new Set(taskAgentIds).size !== REVIEW_ROLES.length) {
    fail("review agent task ids are missing or reused");
  }

  const records = Array.isArray(iteration.records) ? iteration.records : [];
  if (records.length !== REVIEW_ROLES.length) fail("current iteration must contain exactly four reviewer records");
  const recordRoles = records.map(record => record && record.role);
  if (!sameValueSet(recordRoles, REVIEW_ROLES)) fail("reviewer records do not contain each required role exactly once");
  const recordAgentIds = [];
  const completedRoles = new Set();
  for (const record of records) {
    if (!record || !REVIEW_ROLES.includes(record.role)) continue;
    const role = record.role;
    const expectedId = `${ROLE_AGENT_NAMES[role]}:${review.run_id}:i${review.current_iteration}`;
    if (!(ROLE_PREREQUISITES[role] || []).every(required => completedRoles.has(required))) {
      fail(`reviewer record for ${role} violates role prerequisite order`);
    }
    completedRoles.add(role);
    if (record.iteration !== review.current_iteration || record.agent_name !== ROLE_AGENT_NAMES[role]
        || record.agent_id !== expectedId || !tasks[role] || record.agent_id !== tasks[role].agent_id) {
      fail(`reviewer record for ${role} is not bound to its expected agent task`);
    }
    recordAgentIds.push(record.agent_id);
    if (!boundArtifactHashes(review, artifact.hash).has(record.artifact_hash)) {
      fail(`reviewer record for ${role} is not bound to the current artifact hash`);
    }
    if (record.verdict !== "approve") fail(`reviewer record for ${role} does not approve`);
    if (!meaningfulReviewText(record.text)) fail(`reviewer record for ${role} has no meaningful conclusion`);
    if (!(String(record.findings || "").trim().toLowerCase() === "none" || meaningfulReviewText(record.findings))) {
      fail(`reviewer record for ${role} has invalid findings`);
    }
  }
  if (recordAgentIds.length !== REVIEW_ROLES.length || new Set(recordAgentIds).size !== REVIEW_ROLES.length) {
    fail("reviewer record agent ids are missing or reused");
  }
  if (!sameValueSet(iteration.roles_completed, REVIEW_ROLES)) fail("roles_completed does not match the four reviewer records");

  const rollup = iterationVerdictRollup(iteration);
  const storedRollup = iteration.verdict_rollup;
  if (!storedRollup || storedRollup.final_verdict !== "approve" || storedRollup.all_roles_approved !== true
      || !Array.isArray(storedRollup.non_approve_records) || storedRollup.non_approve_records.length
      || !Array.isArray(storedRollup.blocked_records) || storedRollup.blocked_records.length
      || !Array.isArray(storedRollup.ask_human_records) || storedRollup.ask_human_records.length
      || !Array.isArray(storedRollup.iterate_records) || storedRollup.iterate_records.length) {
    fail("stored iteration verdict rollup is not a complete four-role approval");
  }
  if (rollup.final_verdict !== "approve" || rollup.all_roles_approved !== true) {
    fail("recomputed iteration verdict rollup is not approved");
  }
  if (review.final_verdict !== "approve") fail("review final_verdict is not approve");
  if (!iteration.completed_at || !review.completed_at) fail("approved review is missing completion timestamps");
  if (!Array.isArray(review.unresolved_records) || review.unresolved_records.length) {
    fail("approved review contains unresolved records");
  }
  return { approved: errors.length === 0, errors, rollup };
}

function reviewStatus(reqDir, loop) {
  const { state } = readState(reqDir, loop);
  const review = ensureMachineReviews(state)[loop] || null;
  const artifact = hashLoopArtifacts(reqDir, loop);
  const iteration = strictCurrentIteration(review);
  const reviewedHash = iteration && iteration.artifact_hash || review && review.artifact_hash || null;
  const records = iteration && Array.isArray(iteration.records) ? iteration.records : [];
  const revisionBound = records.length > 0
    && records.every(record => Boolean(record.artifact_hash)
      && boundArtifactHashes(review, reviewedHash).has(record.artifact_hash));
  const artifactChanged = Boolean(reviewedHash && reviewedHash !== artifact.hash);
  const invalidRevisionBinding = records.length > 0 && !revisionBound;
  const stale = invalidRevisionBinding || (artifactChanged && review && review.status !== "needs_iteration");
  const approval = recomputeApprovalIntegrity(reqDir, loop, review, iteration, artifact);
  const storedRollup = iteration && iteration.verdict_rollup || null;
  const claimedApproval = Boolean(review && (review.status === "approved" || review.final_verdict === "approve"
    || storedRollup && storedRollup.final_verdict === "approve"));
  const effectiveStatus = !review ? "not_started"
    : stale ? "stale"
      : approval.approved ? "approved"
        : claimedApproval ? "invalid" : review.status;
  const recomputedFinalVerdict = approval.rollup && approval.rollup.final_verdict;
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
    final_verdict: recomputedFinalVerdict && recomputedFinalVerdict !== "pending"
      ? recomputedFinalVerdict : review && review.final_verdict !== "approve" ? review.final_verdict : recomputedFinalVerdict || null,
    stored_final_verdict: review ? review.final_verdict : null,
    next_action: stale
      ? "restart machine review for the current loop artifact revision"
      : effectiveStatus === "invalid"
        ? "restart machine review because the stored approval failed integrity validation"
      : review ? review.next_action : "start machine review subloop",
    artifact_hash: artifact.hash,
    reviewed_artifact_hash: reviewedHash,
    stale,
    artifact_changed: artifactChanged,
    revision_bound: revisionBound,
    revalidations: review && Array.isArray(review.revalidations) ? review.revalidations : [],
    invalid_revision_binding: invalidRevisionBinding,
    approval_recomputed: approval.approved,
    approval_integrity_errors: approval.errors,
    missing_artifacts: artifact.missing,
    agent_tasks: iteration ? (iteration.agent_tasks || {}) : {},
    records,
    pending_roles: iteration ? pendingRoles(iteration) : REVIEW_ROLES,
    unresolved_records: review ? (review.unresolved_records || []) : [],
    verdict_rollup: approval.rollup,
    stored_verdict_rollup: storedRollup,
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
    const iteration = currentIteration(review);
    const reviewedHash = iteration && iteration.artifact_hash || review.artifact_hash || null;
    const records = iteration && Array.isArray(iteration.records) ? iteration.records : [];
    const boundHashes = boundArtifactHashes(review, reviewedHash);
    const invalidRevisionBinding = records.some(record => !record.artifact_hash || !boundHashes.has(record.artifact_hash));
    const unexpectedArtifactChange = reviewedHash
      && reviewedHash !== artifact.hash
      && review.status !== "needs_iteration";
    if (review.status !== "stale" && (unexpectedArtifactChange || invalidRevisionBinding)) {
      invalidateReviewRevision(
        reqDir,
        loop,
        p,
        state,
        review,
        artifact,
        invalidRevisionBinding
          ? "reviewer verdicts are not bound to one artifact revision"
          : "reviewed artifacts changed after reviewer verdicts were recorded"
      );
    }
    return { state, review };
  });
}
function checkApproved(reqDir, loop) {
  const status = reviewStatus(reqDir, loop);
  if (status.stale) markReviewStale(reqDir, loop);
  const ok = status.status === "approved" && status.approval_recomputed && !status.stale;
  return {
    ...status,
    ok,
    failure: ok ? null : status.stale
      ? "reviewed artifacts changed after approval"
      : status.status === "invalid"
        ? `stored machine review approval failed integrity validation: ${status.approval_integrity_errors.join("; ")}`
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
  if (out.approval_integrity_errors && out.approval_integrity_errors.length && out.stored_status === "approved") {
    console.log(`- approval_integrity_errors: ${out.approval_integrity_errors.join("; ")}`);
  }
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
      const loadedConfig = safeArtifacts.readJsonObjectIfExists(
        configPath(workspace),
        "pilot-review config"
      );
      const cfg = loadedConfig.exists ? loadedConfig.value : {};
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
    if (cmd === "revalidate") {
      const loop = normalizeLoop(arg(rest, "--loop"));
      const out = revalidateApproval(reqDir, loop);
      console.log(out.changed
        ? `pilot-review: revalidated ${loop} approval for a ${out.class} revision (${out.from} -> ${out.to})`
        : `pilot-review: ${loop} approval already matches the current artifacts`);
      return;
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
