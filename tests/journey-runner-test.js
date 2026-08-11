#!/usr/bin/env node
const assert = require("assert");
const fs = require("fs");
const os = require("os");
const path = require("path");

const journeyRunner = require("../lib/journey-runner.js");

function tempDir(name) { return fs.mkdtempSync(path.join(os.tmpdir(), `${name}-`)); }
function write(file, text) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, text);
}
function writeJson(file, value) { write(file, JSON.stringify(value, null, 2) + "\n"); }

const JOURNEY = {
  schema_version: "veripilot.journey.v1",
  milestone: "M1",
  bundle_name: "com.example.todolist",
  ability: "EntryAbility",
  steps: [
    { id: "launch", action: "aa-start", ac_refs: [] },
    { id: "seed", action: "dump-layout", expect: "5 open · 0 done", expect_absent: "Clear Completed", ac_refs: ["AC-2.1", "AC-1.3"] },
    { id: "toggle", action: "click-by-layout", target: "Morning Exercise", ac_refs: [] },
    { id: "after-toggle", action: "dump-layout", expect: "4 open · 1 done", ac_refs: ["AC-2.2"] },
    { id: "shot", action: "screenshot", ac_refs: [] }
  ]
};

// A fake device whose layout advances as the journey clicks through it.
function fakeDevice(overrides = {}) {
  const layouts = overrides.layouts || [
    "5 open · 0 done | Morning Exercise | Prepare Breakfast",
    "4 open · 1 done | Clear Completed | Morning Exercise"
  ];
  let index = 0;
  return {
    calls: [],
    run(command, options = {}) {
      this.calls.push({ command, ...options });
      if (command === "dump-layout") {
        const text = layouts[Math.min(index, layouts.length - 1)];
        return { ok: true, layout_text: text, evidence: `artifacts/m1-layout-${this.calls.length}.json` };
      }
      if (command === "click-by-layout") {
        index += 1;
        return { ok: true, evidence: `artifacts/m1-click-${this.calls.length}.log` };
      }
      if (command === "screenshot") return { ok: true, evidence: `artifacts/m1-screenshot-${this.calls.length}.jpeg` };
      if (overrides.failCommand === command) return { ok: false, error: `${command} failed on device` };
      return { ok: true, evidence: `artifacts/m1-${command}-${this.calls.length}.log` };
    }
  };
}

function fixture(journey = JOURNEY) {
  const dir = tempDir("journey");
  writeJson(path.join(dir, "journeys", "M1.journey.json"), journey);
  return dir;
}

const BINDINGS = { built_hap_sha256: "a".repeat(64), installed_hap_sha256: "a".repeat(64), plan_hash: "plan01", prd_hash: "prd01" };

function testPassingJourneyRecordsEveryStepAndBindsAcs() {
  const dir = fixture();
  const device = fakeDevice();
  const result = journeyRunner.run(dir, { milestone: "M1", device, bindings: BINDINGS });
  assert.strictEqual(result.ok, true, JSON.stringify(result.steps, null, 1));
  assert.strictEqual(result.steps.length, 5);
  assert.ok(result.steps.every(step => step.status === "passed"), JSON.stringify(result.steps));
  assert.deepStrictEqual([...result.covered_acs].sort(), ["AC-1.3", "AC-2.1", "AC-2.2"]);

  const runFile = path.join(dir, "artifacts", "journey-runs", `${result.journey_run_id}.json`);
  const record = JSON.parse(fs.readFileSync(runFile, "utf8"));
  assert.strictEqual(record.schema_version, "veripilot.journey_run.v1");
  assert.strictEqual(record.bindings.installed_hap_sha256, BINDINGS.installed_hap_sha256);
  assert.strictEqual(record.steps[1].expected, "5 open · 0 done");
  assert.ok(record.steps[1].observed.includes("5 open · 0 done"), record.steps[1].observed);
  console.log("PASS testPassingJourneyRecordsEveryStepAndBindsAcs");
}

