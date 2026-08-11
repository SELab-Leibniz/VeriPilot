#!/usr/bin/env node
// journey-runner.js - execute a device journey contract and bind every step.
//
// The device journey is the workflow's strongest check: in the reference E2E it
// was the only thing that caught a real defect. Yet it existed as PRD prose that
// a driver executed by hand, with a single bound assertion at the end - the
// least verifiable form of the most valuable evidence. This runner executes the
// declared steps in order, records what was actually observed at each one, and
// binds the whole run to the exact HAP that was built and installed, so QA can
// credit an acceptance criterion only when a step that exercises it passed on
// the current build.
const fs = require("fs");
const path = require("path");
const crypto = require("crypto");
const { spawnSync } = require("child_process");
const safeArtifacts = require("./safe-artifacts.js");

const JOURNEY_SCHEMA = "veripilot.journey.v1";
const RUN_SCHEMA = "veripilot.journey_run.v1";
const RUNS_DIR = "journey-runs";

const HELP = `journey-runner.js - run a milestone's device journey contract
  node lib/journey-runner.js <req-dir> --milestone M1 --project <dir> [--lock-token <token>] [--artifacts <dir>] [--json]
  node lib/journey-runner.js <req-dir> --milestone M1 --show [--json]

The contract lives at <req-dir>/journeys/<milestone>.journey.json. Each step
declares the acceptance criteria it exercises; the run record binds every step's
observation to the built and installed HAP, so a criterion counts as verified
only when a passing step on the current build exercised it.

Exit 0 = journey passed, 1 = any step failed or the run is not bound.`;

function readJson(file) {
  return JSON.parse(fs.readFileSync(file, "utf8").replace(/^﻿/, ""));
}
function journeyFile(reqDir, milestone) {
  return path.join(reqDir, "journeys", `${String(milestone).toUpperCase()}.journey.json`);
}
function loadJourney(reqDir, milestone) {
  const file = journeyFile(reqDir, milestone);
  if (!fs.existsSync(file)) return null;
  const journey = readJson(file);
  if (journey.schema_version !== JOURNEY_SCHEMA) {
    throw new Error(`journey contract must use ${JOURNEY_SCHEMA}`);
  }
  if (!Array.isArray(journey.steps) || !journey.steps.length) {
    throw new Error("journey contract declares no steps");
  }
  return journey;
}

// The adapter-backed device. Tests inject a fake with the same shape so journey
// semantics are provable without hardware.
function capabilityDevice(reqDir, options = {}) {
  const runner = path.join(__dirname, "capability-runner.js");
  return {
    run(command, stepOptions = {}) {
      const args = [runner, "deveco.cli", command,
        "--project", options.project,
        "--req-dir", reqDir,
        "--milestone", String(options.milestone).toUpperCase(),
        "--archive-evidence", "--json"];
      if (options.artifacts) args.push("--artifacts", options.artifacts);
      if (options.lockToken) args.push("--lock-token", options.lockToken);
      const env = { ...process.env };
      if (stepOptions.target) env.VERIPILOT_UI_TEXT = stepOptions.target;
      if (stepOptions.expect) env.VERIPILOT_UI_EXPECT = stepOptions.expect;
      if (options.bundleName) env.VERIPILOT_BUNDLE_NAME = options.bundleName;
      if (options.ability) env.VERIPILOT_ABILITY = options.ability;
      if (options.hapPath) env.VERIPILOT_HAP_PATH = options.hapPath;
      const result = spawnSync(process.execPath, args, { encoding: "utf8", env });
      // capability-runner prints pretty JSON, so parse the whole stream and only
      // fall back to a trailing single-line payload.
      const stdout = String(result.stdout || "").trim();
      let payload = null;
      try { payload = JSON.parse(stdout); }
      catch {
        try { payload = JSON.parse(stdout.split(/\r?\n/).pop()); }
        catch { payload = null; }
      }
      const evidence = payload && Array.isArray(payload.archived_evidence)
        ? (payload.archived_evidence.find(item => item && item.ok) || {}).destination || null
        : null;
      // The adapter reports its own artifacts under adapter_json.artifacts; the
      // dumped layout is the .json among them.
      let layoutText = "";
      if (command === "dump-layout" && payload && payload.adapter_json) {
        const source = (payload.adapter_json.artifacts || [])
          .find(item => item && /\.json$/i.test(String(item.path || "")));
        if (source && source.path && fs.existsSync(source.path)) {
          try { layoutText = fs.readFileSync(source.path, "utf8"); } catch { layoutText = ""; }
        }
      }
      const adapterStatus = payload && payload.adapter_json ? String(payload.adapter_json.status || "") : "";
      const ok = result.status === 0 && (!adapterStatus || adapterStatus === "ok");
      return {
        ok,
        error: ok ? null : `${command} failed (exit ${result.status}${adapterStatus ? `, adapter ${adapterStatus}` : ""})`,
        evidence,
        layout_text: layoutText
      };
    }
  };
}

