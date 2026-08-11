#!/usr/bin/env node
// kit-map-integrity.js - the single home of the kit-map per-SR selection rule.
// selection_loop preflight and QA both require the same shape so a kit-map that
// passes early cannot fail later for format reasons.

function meaningfulValue(value) {
  const text = String(value || "").trim();
  return text.length >= 3 && !/^(?:none|n\/?a|unknown|tbd|todo|待定)$/i.test(text);
}

function sectionForSr(text, sr) {
  const lines = String(text || "").split(/\r?\n/);
  const start = lines.findIndex(line => new RegExp(`^##\\s+${sr}\\b`, "i").test(line.trim()));
  if (start < 0) return "";
  const nextIndex = lines.findIndex((line, index) => index > start && /^##\s+/.test(line.trim()));
  return lines.slice(start + 1, nextIndex > start ? nextIndex : lines.length).join("\n");
}

function coversSr(text, sr) {
  const section = sectionForSr(text, sr);
  if (!section) return false;
  const selected = section.match(/^\s*-\s*\*\*(?:Selected|选定|選定)\*\*\s*:\s*(.+)$/mi);
  const confidence = section.match(/^\s*-\s*\*\*(?:Confidence|置信度)\*\*\s*:\s*(.+)$/mi);
  const supporting = /\*\*(?:references?|recipe|参考|配方)\*\*\s*:/i.test(section);
  return Boolean(selected && meaningfulValue(selected[1]) && confidence && meaningfulValue(confidence[1]) && supporting);
}

function missingSrs(text, srs) {
  return (Array.isArray(srs) ? srs : []).filter(sr => !coversSr(text, sr));
}

module.exports = { coversSr, missingSrs, sectionForSr };
