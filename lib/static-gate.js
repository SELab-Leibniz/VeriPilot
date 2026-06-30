#!/usr/bin/env node
// static-gate.js - S7 static acceptance gate.
// Exit 0 = all PASS, 1 = any FAIL.
const fs = require("fs");
const path = require("path");
const workspaceConfig = require("./workspace-config.js");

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
function walk(dir, out = []) {
  if (!fs.existsSync(dir)) return out;
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    if (workspaceConfig.shouldIgnoreProjectEntry(e.name)) continue;
    const p = path.join(dir, e.name);
    if (e.isDirectory()) walk(p, out);
    else if (/\.(ets|ts|json5?)$/.test(e.name)) out.push(p);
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
function scopedPrdText(text, id) {
  if (!id) return text;
  const planPath = path.join(reqDir, "PilotPlan.md");
  const plan = fs.existsSync(planPath) ? fs.readFileSync(planPath, "utf8").replace(/^\uFEFF/, "") : "";
  const keys = [id, ...parseMilestoneSrs(plan, id)];
  const matchesKey = (value) => keys.some(key => new RegExp(`\\b${key}\\b`, "i").test(value));
  const picked = [];
  for (const sec of collectPrdSections(text)) {
    if (matchesKey(sec.heading)) picked.push(sec.body.join("\n"));
    else picked.push(sec.body.filter(line => matchesKey(line)).join("\n"));
  }
  const scoped = picked.join("\n").trim();
  return scoped || text;
}
function tableRows(text) {
  return String(text).split(/\r?\n/).filter(l => l.trim().startsWith("|"));
}
function filePaths(text) {
  return [...new Set([...String(text).matchAll(/[\w\-.]+(?:\/[\w\-.]+)+\.(?:ets|json5?|ts)/g)].map(m => m[0]))];
}

const results = [];

const sec2 = section(/(?:功能与 ?Kit ?映射表|Feature Kit Mapping Table)/);
const fileRefs = filePaths(tableRows(sec2).join("\n"));
const missing = fileRefs.filter(f => !fs.existsSync(path.join(proj, f)));
const fileMapNote = fileRefs.length === 0
  ? "PRD §2 table must put real project-relative paths in the output-file column for each SR; bullet lists/prose do not count"
  : (missing.length ? `missing: ${missing.join(", ")}` : "");
results.push([`a mapped files exist (${fileRefs.length})`, fileRefs.length > 0 && missing.length === 0, fileMapNote]);

const newEts = fileRefs.filter(f => {
  if (!f.endsWith(".ets")) return false;
  const esc = f.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return new RegExp(`${esc}[^|\\n]*(新增|new)|(?:新增|new)[^|\\n]*${esc}`, "i").test(sec2);
});
const noImport = newEts.filter(f => {
  const p = path.join(proj, f);
  return !fs.existsSync(p) || !/^import /m.test(fs.readFileSync(p, "utf8"));
});
results.push([`b new .ets files have import (${newEts.length})`, noImport.length === 0, noImport.join(", ")]);

const sec4 = section(/(?:权限矩阵|Permission Matrix)/);
const perms = [...new Set([...sec4.matchAll(/ohos\.permission\.[A-Z_]+/g)].map(m => m[0]))];
const moduleJsons = walk(proj).filter(f => f.endsWith("module.json5")).map(f => fs.readFileSync(f, "utf8")).join("\n");
const modulePerms = [...new Set([...moduleJsons.matchAll(/ohos\.permission\.[A-Z_]+/g)].map(m => m[0]))];
if (perms.length === 0) {
  const explicitlyNone = /无|none|no new/i.test(sec4);
  results.push(["c permissions explicitly none", explicitlyNone, "§4 must explicitly say none"]);
  results.push([`c2 no undeclared module permissions (${modulePerms.length})`, explicitlyNone && modulePerms.length === 0,
    modulePerms.length ? `extra: ${modulePerms.join(", ")}` : ""]);
} else {
  const missP = perms.filter(p => !moduleJsons.includes(p));
  const extraP = modulePerms.filter(p => !perms.includes(p));
  results.push([`c permissions declared (${perms.length})`, missP.length === 0, missP.join(", ")]);
  results.push([`c2 no undeclared module permissions (${modulePerms.length})`, extraP.length === 0,
    extraP.length ? `extra: ${extraP.join(", ")}` : ""]);
}

const sec6 = section(/(?:验收清单|Acceptance Checklist)/);
const sec6Scoped = milestone ? scopedPrdText(sec6, milestone) : sec6;
const marks = [...new Set([...sec6Scoped.matchAll(/\b([A-Z][A-Z0-9_]*_OK)\b/g)].map(m => m[1]))];
const sources = walk(proj).filter(f => f.endsWith(".ets"));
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
