#!/usr/bin/env node
// artifact-change-class.js - separate bookkeeping edits from meaning edits.
//
// The workflow invalidates an approval whenever an approved artifact changes.
// That rule is right for anything that alters what was agreed, but the E2E run
// spent two of three review rounds re-reading anchor renames and a scoping
// parenthetical, and one such edit also invalidated a whole runtime evidence
// chain. Classification restores proportionality: a change is mechanical only
// when the artifact's meaning digest is byte-identical after normalizing the
// zones that carry bookkeeping rather than agreement.
//
// The normalizer is deliberately conservative - anything it does not recognize
// as bookkeeping stays part of the digest, so an unrecognized edit classifies
// semantic and takes the full path.

const MECHANICAL_ZONES = [
  // Evidence-anchor comments and any scoping parenthetical that follows them.
  { name: "anchor comment", pattern: /\/\/\s*[A-Z][A-Z0-9_]*_OK\s*(?:[（(][^）)]*[）)])?/g },
  { name: "legacy anchor comment", pattern: /\/\/\s*PRDCHECK[-_][A-Za-z0-9][A-Za-z0-9-]*\s*(?:[（(][^）)]*[）)])?/g },
  // Inline anchor references inside mapping cells ("锚点 SR1_CLEAR_OK、SR1_EMPTY_OK").
  { name: "inline anchor reference", pattern: /(?:锚点|anchors?)\s*[:：]?\s*[A-Z][A-Z0-9_]*_OK(?:\s*[、,，]\s*[A-Z][A-Z0-9_]*_OK)*/g },
  { name: "legacy inline anchor reference", pattern: /(?:锚点|anchors?)\s*[:：]?\s*PRDCHECK[-_][A-Za-z0-9-]+(?:\s*[、,，]\s*PRDCHECK[-_][A-Za-z0-9-]+)*/g }
];

// Heading numbering ("## 1. Product Overview" vs "## Product Overview") and
// section numerals ("## §6. 验收清单") are presentation.
const HEADING_NUMBER = /^(#{1,6}\s*)(?:§\s*)?\d+[.、]?\s+/gm;

function normalizeTableRow(line) {
  if (!/^\s*\|/.test(line)) return line;
  const cells = line.replace(/^\s*\|/, "").replace(/\|\s*$/, "").split("|");
  const normalized = cells.map(cell => cell.trim().replace(/\s+/g, " "));
  if (normalized.every(cell => /^:?-{1,}:?$/.test(cell) || cell === "")) return "|SEPARATOR|";
  return `|${normalized.join("|")}|`;
}

function meaningDigest(text, kind = "") {
  let normalized = String(text || "").replace(/^﻿/, "");
  for (const zone of MECHANICAL_ZONES) normalized = normalized.replace(zone.pattern, " ");
  normalized = normalized.replace(HEADING_NUMBER, "$1");
  normalized = normalized
    .split(/\r?\n/)
    .map(normalizeTableRow)
    .map(line => line.replace(/[ \t]+/g, " ").trim())
    .filter(line => line.length > 0)
    .join("\n");
  return normalized;
}

function classify(previousText, currentText, kind = "") {
  if (String(previousText) === String(currentText)) {
    return { class: "mechanical", reason: "artifact is unchanged", kind };
  }
  const before = meaningDigest(previousText, kind);
  const after = meaningDigest(currentText, kind);
  if (before === after) {
    return {
      class: "mechanical",
      reason: "only evidence anchors, scoping parentheticals, heading numbering, or table formatting changed",
      kind
    };
  }
  return {
    class: "semantic",
    reason: "the artifact's meaning digest changed, so the agreement itself may have changed",
    kind,
    first_difference: firstDifference(before, after)
  };
}

function firstDifference(before, after) {
  const beforeLines = before.split("\n");
  const afterLines = after.split("\n");
  const max = Math.max(beforeLines.length, afterLines.length);
  for (let index = 0; index < max; index += 1) {
    if (beforeLines[index] !== afterLines[index]) {
      return {
        line: index + 1,
        before: (beforeLines[index] || "").slice(0, 160),
        after: (afterLines[index] || "").slice(0, 160)
      };
    }
  }
  return null;
}

// A revision is mechanical only when every changed artifact is mechanical.
function classifySet(entries) {
  const classified = entries.map(entry => ({
    file: entry.file,
    ...classify(entry.previous, entry.current, entry.file)
  }));
  const semantic = classified.filter(item => item.class === "semantic");
  return {
    class: semantic.length ? "semantic" : "mechanical",
    files: classified,
    semantic_files: semantic.map(item => item.file)
  };
}

module.exports = { meaningDigest, classify, classifySet };
