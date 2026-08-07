# Precise HAP Install + conflicts_with Admission Blocking

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** (1) An adapter `install` command that installs an exact, named HAP with hash evidence (spec: 安装、运行…证据必须绑定实际安装并执行的精确构建产物哈希) instead of `run`'s rebuild+uninstall; (2) unresolved `conflicts_with` relations block build readiness for affected milestones (spec: 当前冲突检查缺口).

**Architecture:** `install` follows the aa-start/aa-stop pattern in `adapters/deveco-cli` (`runHdc` + `writeLog` + `result()`), reporting `installed_hap: {path, sha256}` for QA binding. Conflicts blocking lands in `lib/pilot-readiness.js` build phase using the already-loaded `relationCheck.graph`; a `conflicts_with` edge is "resolved" when it carries a non-empty `resolution` string in relations.json.

**Tech Stack:** Node.js CommonJS, no new deps.

## Global Constraints

- `hdc install` can exit 0 while printing failure text — treat output matching /fail/i as failure.
- HAP path via `VERIPILOT_HAP_PATH`: must exist, be a regular non-symlink file, end in `.hap`.
- Conflict blocking is per affected milestone (edges touching the current milestone or its contained SRs), matching "受影响计划…不能视为就绪".
- `npm test` green after each task.

---

### Task 1: adapter `install` command

**Files:** `adapters/deveco-cli/bin/deveco-cli-adapter.js` (new `cmdInstall` near cmdAaStart; dispatch/usage/hdc availability list), `adapters/deveco-cli/veripilot.capability.json` (install entry: side_effects `["device_io","write_artifacts"]`, evidence `["verify_output"]`). Test: `tests/deveco-cli-adapter-test.js` — fake hdc handling `["install","-r",<path>]` (+ FAKE_INSTALL_FAILS printing `[Fail]AppMod finish` with exit 0).

- [ ] Failing tests: success → status ok, `installed_hap.sha256` = sha256 of fixture hap, install.log exists; textual failure (exit 0 + `[Fail]`) → status failed, exit 1; missing/兔 symlink/non-hap path → blocked exit 2.
- [ ] Implement `cmdInstall`:

```js
function cmdInstall(rest) {
  const artifacts = artifactsDirectory(rest);
  const d = detect();
  const hapPath = process.env.VERIPILOT_HAP_PATH;
  if (!hapPath) print(result("blocked", { errors: ["VERIPILOT_HAP_PATH is required for install."] }), 2);
  let stat = null;
  try { stat = fs.lstatSync(hapPath); } catch {}
  if (!stat || !stat.isFile() || stat.isSymbolicLink() || !/\.hap$/i.test(hapPath)) {
    print(result("blocked", { errors: ["VERIPILOT_HAP_PATH must be an existing regular .hap file."] }), 2);
  }
  const fingerprint = fileFingerprint(hapPath);
  const r = runHdc(d, ["install", "-r", hapPath], { timeoutMs: Number(process.env.VERIPILOT_INSTALL_TIMEOUT_MS || 120000) });
  const textualFailure = /fail/i.test(`${r.stdout || ""}\n${r.stderr || ""}`);
  const ok = r.status === 0 && !textualFailure;
  const logFile = writeLog(artifacts, "install.log", commandLog(`hdc install -r ${hapPath}`, r));
  print(result(ok ? "ok" : r.status === 0 ? "failed" : hdcResultStatus([r]), {
    artifacts: [{ type: "verify_output", path: logFile }],
    installed_hap: { path: hapPath, sha256: fingerprint.sha256 },
    errors: ok ? [] : ["hdc install failed."]
  }), ok ? 0 : 1);
}
```

- [ ] `npm test`; commit `feat(deveco-cli): install exact HAP with hash evidence`.

### Task 2: conflicts_with blocks build readiness

**Files:** `lib/pilot-readiness.js` (build phase, after the relations validity check), `lib/pilot-relations.js` (HELP text: resolution semantics). Test: new function in `tests/plan-binding-test.js`? No — readiness owns it; add `tests/plan-binding-test.js` is wrong home; extend `tests/qa-state-integrity-test.js`? Prefer a focused addition to `tests/plan-binding-test.js` only if readiness fixtures exist there — otherwise a minimal new CLI-level test in `tests/plan-binding-test.js` using the existing todo fixture (it already builds approved request dirs) calling `pilot-readiness.js --phase build --milestone M1 --json` and asserting the conflicts item. Reuse `writeApprovableFixture` + derive + approve, then inject a conflicts_with edge.

- [ ] Failing test: approved fixture + relations.json gains `{from:"M2",to:"M1",type:"conflicts_with",strength:"hard",reason:"shared cart store"}` (then re-approve to satisfy binding) → readiness build/M1 JSON has missing item `relations conflicts_with`; adding `resolution: "user approved sequential edit"` to the edge (and re-approving) clears it.
- [ ] Implement in build phase after `if (relationCheck && !relationCheck.ok) ...`:

```js
    if (relationCheck && relationCheck.ok) {
      const info = pilotRelations.milestoneInfoFromGraph(relationCheck.graph);
      const mine = new Set([milestone, ...(((info[milestone] || {}).contains_srs) || [])]);
      const unresolved = (relationCheck.graph.edges || []).filter(edge => edge.type === "conflicts_with"
        && !String(edge.resolution || "").trim()
        && (mine.has(edge.from) || mine.has(edge.to)));
      if (unresolved.length) {
        addMissing(out, "relations conflicts_with",
          `unresolved conflicts_with affecting ${milestone}: ${unresolved.map(edge => `${edge.from} -> ${edge.to}`).join("; ")}`,
          "resolve the conflict in plan_loop (revise the plan/relations or record the approved handling in the edge's resolution field) before build");
      }
    }
```

(check `pilotRelations` import + `relationCheck.graph` availability at that point; wire whatever name readiness actually holds the graph under). Update pilot-relations HELP conflicts_with line: "hard contradiction/risk marker; edges without a non-empty `resolution` block build readiness for affected milestones".
- [ ] `npm test`; commit `feat: unresolved conflicts_with relations block build readiness`.