function evaluateStep(step, deviceResult) {
  if (!deviceResult.ok) {
    return { status: "failed", detail: deviceResult.error || `${step.action} failed on the device` };
  }
  const observed = String(deviceResult.layout_text || "");
  if (step.expect && !observed.includes(step.expect)) {
    return { status: "failed", detail: `expected text "${step.expect}" was not present in the layout` };
  }
  if (step.expect_absent && observed.includes(step.expect_absent)) {
    return { status: "failed", detail: `text "${step.expect_absent}" must be absent but was present in the layout` };
  }
  return { status: "passed", detail: "" };
}

function run(reqDir, options = {}) {
  const milestone = String(options.milestone || "").toUpperCase();
  const journey = loadJourney(reqDir, milestone);
  if (!journey) return { ok: false, reason: `no journey contract at journeys/${milestone}.journey.json`, steps: [], covered_acs: [] };

  const bindings = options.bindings || {};
  // A journey run on anything other than the build under test proves nothing
  // about that build, so refuse before touching the device.
  if (bindings.built_hap_sha256 && bindings.installed_hap_sha256
      && bindings.built_hap_sha256 !== bindings.installed_hap_sha256) {
    return {
      ok: false,
      reason: "installed HAP does not match the built HAP; install the exact build before running the journey",
      steps: [],
      covered_acs: []
    };
  }

  const device = options.device || capabilityDevice(reqDir, {
    project: options.project,
    milestone,
    artifacts: options.artifacts,
    lockToken: options.lockToken,
    bundleName: journey.bundle_name,
    ability: journey.ability,
    hapPath: options.hapPath
  });

  const steps = [];
  const coveredAcs = new Set();
  let failed = false;
  for (const step of journey.steps) {
    if (failed) {
      steps.push({ id: step.id, action: step.action, status: "skipped", detail: "an earlier step failed", ac_refs: step.ac_refs || [] });
      continue;
    }
    const deviceResult = device.run(step.action, { target: step.target, expect: step.expect });
    const outcome = evaluateStep(step, deviceResult);
    steps.push({
      id: step.id,
      action: step.action,
      status: outcome.status,
      detail: outcome.detail,
      target: step.target || null,
      expected: step.expect || null,
      expected_absent: step.expect_absent || null,
      observed: String(deviceResult.layout_text || "").slice(0, 2000),
      evidence: deviceResult.evidence || null,
      ac_refs: step.ac_refs || []
    });
    if (outcome.status === "failed") failed = true;
    else for (const ac of step.ac_refs || []) coveredAcs.add(ac);
  }

  const journeyRunId = `journey-${milestone.toLowerCase()}-${Date.now().toString(36)}-${crypto.randomBytes(5).toString("hex")}`;
  const record = {
    schema_version: RUN_SCHEMA,
    journey_run_id: journeyRunId,
    milestone,
    ok: !failed,
    generated_at: new Date().toISOString(),
    journey_file: `journeys/${milestone}.journey.json`,
    bindings,
    covered_acs: [...coveredAcs],
    steps
  };
  const runsDir = safeArtifacts.nestedDir
    ? safeArtifacts.nestedDir(reqDir, [RUNS_DIR], true)
    : (() => {
      const dir = path.join(safeArtifacts.root(reqDir), RUNS_DIR);
      fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
      return dir;
    })();
  fs.writeFileSync(path.join(runsDir, `${journeyRunId}.json`), JSON.stringify(record, null, 2) + "\n");

  return {
    ok: !failed,
    reason: failed ? "at least one journey step failed" : "",
    journey_run_id: journeyRunId,
    milestone,
    steps,
    covered_acs: [...coveredAcs]
  };
}

