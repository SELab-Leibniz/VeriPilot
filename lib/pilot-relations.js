#!/usr/bin/env node
// pilot-relations.js - normalized VeriPilot relationship graph utilities.
// Exit 0 = command succeeded, 1 = invalid graph or input.
const fs = require("fs");
const path = require("path");
const safeArtifacts = require("./safe-artifacts.js");

const SCHEMA_VERSION = "veripilot.relations.v1";
const NODE_TYPES = new Set(["milestone", "sr"]);
const EDGE_TYPES = new Set([
  "contains",
  "requires",
  "sequenced_after",
  "validates_after",
  "shares_component",
  "related_to",
  "conflicts_with"
]);
const HARD_TYPES = new Set(["contains", "requires", "conflicts_with"]);
const SOFT_TYPES = new Set(["sequenced_after", "validates_after", "shares_component", "related_to"]);

const HELP = `pilot-relations.js - VeriPilot normalized relationship graph
  node lib/pilot-relations.js validate <req-dir> [--write-state]
  node lib/pilot-relations.js derive <req-dir> [--write]
  node lib/pilot-relations.js print <req-dir> [--json]

Schema:
  <req-dir>/relations.json with schema_version ${SCHEMA_VERSION}

Edge types:
  contains         Mx -> SR-x, hard scope ownership; every planned SR must have exactly one owner
  requires         dependent -> prerequisite, hard build gate; prerequisite milestone must be accepted
  sequenced_after  later -> earlier, soft ordering only; not a build gate
  validates_after  later -> earlier, soft acceptance scenario ordering
  shares_component node -> node, soft conflict-risk hint
  related_to       node -> node, soft non-ordering relation
  conflicts_with   node -> node, hard contradiction/risk marker; edges without a
                   non-empty "resolution" field block build readiness for affected milestones

Agents must not encode soft ordering as "requires". If a later milestone can be
implemented with fixtures or independent data, use sequenced_after or
validates_after instead.`;

