#!/usr/bin/env node
// pilot-scope.js - current milestone implementation scope guard.
// Exit 0 = scope is clean, 1 = future milestone implementation evidence found.
const fs = require("fs");
const path = require("path");
const workspaceConfig = require("./workspace-config.js");
const safeArtifacts = require("./safe-artifacts.js");
const pilotRelations = require("./pilot-relations.js");

const HELP = `pilot-scope.js - VeriPilot milestone implementation scope guard
  node lib/pilot-scope.js <req-dir> --project <project-dir> --milestone M1 [--write]

Checks that the project does not already contain PRDCHECK anchors for future
milestones. Shared files are allowed, but implementation evidence for future
milestones is not. This prevents batching M1/M2/M3 code just because they touch
the same file.

Exit 0 = clean, 1 = future milestone anchors found.`;

const [,, reqDir, ...rest] = process.argv;
if (!reqDir || reqDir === "--help" || reqDir === "-h") {
  console.log(HELP);
  process.exit(0);
}

function arg(name, fallback = null) {
  const i = rest.indexOf(name);
  if (i < 0) return fallback;
  const value = rest[i + 1];
  return value && !String(value).startsWith("--") ? value : fallback;
}
function hasFlag(name) { return rest.includes(name); }
function file(name) { return path.join(reqDir, name); }
function read(name) { return fs.readFileSync(file(name), "utf8").replace(/^\uFEFF/, ""); }
function unique(items) { return [...new Set(items)]; }
function srIds(text) { return unique([...String(text).matchAll(/\bSR-\d+\b/g)].map(m => m[0])); }
function prdCheckMarks(text) { return unique([...String(text).matchAll(/\b([A-Z][A-Z0-9_]*_OK)\b/g)].map(m => m[1])); }
function topLevelSection(text, re) {
  const m = String(text).match(new RegExp(`(^##.*${re.source}[\\s\\S]*?)(?=^## |$(?![\\s\\S]))`, "m"));
  return m ? m[1] : "";
}
function parseMilestones(plan) {
  const lines = plan.split(/\r?\n/);
  const out = {};
  let current = null;
  for (const line of lines) {
    const h = line.match(/^###\s+(M\d+)\b/i);
    if (h) {
      current = h[1].toUpperCase();
      out[current] = out[current] || { srs: [] };
      continue;
    }
    if (/^##\s+/.test(line)) current = null;
    if (current) out[current].srs.push(...srIds(line));
  }
  for (const id of Object.keys(out)) out[id].srs = unique(out[id].srs);
  return out;
}
function collectPrdSections(text) {
  const lines = text.split(/\r?\n/);
  const sections = [];
  let current = { heading: "", body: [] };
  for (const line of lines) {
    if (/^#{1,6}\s+/.test(line) && current.body.length) {
      sections.push(current);
      current = { heading: line, body: [line] };
    } else {
      if (/^#{1,6}\s+/.test(line)) current.heading = line;
      current.body.push(line);
    }
  }
  if (current.body.length) sections.push(current);
  return sections;
}
function marksForMilestone(prd, milestone, srs) {
  const sections = collectPrdSections(prd);
  const keys = [milestone, ...srs];
  const matchesKey = (text) => keys.some(key => new RegExp(`\\b${key}\\b`, "i").test(text));
  const picked = [];
  for (const sec of sections) {
    if (matchesKey(sec.heading)) {
      picked.push(sec.body.join("\n"));
    } else {
      picked.push(sec.body.filter(line => matchesKey(line)).join("\n"));
    }
  }
  return prdCheckMarks(picked.join("\n"));
}
function isInside(root, target) {
  const rel = path.relative(path.resolve(root), path.resolve(target));
  return rel === "" || (rel !== ".." && !rel.startsWith(`..${path.sep}`) && !path.isAbsolute(rel));
}
function walk(dir, out = [], canonicalRoot = null) {
  if (!fs.existsSync(dir)) return out;
  const root = canonicalRoot || fs.realpathSync(dir);
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    if (workspaceConfig.shouldIgnoreProjectEntry(e.name)) continue;
    const p = path.join(dir, e.name);
    if (e.isDirectory()) walk(p, out, root);
    else if (e.isFile() && /\.(ets|ts|json5?)$/.test(e.name)) {
      try {
        const real = fs.realpathSync(p);
        if (isInside(root, real)) out.push(real);
      } catch {}
    }
  }
  return out;
}
function readStateSnapshot() {
  const loaded = safeArtifacts.readRequestRootJsonObjectIfExists(
    reqDir,
    "pilot-state.json",
    "authoritative pilot state"
  );
  return { loaded, state: loaded.exists ? loaded.value : {} };
}
function writeJsonAtomic(p, obj, expectedSnapshot) {
  obj.updated_at = new Date().toISOString();
  safeArtifacts.writeFileAtomicIfUnchanged(
    p,
    JSON.stringify(obj, null, 2),
    expectedSnapshot,
    "authoritative pilot state"
  );
}

try {
  const project = arg("--project");
  const milestoneArg = arg("--milestone");
  const milestone = milestoneArg ? String(milestoneArg).toUpperCase() : "";
  if (!project) throw new Error("--project <project-dir> required");
  if (!milestone) throw new Error("--milestone Mx required");
  if (!fs.existsSync(reqDir)) throw new Error(`req-dir not found: ${reqDir}`);
  if (!fs.existsSync(project)) throw new Error(`project not found: ${project}`);
  if (!fs.existsSync(file("PilotPlan.md"))) throw new Error("PilotPlan.md missing");
  if (!fs.existsSync(file("PRD.md"))) throw new Error("PRD.md missing");

  const milestones = parseMilestones(read("PilotPlan.md"));
  const relationCheck = pilotRelations.validateGraph(pilotRelations.loadGraph(reqDir), reqDir);
  if (!relationCheck.ok) throw new Error(`invalid relations graph: ${relationCheck.errors.join("; ")}`);
  const relationInfo = pilotRelations.milestoneInfoFromGraph(relationCheck.graph);
  for (const [id, info] of Object.entries(relationInfo)) {
    if (milestones[id]) milestones[id].srs = info.contains_srs;
  }
  const ordered = Object.keys(milestones).sort((a, b) => Number(a.slice(1)) - Number(b.slice(1)));
  const currentIndex = ordered.indexOf(milestone);
  if (currentIndex < 0) throw new Error(`${milestone} missing in PilotPlan.md`);
  const stateSnapshot = readStateSnapshot();
  const currentState = stateSnapshot.state;
  const future = ordered.filter(id => id !== milestone)
    .filter(id => String(currentState.milestones && currentState.milestones[id] && currentState.milestones[id].status || "").toLowerCase() !== "accepted");
  const prd = read("PRD.md");
  const acceptance = topLevelSection(prd, /(?:验收清单|Acceptance Checklist)/);
  const futureMarks = {};
  for (const id of future) {
    const marks = marksForMilestone(acceptance, id, milestones[id].srs || []);
    if (marks.length) futureMarks[id] = marks;
  }
  const projectFiles = walk(project);
  const hits = [];
  for (const [id, marks] of Object.entries(futureMarks)) {
    for (const mark of marks) {
      for (const f of projectFiles) {
        const text = fs.readFileSync(f, "utf8");
        if (text.includes(mark)) hits.push({ milestone: id, mark, file: path.relative(project, f) });
      }
    }
  }
  const ok = hits.length === 0;
  if (hasFlag("--write")) {
    const state = currentState;
    state.scope_guard = {
      milestone,
      ok,
      checked_future_milestones: future,
      future_hits: hits
    };
    if (!ok) {
      state.current_loop = "awaiting_human";
      state.gate_status = "blocked";
      state.last_blocker = {
        type: "milestone_scope_violation",
        milestone,
        message: `future milestone implementation evidence found while building ${milestone}`,
        hits
      };
    } else if (state.last_blocker && state.last_blocker.type === "milestone_scope_violation"
        && state.last_blocker.milestone === milestone) {
      state.current_loop = "build_loop";
      state.gate_status = "approved";
      state.last_blocker = null;
    }
    writeJsonAtomic(file("pilot-state.json"), state, stateSnapshot.loaded);
  }
  if (ok) {
    console.log(`pilot-scope: ALL PASS (${milestone})`);
    process.exit(0);
  }
  for (const hit of hits) console.log(`FAIL ${hit.milestone} ${hit.mark} found in ${hit.file}`);
  console.log(`pilot-scope: ${hits.length} future milestone evidence hit(s)`);
  process.exit(1);
} catch (e) {
  console.error("pilot-scope.js error:", e.message);
  process.exit(1);
}
