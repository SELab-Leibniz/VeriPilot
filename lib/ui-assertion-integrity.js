#!/usr/bin/env node
// ui-assertion-integrity.js - bind automated UI assertions to scoped PRD acceptance text.

const GENERIC_EXPECTATIONS = new Set([
  "app", "application", "button", "click", "container", "content", "dialog",
  "home", "image", "input", "item", "label", "list", "menu", "no", "ok",
  "page", "pass", "passed", "screen", "success", "successful", "tap", "text",
  "true", "view", "yes"
]);

function normalize(value) {
  return String(value || "").trim().replace(/\s+/g, " ");
}

function tokenPattern(token) {
  return new RegExp(`(^|[^A-Za-z0-9-])${String(token).replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}([^A-Za-z0-9-]|$)`, "i");
}

function inspectExpectation(expected) {
  const value = normalize(expected);
  const compact = value.replace(/\s/g, "");
  if (!value || value.length > 256 || /[\u0000-\u001f\u007f]/.test(value)) {
    return { ok: false, reason: "UI assertion text is empty, oversized, or contains control characters" };
  }
  if (/^(?:\{\{.*\}\}|<[^>]+>|tbd|todo|none|n\/a)$/i.test(value)) {
    return { ok: false, reason: "UI assertion text is a placeholder" };
  }
  if (GENERIC_EXPECTATIONS.has(value.toLocaleLowerCase())) {
    return { ok: false, reason: "UI assertion text is too generic" };
  }
  const containsCjk = /[\u3400-\u9fff\uf900-\ufaff]/u.test(value);
  if ((containsCjk && [...compact].length < 2) || (!containsCjk && compact.length < 4)
      || !/[\p{L}\p{N}]/u.test(value)) {
    return { ok: false, reason: "UI assertion text is too short or non-specific" };
  }
  return { ok: true, expected: value };
}

function acceptanceLines(prdText) {
  const lines = String(prdText || "").replace(/^\uFEFF/, "").split(/\r?\n/);
  let start = -1;
  let level = 0;
  for (let index = 0; index < lines.length; index += 1) {
    const heading = lines[index].match(/^(#{1,6})\s+(.+?)\s*$/);
    if (!heading) continue;
    if (/(?:acceptance\s+(?:checklist|criteria)|验收(?:清单|标准))/i.test(heading[2])) {
      start = index + 1;
      level = heading[1].length;
      break;
    }
  }
  if (start < 0) return [];
  const section = [];
  for (let index = start; index < lines.length; index += 1) {
    const heading = lines[index].match(/^(#{1,6})\s+/);
    if (heading && heading[1].length <= level) break;
    section.push(lines[index]);
  }
  return section;
}

function splitTableRow(line) {
  return String(line).trim().replace(/^\|/, "").replace(/\|$/, "").split("|").map(cell => cell.trim());
}

function scopedAcceptanceEntries(prdText) {
  const lines = acceptanceLines(prdText);
  const entries = [];
  for (let index = 0; index < lines.length; index += 1) {
    if (lines[index].trim().startsWith("|") && lines[index + 1] && lines[index + 1].trim().startsWith("|")) {
      const headers = splitTableRow(lines[index]);
      const separator = splitTableRow(lines[index + 1]);
      if (separator.length === headers.length && separator.every(cell => /^:?-{3,}:?$/.test(cell))) {
        const milestoneIndex = headers.findIndex(header => /^(?:milestone|里程碑)$/i.test(header.replace(/[`*_]/g, "").trim()));
        const srIndex = headers.findIndex(header => /^(?:sr|requirement(?: id)?|需求(?:编号|ID)?)$/i.test(header.replace(/[`*_]/g, "").trim()));
        let row = index + 2;
        for (; row < lines.length && lines[row].trim().startsWith("|"); row += 1) {
          const cells = splitTableRow(lines[row]);
          const scope = [milestoneIndex >= 0 ? cells[milestoneIndex] : "", srIndex >= 0 ? cells[srIndex] : ""]
            .filter(Boolean).join(" ");
          if (scope) entries.push({ text: lines[row], scope });
        }
        index = row - 1;
        continue;
      }
    }
    if (/(?:UI\s*Assertion|界面断言|UI\s*断言)\s*[:：]/i.test(lines[index])) {
      entries.push({ text: lines[index], scope: lines[index] });
    }
  }
  return entries;
}

function inspectScopedExpectation(prdText, milestone, srs, expected) {
  const expectation = inspectExpectation(expected);
  if (!expectation.ok) return expectation;
  const scope = [String(milestone || "").toUpperCase(), ...(Array.isArray(srs) ? srs : [])]
    .map(normalize).filter(Boolean);
  if (!scope.length) return { ok: false, reason: "UI assertion has no milestone or SR scope" };
  const expectedLower = expectation.expected.toLocaleLowerCase();
  const matchingLine = scopedAcceptanceEntries(prdText).find(entry => {
    if (!String(entry.text).toLocaleLowerCase().includes(expectedLower)) return false;
    const scopeText = String(entry.scope).toLocaleLowerCase().split(expectedLower).join(" ");
    return scope.some(token => tokenPattern(token).test(scopeText));
  });
  if (!matchingLine) {
    return { ok: false, reason: "UI assertion text is not declared for this milestone or one of its SRs in the PRD acceptance section" };
  }
  return { ok: true, expected: expectation.expected };
}

module.exports = { inspectExpectation, inspectScopedExpectation };
