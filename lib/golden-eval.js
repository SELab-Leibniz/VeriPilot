#!/usr/bin/env node
// golden-eval.js — 选型召回金标回归（productization SR-6）
// 用法: node lib/golden-eval.js [--golden tests/golden-mini.json]
// 退出码: 0 = 全 PASS, 1 = 有 FAIL
const { execFileSync } = require("child_process");
const fs = require("fs");

const HELP = `golden-eval.js — recall-layer golden regression
  node lib/golden-eval.js [--golden <file>]
Asserts each case's expected kit(s) appear in VeriKit route top-K
(and optional validated recipe hit). Exit 0 = all PASS.`;

if (process.argv.includes("--help") || process.argv.includes("-h")) { console.log(HELP); process.exit(0); }
const gIdx = process.argv.indexOf("--golden");
const goldenFile = gIdx >= 0 ? process.argv[gIdx+1] : "tests/golden-mini.json";
const golden = JSON.parse(fs.readFileSync(goldenFile, "utf8"));
const K = golden.top_k || 5;

let fail = 0;
for (const c of golden.cases) {
  let out;
  try {
    out = JSON.parse(execFileSync("node", ["lib/verikit-command.js", "route",
      "--task", c.task, "--top", String(K), "--compose"], { encoding: "utf8", stdio: ["ignore","pipe","ignore"] }));
  } catch (e) { console.log(`FAIL ${c.id} (route CLI error: ${e.message.slice(0,80)})`); fail++; continue; }
  const topNames = (out.top || []).slice(0, K).map(t => t.name);
  const missing = c.expect_in_topk.filter(k => !topNames.includes(k));
  let ok = missing.length === 0, note = missing.length ? `top${K} 缺 ${missing.join(",")}` : "";
  if (ok && c.expect_recipe) {
    const hit = (out.compositions || []).some(r => r.id === c.expect_recipe);
    if (!hit) { ok = false; note = `recipe ${c.expect_recipe} 未命中`; }
  }
  console.log(`${ok ? "PASS" : "FAIL"} ${c.id} ${c.expect_in_topk.join("+")}${note ? "  [" + note + "]" : ""}`);
  if (!ok) fail++;
}
console.log(fail === 0 ? `golden-eval: ALL PASS (${golden.cases.length})` : `golden-eval: ${fail} FAIL`);
process.exit(fail ? 1 : 0);
