#!/usr/bin/env node
const assert = require("assert");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { spawnSync } = require("child_process");

const root = path.resolve(__dirname, "..");
const changeClass = require("../lib/artifact-change-class.js");

function tempDir(name) { return fs.mkdtempSync(path.join(os.tmpdir(), `${name}-`)); }
function run(args) { return spawnSync(process.execPath, args, { cwd: root, encoding: "utf8" }); }
function write(file, text) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, text);
}

const ACCEPTANCE_BEFORE = [
  "# PRD", "", "## §6. 验收清单", "",
  "### SR-1（runtime-verified）",
  "- AC-1.1: Clearing removes every completed task. // PRDCHECK-SR1-CLEAR",
  ""
].join("\n");

// Same meaning, different bookkeeping: the anchor was renamed to the required
// convention and a scoping parenthetical was appended after the anchor comment.
const ACCEPTANCE_MECHANICAL = [
  "# PRD", "", "## §6. 验收清单", "",
  "### SR-1（runtime-verified）",
  "- AC-1.1: Clearing removes every completed task. // SR1_CLEAR_OK（SR-1 设备界面断言: 3 open · 0 done）",
  ""
].join("\n");

// The acceptance sentence itself changed.
const ACCEPTANCE_SEMANTIC = [
  "# PRD", "", "## §6. 验收清单", "",
  "### SR-1（runtime-verified）",
  "- AC-1.1: Clearing removes every completed task and archives them. // SR1_CLEAR_OK",
  ""
].join("\n");

function testAnchorRenameAndParentheticalAreMechanical() {
  const result = changeClass.classify(ACCEPTANCE_BEFORE, ACCEPTANCE_MECHANICAL, "PRD.md");
  assert.strictEqual(result.class, "mechanical",
    `anchor rename plus scoping parenthetical must be mechanical: ${result.reason}`);
  console.log("PASS testAnchorRenameAndParentheticalAreMechanical");
}

function testAcceptanceSentenceChangeIsSemantic() {
  const result = changeClass.classify(ACCEPTANCE_BEFORE, ACCEPTANCE_SEMANTIC, "PRD.md");
  assert.strictEqual(result.class, "semantic",
    "changing what an acceptance criterion asserts must require full review");
  console.log("PASS testAcceptanceSentenceChangeIsSemantic");
}

function testFormattingOnlyChangesAreMechanical() {
  const before = "| SR | 功能 |\n|---|---|\n| SR-1 | add |\n";
  const after = "| SR   | 功能 |\n| --- | --- |\n| SR-1 |  add  |\n";
  assert.strictEqual(changeClass.classify(before, after, "PRD.md").class, "mechanical");

  const numbered = changeClass.classify("## Product Overview\ntext\n", "## 1. Product Overview\ntext\n", "IR.md");
  assert.strictEqual(numbered.class, "mechanical", "heading numbering is presentation, not meaning");

  const rowAdded = changeClass.classify(before, before + "| SR-2 | persist |\n", "PRD.md");
  assert.strictEqual(rowAdded.class, "semantic", "a new mapping row changes the contract");
  console.log("PASS testFormattingOnlyChangesAreMechanical");
}

function testPermissionAndScopeChangesStaySemantic() {
  const before = "## §4. 权限矩阵\n| SR-1 | 无 | 不新增任何权限 |\n";
  const after = "## §4. 权限矩阵\n| SR-1 | ohos.permission.LOCATION | 新增 |\n";
  assert.strictEqual(changeClass.classify(before, after, "PRD.md").class, "semantic",
    "permission changes must never be classified mechanical");
  console.log("PASS testPermissionAndScopeChangesStaySemantic");
}

function planFixture(dir) {
  write(path.join(dir, "SR.md"), "## SR-1 add todo item\n");
  write(path.join(dir, "PilotPlan.md"), [
    "# PilotPlan", "", "### M1: basics",
    "- 包含 SR: SR-1", "- 依赖: 无", "- 优先级: high", "- 验收摘要: works", ""
  ].join("\n"));
  write(path.join(dir, "kit-map.md"), [
    "## SR-1", "- **Selected**: arkui", "- **Confidence**: high — local UI", "- **References**: recall.json", ""
  ].join("\n"));
  const derived = run(["lib/pilot-relations.js", "derive", dir, "--write"]);
  assert.strictEqual(derived.status, 0, derived.stdout + derived.stderr);
  write(path.join(dir, "artifacts", "granularity-choice.json"), JSON.stringify({
    schema_version: "veripilot.granularity_choice.v1",
    mode: "user",
    selected: "coarse",
    recommended: "coarse",
    confirmed_by: "user"
  }, null, 2) + "\n");
}

