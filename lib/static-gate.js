#!/usr/bin/env node
// static-gate.js - S7 static acceptance gate.
// Exit 0 = all PASS, 1 = any FAIL.
const fs = require("fs");
const path = require("path");
const workspaceConfig = require("./workspace-config.js");
const pilotRelations = require("./pilot-relations.js");
const safeArtifacts = require("./safe-artifacts.js");
const evidenceAnchors = require("./evidence-anchors.js");

const HELP = `static-gate.js - S7 static acceptance gate
  node lib/static-gate.js <req-dir> --project <project-dir> [--milestone M1]

Gates:
  a. PRD §2 mapped files exist
  b. new .ets files have imports
  c. permissions in PRD §4 exactly match module.json5 requestPermissions, or §4 explicitly says none
  d. PRDCHECK evidence anchors from PRD §6 exist in source
  e. ArkTS component callback properties do not use runtime function defaults
  f. ArkTS typed arrow callbacks declare explicit return types

Exit 0 = all PASS, 1 = any FAIL.`;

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
const proj = arg("--project");
const milestoneArg = arg("--milestone");
const milestone = milestoneArg ? String(milestoneArg).toUpperCase() : null;
if (!proj) {
  console.error("--project <dir> required");
  process.exit(1);
}

const prd = fs.readFileSync(path.join(reqDir, "PRD.md"), "utf8").replace(/^\uFEFF/, "");
function section(re) {
  const m = prd.match(new RegExp(`(^##.*${re.source}[\\s\\S]*?)(?=^## |$(?![\\s\\S]))`, "m"));
  return m ? m[1] : "";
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
function srIds(text) {
  return [...new Set([...String(text).matchAll(/\bSR-\d+\b/g)].map(m => m[0]))];
}
function parseMilestoneSrs(planText, id) {
  if (!planText || !id) return [];
  const lines = planText.split(/\r?\n/);
  const out = [];
  let current = null;
  for (const line of lines) {
    const h = line.match(/^###\s+(M\d+)\b/i);
    if (h) {
      current = h[1].toUpperCase();
      continue;
    }
    if (/^##\s+/.test(line)) current = null;
    if (current === id) out.push(...srIds(line));
  }
  return [...new Set(out)];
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
function scopedPrdText(text, id, additionalKeys = []) {
  if (!id) return text;
  const keys = [...new Set([id, ...additionalKeys].filter(Boolean))];
  const matchesKey = (value) => keys.some(key => new RegExp(`\\b${key}\\b`, "i").test(value));
  const picked = [];
  for (const sec of collectPrdSections(text)) {
    if (matchesKey(sec.heading)) picked.push(sec.body.join("\n"));
    else picked.push(sec.body.filter(line => matchesKey(line)).join("\n"));
  }
  const scoped = picked.join("\n").trim();
  return scoped;
}
function splitTableRow(line) {
  return line.trim().replace(/^\|/, "").replace(/\|$/, "").split("|").map(x => x.trim());
}
function stripJsonComments(text) {
  let out = "";
  let quote = null;
  let escaped = false;
  for (let i = 0; i < String(text).length; i++) {
    const ch = text[i];
    const next = text[i + 1];
    if (quote) {
      out += ch;
      if (escaped) escaped = false;
      else if (ch === "\\") escaped = true;
      else if (ch === quote) quote = null;
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
      out += ch;
      continue;
    }
    if (ch === "/" && next === "/") {
      while (i < text.length && text[i] !== "\n") i++;
      out += "\n";
      continue;
    }
    if (ch === "/" && next === "*") {
      i += 2;
      while (i < text.length - 1 && !(text[i] === "*" && text[i + 1] === "/")) i++;
      i += 1;
      continue;
    }
    out += ch;
  }
  return out;
}
function requestPermissionsFromModule(file) {
  const text = stripJsonComments(fs.readFileSync(file, "utf8"));
  const permissions = [];
  for (const match of text.matchAll(/(?:["']?requestPermissions["']?)\s*:\s*\[([\s\S]*?)\]/g)) {
    permissions.push(...[...match[1].matchAll(/ohos\.permission\.[A-Z_]+/g)].map(item => item[0]));
  }
  return permissions;
}
function filePaths(text) {
  const tokens = String(text)
    .replace(/<br\s*\/?>/gi, " ")
    .split(/[\s,;，；、]+/)
    .map(token => token
      .replace(/^[`"'([{]+/, "")
      .replace(/[`"')\]}.!?，。；：:]+$/, ""))
    .filter(Boolean);
  return [...new Set(tokens.filter(token =>
    /\.(?:ets|json5?|ts)$/i.test(token) && /[\\/]/.test(token)
  ))];
}
function tableBlocks(text) {
  const blocks = [];
  let current = [];
  for (const line of String(text).split(/\r?\n/)) {
    if (line.trim().startsWith("|")) current.push(line);
    else if (current.length) {
      blocks.push(current);
      current = [];
    }
  }
  if (current.length) blocks.push(current);
  return blocks;
}
function isSeparator(line) {
  const cells = splitTableRow(line);
  return cells.length > 0 && cells.every(c => /^:?-{3,}:?$/.test(c));
}
function normalizedCell(value) {
  return String(value || "").replace(/[`*_]/g, "").trim().toUpperCase();
}
function scopedTableValues(text, scopeMilestones, scopeSrs, valueHeader) {
  const values = [];
  const milestoneSet = new Set(scopeMilestones.map(normalizedCell));
  const srSet = new Set(scopeSrs.map(normalizedCell));
  for (const block of tableBlocks(text)) {
    if (block.length < 2) continue;
    const headers = splitTableRow(block[0]);
    const milestoneCol = headers.findIndex(header => /^(?:milestone|里程碑)$/i.test(header.replace(/[`*_]/g, "").trim()));
    const srCol = findSrColumn(headers);
    const valueCols = headers.map((header, index) => ({ header, index }))
      .filter(item => valueHeader.test(item.header))
      .map(item => item.index);
    if ((milestoneCol < 0 && srCol < 0) || !valueCols.length) continue;
    const rows = isSeparator(block[1]) ? block.slice(2) : block.slice(1);
    for (const line of rows) {
      if (isSeparator(line)) continue;
      const row = splitTableRow(line);
      const milestoneMatches = milestoneCol < 0 || milestoneSet.has(normalizedCell(row[milestoneCol]));
      const srMatches = srCol < 0 || srSet.has(normalizedCell(row[srCol]));
      if (!milestoneMatches || !srMatches) continue;
      values.push(...valueCols.map(index => row[index] || ""));
    }
  }
  return values;
}
function scopedHeadingText(text, keys) {
  const exactKeys = keys.filter(Boolean);
  return collectPrdSections(text)
    .filter(section => exactKeys.some(key => new RegExp(`\\b${key}\\b`, "i").test(section.heading)))
    .map(section => section.body.join("\n"))
    .join("\n");
}
function findSrColumn(headers) {
  return headers.findIndex(h => /^SR\b/i.test(h) || /\bSR\b/i.test(h));
}
function findFileColumn(headers) {
  return headers.findIndex(h =>
    /必须.*产出.*文件/.test(h) ||
    /目标文件/.test(h) ||
    /映射文件/.test(h) ||
    /Must\s+output\s+files?/i.test(h) ||
    /Target\s+files?/i.test(h) ||
    /Mapped\s+files?/i.test(h) ||
    /Output\s+files?/i.test(h)
  );
}
function isInside(root, target) {
  const relative = path.relative(root, target);
  return relative === "" || (!relative.startsWith(`..${path.sep}`) && relative !== ".." && !path.isAbsolute(relative));
}
function validateProjectRelativePath(value) {
  const raw = String(value || "");
  const portable = raw.replace(/\\/g, "/");
  if (!raw || raw.includes("\0")) return { ok: false, reason: "empty or NUL-containing path" };
  if (path.posix.isAbsolute(portable) || path.win32.isAbsolute(raw)) {
    return { ok: false, reason: "absolute paths are not allowed" };
  }
  if (portable.split("/").includes("..")) {
    return { ok: false, reason: "parent traversal is not allowed" };
  }
  const normalized = path.posix.normalize(portable).replace(/^\.\//, "");
  if (!normalized || normalized === "." || normalized.startsWith("../")) {
    return { ok: false, reason: "path does not resolve inside the project" };
  }
  return { ok: true, path: normalized };
}
function resolveMappedPath(projectRoot, value) {
  const checked = validateProjectRelativePath(value);
  if (!checked.ok) return checked;
  const candidate = path.resolve(projectRoot, ...checked.path.split("/"));
  if (!isInside(projectRoot, candidate)) {
    return { ok: false, reason: "resolved path escapes the project" };
  }

  // Resolve the nearest existing ancestor as well as an existing target. This
  // detects both a mapped symlink file and a missing file below a symlinked
  // directory before any project content is read.
  let ancestor = candidate;
  while (!fs.existsSync(ancestor)) {
    const parent = path.dirname(ancestor);
    if (parent === ancestor) break;
    ancestor = parent;
  }
  try {
    const realAncestor = fs.realpathSync(ancestor);
    const realCandidate = path.resolve(realAncestor, path.relative(ancestor, candidate));
    if (!isInside(projectRoot, realCandidate)) {
      return { ok: false, reason: "canonical path escapes the project through a symlink" };
    }
    return { ok: true, path: checked.path, absolute: candidate };
  } catch (e) {
    return { ok: false, reason: `cannot canonicalize path: ${e.message}` };
  }
}
function parseFileMapping(text, projectRoot, allowedSrs = null) {
  const out = { hasTable: false, files: [], diagnostics: [] };
  const allowed = allowedSrs ? new Set(allowedSrs) : null;
  for (const block of tableBlocks(text)) {
    if (block.length < 2) continue;
    const headers = splitTableRow(block[0]);
    const srCol = findSrColumn(headers);
    const fileCol = findFileColumn(headers);
    if (srCol < 0 || fileCol < 0) continue;
    out.hasTable = true;
    const rows = isSeparator(block[1]) ? block.slice(2) : block.slice(1);
    for (const line of rows) {
      if (isSeparator(line)) continue;
      const cells = splitTableRow(line);
      const rowSrs = srIds(cells[srCol] || "");
      if (allowed && !rowSrs.some(sr => allowed.has(sr))) continue;
      const rowPaths = filePaths(cells[fileCol] || "");
      if (rowSrs.length && rowPaths.length === 0) {
        out.diagnostics.push(`${rowSrs.join(",")} has no machine-readable output path`);
      }
      for (const rawPath of rowPaths) {
        const resolved = resolveMappedPath(projectRoot, rawPath);
        if (!resolved.ok) {
          out.diagnostics.push(`${rowSrs.join(",") || "mapping row"} ${rawPath}: ${resolved.reason}`);
          continue;
        }
        if (!out.files.some(file => file.path === resolved.path)) out.files.push(resolved);
      }
    }
  }
  return out;
}

const results = [];

const projectRoot = fs.realpathSync(path.resolve(proj));
const planPath = path.join(reqDir, "PilotPlan.md");
const planText = fs.existsSync(planPath) ? fs.readFileSync(planPath, "utf8").replace(/^\uFEFF/, "") : "";
let relationCheck = null;
let relationMilestones = {};
try {
  relationCheck = pilotRelations.validateGraph(pilotRelations.loadGraph(reqDir), reqDir);
  if (relationCheck.ok) relationMilestones = pilotRelations.milestoneInfoFromGraph(relationCheck.graph);
} catch (error) {
  relationCheck = { ok: false, errors: [error.message] };
}
const milestoneSrs = milestone ? (relationMilestones[milestone]?.contains_srs || []) : [];
const orderedMilestones = [...planText.matchAll(/^###\s+(M\d+)\b/gim)].map(match => match[1].toUpperCase());
const milestoneIndex = milestone ? orderedMilestones.indexOf(milestone) : -1;
let pilotState = {};
try {
  const loaded = safeArtifacts.readRequestRootJsonObjectIfExists(reqDir, "pilot-state.json", "authoritative pilot state");
  pilotState = loaded.exists ? loaded.value : {};
} catch (error) {
  results.push(["authoritative pilot state is safe", false, error.message]);
}
const acceptedMilestones = Object.entries(pilotState.milestones || {})
  .filter(([, value]) => String(value && value.status || "").toLowerCase() === "accepted")
  .map(([id]) => id.toUpperCase())
  .filter(id => relationMilestones[id]);
const permissionMilestones = [...new Set([milestone, ...acceptedMilestones].filter(Boolean))];
const permissionSrs = [...new Set(permissionMilestones.flatMap(id => relationMilestones[id]?.contains_srs || []))];
if (milestone) {
  results.push([
    "relations graph valid for milestone scope",
    Boolean(relationCheck && relationCheck.ok),
    relationCheck && !relationCheck.ok ? relationCheck.errors.join("; ") : ""
  ]);
  results.push([
    `milestone scope resolved (${milestone}: ${milestoneSrs.join(",") || "none"})`,
    milestoneSrs.length > 0,
    milestoneSrs.length ? "" : `${milestone} has no SR scope in PilotPlan.md`
  ]);
}

const sec2 = section(/(?:功能与 ?Kit ?映射表|Feature Kit Mapping Table)/);
const fileMapping = parseFileMapping(sec2, projectRoot, milestone ? milestoneSrs : null);
const fileRefs = fileMapping.files.map(file => file.path);
const missing = fileMapping.files.filter(file => {
  try { return !fs.statSync(file.absolute).isFile(); } catch { return true; }
}).map(file => file.path);
const mappingProblems = [...fileMapping.diagnostics, ...(missing.length ? [`missing: ${missing.join(", ")}`] : [])];
const fileMapNote = [
  ...(fileRefs.length === 0
    ? ["PRD §2 table must put real project-relative paths in the output-file column for each SR; bullet lists/prose do not count"]
    : []),
  ...mappingProblems
].join("; ");
results.push([
  `a mapped files exist (${fileRefs.length})`,
  fileMapping.hasTable && fileRefs.length > 0 && mappingProblems.length === 0,
  fileMapNote
]);

const sec2Scoped = milestone ? scopedPrdText(sec2, milestone, milestoneSrs) : sec2;
const newEts = fileRefs.filter(f => {
  if (!f.endsWith(".ets")) return false;
  const esc = f.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return new RegExp(`${esc}[^|\\n]*(新增|new)|(?:新增|new)[^|\\n]*${esc}`, "i").test(sec2Scoped);
});
const noImport = newEts.filter(f => {
  const mapped = fileMapping.files.find(file => file.path === f);
  return !mapped || !fs.existsSync(mapped.absolute) || !/^import /m.test(fs.readFileSync(mapped.absolute, "utf8"));
});
results.push([`b new .ets files have import (${newEts.length})`, noImport.length === 0, noImport.join(", ")]);

const sec4 = section(/(?:权限矩阵|Permission Matrix)/);
const permissionValues = milestone
  ? scopedTableValues(sec4, permissionMilestones, permissionSrs, /permission|权限/i)
  : [sec4];
const permissionNarrative = milestone ? scopedHeadingText(sec4, [...permissionMilestones, ...permissionSrs]) : sec4;
const sec4Scoped = [...permissionValues, permissionNarrative].join("\n");
const perms = [...new Set([...sec4Scoped.matchAll(/ohos\.permission\.[A-Z_]+/g)].map(m => m[0]))];
const moduleJsonFiles = walk(projectRoot).filter(f => f.endsWith("module.json5"));
const modulePerms = [...new Set(moduleJsonFiles.flatMap(requestPermissionsFromModule))];
if (perms.length === 0) {
  let rootLevel = true;
  const globallyNone = String(sec4).split(/\r?\n/).some(line => {
    if (/^#{3,6}\s+/.test(line)) rootLevel = false;
    return rootLevel && /^\s*(?:[-*+]\s*)?(?:无|沒有|没有|无新增权限|无需新增权限|none|no (?:new )?permissions?|not applicable|n\/?a)[.!。]?\s*$/i.test(line);
  });
  const explicitlyNone = globallyNone || /\b(?:none|no new permissions?|not applicable|n\/?a)\b|无|沒有|没有/i.test(sec4Scoped);
  results.push(["c permissions explicitly none", explicitlyNone, "§4 must explicitly say none"]);
  results.push([`c2 no undeclared module permissions (${modulePerms.length})`, explicitlyNone && modulePerms.length === 0,
    modulePerms.length ? `extra: ${modulePerms.join(", ")}` : ""]);
} else {
  const missP = perms.filter(p => !modulePerms.includes(p));
  const extraP = modulePerms.filter(p => !perms.includes(p));
  results.push([`c permissions declared (${perms.length})`, missP.length === 0, missP.join(", ")]);
  results.push([`c2 no undeclared module permissions (${modulePerms.length})`, extraP.length === 0,
    extraP.length ? `extra: ${extraP.join(", ")}` : ""]);
}

const sec6 = section(/(?:验收清单|Acceptance Checklist)/);
const acceptanceValues = milestone
  ? scopedTableValues(sec6, [milestone], milestoneSrs, /acceptance|验收/i)
  : [sec6];
const acceptanceNarrative = milestone ? scopedHeadingText(sec6, [milestone, ...milestoneSrs]) : sec6;
const sec6Scoped = [...acceptanceValues, acceptanceNarrative].join("\n");
const marks = evidenceAnchors.extract(sec6Scoped);
const sources = walk(projectRoot).filter(f => f.endsWith(".ets"));
const missM = marks.filter(mark => !sources.some(f => fs.readFileSync(f, "utf8").includes(mark)));
results.push([`d PRDCHECK anchors in source (${marks.join(",") || "none"})`, marks.length > 0 && missM.length === 0, missM.join(", ")]);

const unsafeCallbackDefaults = [];
const implicitTypedArrowCallbacks = [];
for (const f of sources) {
  const text = fs.readFileSync(f, "utf8");
  const lines = text.split(/\r?\n/);
  for (let i = 0; i < lines.length; i++) {
    if (/^\s*\w+\s*:\s*\([^)]*\)\s*=>\s*[\w.<>\[\]|]+\s*=\s*\([^)]*\)\s*(?::\s*[\w.<>\[\]|]+)?\s*=>/.test(lines[i])) {
      unsafeCallbackDefaults.push(`${path.relative(proj, f)}:${i + 1}`);
    }
    const propTypedArrow = /^\s*[\w$]+\s*:\s*\([^)]*:\s*[^)]*\)\s*=>/.test(lines[i]);
    const explicitPropTypedArrow = /^\s*[\w$]+\s*:\s*\([^)]*:\s*[^)]*\)\s*:\s*[^=]+=>/.test(lines[i]);
    if (propTypedArrow && !explicitPropTypedArrow) {
      implicitTypedArrowCallbacks.push(`${path.relative(proj, f)}:${i + 1}`);
    }
  }
}
results.push(["e ArkTS callback property defaults safe", unsafeCallbackDefaults.length === 0, unsafeCallbackDefaults.join(", ")]);
results.push(["f ArkTS typed arrow callback return types explicit", implicitTypedArrowCallbacks.length === 0, implicitTypedArrowCallbacks.join(", ")]);

let fail = 0;
for (const [name, ok, note] of results) {
  console.log(`${ok ? "PASS" : "FAIL"} ${name}${note ? "  [" + note + "]" : ""}`);
  if (!ok) fail++;
}
console.log(fail === 0 ? "static-gate: ALL PASS" : `static-gate: ${fail} FAIL`);
process.exit(fail ? 1 : 0);
