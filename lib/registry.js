#!/usr/bin/env node
// registry.js — workspace 需求注册表（VeriPilot workspace protocol）
// registry 文件: VeriPilotWorkspace/registry.json
// 用法:
//   node lib/registry.js init [--workspace <dir>]    # 扫描 VeriPilotWorkspace/* 重建注册表
//   node lib/registry.js list [--workspace <dir>]
//   node lib/registry.js set <req-id> <field> <value>
const fs = require("fs"), path = require("path");
const workspaceConfig = require("./workspace-config.js");

const HELP = `registry.js — VeriPilotWorkspace requirement registry
  init [--workspace <dir>]   rebuild registry.json by scanning VeriPilotWorkspace dirs
  list [--workspace <dir>]   print table (req_id/type/title/status/phase/ephemeral)
  set <req-id> <field> <value>   e.g. set 20260611-b-validation ephemeral true`;

function wsDir(args) {
  const i = args.indexOf("--workspace");
  return i >= 0 ? path.resolve(args[i + 1]) : workspaceConfig.resolveWorkspaceRoot();
}
function regPath(ws) { return path.join(ws, "registry.json"); }
function readReg(ws) { try { return JSON.parse(fs.readFileSync(regPath(ws), "utf8")); } catch { return { requirements: [] }; } }
function writeReg(ws, r) {
  fs.writeFileSync(regPath(ws) + ".tmp", JSON.stringify(r, null, 2));
  fs.renameSync(regPath(ws) + ".tmp", regPath(ws));
}
function titleFrom(dir) {
  try {
    const ir = fs.readFileSync(path.join(dir, "IR.md"), "utf8");
    const m = ir.match(/原始需求[^:：]*[:：]\s*(.+)/) || ir.match(/^# IR[^\n]*\n+[-*\s]*(.+)/m);
    if (m) return m[1].trim().slice(0, 50);
    const h = ir.match(/^#\s+(.+)$/m);
    return h ? h[1].trim().slice(0, 50) : path.basename(dir);
  } catch { return path.basename(dir); }
}

const [,, cmd, ...rest] = process.argv;
if (!cmd || cmd === "--help" || cmd === "-h") { console.log(HELP); process.exit(0); }
try {
  const ws = wsDir(rest);
  if (cmd === "init") {
    fs.mkdirSync(ws, { recursive: true });
    const prev = readReg(ws);
    const dirs = fs.readdirSync(ws, { withFileTypes: true }).filter(e => e.isDirectory() && e.name !== "archive").map(e => e.name);
    const reqs = dirs.map(name => {
      const d = path.join(ws, name);
      let st = {}; try { st = JSON.parse(fs.readFileSync(path.join(d, "state.json"), "utf8")); } catch {}
      const old = prev.requirements.find(r => r.req_id === name) || {};
      return {
        req_id: name, type: st.type || old.type || "?", title: titleFrom(d),
        status: st.status || old.status || "unknown", phase: st.phase || old.phase || "?",
        target_project: st.target_project || old.target_project || null,
        ephemeral: old.ephemeral || false, updated_at: st.updated_at || old.updated_at || null,
      };
    });
    writeReg(ws, { updated_at: new Date().toISOString(), requirements: reqs });
    console.log(`registry: ${reqs.length} requirement(s) -> ${regPath(ws)}`);
  } else if (cmd === "list") {
    const r = readReg(ws);
    for (const q of r.requirements)
      console.log(`${q.req_id}\t${q.type}\t${q.status}/${q.phase}\t${q.ephemeral ? "[ephemeral]" : ""}\t${q.title}`);
    console.log(`total: ${r.requirements.length}`);
  } else if (cmd === "set") {
    const [reqId, field, value] = rest.filter(a => !a.startsWith("--") && a !== wsDir(rest) || a === reqId);
    const r = readReg(ws);
    const q = r.requirements.find(x => x.req_id === rest[0]);
    if (!q) { console.error("not found: " + rest[0]); process.exit(1); }
    q[rest[1]] = rest[2] === "true" ? true : rest[2] === "false" ? false : rest[2];
    writeReg(ws, r);
    console.log(`${rest[0]}.${rest[1]} = ${rest[2]}`);
  } else { console.error("unknown command: " + cmd); console.log(HELP); process.exit(1); }
} catch (e) { console.error("registry.js error:", e.message); process.exit(1); }