function prdFixture(dir, acceptanceLine) {
  write(path.join(dir, "PRD.md"), [
    "# PRD", "", "## §2. 功能与 Kit 映射表", "",
    "| SR | 功能 | Kit(s) | 必须产出的文件 |",
    "|---|---|---|---|",
    "| SR-1 | add | arkui | entry/src/main/ets/viewmodel/DataModel.ets |",
    "", "## §3. 数据结构与键名", "",
    "| 关联 SR | 对象 | 字段/键 | 类型 | 生命周期 | 说明 |",
    "|---|---|---|---|---|---|",
    "| SR-1 | TaskItem | id | number | 内存 | 既有 |",
    "", "## §4. 权限矩阵", "",
    "| 关联 SR | 权限 | 声明 | 运行时 | 说明 |",
    "|---|---|---|---|---|",
    "| SR-1 | 无 | 不新增任何权限 | 不适用 | 零权限 |",
    "", "本里程碑权限结论：无（none）。", "",
    "## §6. 验收清单", "", "### SR-1（runtime-verified）", acceptanceLine, ""
  ].join("\n"));
}

function approveContractReview(dir) {
  const started = run(["lib/pilot-review.js", "start", dir, "--loop", "contract_loop"]);
  assert.strictEqual(started.status, 0, started.stdout + started.stderr);
  const runId = (started.stdout.match(/run=(\S+)/) || [])[1];
  for (const role of ["doc_author", "domain_reviewer", "contract_architect", "critic_verifier"]) {
    const rec = run(["lib/pilot-review.js", "record", dir, "--loop", "contract_loop",
      "--role", role, "--agent", `veripilot-${role.replace(/_/g, "-")}:${runId}:i1`,
      "--verdict", "approve", "--text", `${role} approves the contract`, "--findings", "none"]);
    assert.strictEqual(rec.status, 0, rec.stdout + rec.stderr);
  }
  return runId;
}

function reviewStatus(dir) {
  const result = run(["lib/pilot-review.js", "status", dir, "--loop", "contract_loop", "--json"]);
  return JSON.parse(result.stdout);
}

function testRevalidateRebindsMechanicalChangeWithoutNewReview() {
  const dir = tempDir("change-class-mech");
  planFixture(dir);
  prdFixture(dir, "- AC-1.1: Clearing removes every completed task. // SR1_CLEAR_OK");
  approveContractReview(dir);
  const approved = reviewStatus(dir);
  assert.strictEqual(approved.status, "approved", JSON.stringify(approved.status));

  // Mechanical revision: append a scoping parenthetical after the anchor.
  prdFixture(dir, "- AC-1.1: Clearing removes every completed task. // SR1_CLEAR_OK（SR-1 设备界面断言: 1 open · 0 done）");
  const stale = run(["lib/pilot-review.js", "check", dir, "--loop", "contract_loop", "--json"]);
  assert.ok(/"stale":\s*true/.test(stale.stdout), "the hash change must first read as stale");

  const revalidated = run(["lib/pilot-review.js", "revalidate", dir, "--loop", "contract_loop"]);
  assert.strictEqual(revalidated.status, 0, `mechanical revision should revalidate: ${revalidated.stdout}${revalidated.stderr}`);
  const after = reviewStatus(dir);
  assert.strictEqual(after.status, "approved", "approval survives a mechanical revision");
  assert.strictEqual(after.stale, false, "revalidation re-binds the approval to the new artifact hash");
  assert.ok(after.revalidations && after.revalidations.length >= 1, "revalidation is recorded as provenance");
  assert.strictEqual(after.revalidations[after.revalidations.length - 1].change_class, "mechanical");
  console.log("PASS testRevalidateRebindsMechanicalChangeWithoutNewReview");
}

function testRevalidateRefusesSemanticChange() {
  const dir = tempDir("change-class-sem");
  planFixture(dir);
  prdFixture(dir, "- AC-1.1: Clearing removes every completed task. // SR1_CLEAR_OK");
  approveContractReview(dir);

  prdFixture(dir, "- AC-1.1: Clearing removes completed tasks and archives them. // SR1_CLEAR_OK");
  const revalidated = run(["lib/pilot-review.js", "revalidate", dir, "--loop", "contract_loop"]);
  assert.notStrictEqual(revalidated.status, 0, "a semantic revision must not skip review");
  assert.ok(/semantic/i.test(`${revalidated.stdout}${revalidated.stderr}`),
    `error should name the classification: ${revalidated.stdout}${revalidated.stderr}`);
  const after = reviewStatus(dir);
  assert.strictEqual(after.stale, true, "the approval stays stale until the artifact is re-reviewed");
  console.log("PASS testRevalidateRefusesSemanticChange");
}

testAnchorRenameAndParentheticalAreMechanical();
testAcceptanceSentenceChangeIsSemantic();
testFormattingOnlyChangesAreMechanical();
testPermissionAndScopeChangesStaySemantic();
testRevalidateRebindsMechanicalChangeWithoutNewReview();
testRevalidateRefusesSemanticChange();
console.log("artifact-change-class-test: 6 PASS");
