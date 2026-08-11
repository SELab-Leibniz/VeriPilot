#!/usr/bin/env node
// loop-preflight.js - deterministic checks that must pass before machine review.
//
// Machine review is the expensive gate: four agents reading a whole document
// set. Running it before the cheap deterministic checks wastes those rounds and,
// worse, produces an approval bound to an artifact that a later gate rejects on
// format grounds. Every check here is reproducible and model-free, so a loop can
// only enter review once its artifacts are already deterministically valid.
const fs = require("fs");
const path = require("path");
const { spawnSync } = require("child_process");

const irIntegrity = require("./ir-integrity.js");
const pilotRelations = require("./pilot-relations.js");
const evidenceAnchors = require("./evidence-anchors.js");
const kitMapIntegrity = require("./kit-map-integrity.js");

const HELP = `loop-preflight.js - deterministic checks required before machine review
  node lib/loop-preflight.js <req-dir> --loop <IR_generation_loop|plan_loop|selection_loop|contract_loop> [--json]

Runs only reproducible, model-free checks for the loop's artifacts. pilot-review
refuses to start or iterate a machine review while any of these fail, so review
rounds are never spent on defects a deterministic checker already knows about.

Exit 0 = all checks pass, 1 = any failure.`;

const LOOPS = ["IR_generation_loop", "plan_loop", "selection_loop", "contract_loop"];

function readIfExists(file) {
  try { return fs.readFileSync(file, "utf8").replace(/^﻿/, ""); }
  catch { return null; }
}

function runNode(args) {
  const result = spawnSync(process.execPath, args, { encoding: "utf8" });
  return {
    ok: result.status === 0,
    output: `${result.stdout || ""}${result.stderr || ""}`.trim()
  };
}

function firstFailingLines(output, limit = 3) {
  const lines = String(output || "").split(/\r?\n/).filter(line => /^FAIL\b/.test(line.trim()));
  return (lines.length ? lines : String(output || "").split(/\r?\n/).filter(Boolean).slice(-limit))
    .slice(0, limit)
    .join("; ");
}

function plannedSrIds(reqDir) {
  const plan = readIfExists(path.join(reqDir, "PilotPlan.md"));
  if (!plan) return [];
  const milestones = pilotRelations.parseMilestones
    ? pilotRelations.parseMilestones(plan)
    : null;
  if (milestones) {
    return [...new Set(Object.values(milestones).flatMap(info => info.contains_srs && info.contains_srs.length
      ? info.contains_srs
      : info.srs || []))];
  }
  return [...new Set([...plan.matchAll(/\bSR-\d+\b/g)].map(match => match[0]))];
}

// A check blocks review only when a later gate enforces the same rule: failing
// early is then strictly cheaper than failing after approval. Guidance that no
// downstream gate enforces is reported as advisory so it informs the author
// without turning heuristics into hard gates.
function check(name, ok, detail, fix, severity = "blocking") {
  return { name, ok: Boolean(ok), detail: detail || "", fix: fix || "", severity };
}
function advisory(name, ok, detail, fix) {
  return check(name, ok, detail, fix, "advisory");
}

function irChecks(reqDir) {
  const ir = readIfExists(path.join(reqDir, "IR.md"));
  if (ir === null) {
    return [check("IR.md exists", false, "IR.md is missing", "write IR.md before machine review")];
  }
  const structure = irIntegrity.validateIr(ir);
  const coverage = runNode([path.join(__dirname, "ir-coverage.js"), reqDir]);
  return [
    check("IR structural sections", structure.ok, structure.missing.join(", "),
      "add the missing IR sections; numbered chapter headings are accepted"),
    advisory("IR product coverage", coverage.ok, firstFailingLines(coverage.output),
      "run node lib/ir-coverage.js <req-dir> and close the reported coverage gaps")
  ];
}

