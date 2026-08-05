#!/usr/bin/env node
// trace-integrity.js - fail-closed schema and milestone checks for JSONL provenance.
const pilotProtocol = require("./pilot-protocol.js");
const safeArtifacts = require("./safe-artifacts.js");

const SPECS = {
  "skill-calls.jsonl": "veripilot.skill_call.v1",
  "agent-calls.jsonl": "veripilot.agent_call.v1",
  "capability-calls.jsonl": "veripilot.capability_call.v1",
  "evidence-provenance.jsonl": "veripilot.evidence_provenance.v1"
};

function inspect(reqDir, allowedMilestones) {
  const errors = [];
  for (const [name, schema] of Object.entries(SPECS)) {
    let loaded;
    try { loaded = safeArtifacts.readArtifactFileIfExists(reqDir, name, name); }
    catch (error) { errors.push(`${name}: ${error.message}`); continue; }
    if (!loaded.exists) continue;
    const lines = loaded.text.split(/\r?\n/);
    for (let index = 0; index < lines.length; index += 1) {
      if (!lines[index].trim()) continue;
      let record;
      try { record = JSON.parse(lines[index]); }
      catch { errors.push(`${name} line ${index + 1} is invalid JSON`); continue; }
      if (!record || typeof record !== "object" || Array.isArray(record)) {
        errors.push(`${name} line ${index + 1} is not a JSON object`);
        continue;
      }
      if (record.schema_version !== schema) errors.push(`${name} line ${index + 1} schema_version must be ${schema}`);
      const milestone = pilotProtocol.validateTraceMilestone(record.milestone, allowedMilestones);
      if (!milestone.ok) errors.push(`${name} line ${index + 1}: ${milestone.reason}`);
      if (!record.generated_at || !Number.isFinite(Date.parse(record.generated_at))) {
        errors.push(`${name} line ${index + 1} has no valid generated_at`);
      }
    }
  }
  return { ok: errors.length === 0, errors };
}

module.exports = { SPECS, inspect };
