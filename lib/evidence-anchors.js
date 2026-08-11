#!/usr/bin/env node
// evidence-anchors.js - the single home of the PRD evidence-anchor convention.
// Anchors tie an acceptance criterion to a source location. static-gate verifies
// that each anchor appears in the project source; contract-time preflight
// verifies that the PRD declares anchors in the one accepted format, so authors
// learn the convention before machine review rather than after approval.

const ANCHOR_SOURCE = "[A-Z][A-Z0-9_]*_OK";
const ANCHOR_PATTERN = new RegExp(`\\b(${ANCHOR_SOURCE})\\b`, "g");
const LEGACY_PATTERN = /\bPRDCHECK[-_][A-Za-z0-9][A-Za-z0-9-]*\b/g;
const ACCEPTANCE_HEADING = /^#{2,3}\s*(?:§\s*\d+\.?\s*)?(?:验收清单|Acceptance Checklist)/m;

function extract(text) {
  return [...new Set([...String(text || "").matchAll(ANCHOR_PATTERN)].map(match => match[1]))];
}

function acceptanceSection(prdText) {
  const text = String(prdText || "").replace(/^﻿/, "");
  const start = text.search(ACCEPTANCE_HEADING);
  if (start < 0) return "";
  const rest = text.slice(start);
  const nextHeading = rest.slice(1).search(/^##(?!#)\s+/m);
  return nextHeading < 0 ? rest : rest.slice(0, nextHeading + 1);
}

function inspectPrd(prdText) {
  const section = acceptanceSection(prdText);
  if (!section.trim()) {
    return { ok: false, anchors: [], reason: "PRD has no acceptance checklist section to carry evidence anchors" };
  }
  const legacy = [...new Set([...section.matchAll(LEGACY_PATTERN)].map(match => match[0]))];
  if (legacy.length) {
    return {
      ok: false,
      anchors: [],
      reason: `acceptance anchors must match ${ANCHOR_SOURCE} (for example SR1_CLEAR_OK); found ${legacy.join(", ")}`
    };
  }
  const anchors = extract(section);
  if (!anchors.length) {
    return {
      ok: false,
      anchors: [],
      reason: `acceptance checklist declares no evidence anchor; add tokens matching ${ANCHOR_SOURCE} such as SR1_CLEAR_OK`
    };
  }
  return { ok: true, anchors, reason: "" };
}

module.exports = { ANCHOR_SOURCE, ANCHOR_PATTERN, extract, acceptanceSection, inspectPrd };
