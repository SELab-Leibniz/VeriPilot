---
name: verikit-route
description: Run the full VeriKit selection strategy against a task — top-K HarmonyOS Kits, matched recipe bundle, and the task-relevant top-5 references per relevant Kit.
---

You are about to run the VeriKit router against the user's task description.

Invoke the external `verikit` CLI through VeriPilot's resolver with the full default selection strategy: top-K Kits, matched composition recipe bundle, and second-stage references for every relevant Kit:

```powershell
node lib/verikit-command.js route --task "$ARGUMENTS" --top 5 --compose --deep --refs 5
```

Run from the repo root. VeriPilot does not install VeriKit; the resolver checks `VERIKIT_CLI`, a sibling `../VeriKit` checkout, then `verikit` on PATH.

The CLI emits a single JSON line with:

- `task`: the input
- `skill_count`: total Kits discovered
- `top`: up to 5 candidates with `name`, `combinedScore`, `triggerScore`, `bm25Score`, `disqualified` flag, matched positive/negative trigger clauses — the single-Kit view
- `compositions`: matched recipes (each with `id`, `skills`, `notes`, `lifecycle`, `score`) — the multi-Kit view
- `bundle` / `bundle_source` / `recommendation`: the recommended Kit set (recipe-derived or top-Kit-derived) and a plain-language hedge
- `deep_references`: a map of Kit name → top-5 task-relevant reference docs (path + title + snippet) for the top-1 Kit and every Kit in the bundle

`deep_references` paths are relative to the Kit's directory. Read those docs from the independently installed VeriKit plugin/skills, or from a local `../VeriKit/skills/<kit>/references/` checkout during development.

After running, summarize for the user: which Kits to load, which recipe (if any) governs, and which reference docs to read first. Call out any disqualified Kits. If `routing.status` is `conflict`, present the recipe-vs-top-Kit choice to the user and wait — do not silently pick. If the top combined score is below 0.5 and no recipe matched, note the low confidence explicitly.
