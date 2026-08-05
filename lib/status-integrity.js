#!/usr/bin/env node
// status-integrity.js - strict PRD status-table and manual-blocker semantics.
const path = require("path");
const safeArtifacts = require("./safe-artifacts.js");
function readStatusFile(reqDir) {
  try {
    const loaded = safeArtifacts.readRequestRootFileIfExists(reqDir, "prd-status.md", "prd-status.md");
    if (!loaded.exists) {
      return { ok: false, missing: true, file: loaded.file, reason: "prd-status.md is missing" };
    }
    return { ok: true, missing: false, file: loaded.file, text: loaded.text.replace(/^\uFEFF/, "") };
  } catch (error) {
    return {
      ok: false,
      missing: false,
      file: path.join(path.resolve(reqDir), "prd-status.md"),
      reason: `prd-status.md is unsafe: ${error.message}`
    };
  }
}

function normalizedStatusVerdict(value) {
  const raw = String(value || "").replace(/[`*_]/g, "").trim();
  const positiveIcon = /✅|🟢/.test(raw);
  const status = raw.replace(/[✅🟢]/g, "").trim().toLowerCase();
  if (/❌|⏸/.test(raw)) return false;
  if (!status) return positiveIcon ? true : null;
  if (/\b(?:fail(?:ed)?|pending|blocked|todo|tbd|incomplete|unsuccessful|partial(?:ly)?|almost|wip|review|unknown|n\/?a|not applicable)\b/.test(status)
      || /\b(?:not|never|cannot|can't|unable\s+to)\b/.test(status)
      || /\b(?:not|no)\s+(?:pass(?:ed)?|implemented|complete(?:d)?|done|verified|successful|ok)\b/.test(status)) return false;
  if (["pass", "passed", "implemented", "complete", "completed", "done", "verified", "success", "successful", "ok"].includes(status)) return true;
  if (positiveIcon && /^(?:自动验证|自動驗證|已实现|已實現|实现并达到\s+build-packaged|實現並達到\s+build-packaged|通过|通過|完成)$/i.test(status)) return true;
  return null;
}
function prdStatusTablePassesSr(text, sr) {
  const lines = String(text || "").split(/\r?\n/);
  const cells = line => line.trim().replace(/^\|/, "").replace(/\|$/, "").split("|").map(cell => cell.trim());
  const separator = line => cells(line).every(cell => /^:?-{3,}:?$/.test(cell));
  const normalizeSr = value => String(value || "").replace(/[`*_]/g, "").trim().toUpperCase();
  let positive = false;
  let negative = false;
  for (let i = 0; i < lines.length - 1; i += 1) {
    if (!lines[i].trim().startsWith("|") || !lines[i + 1].trim().startsWith("|") || !separator(lines[i + 1])) continue;
    const headers = cells(lines[i]);
    const srColumn = headers.findIndex(header => /^(?:sr|requirement(?: id)?|需求(?:编号|ID)?)$/i.test(header.replace(/[`*_]/g, "").trim()));
    if (srColumn < 0) continue;
    const headerIndex = pattern => headers.findIndex(header => pattern.test(header.replace(/[`*_]/g, "").trim()));
    const statusColumns = [
      headerIndex(/^(?:build[- _]?packaged|packaged build|构建产物|構建產物)$/i),
      headerIndex(/^(?:install[- _]?accepted|install(?:ation)? status|安装验收|安裝驗收)$/i),
      headerIndex(/^(?:runtime[- _]?verified|runtime status|运行验收|運行驗收)$/i),
      headerIndex(/^(?:current (?:result|conclusion)|result|conclusion|当前结论|當前結論)$/i)
    ];
    const evidenceColumn = headerIndex(/^(?:evidence|proof|证据|證據)$/i);
    if (statusColumns.some(index => index < 0) || evidenceColumn < 0) continue;
    for (let row = i + 2; row < lines.length && lines[row].trim().startsWith("|"); row += 1) {
      if (separator(lines[row])) continue;
      const values = cells(lines[row]);
      if (normalizeSr(values[srColumn]) !== normalizeSr(sr)) continue;
      const verdicts = statusColumns.map(index => normalizedStatusVerdict(values[index] || ""));
      const evidence = String(values[evidenceColumn] || "").replace(/[`*_]/g, "").trim();
      const evidenceValid = evidence.length >= 3 && !/^(?:none|n\/?a|unknown|tbd|todo|pending|无|無|暂无|暫無)$/i.test(evidence);
      if (!verdicts.length || verdicts.some(verdict => verdict !== true) || !evidenceValid) negative = true;
      else positive = true;
    }
  }
  return positive && !negative;
}
function hasManualBlocker(text) {
  for (const rawLine of String(text || "").split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || /^>\s*(?:状态符号|狀態符號|status symbols?)\s*:/i.test(line)) continue;
    const blocking = line.match(/^(?:[-*]\s*)?(?:Blocking|阻塞(?:项|項)?)\s*[:：]\s*(.*?)\s*$/i);
    if (blocking) {
      const value = blocking[1].replace(/[.`*_]/g, "").trim();
      if (/^(?:none|no(?:ne)?|no\s+(?:external\s+)?blockers?|n\/?a|not blocked|resolved|cleared|(?:external\s+)?(?:blocker|dependency|verification)\s+(?:resolved|cleared|completed?)|无|無|没有|沒有|已解决|已解決|已解除|外部阻[塞礙](?:项|項)?已(?:解决|解決|解除))[.!。]?$/i.test(value)) continue;
      return true;
    }
    if (/\b(?:no|not|without)\s+(?:external\s+)?(?:blocked|blockers?|blocking)\b|\b(?:(?:external\s+)?blockers?|blocking|manual verification)\b[^\n]*\b(?:resolved|cleared|complete(?:d)?)\b/i.test(line)) continue;
    if (/⏸|needs?[ _-]manual[ _-](?:verify|verification)|awaiting[ _-]human|manual\s+verification\s+(?:required|pending)|\bexternal\s+(?:blocker|dependency|verification)\b|\bblock(?:ed|er|ing)\b|外部阻[塞礙].*(?:未解决|未解決|待处理|待處理)|(?:未解决|未解決).*阻[塞礙]/i.test(line)) return true;
  }
  return false;
}
function inspectFile(reqDir, srs) {
  const status = readStatusFile(reqDir);
  if (!status.ok) return { ok: false, missing: [...srs], blocker: false, reason: status.reason };
  const text = status.text;
  const missing = [...new Set(srs)].filter(sr => !prdStatusTablePassesSr(text, sr));
  const blocker = hasManualBlocker(text);
  return { ok: missing.length === 0 && !blocker, missing, blocker, text };
}

module.exports = { normalizedStatusVerdict, prdStatusTablePassesSr, hasManualBlocker, readStatusFile, inspectFile };
