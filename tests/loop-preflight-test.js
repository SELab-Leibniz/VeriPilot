#!/usr/bin/env node
const assert = require("assert");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { spawnSync } = require("child_process");

const root = path.resolve(__dirname, "..");
const loopPreflight = require("../lib/loop-preflight.js");
const evidenceAnchors = require("../lib/evidence-anchors.js");
const kitMapIntegrity = require("../lib/kit-map-integrity.js");

function tempDir(name) { return fs.mkdtempSync(path.join(os.tmpdir(), `${name}-`)); }
function run(args) { return spawnSync(process.execPath, args, { cwd: root, encoding: "utf8" }); }
function write(file, text) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, text);
}

function planFixture(dir) {
  write(path.join(dir, "SR.md"), "## SR-1 add todo item\n## SR-2 persist after restart\n");
  write(path.join(dir, "PilotPlan.md"), [
    "# PilotPlan", "", "### M1: basics",
    "- 包含 SR: SR-1, SR-2", "- 依赖: 无", "- 优先级: high", "- 验收摘要: works", ""
  ].join("\n"));
}

function kitMapFixture(dir, srs) {
  write(path.join(dir, "kit-map.md"), srs.map(sr => [
    `## ${sr}`,
    "- **Selected**: arkui",
    "- **Confidence**: high — declarative UI only",
    "- **References**: artifacts/recall.json",
    ""
  ].join("\n")).join("\n"));
}

function prdFixture(dir, anchorStyle) {
  const anchors = anchorStyle === "correct"
    ? ["SR1_ADD_OK", "SR2_PERSIST_OK"]
    : ["PRDCHECK-SR1-ADD", "PRDCHECK-SR2-PERSIST"];
  write(path.join(dir, "PRD.md"), [
    "# PRD", "", "## §2. 功能与 Kit 映射表", "",
    "| SR | 功能 | Kit(s) | 必须产出的文件 |",
    "|---|---|---|---|",
    `| SR-1 | add | arkui | entry/src/main/ets/viewmodel/DataModel.ets （锚点 ${anchors[0]}） |`,
    `| SR-2 | persist | arkui | entry/src/main/ets/pages/ToDoListPage.ets （锚点 ${anchors[1]}） |`,
    "", "## §3. 数据结构与键名", "",
    "| 关联 SR | 对象 | 字段/键 | 类型 | 生命周期 | 说明 |",
    "|---|---|---|---|---|---|",
    "| SR-1 | TaskItem | id | number | 内存 | 既有 |",
    "| SR-2 | TaskItem | done | boolean | 内存 | 既有 |",
    "", "## §4. 权限矩阵", "",
    "| 关联 SR | 权限 | 声明 | 运行时 | 说明 |",
    "|---|---|---|---|---|",
    "| SR-1 | 无 | 不新增任何权限 | 不适用 | 零权限 |",
    "| SR-2 | 无 | 不新增任何权限 | 不适用 | 零权限 |",
    "", "本里程碑权限结论：无（none）。", "",
    "## §6. 验收清单", "",
    "### SR-1（runtime-verified）",
    `- AC-1.1: Adding a task shows it in the list. // ${anchors[0]}`,
    "", "### SR-2（runtime-verified）",
    `- AC-2.1: Tasks survive restart. // ${anchors[1]}`,
    ""
  ].join("\n"));
}

function testEvidenceAnchorRules() {
  assert.deepStrictEqual(evidenceAnchors.extract("see SR1_ADD_OK and SR2_PERSIST_OK"), ["SR1_ADD_OK", "SR2_PERSIST_OK"]);
  assert.deepStrictEqual(evidenceAnchors.extract("no anchors here"), []);
  const wrong = evidenceAnchors.inspectPrd("## §6. 验收清单\n- AC-1.1: text // PRDCHECK-SR1-ADD\n");
  assert.strictEqual(wrong.ok, false, "legacy PRDCHECK anchors must be rejected at contract time");
  assert.ok(/PRDCHECK-SR1-ADD/.test(wrong.reason), wrong.reason);
  const right = evidenceAnchors.inspectPrd("## §6. 验收清单\n- AC-1.1: text // SR1_ADD_OK\n");
  assert.strictEqual(right.ok, true, right.reason);
  assert.deepStrictEqual(right.anchors, ["SR1_ADD_OK"]);
  const none = evidenceAnchors.inspectPrd("## §6. 验收清单\n- AC-1.1: text without any anchor\n");
  assert.strictEqual(none.ok, false, "an acceptance section with no anchor must fail");
  console.log("PASS testEvidenceAnchorRules");
}

function testKitMapIntegritySharedRule() {
  const dir = tempDir("preflight-kitmap");
  kitMapFixture(dir, ["SR-1"]);
  const text = fs.readFileSync(path.join(dir, "kit-map.md"), "utf8");
  assert.strictEqual(kitMapIntegrity.coversSr(text, "SR-1"), true);
  assert.strictEqual(kitMapIntegrity.coversSr(text, "SR-2"), false);
  console.log("PASS testKitMapIntegritySharedRule");
}