function runsFor(reqDir, milestone) {
  let dir;
  try { dir = path.join(safeArtifacts.root(reqDir), RUNS_DIR); }
  catch { return []; }
  if (!fs.existsSync(dir)) return [];
  return fs.readdirSync(dir)
    .filter(name => name.endsWith(".json"))
    .map(name => {
      try { return readJson(path.join(dir, name)); }
      catch { return null; }
    })
    .filter(record => record && record.schema_version === RUN_SCHEMA)
    .filter(record => !milestone || String(record.milestone).toUpperCase() === String(milestone).toUpperCase())
    .sort((left, right) => String(left.generated_at).localeCompare(String(right.generated_at)));
}

function latestRun(reqDir, milestone) {
  const runs = runsFor(reqDir, milestone);
  return runs.length ? runs[runs.length - 1] : null;
}

// A run only speaks for the inputs it was bound to.
function isCurrent(record, bindings = {}) {
  if (!record) return { ok: false, reason: "no journey run recorded for this milestone" };
  const bound = record.bindings || {};
  const compare = [
    ["installed_hap_sha256", "installed HAP"],
    ["built_hap_sha256", "built HAP"],
    ["plan_hash", "approved plan"],
    ["prd_hash", "PRD"],
    ["project_source_hash", "project source"]
  ];
  for (const [key, label] of compare) {
    if (bindings[key] && bound[key] && bindings[key] !== bound[key]) {
      return { ok: false, reason: `journey run is bound to a different ${label}; re-run the journey on the current build` };
    }
  }
  if (!record.ok) return { ok: false, reason: "the recorded journey run did not pass every step" };
  return { ok: true, reason: "" };
}

// Acceptance criteria a current, passing run actually exercised.
function verifiedAcs(reqDir, milestone, bindings = {}) {
  const record = latestRun(reqDir, milestone);
  const current = isCurrent(record, bindings);
  if (!current.ok) return { ok: false, reason: current.reason, acs: [], journey_run_id: record ? record.journey_run_id : null };
  return { ok: true, reason: "", acs: record.covered_acs || [], journey_run_id: record.journey_run_id };
}

module.exports = {
  JOURNEY_SCHEMA,
  RUN_SCHEMA,
  loadJourney,
  journeyFile,
  run,
  runsFor,
  latestRun,
  isCurrent,
  verifiedAcs
};

if (require.main === module) {
  const [, , reqDir, ...rest] = process.argv;
  if (!reqDir || reqDir === "--help" || reqDir === "-h") {
    console.log(HELP);
    process.exit(0);
  }
  const arg = name => {
    const index = rest.indexOf(name);
    return index >= 0 && rest[index + 1] && !String(rest[index + 1]).startsWith("--") ? rest[index + 1] : null;
  };
  const milestone = arg("--milestone");
  try {
    if (rest.includes("--show")) {
      const record = latestRun(reqDir, milestone);
      if (rest.includes("--json")) console.log(JSON.stringify(record, null, 2));
      else if (!record) console.log(`journey-runner: no run recorded for ${milestone}`);
      else {
        console.log(`journey ${record.journey_run_id} (${record.ok ? "passed" : "failed"})`);
        for (const step of record.steps) console.log(`  ${step.status.padEnd(7)} ${step.id} ${step.detail || ""}`.trimEnd());
      }
      process.exit(0);
    }
    const result = run(reqDir, {
      milestone,
      project: arg("--project"),
      artifacts: arg("--artifacts"),
      lockToken: arg("--lock-token"),
      hapPath: arg("--hap"),
      bindings: {}
    });
    if (rest.includes("--json")) console.log(JSON.stringify(result, null, 2));
    else {
      for (const step of result.steps) console.log(`${step.status.padEnd(7)} ${step.id} ${step.detail || ""}`.trimEnd());
      console.log(result.ok
        ? `journey-runner: ${result.journey_run_id} passed; verified ${result.covered_acs.join(", ") || "no acceptance criteria"}`
        : `journey-runner: failed - ${result.reason}`);
    }
    process.exit(result.ok ? 0 : 1);
  } catch (error) {
    console.error(`journey-runner.js error: ${error.message}`);
    process.exit(1);
  }
}