function testMismatchedExpectationFailsThatStepAndTheRun() {
  const dir = fixture();
  // The device never shows the expected post-toggle counter.
  const device = fakeDevice({ layouts: ["5 open · 0 done | Morning Exercise", "5 open · 0 done | Morning Exercise"] });
  const result = journeyRunner.run(dir, { milestone: "M1", device, bindings: BINDINGS });
  assert.strictEqual(result.ok, false, "a mismatched expectation must fail the run");
  const failed = result.steps.find(step => step.id === "after-toggle");
  assert.strictEqual(failed.status, "failed");
  assert.ok(!result.covered_acs.includes("AC-2.2"), "a failed step credits no acceptance criterion");
  assert.ok(result.covered_acs.includes("AC-2.1"), "criteria proven before the failure stay credited");
  console.log("PASS testMismatchedExpectationFailsThatStepAndTheRun");
}

function testExpectAbsentCatchesAControlThatShouldBeHidden() {
  const dir = fixture();
  // Clear Completed is visible at seed time, which violates expect_absent.
  const device = fakeDevice({ layouts: ["5 open · 0 done | Clear Completed", "4 open · 1 done | Clear Completed"] });
  const result = journeyRunner.run(dir, { milestone: "M1", device, bindings: BINDINGS });
  assert.strictEqual(result.ok, false);
  const seed = result.steps.find(step => step.id === "seed");
  assert.strictEqual(seed.status, "failed");
  assert.ok(/absent/i.test(seed.detail), seed.detail);
  console.log("PASS testExpectAbsentCatchesAControlThatShouldBeHidden");
}

function testDeviceCommandFailureStopsTheRun() {
  const dir = fixture();
  const device = fakeDevice({ failCommand: "aa-start" });
  const result = journeyRunner.run(dir, { milestone: "M1", device, bindings: BINDINGS });
  assert.strictEqual(result.ok, false);
  assert.strictEqual(result.steps[0].status, "failed");
  assert.ok(result.steps.slice(1).every(step => step.status === "skipped"),
    "steps after a device failure are skipped, never assumed");
  console.log("PASS testDeviceCommandFailureStopsTheRun");
}

function testRunBoundToADifferentHapIsStale() {
  const dir = fixture();
  const device = fakeDevice();
  const result = journeyRunner.run(dir, { milestone: "M1", device, bindings: BINDINGS });
  const current = journeyRunner.latestRun(dir, "M1");
  assert.strictEqual(current.journey_run_id, result.journey_run_id);
  assert.strictEqual(journeyRunner.isCurrent(current, BINDINGS).ok, true);

  const rebuilt = { ...BINDINGS, installed_hap_sha256: "b".repeat(64) };
  const staleCheck = journeyRunner.isCurrent(current, rebuilt);
  assert.strictEqual(staleCheck.ok, false, "a run bound to an older HAP must not count as current");
  assert.ok(/hap/i.test(staleCheck.reason), staleCheck.reason);
  console.log("PASS testRunBoundToADifferentHapIsStale");
}

function testInstalledHapMustMatchTheBuiltHap() {
  const dir = fixture();
  const device = fakeDevice();
  const result = journeyRunner.run(dir, {
    milestone: "M1",
    device,
    bindings: { ...BINDINGS, installed_hap_sha256: "c".repeat(64) }
  });
  assert.strictEqual(result.ok, false, "a journey on a HAP that is not the built one proves nothing");
  assert.ok(/built/i.test(result.reason || ""), result.reason);
  console.log("PASS testInstalledHapMustMatchTheBuiltHap");
}

testPassingJourneyRecordsEveryStepAndBindsAcs();
testMismatchedExpectationFailsThatStepAndTheRun();
testExpectAbsentCatchesAControlThatShouldBeHidden();
testDeviceCommandFailureStopsTheRun();
testRunBoundToADifferentHapIsStale();
testInstalledHapMustMatchTheBuiltHap();
console.log("journey-runner-test: 6 PASS");
