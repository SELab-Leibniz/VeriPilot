#!/usr/bin/env node
const assert = require("assert");
const crypto = require("crypto");
const fs = require("fs");
const os = require("os");
const path = require("path");
const planBinding = require("../lib/plan-binding.js");

function tempDir(name) { return fs.mkdtempSync(path.join(os.tmpdir(), `${name}-`)); }
function refHash(text) {
  return crypto.createHash("sha256").update(String(text).replace(/^\uFEFF/, "")).digest("hex").slice(0, 16);
}

function testComputeBindingHashesAndNulls() {
  const dir = tempDir("plan-binding");
  fs.writeFileSync(path.join(dir, "PilotPlan.md"), "### M1: todo\n- 包含 SR: SR-1\n");
  fs.writeFileSync(path.join(dir, "SR.md"), "﻿## SR-1 todo item add\n");
  let binding = planBinding.computeBinding(dir);
  assert.strictEqual(binding.plan_hash, refHash("### M1: todo\n- 包含 SR: SR-1\n"));
  assert.strictEqual(binding.sr_hash, refHash("## SR-1 todo item add\n"), "BOM must be stripped");
  assert.strictEqual(binding.relations_hash, null, "absent relations.json hashes to null");
  fs.writeFileSync(path.join(dir, "relations.json"), "{\"schema\":\"veripilot.relations.v1\",\"nodes\":[],\"edges\":[]}");
  binding = planBinding.computeBinding(dir);
  assert.strictEqual(binding.relations_hash, refHash("{\"schema\":\"veripilot.relations.v1\",\"nodes\":[],\"edges\":[]}"));
  assert.strictEqual(planBinding.SCHEMA_V1, "veripilot.plan_approval.v1");
  assert.strictEqual(planBinding.SCHEMA_V2, "veripilot.plan_approval.v2");
  console.log("PASS testComputeBindingHashesAndNulls");
}

testComputeBindingHashesAndNulls();
console.log("plan-binding-test: 1 PASS");
