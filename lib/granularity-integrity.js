#!/usr/bin/env node
// granularity-integrity.js - validate milestone grouping choice and provenance.
const crypto = require("crypto");
const autoRunIntegrity = require("./auto-run-integrity.js");
const safeArtifacts = require("./safe-artifacts.js");

function hashText(text) {
  return crypto.createHash("sha256").update(String(text).replace(/^\uFEFF/, "")).digest("hex").slice(0, 16);
}
function valueAfterColon(line) {
  const i = line.search(/[:\uFF1A]/);
  return i >= 0 ? line.slice(i + 1).trim() : "";
}
function parseText(text, sourceFile) {
  const info = {
    selected: null,
    recommended: null,
    recommended_selected: null,
    source: "",
    reason: "",
    conflicts: [],
    source_file: sourceFile
  };
  const record = (field, value, normalize = item => String(item).trim().toLowerCase()) => {
    const current = info[field];
    if (current === null || current === "") {
      info[field] = value;
    } else if (normalize(current) !== normalize(value) && !info.conflicts.includes(field)) {
      info.conflicts.push(field);
    }
  };
  for (const raw of String(text || "").split(/\r?\n/)) {
    const line = raw.replace(/^[>\s*-]+/, "").trim();
    if (!line) continue;
    const granularity = /Granularity|milestone\s+granularity|decomposition\s+granularity/i.test(line)
      || /拆解.*(?:粒|颗).*度|里程碑.*(?:粒|颗).*度/.test(line);
    if (granularity) {
      const match = line.match(/\b(coarse|normal|fine)\b/i);
      if (match) record("selected", match[1].toLowerCase());
    }
    if (/Recommended/i.test(line) || /推荐项/.test(line)) {
      const match = line.match(/\b(coarse|normal|fine)\b/i);
      if (match) record("recommended", match[1].toLowerCase());
      const boolean = valueAfterColon(line).match(/^(true|false)\b/i);
      if (boolean) record("recommended_selected", boolean[1].toLowerCase() === "true", Boolean);
    }
    if (/^(?:(?:Milestone\s+)?Granularity\s+)?Source\s*[:：]/i.test(line) || /^选择来源\s*[:：]/.test(line)) {
      record("source", valueAfterColon(line), normalizedToken);
    }
    if (/^(?:(?:Milestone\s+)?Granularity\s+)?Reason\s*[:：]/i.test(line) || /^理由\s*[:：]/.test(line)) {
      record("reason", valueAfterColon(line), normalizedReason);
    }
  }
  return info.selected ? info : null;
}
function planChoice(reqDir) {
  return planChoices(reqDir)[0] || null;
}
function planChoices(reqDir) {
  const choices = [];
  for (const name of ["SR.md", "PilotPlan.md"]) {
    const loaded = safeArtifacts.readRequestRootFileIfExists(reqDir, name, name);
    if (!loaded.exists) continue;
    const parsed = parseText(loaded.text.replace(/^\uFEFF/, ""), name);
    if (parsed) choices.push(parsed);
  }
  return choices;
}
function normalizedToken(value) {
  return String(value || "").trim().toLowerCase().replace(/[\s-]+/g, "_");
}
function normalizedReason(value) {
  return String(value || "").trim().toLowerCase().replace(/\s+/g, " ").replace(/[.!。]+$/, "");
}
function recommendationAlignment(declaration) {
  if (typeof declaration.recommended_selected === "boolean") return declaration.recommended_selected;
  if (declaration.recommended && declaration.selected) return declaration.recommended === declaration.selected;
  return null;
}
function inspect(reqDir) {
  const fail = reason => ({ ok: false, reason });
  let loadedSr;
  let loadedPlan;
  let declarations;
  try {
    loadedSr = safeArtifacts.readRequestRootFileIfExists(reqDir, "SR.md", "SR.md");
    loadedPlan = safeArtifacts.readRequestRootFileIfExists(reqDir, "PilotPlan.md", "PilotPlan.md");
    declarations = [
      loadedSr.exists ? parseText(loadedSr.text.replace(/^\uFEFF/, ""), "SR.md") : null,
      loadedPlan.exists ? parseText(loadedPlan.text.replace(/^\uFEFF/, ""), "PilotPlan.md") : null
    ].filter(Boolean);
  } catch (error) {
    return fail(error.message);
  }
  if (!loadedSr.exists || !loadedPlan.exists) return fail("SR.md and PilotPlan.md are required for milestone granularity proof");
  const duplicateConflict = declarations.find(declaration => declaration.conflicts.length > 0);
  if (duplicateConflict) {
    return fail(`conflicting duplicate milestone granularity ${duplicateConflict.conflicts.join(", ")} declaration(s) in ${duplicateConflict.source_file}`);
  }
  const planned = declarations[0] || null;
  if (!planned) return fail("SR.md or PilotPlan.md must declare Milestone Granularity: coarse|normal|fine");
  for (const declaration of declarations.slice(1)) {
    const plannedAlignment = recommendationAlignment(planned);
    const declarationAlignment = recommendationAlignment(declaration);
    if (declaration.selected !== planned.selected
        || (declaration.recommended && planned.recommended && declaration.recommended !== planned.recommended)
        || (plannedAlignment !== null && declarationAlignment !== null && plannedAlignment !== declarationAlignment)
        || (declaration.source && planned.source && normalizedToken(declaration.source) !== normalizedToken(planned.source))
        || (declaration.reason && planned.reason && normalizedReason(declaration.reason) !== normalizedReason(planned.reason))) {
      return fail(`milestone granularity declarations conflict between ${planned.source_file} and ${declaration.source_file}`);
    }
  }
  let loadedChoice;
  try {
    loadedChoice = safeArtifacts.readArtifactFileIfExists(
      reqDir,
      "granularity-choice.json",
      "granularity choice"
    );
  } catch (error) { return fail(error.message); }
  if (!loadedChoice.exists) return fail("artifacts/granularity-choice.json is missing or unsafe");
  let record;
  try { record = JSON.parse(loadedChoice.text.replace(/^\uFEFF/, "")); }
  catch { return fail("granularity choice JSON is malformed"); }
  if (!record || record.schema_version !== "veripilot.granularity_choice.v1") return fail("granularity choice schema is invalid");
  const selected = String(record.selected || "").toLowerCase();
  const mode = String(record.mode || "").toLowerCase();
  if (!["coarse", "normal", "fine"].includes(selected) || selected !== planned.selected) {
    return fail(`granularity choice ${selected || "missing"} does not match planned ${planned.selected}`);
  }
  const declaredRecommended = declarations.map(item => item.recommended).find(Boolean) || null;
  const declaredRecommendationAlignment = declarations
    .map(recommendationAlignment)
    .find(value => value !== null);
  const declaredSource = declarations.map(item => item.source).find(Boolean) || "";
  if (declaredRecommended && String(record.recommended || "").toLowerCase() !== declaredRecommended) {
    return fail("granularity choice does not match the declared recommendation");
  }
  const recordedRecommendation = String(record.recommended || "").toLowerCase();
  if (declaredRecommendationAlignment === true && recordedRecommendation !== selected) {
    return fail("granularity choice says the selected granularity is recommended, but its recommendation differs");
  }
  if (declaredRecommendationAlignment === false
      && (!["coarse", "normal", "fine"].includes(recordedRecommendation) || recordedRecommendation === selected)) {
    return fail("granularity choice says the selected granularity is not recommended, but no different recommendation is recorded");
  }
  if (declaredSource && normalizedToken(record.source) !== normalizedToken(declaredSource)) {
    return fail("granularity choice source does not match the plan declaration");
  }
  if (record.sr_hash !== hashText(loadedSr.text)
      || record.plan_hash !== hashText(loadedPlan.text)) {
    return fail("granularity choice is not bound to the current SR.md/PilotPlan.md revision");
  }
  if (!String(record.reason || "").trim() || String(record.reason).trim().length < 3) return fail("granularity choice has no meaningful reason");
  if (mode === "user") {
    if (record.confirmed_by !== "user" || record.source !== "explicit_user_selection") {
      return fail("user granularity choice has no explicit user confirmation proof");
    }
    if (normalizedToken(declaredSource) === "auto_selected_recommended") return fail("user granularity mode conflicts with the plan's auto source");
  } else if (mode === "auto") {
    let loadedState;
    try {
      loadedState = safeArtifacts.readRequestRootJsonObjectIfExists(reqDir, "pilot-state.json", "authoritative pilot state");
    } catch (error) {
      return fail(error.message);
    }
    const state = loadedState.exists ? loadedState.value : null;
    const run = state && state.veripilot_auto;
    const provenance = autoRunIntegrity.inspectAction(reqDir, run, record.generated_at, {
      expectedRunId: record.auto_run_id
    });
    if (!record.auto_run_id || !provenance.ok
        || record.source !== "auto_selected_recommended" || record.selected !== record.recommended) {
      return fail(`auto granularity choice is not bound to its auto-run interval and explicit recommendation${provenance.ok ? "" : `: ${provenance.reason}`}`);
    }
    if (normalizedToken(declaredSource) === "explicit_user_selection") return fail("auto granularity mode conflicts with the plan's user source");
  } else {
    return fail("granularity choice mode must be user or auto");
  }
  return { ok: true, planned, record };
}

module.exports = { hashText, parseText, planChoice, planChoices, inspect };