function testContractPreflightCatchesAnchorConventionEarly() {
  const dir = tempDir("preflight-contract");
  planFixture(dir);
  kitMapFixture(dir, ["SR-1", "SR-2"]);
  prdFixture(dir, "legacy");
  const bad = loopPreflight.inspect(dir, "contract_loop");
  assert.strictEqual(bad.ok, false, "legacy anchors must fail contract preflight");
  assert.ok(bad.failures.some(name => /anchor/i.test(name)), JSON.stringify(bad.failures));

  prdFixture(dir, "correct");
  const good = loopPreflight.inspect(dir, "contract_loop");
  assert.strictEqual(good.ok, true, `contract preflight should pass: ${JSON.stringify(good.checks)}`);
  console.log("PASS testContractPreflightCatchesAnchorConventionEarly");
}

function testIrCoverageIsAdvisoryNotBlocking() {
  const dir = tempDir("preflight-ir");
  write(path.join(dir, "IR.md"), [
    "# Minimal IR", "",
    "## Product Overview", "A small change.",
    "## User Roles", "One local user.",
    "## Functional Requirements", "Do the thing.",
    "## Information Architecture", "One page.",
    "## Data and Interfaces", "Local only.",
    "## Permission Matrix", "None.",
    "## External Configuration", "None.",
    "## Non-Functional Requirements", "Fast enough.",
    "## Acceptance Criteria", "The thing is done.",
    "## Technical Notes", "Existing framework.",
    "## Change Log", "Initial.", ""
  ].join("\n"));
  const result = loopPreflight.inspect(dir, "IR_generation_loop");
  assert.strictEqual(result.ok, true, `structurally valid IR must not be blocked: ${JSON.stringify(result.failures)}`);
  const coverage = result.checks.find(item => /coverage/i.test(item.name));
  assert.strictEqual(coverage.severity, "advisory",
    "product coverage is guidance no later gate enforces, so it must not block review");

  write(path.join(dir, "IR.md"), "# Broken IR\n\nno required sections at all\n");
  const broken = loopPreflight.inspect(dir, "IR_generation_loop");
  assert.strictEqual(broken.ok, false, "structural gaps are enforced later at confirm, so they must block");
  console.log("PASS testIrCoverageIsAdvisoryNotBlocking");
}

function testPlanAndSelectionPreflight() {
  const dir = tempDir("preflight-plan");
  planFixture(dir);
  const planOk = loopPreflight.inspect(dir, "plan_loop");
  assert.strictEqual(planOk.ok, true, `plan preflight should pass: ${JSON.stringify(planOk.checks)}`);

  const missingKit = loopPreflight.inspect(dir, "selection_loop");
  assert.strictEqual(missingKit.ok, false, "selection preflight needs kit-map coverage");
  kitMapFixture(dir, ["SR-1", "SR-2"]);
  const kitOk = loopPreflight.inspect(dir, "selection_loop");
  assert.strictEqual(kitOk.ok, true, `selection preflight should pass: ${JSON.stringify(kitOk.checks)}`);

  const broken = tempDir("preflight-plan-broken");
  write(path.join(broken, "SR.md"), "## SR-1 only\n");
  write(path.join(broken, "PilotPlan.md"), "# PilotPlan\n\nno milestones here\n");
  const planFail = loopPreflight.inspect(broken, "plan_loop");
  assert.strictEqual(planFail.ok, false, "a plan with no milestones must fail preflight");
  console.log("PASS testPlanAndSelectionPreflight");
}

function testReviewStartRefusesUntilPreflightPasses() {
  const dir = tempDir("preflight-review");
  planFixture(dir);
  kitMapFixture(dir, ["SR-1", "SR-2"]);
  prdFixture(dir, "legacy");
  const blocked = run(["lib/pilot-review.js", "start", dir, "--loop", "contract_loop"]);
  assert.notStrictEqual(blocked.status, 0, `review must refuse to start: ${blocked.stdout}`);
  assert.ok(/preflight/i.test(`${blocked.stdout}${blocked.stderr}`),
    `error should name the preflight: ${blocked.stdout}${blocked.stderr}`);

  prdFixture(dir, "correct");
  const started = run(["lib/pilot-review.js", "start", dir, "--loop", "contract_loop"]);
  assert.strictEqual(started.status, 0, `review should start after preflight passes: ${started.stdout}${started.stderr}`);
  console.log("PASS testReviewStartRefusesUntilPreflightPasses");
}

testEvidenceAnchorRules();
testKitMapIntegritySharedRule();
testContractPreflightCatchesAnchorConventionEarly();
testIrCoverageIsAdvisoryNotBlocking();
testPlanAndSelectionPreflight();
testReviewStartRefusesUntilPreflightPasses();
console.log("loop-preflight-test: 6 PASS");
