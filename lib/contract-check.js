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
      const rawPaths = filePaths(cells[fileCol] || "");
      const rowPaths = [];
      for (const rawPath of rawPaths) {
        const checked = validateProjectRelativePath(rawPath);
        if (!checked.ok) {
          out.diagnostics.push(`${rowSrs.join(",") || "mapping row"} has unsafe output path ${rawPath}: ${checked.reason}`);
        } else {
          rowPaths.push(checked.path);
        }
      }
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

function sectionBodyLines(text) {
  const lines = String(text).split(/\r?\n/);
  return lines.length && /^##\s+/.test(lines[0]) ? lines.slice(1) : lines;
}
function isExplicitNoneLine(line, kind = "generic") {
  const value = String(line)
    .trim()
    .replace(/^[-*+]\s*/, "")
    .replace(/[.!。]+$/, "")
    .trim();
  if (/^(?:none|not applicable|n\/?a|无|沒有|没有)$/i.test(value)) return kind !== "acceptance";
  if (kind === "data") return /^no (?:new )?data$/i.test(value);
  if (kind === "permission") return /^(?:无新增权限|无需新增权限|no (?:new )?permissions?)$/i.test(value);
  return false;
}
function isMeaningfulCoverageText(text, kind = "generic") {
  const value = String(text)
    .replace(/\{\{[^}]*\}\}/g, "")
    .replace(/\bSR-\d+\b/g, "")
    .replace(/\bM\d+\b/gi, "")
    .replace(/^[\s|#>*+`\-[\]()]+|[\s|#>*+`\-[\]().:;,，。；：]+$/g, "")
    .trim();
  if (!value || /^(?:todo|tbd|待定|placeholder)$/i.test(value)) return false;
  if (isExplicitNoneLine(value, kind)) return kind !== "acceptance";
  if (/^(?:none|not applicable|n\/?a|无|沒有|没有|no (?:new )?(?:data|permissions?))$/i.test(value)) return false;
  return /[\p{L}\p{N}_]/u.test(value);
}
function sectionHasGlobalNone(text, kind) {
  for (const line of sectionBodyLines(text)) {
    if (/^#{3,6}\s+/.test(line)) break;
    if (isExplicitNoneLine(line, kind)) return true;
  }
  return false;
}
function coverageColumns(headers, kind, srCol) {
  const structural = headers.map((header, index) => ({ header, index })).filter(({ header, index }) =>
    index !== srCol && !/^(?:milestone|里程碑)$/i.test(header.trim())
  );
  if (kind === "data") {
    const data = structural.filter(({ header }) =>
      /数据对象|精确键名|字段|数据源|场景|^(?:data(?:\s+(?:object|source))?|keys?|fields?|scenario)$/i.test(header.trim())
    );
    if (data.length) return data.map(item => item.index);
  }
  if (kind === "permission") {
    const permissions = structural.filter(({ header }) =>
      /权限\s*ID|權限\s*ID|权限类型|權限類型|^permissions?(?:\s+(?:id|type))?$/i.test(header.trim())
    );
    if (permissions.length) return permissions.map(item => item.index);
  }
  if (kind === "acceptance") {
    const criteria = structural.filter(({ header }) =>
      /验收标准|驗收標準/.test(header) ||
      /^(?:acceptance(?:\s+(?:criteria|standard|checklist))?|criteria|expected\s+result)$/i.test(header.trim())
    );
    if (criteria.length) return criteria.map(item => item.index);
  }
  return structural.map(item => item.index);
}
function tableCoversSr(text, sr, kind) {
  for (const block of tableBlocks(text)) {
    if (block.length < 2) continue;
    const headers = splitTableRow(block[0]);
    const srCol = findSrColumn(headers);
    if (srCol < 0) continue;
    const contentColumns = coverageColumns(headers, kind, srCol);
    const rows = isSeparator(block[1]) ? block.slice(2) : block.slice(1);
    for (const row of rows) {
      if (isSeparator(row)) continue;
      const cells = splitTableRow(row);
      if (!srIds(cells[srCol] || "").includes(sr)) continue;
      if (contentColumns.some(index => isMeaningfulCoverageText(cells[index] || "", kind))) return true;
    }
  }
  return false;
}
function sectionCoversSr(text, sr, kind) {
  if (tableCoversSr(text, sr, kind)) return true;
  const lines = sectionBodyLines(text);
  const tableLines = new Set(tableBlocks(text).flat());
  const srPattern = new RegExp(`\\b${sr}\\b`, "i");
  for (let i = 0; i < lines.length; i++) {
    if (!srPattern.test(lines[i])) continue;
    if (tableLines.has(lines[i])) continue;
    if (!/^#{1,6}\s+/.test(lines[i]) && isMeaningfulCoverageText(lines[i], kind)) return true;

    // Preserve the documented subsection form (`### SR-N` followed by its
    // content) as well as the table form used by the workspace template.
    for (let j = i + 1; j < lines.length; j++) {
      if (/\bSR-\d+\b/i.test(lines[j]) || /^#{1,6}\s+/.test(lines[j])) break;
      if (isMeaningfulCoverageText(lines[j], kind)) return true;
    }
  }
  return false;
}

const checks = [];
checks.push([
  "feature-file-mapping-table",
  hasHeading(featureHeading) &&
    fileMapping.has_table &&
    fileMapping.paths.length > 0 &&
    fileMapping.diagnostics.length === 0
]);

let plannedSrIds = [];
if (fs.existsSync(srPath)) {
  const sr = readText(srPath);
  plannedSrIds = [...new Set([...sr.matchAll(/^#{2,}\s+(SR-\d+)/gm)].map(m => m[1]))];
  const allMapped = plannedSrIds.length > 0 && plannedSrIds.every(id => (fileMapping.by_sr[id] || []).length > 0);
  checks.push([`sr-file-mapping-cross-ref(${plannedSrIds.join(",") || "none"})`, allMapped]);
} else {
  checks.push([`sr-file-mapping-cross-ref(SR missing: ${srPath})`, false]);
}

const dataSection = section(dataHeading);
const permissionSection = section(permissionHeading);
const acceptanceSection = section(acceptanceHeading);
const dataMissing = plannedSrIds.filter(id => !sectionHasGlobalNone(dataSection, "data") && !sectionCoversSr(dataSection, id, "data"));
const permissionMissing = plannedSrIds.filter(id => !sectionHasGlobalNone(permissionSection, "permission") && !sectionCoversSr(permissionSection, id, "permission"));
const acceptanceMissing = plannedSrIds.filter(id => !sectionCoversSr(acceptanceSection, id, "acceptance"));
checks.push([
  `data-structures-and-keys(${dataMissing.length ? `missing ${dataMissing.join(",")}` : "covered"})`,
  hasHeading(dataHeading) && plannedSrIds.length > 0 && dataMissing.length === 0
]);
checks.push([
  `permission-matrix(${permissionMissing.length ? `missing ${permissionMissing.join(",")}` : "covered"})`,
  hasHeading(permissionHeading) && plannedSrIds.length > 0 && permissionMissing.length === 0
]);
checks.push([
  `acceptance-checklist(${acceptanceMissing.length ? `missing ${acceptanceMissing.join(",")}` : "covered"})`,
  hasHeading(acceptanceHeading) && plannedSrIds.length > 0 && acceptanceMissing.length === 0
]);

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
  console.log("- Absolute paths, parent traversal (`..`), and paths outside the target project are rejected.");
  console.log("- Bullet lists or prose outside the table do not count for build/QA.");
  for (const d of fileMapping.diagnostics) console.log(`- ${d}`);
}
console.log(fail === 0 ? "contract-check: ALL PASS" : `contract-check: ${fail} FAIL`);
process.exit(fail ? 1 : 0);