function planChecks(reqDir) {
  const consistency = runNode([path.join(__dirname, "pilot-check.js"), reqDir, "--plan-only"]);
  const graph = pilotRelations.validateGraph(pilotRelations.loadGraph(reqDir), reqDir);
  return [
    check("plan consistency", consistency.ok, firstFailingLines(consistency.output),
      "run node lib/pilot-check.js <req-dir> and fix the failing consistency checks"),
    check("relations graph valid", graph.ok, graph.errors.join("; "),
      "fix relations.json so every planned SR has exactly one owning milestone and dependencies are acyclic")
  ];
}

function selectionChecks(reqDir) {
  const kitMap = readIfExists(path.join(reqDir, "kit-map.md"));
  if (kitMap === null) {
    return [check("kit-map.md exists", false, "kit-map.md is missing",
      "run selection and record kit-map.md before machine review")];
  }
  const srs = plannedSrIds(reqDir);
  const missing = kitMapIntegrity.missingSrs(kitMap, srs);
  return [
    check("kit-map covers planned SRs", srs.length > 0 && missing.length === 0,
      missing.length ? `missing Selected/Confidence/References for ${missing.join(", ")}` : "",
      "give every planned SR a '## SR-x' section with **Selected**, **Confidence**, and **References** lines")
  ];
}

function contractChecks(reqDir) {
  const prd = readIfExists(path.join(reqDir, "PRD.md"));
  if (prd === null) {
    return [check("PRD.md exists", false, "PRD.md is missing", "write PRD.md before machine review")];
  }
  const contract = runNode([path.join(__dirname, "contract-check.js"), reqDir]);
  const anchors = evidenceAnchors.inspectPrd(prd);
  return [
    check("PRD contract structure", contract.ok, firstFailingLines(contract.output),
      "run node lib/contract-check.js <req-dir> and fix the four contract elements"),
    check("PRD evidence anchor format", anchors.ok, anchors.reason,
      `declare acceptance anchors matching ${evidenceAnchors.ANCHOR_SOURCE} and repeat them in the mapped source files`)
  ];
}

const CHECKS_BY_LOOP = {
  IR_generation_loop: irChecks,
  plan_loop: planChecks,
  selection_loop: selectionChecks,
  contract_loop: contractChecks
};

function inspect(reqDir, loop) {
  if (!LOOPS.includes(loop)) throw new Error(`unknown loop: ${loop}`);
  const checks = CHECKS_BY_LOOP[loop](reqDir);
  const failures = checks.filter(item => !item.ok && item.severity === "blocking").map(item => item.name);
  const warnings = checks.filter(item => !item.ok && item.severity === "advisory").map(item => item.name);
  return { ok: failures.length === 0, loop, checks, failures, warnings };
}

function failureSummary(result) {
  return result.checks
    .filter(item => !item.ok && item.severity === "blocking")
    .map(item => `${item.name}${item.detail ? ` (${item.detail})` : ""} -> ${item.fix}`)
    .join("; ");
}

module.exports = { LOOPS, inspect, failureSummary };

if (require.main === module) {
  const [, , reqDir, ...rest] = process.argv;
  if (!reqDir || reqDir === "--help" || reqDir === "-h") {
    console.log(HELP);
    process.exit(0);
  }
  const loopIndex = rest.indexOf("--loop");
  const loop = loopIndex >= 0 ? rest[loopIndex + 1] : null;
  try {
    const result = inspect(reqDir, loop);
    if (rest.includes("--json")) {
      console.log(JSON.stringify(result, null, 2));
    } else {
      for (const item of result.checks) {
        const label = item.ok ? "PASS" : item.severity === "advisory" ? "WARN" : "FAIL";
        console.log(`${label} ${item.name}${item.detail ? `  [${item.detail}]` : ""}`);
      }
      console.log(result.ok ? "loop-preflight: ALL PASS" : `loop-preflight: ${result.failures.length} FAIL`);
    }
    process.exit(result.ok ? 0 : 1);
  } catch (error) {
    console.error(`loop-preflight.js error: ${error.message}`);
    process.exit(1);
  }
}
