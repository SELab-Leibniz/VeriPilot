#!/usr/bin/env node
// contract-check.js - deterministic PRD contract validation.
// Exit 0 = all PASS, 1 = any FAIL.
const fs = require("fs");
const path = require("path");

const HELP = `contract-check.js - PRD contract check (4 elements + SR-ID cross-ref)
  node lib/contract-check.js <PRD.md path|req-dir> [--sr <SR.md path>]

Checks the PRD schema consumed by build/QA:
  1. Feature Kit Mapping Table with machine-readable per-SR output files
  2. Data Structures And Keys
  3. Permission Matrix
  4. Acceptance Checklist

Exit 0 = all PASS, 1 = any FAIL.`;

const [,, inputPath, ...rest] = process.argv;
if (!inputPath || inputPath === "--help" || inputPath === "-h") {
  console.log(HELP);
  process.exit(0);
}

function readText(p) {
  return fs.readFileSync(p, "utf8").replace(/^\uFEFF/, "");
}
function arg(name, fallback = null) {
  const i = rest.indexOf(name);
  if (i < 0) return fallback;
  const value = rest[i + 1];
  return value && !String(value).startsWith("--") ? value : fallback;
}

let prdPath = inputPath;
try {
  if (fs.existsSync(inputPath) && fs.statSync(inputPath).isDirectory()) {
    prdPath = path.join(inputPath, "PRD.md");
  }
} catch (e) {
  // Let the read below report the concrete missing path.
}
const srPath = arg("--sr", path.join(path.dirname(prdPath), "SR.md"));
const prd = readText(prdPath);

function hasHeading(re) {
  return new RegExp(`^##.*${re.source}`, "m").test(prd);
}
function section(re) {
  const m = prd.match(new RegExp(`(^##.*${re.source}[\\s\\S]*?)(?=^## |$(?![\\s\\S]))`, "m"));
  return m ? m[1] : "";
}
function splitTableRow(line) {
  return line.trim().replace(/^\|/, "").replace(/\|$/, "").split("|").map(x => x.trim());
}
function tableBlocks(text) {
  const blocks = [];
  let current = [];
  for (const line of String(text).split(/\r?\n/)) {
    if (line.trim().startsWith("|")) {
      current.push(line);
    } else if (current.length) {
      blocks.push(current);
      current = [];
    }
  }
  if (current.length) blocks.push(current);
  return blocks;
}
function srIds(text) {
  return [...new Set([...String(text).matchAll(/\bSR-\d+\b/g)].map(m => m[0]))];
}
function filePaths(text) {
  return [...new Set([...String(text).matchAll(/[\w\-.]+(?:\/[\w\-.]+)+\.(?:ets|json5?|ts)/g)].map(m => m[0]))];
}
function isSeparator(line) {
  const cells = splitTableRow(line);
  return cells.length > 0 && cells.every(c => /^:?-{3,}:?$/.test(c));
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
function parseFileMapping(sec2) {
  const out = { has_table: false, paths: [], by_sr: {}, diagnostics: [] };
  for (const block of tableBlocks(sec2)) {
    if (block.length < 2) continue;
    const headers = splitTableRow(block[0]);
    const srCol = findSrColumn(headers);
    const fileCol = findFileColumn(headers);
    if (srCol < 0 || fileCol < 0) continue;
    out.has_table = true;
    const rows = isSeparator(block[1]) ? block.slice(2) : block.slice(1);
    for (const line of rows) {
      if (isSeparator(line)) continue;
      const cells = splitTableRow(line);
      const rowSrs = srIds(cells[srCol] || "");
      const rowPaths = filePaths(cells[fileCol] || "");
      out.paths.push(...rowPaths);
      for (const sr of rowSrs) out.by_sr[sr] = [...new Set([...(out.by_sr[sr] || []), ...rowPaths])];
      if (rowSrs.length && !rowPaths.length) {
        out.diagnostics.push(`${rowSrs.join(",")} has no machine-readable file path in the output-file column`);
      }
    }
  }
  out.paths = [...new Set(out.paths)];
  return out;
}

const featureHeading = /(?:功能与 ?Kit ?映射表|Feature Kit Mapping Table)/;
const dataHeading = /(?:数据结构与键名|Data Structures And Keys)/;
const permissionHeading = /(?:权限矩阵|Permission Matrix)/;
const acceptanceHeading = /(?:验收清单|Acceptance Checklist)/;
const sec2 = section(featureHeading);
const fileMapping = parseFileMapping(sec2);

const checks = [];
checks.push([
  "feature-file-mapping-table",
  hasHeading(featureHeading) &&
    fileMapping.has_table &&
    fileMapping.paths.length > 0 &&
    fileMapping.diagnostics.length === 0
]);
checks.push(["data-structures-and-keys", hasHeading(dataHeading)]);
checks.push(["permission-matrix", hasHeading(permissionHeading)]);
checks.push(["acceptance-checklist", hasHeading(acceptanceHeading)]);

let plannedSrIds = [];
if (fs.existsSync(srPath)) {
  const sr = readText(srPath);
  plannedSrIds = [...sr.matchAll(/^##+ +(SR-\d+)/gm)].map(m => m[1]);
  const allMapped = plannedSrIds.length > 0 && plannedSrIds.every(id => (fileMapping.by_sr[id] || []).length > 0);
  checks.push([`sr-file-mapping-cross-ref(${plannedSrIds.join(",") || "none"})`, allMapped]);
} else {
  checks.push([`sr-file-mapping-cross-ref(SR missing: ${srPath})`, false]);
}

let fail = 0;
for (const [name, ok] of checks) {
  console.log(`${ok ? "PASS" : "FAIL"} ${name}`);
  if (!ok) fail++;
}
if (fail && (!fileMapping.has_table || fileMapping.paths.length === 0 || fileMapping.diagnostics.length)) {
  console.log("PRD §2 file mapping protocol:");
  console.log("- Use a Markdown table with an SR column and one output-file column.");
  console.log("- Accepted output-file headers: 必须产出的文件 / 目标文件 / 映射文件 / Must output files / Target file / Mapped files.");
  console.log("- Each SR row must put real project-relative paths such as entry/src/main/ets/pages/Index.ets in that column.");
  console.log("- Bullet lists or prose outside the table do not count for build/QA.");
  for (const d of fileMapping.diagnostics) console.log(`- ${d}`);
}
console.log(fail === 0 ? "contract-check: ALL PASS" : `contract-check: ${fail} FAIL`);
process.exit(fail ? 1 : 0);
