#!/usr/bin/env node
// plan-binding.js - shared joint approval binding hashes for PilotPlan.md, SR.md, and relations.json.
// Hash format is byte-identical to pilot-check.js: sha256 of the UTF-8 text with a
// leading BOM stripped, hex, first 16 characters.
const fs = require("fs");
const path = require("path");
const crypto = require("crypto");

const SCHEMA_V1 = "veripilot.plan_approval.v1";
const SCHEMA_V2 = "veripilot.plan_approval.v2";

function hashText(text) {
  return crypto.createHash("sha256").update(String(text).replace(/^\uFEFF/, "")).digest("hex").slice(0, 16);
}

function hashFileIfExists(reqDir, name) {
  const file = path.join(reqDir, name);
  if (!fs.existsSync(file)) return null;
  return hashText(fs.readFileSync(file, "utf8"));
}

function computeBinding(reqDir) {
  return {
    plan_hash: hashFileIfExists(reqDir, "PilotPlan.md"),
    sr_hash: hashFileIfExists(reqDir, "SR.md"),
    relations_hash: hashFileIfExists(reqDir, "relations.json")
  };
}

module.exports = { computeBinding, hashText, SCHEMA_V1, SCHEMA_V2 };