function reqFile(reqDir, name) { return path.join(reqDir, name); }
function writeJsonAtomic(file, obj, expectedSnapshot = undefined, label = "JSON file") {
  const text = JSON.stringify(obj, null, 2);
  if (expectedSnapshot === undefined) safeArtifacts.writeFileAtomic(file, text);
  else safeArtifacts.writeFileAtomicIfUnchanged(file, text, expectedSnapshot, label);
}
function unique(items) { return [...new Set(items)]; }
function srIds(text) { return unique([...String(text).matchAll(/\bSR-\d+\b/g)].map(m => m[0])); }
function milestoneIds(text) { return unique([...String(text).matchAll(/\bM\d+\b/gi)].map(m => m[0].toUpperCase())); }
function valueAfterColon(line) {
  const i = String(line).search(/[:：]/);
  return i >= 0 ? String(line).slice(i + 1).trim() : "";
}
function nodeTypeFor(id) {
  if (/^M\d+$/i.test(id)) return "milestone";
  if (/^SR-\d+$/i.test(id)) return "sr";
  return null;
}
function normalizeId(id) {
  const text = String(id || "").trim();
  return /^M\d+$/i.test(text) ? text.toUpperCase() : text;
}
function addNode(nodes, id, title = "") {
  const nid = normalizeId(id);
  if (!nid) return;
  const type = nodeTypeFor(nid);
  if (!type) return;
  if (!nodes.has(nid)) nodes.set(nid, { id: nid, type, title: title || undefined });
}
function addEdge(edges, from, to, type, reason, strength = null, source = "derived_from_pilot_plan") {
  const edge = {
    from: normalizeId(from),
    to: normalizeId(to),
    type,
    strength: strength || (HARD_TYPES.has(type) ? "hard" : "soft"),
    reason: String(reason || "").trim(),
    source
  };
  if (!edge.from || !edge.to || !edge.type) return;
  const key = `${edge.from}\u0000${edge.to}\u0000${edge.type}`;
  if (!edges.some(e => `${e.from}\u0000${e.to}\u0000${e.type}` === key)) edges.push(edge);
}
function emptyGraph() {
  return {
    schema_version: SCHEMA_VERSION,
    generated_at: new Date().toISOString(),
    source: "derived_from_pilot_plan",
    nodes: [],
    edges: []
  };
}
function parseMilestones(plan) {
  const lines = plan.split(/\r?\n/);
  const milestones = {};
  let current = null;
  let inContainmentBlock = false;
  for (const raw of lines) {
    const line = raw.trimEnd();
    const m = line.match(/^###\s+(M\d+)\s*:?\s*(.*)$/i);
    if (m) {
      current = m[1].toUpperCase();
      inContainmentBlock = false;
      milestones[current] = milestones[current] || {
        id: current,
        title: m[2].trim(),
        srs: [],
        contains_srs: [],
        depends_on: [],
        soft_after: [],
        relation_notes: [],
        containment_notes: [],
        priority: null
      };
      continue;
    }
    if (/^##\s+/.test(line)) {
      current = null;
      inContainmentBlock = false;
      continue;
    }
    if (!current) continue;
    const ids = srIds(line);
    if (ids.length && (inContainmentBlock || /^(?:[-*]\s*)?SR-\d+\b/.test(line.trim()))) {
      milestones[current].srs.push(...ids);
    }
    if (/(contains?(?:\s+SR)?|包含|包含\s*SR|包含关系)\s*[:：]/i.test(line)) {
      inContainmentBlock = true;
      milestones[current].contains_srs.push(...ids);
      if (ids.length) milestones[current].containment_notes.push(valueAfterColon(line) || line.trim());
    } else if (inContainmentBlock && ids.length) {
      milestones[current].contains_srs.push(...ids);
      milestones[current].containment_notes.push(line.trim().replace(/^[-*]\s*/, ""));
    } else if (line.trim() && !/^[-*]\s+/.test(line.trim())) {
      inContainmentBlock = false;
    }
    if (/(depends?\s+on|dependencies|依赖|前置|前置里程碑)\s*[:：]/i.test(line)) {
      milestones[current].depends_on.push(...milestoneIds(line).filter(id => id !== current));
    }
    if (/(sequenced after|order after|after|排序在|顺序在|后置于)\s*[:：]/i.test(line)) {
      milestones[current].soft_after.push(...milestoneIds(line).filter(id => id !== current));
    }
    if (/(priority|优先级)\s*[:：]/i.test(line)) milestones[current].priority = valueAfterColon(line) || milestones[current].priority;
    if (/(relation|related|相关性|包含关系|依赖关系)\s*[:：]/i.test(line)) {
      const note = valueAfterColon(line) || line.trim().replace(/^[-*]\s*/, "");
      if (note) milestones[current].relation_notes.push(note);
    }
  }
  for (const info of Object.values(milestones)) {
    info.srs = unique(info.srs);
    info.contains_srs = unique(info.contains_srs.length ? info.contains_srs : info.srs);
    info.depends_on = unique(info.depends_on);
    info.soft_after = unique(info.soft_after);
    info.relation_notes = unique(info.relation_notes);
    info.containment_notes = unique(info.containment_notes);
  }
  return milestones;
}
function deriveFromPilotPlanText(plan) {
  const graph = emptyGraph();
  const nodes = new Map();
  const edges = [];
  const milestones = parseMilestones(String(plan || ""));
  for (const [id, info] of Object.entries(milestones)) {
    addNode(nodes, id, info.title);
    for (const sr of info.contains_srs) {
      addNode(nodes, sr);
      addEdge(edges, id, sr, "contains", `${id} contains ${sr}`, "hard");
    }
    for (const dep of info.depends_on) {
      addNode(nodes, dep);
      addEdge(edges, id, dep, "requires", `${id} explicitly depends on ${dep}`, "hard");
    }
    for (const dep of info.soft_after) {
      addNode(nodes, dep);
      addEdge(edges, id, dep, "sequenced_after", `${id} is sequenced after ${dep}`, "soft");
    }
  }
  graph.nodes = [...nodes.values()];
  graph.edges = edges;
  return graph;
}
function deriveFromPilotPlan(reqDir) {
  const loaded = safeArtifacts.readRequestRootFileIfExists(reqDir, "PilotPlan.md", "PilotPlan.md");
  return loaded.exists ? deriveFromPilotPlanText(loaded.text) : emptyGraph();
}
function loadGraph(reqDir) {
  const loaded = safeArtifacts.readRequestRootFileIfExists(reqDir, "relations.json", "relations.json");
  if (loaded.exists) return JSON.parse(loaded.text.replace(/^\uFEFF/, ""));
  return deriveFromPilotPlan(reqDir);
}
function graphMaps(graph) {
  const nodes = new Map((graph.nodes || []).map(n => [normalizeId(n.id), { ...n, id: normalizeId(n.id) }]));
  const edges = (graph.edges || []).map(e => ({ ...e, from: normalizeId(e.from), to: normalizeId(e.to) }));
  return { nodes, edges };
}
function plannedIdsFromText(planText = null, srText = null) {
  const out = { milestones: [], srs: [], sr_document: [] };
  if (typeof planText === "string") {
    const milestones = parseMilestones(planText);
    out.milestones = Object.keys(milestones);
    out.srs = unique(Object.values(milestones).flatMap(m => m.contains_srs.length ? m.contains_srs : m.srs));
  }
  if (typeof srText === "string") out.sr_document = srIds(srText);
  return out;
}
function validationDocuments(reqDir, options) {
  const supplied = (key) => Object.prototype.hasOwnProperty.call(options, key);
  const plan = supplied("planText")
    ? { exists: typeof options.planText === "string", text: options.planText }
    : safeArtifacts.readRequestRootFileIfExists(reqDir, "PilotPlan.md", "PilotPlan.md");
  const sr = supplied("srText")
    ? { exists: typeof options.srText === "string", text: options.srText }
    : safeArtifacts.readRequestRootFileIfExists(reqDir, "SR.md", "SR.md");
  const relations = supplied("relationsPresent")
    ? { exists: options.relationsPresent === true }
    : safeArtifacts.readRequestRootFileIfExists(reqDir, "relations.json", "relations.json");
  return {
    planText: plan.exists ? plan.text : null,
    srText: sr.exists ? sr.text : null,
    relationsPresent: relations.exists
  };
}
function detectCycles(ids, edges, type) {
  const allowed = new Set(ids);
  const adj = {};
  for (const id of ids) adj[id] = [];
  for (const e of edges) {
    if (e.type !== type) continue;
    if (allowed.has(e.from) && allowed.has(e.to)) adj[e.from].push(e.to);
  }
  const visiting = new Set();
  const visited = new Set();
  const cycles = [];
  function dfs(id, stack) {
    if (visiting.has(id)) {
      const i = stack.indexOf(id);
      cycles.push([...stack.slice(i), id].join(" -> "));
      return;
    }
    if (visited.has(id)) return;
    visiting.add(id);
    for (const next of adj[id] || []) dfs(next, [...stack, id]);
    visiting.delete(id);
    visited.add(id);
  }
  for (const id of ids) dfs(id, []);
  return unique(cycles);
}
function validateGraph(graph, reqDir = null, options = {}) {
  const errors = [];
  const warnings = [];
  if (!graph || typeof graph !== "object") {
    return { ok: false, errors: ["relations graph must be a JSON object"], warnings, graph: emptyGraph() };
  }
  if (graph.schema_version !== SCHEMA_VERSION) errors.push(`schema_version must be ${SCHEMA_VERSION}`);
  if (!Array.isArray(graph.nodes)) errors.push("nodes must be an array");
  if (!Array.isArray(graph.edges)) errors.push("edges must be an array");
  const { nodes, edges } = graphMaps(graph);
  const seen = new Set();
  for (const n of graph.nodes || []) {
    const id = normalizeId(n.id);
    if (!id) errors.push("node.id is required");
    if (seen.has(id)) errors.push(`duplicate node id: ${id}`);
    seen.add(id);
    const expectedType = nodeTypeFor(id);
    if (!expectedType) errors.push(`node id has invalid format: ${id}`);
    if (!NODE_TYPES.has(n.type)) errors.push(`node ${id} has invalid type: ${n.type}`);
    if (expectedType && n.type && expectedType !== n.type) errors.push(`node ${id} type must be ${expectedType}`);
  }
  const containsOwners = {};
  const edgeKeys = new Set();
  for (const e of edges) {
    const key = `${e.from}\u0000${e.to}\u0000${e.type}`;
    if (edgeKeys.has(key)) errors.push(`duplicate edge: ${e.from} ${e.type} ${e.to}`);
    edgeKeys.add(key);
    if (!nodes.has(e.from)) errors.push(`edge ${e.from} -> ${e.to} references missing from node ${e.from}`);
    if (!nodes.has(e.to)) errors.push(`edge ${e.from} -> ${e.to} references missing to node ${e.to}`);
    if (e.from === e.to) errors.push(`edge cannot be self-referential: ${e.from} ${e.type}`);
    if (!EDGE_TYPES.has(e.type)) errors.push(`edge ${e.from} -> ${e.to} has invalid type: ${e.type}`);
    if (!["hard", "soft"].includes(e.strength)) errors.push(`edge ${e.from} -> ${e.to} has invalid strength: ${e.strength}`);
    if (!String(e.reason || "").trim()) errors.push(`edge ${e.from} ${e.type} ${e.to} must include reason`);
    if (HARD_TYPES.has(e.type) && e.strength !== "hard") errors.push(`edge type ${e.type} must use strength=hard`);
    if (SOFT_TYPES.has(e.type) && e.strength !== "soft") errors.push(`edge type ${e.type} must use strength=soft`);
    const fromType = nodes.get(e.from)?.type;
    const toType = nodes.get(e.to)?.type;
    if (e.type === "contains") {
      if (fromType !== "milestone" || toType !== "sr") errors.push(`contains must be milestone -> sr: ${e.from} -> ${e.to}`);
      containsOwners[e.to] = containsOwners[e.to] || [];
      containsOwners[e.to].push(e.from);
    }
    if (e.type === "requires" && fromType !== "milestone") errors.push(`requires must start from a milestone: ${e.from}`);
    if (e.type === "requires" && toType !== "milestone") errors.push(`requires must target a milestone: ${e.from} -> ${e.to}`);
  }
  for (const [sr, owners] of Object.entries(containsOwners)) {
    if (unique(owners).length > 1) errors.push(`${sr} is contained by multiple milestones: ${unique(owners).join(", ")}`);
  }
  const milestoneIdsInGraph = [...nodes.values()].filter(n => n.type === "milestone").map(n => n.id).sort((a, b) => Number(a.slice(1)) - Number(b.slice(1)));
  for (const cycle of detectCycles(milestoneIdsInGraph, edges, "requires")) errors.push(`requires cycle detected: ${cycle}`);
  if (reqDir) {
    const documents = validationDocuments(reqDir, options);
    const planned = plannedIdsFromText(documents.planText, documents.srText);
    const plannedMilestones = new Set(planned.milestones);
    const plannedSrs = new Set(planned.srs);
    for (const node of nodes.values()) {
      if (node.type === "milestone" && !plannedMilestones.has(node.id)) {
        errors.push(`relations milestone is not present in current PilotPlan.md: ${node.id}`);
      }
      if (node.type === "sr" && !plannedSrs.has(node.id)) {
        errors.push(`relations SR is not contained by current PilotPlan.md: ${node.id}`);
      }
    }
    for (const sr of planned.sr_document) {
      if (!plannedSrs.has(sr)) errors.push(`SR.md requirement is not contained by current PilotPlan.md: ${sr}`);
    }
    for (const id of planned.milestones) {
      if (!nodes.has(id)) errors.push(`planned milestone missing from relations nodes: ${id}`);
    }
    for (const sr of planned.srs) {
      if (!nodes.has(sr)) errors.push(`planned SR missing from relations nodes: ${sr}`);
      const owners = containsOwners[sr] || [];
      if (owners.length !== 1) errors.push(`planned SR must have exactly one contains edge: ${sr}`);
    }
    const derived = deriveFromPilotPlanText(documents.planText);
    const hardKey = edge => `${normalizeId(edge.from)}\u0000${normalizeId(edge.to)}\u0000${edge.type}`;
    const expectedHard = new Set((derived.edges || []).filter(edge => ["contains", "requires"].includes(edge.type)).map(hardKey));
    const actualHard = new Set(edges.filter(edge => ["contains", "requires"].includes(edge.type)).map(hardKey));
    for (const key of expectedHard) {
      if (!actualHard.has(key)) {
        const [from, to, type] = key.split("\u0000");
        errors.push(`relations hard edge does not match PilotPlan.md: missing ${from} ${type} ${to}`);
      }
    }
    for (const key of actualHard) {
      if (!expectedHard.has(key)) {
        const [from, to, type] = key.split("\u0000");
        errors.push(`relations hard edge is not declared by PilotPlan.md: ${from} ${type} ${to}`);
      }
    }
    if (!documents.relationsPresent) warnings.push("relations.json missing; using derived graph from PilotPlan.md");
  }
  return { ok: errors.length === 0, errors, warnings, graph: { ...graph, nodes: [...nodes.values()], edges } };
}
function milestoneInfoFromGraph(graph) {
  const { nodes, edges } = graphMaps(graph);
  const result = {};
  for (const n of nodes.values()) {
    if (n.type === "milestone") {
      result[n.id] = result[n.id] || {
        srs: [],
        contains_srs: [],
        depends_on: [],
        sequenced_after: [],
        validates_after: [],
        shares_component: [],
        related_to: [],
        conflicts_with: []
      };
    }
  }
  for (const e of edges) {
    if (!result[e.from]) continue;
    if (e.type === "contains") {
      result[e.from].srs.push(e.to);
      result[e.from].contains_srs.push(e.to);
    } else if (e.type === "requires") {
      result[e.from].depends_on.push(e.to);
    } else {
      result[e.from][e.type] = result[e.from][e.type] || [];
      result[e.from][e.type].push(e.to);
    }
  }
  for (const info of Object.values(result)) {
    for (const key of Object.keys(info)) info[key] = unique(info[key]);
  }
  return result;
}
function mergeIntoState(state, graph) {
  state.relations_schema_version = SCHEMA_VERSION;
  state.relationships = {
    schema_version: SCHEMA_VERSION,
    nodes: graph.nodes,
    edges: graph.edges
  };
  state.milestones = state.milestones || {};
  const byMilestone = milestoneInfoFromGraph(graph);
  for (const id of Object.keys(state.milestones)) {
    if (!byMilestone[id]) delete state.milestones[id];
  }
  for (const [id, info] of Object.entries(byMilestone)) {
    state.milestones[id] = state.milestones[id] || { status: "pending" };
    state.milestones[id].srs = info.srs;
    state.milestones[id].contains_srs = info.contains_srs;
    state.milestones[id].depends_on = info.depends_on;
    state.milestones[id].sequenced_after = info.sequenced_after;
    state.milestones[id].validates_after = info.validates_after;
    state.milestones[id].shares_component = info.shares_component;
    state.milestones[id].related_to = info.related_to;
    state.milestones[id].conflicts_with = info.conflicts_with;
  }
  return state;
}

module.exports = {
  SCHEMA_VERSION,
  EDGE_TYPES: [...EDGE_TYPES],
  deriveFromPilotPlanText,
  deriveFromPilotPlan,
  loadGraph,
  validateGraph,
  mergeIntoState,
  milestoneInfoFromGraph,
  parseMilestones
};

if (require.main === module) {
  const [,, cmd, reqDir, ...rest] = process.argv;
  if (!cmd || cmd === "--help" || cmd === "-h" || !reqDir) {
    console.log(HELP);
    process.exit(0);
  }
  const hasFlag = name => rest.includes(name);
  try {
    if (!fs.existsSync(reqDir)) throw new Error(`req-dir not found: ${reqDir}`);
    if (cmd === "derive") {
      const graph = deriveFromPilotPlan(reqDir);
      const checked = validateGraph(graph, reqDir);
      if (hasFlag("--write")) writeJsonAtomic(reqFile(reqDir, "relations.json"), checked.graph);
      console.log(JSON.stringify(checked.graph, null, 2));
      process.exit(checked.ok ? 0 : 1);
    }
    if (cmd === "validate") {
      const graph = loadGraph(reqDir);
      const checked = validateGraph(graph, reqDir);
      if (hasFlag("--write-state")) {
        const statePath = reqFile(reqDir, "pilot-state.json");
        const loadedState = safeArtifacts.readRequestRootJsonObjectIfExists(
          reqDir,
          "pilot-state.json",
          "authoritative pilot state"
        );
        const state = loadedState.exists ? loadedState.value : {};
        mergeIntoState(state, checked.graph);
        state.relations_valid = checked.ok;
        state.relations_errors = checked.errors;
        state.relations_warnings = checked.warnings;
        state.updated_at = new Date().toISOString();
        writeJsonAtomic(statePath, state, loadedState, "authoritative pilot state");
      }
      for (const w of checked.warnings) console.log(`WARN ${w}`);
      for (const e of checked.errors) console.log(`FAIL ${e}`);
      console.log(checked.ok ? "pilot-relations: ALL PASS" : `pilot-relations: ${checked.errors.length} FAIL`);
      process.exit(checked.ok ? 0 : 1);
    }
    if (cmd === "print") {
      const graph = loadGraph(reqDir);
      const checked = validateGraph(graph, reqDir);
      if (hasFlag("--json")) console.log(JSON.stringify(checked.graph, null, 2));
      else {
        console.log("VeriPilot Relations");
        console.log(`- schema_version: ${SCHEMA_VERSION}`);
        console.log(`- nodes: ${checked.graph.nodes.length}`);
        console.log(`- edges: ${checked.graph.edges.length}`);
        for (const e of checked.graph.edges) console.log(`- ${e.from} ${e.type} ${e.to} [${e.strength}]: ${e.reason}`);
        if (checked.warnings.length) for (const w of checked.warnings) console.log(`- WARN: ${w}`);
      }
      process.exit(checked.ok ? 0 : 1);
    }
    throw new Error(`unknown command: ${cmd}`);
  } catch (e) {
    console.error("pilot-relations.js error:", e.message);
    process.exit(1);
  }
}
