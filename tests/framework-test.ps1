# framework-test.ps1 - one-click framework regression suite (productization SR-6)
# Usage: powershell -NoProfile -ExecutionPolicy Bypass -File tests/framework-test.ps1
# Exit 0 = ALL PASS, 1 = any FAIL. Does not build apps.
# NOTE: ASCII-only on purpose - Windows PowerShell 5.1 misreads BOM-less UTF-8 CJK.
$ErrorActionPreference = "Continue"
$root = Split-Path -Parent $PSScriptRoot
Set-Location $root
$failures = 0
function Check($name, [bool]$ok, $note = "") {
    if ($ok) { Write-Output ("PASS  {0}" -f $name) }
    else { Write-Output ("FAIL  {0}  [{1}]" -f $name, $note); $script:failures++ }
}
function ApproveReviewLoop($dir, $loop, $trigger = "initial", $limit = 1) {
    node lib/pilot-review.js start $dir --loop $loop --trigger $trigger --limit $limit *> $null
    if ($LASTEXITCODE -ne 0) { return $false }
    $statusRaw = node lib/pilot-review.js status $dir --loop $loop --json
    if ($LASTEXITCODE -ne 0) { return $false }
    $status = $null
    try { $status = $statusRaw | ConvertFrom-Json -ErrorAction Stop } catch { return $false }
    foreach ($role in @("doc_author", "domain_reviewer", "contract_architect", "critic_verifier")) {
        $agentId = $status.agent_tasks.$role.agent_id
        node lib/pilot-review.js record $dir --loop $loop --role $role --agent $agentId --verdict approve --text "$role pass" *> $null
        if ($LASTEXITCODE -ne 0) { return $false }
    }
    node lib/pilot-review.js check $dir --loop $loop *> $null
    return ($LASTEXITCODE -eq 0)
}

Write-Output "== framework-test (repo: $root) =="

# --- 1. A/B/C machine checks (against committed publish-source dirs, so a fresh
#         clone passes before any .claude registration; .claude/ is optional state) ---
if (Test-Path ".claude/settings.json") {
    $settings = Get-Content ".claude/settings.json" -Raw
    Check "A1 settings.json has no UserPromptSubmit hook" (-not ($settings -match "UserPromptSubmit"))
} else { Write-Output "PASS  A1 no .claude/settings.json (nothing registered yet)" }
Check "A2 CLAUDE.md references workflow commands" ([bool]((Get-Content "CLAUDE.md" -Raw) -match "/veripilot:select"))
$pluginManifest = [System.IO.File]::ReadAllText((Resolve-Path ".claude-plugin/plugin.json").Path, [System.Text.Encoding]::UTF8) | ConvertFrom-Json
$marketplaceManifest = [System.IO.File]::ReadAllText((Resolve-Path ".claude-plugin/marketplace.json").Path, [System.Text.Encoding]::UTF8) | ConvertFrom-Json
$packageManifest = [System.IO.File]::ReadAllText((Resolve-Path "package.json").Path, [System.Text.Encoding]::UTF8) | ConvertFrom-Json
Check "A3 Claude plugin manifest relies on component auto-discovery" ((-not ($pluginManifest.PSObject.Properties.Name -contains "agents")) -and (-not ($pluginManifest.PSObject.Properties.Name -contains "commands")) -and (-not ($pluginManifest.PSObject.Properties.Name -contains "skills")))
Check "A4 Claude plugin avoids built-in slash command collisions" ((-not (Test-Path "commands/doctor.md")) -and (Test-Path "commands/veripilot-doctor.md") -and (-not (Test-Path "commands/status.md")) -and (Test-Path "commands/veripilot-status.md"))
Check "A4b marketplace has beginner-readable description" ([bool]($marketplaceManifest.description -match "HarmonyOS|ArkTS|VeriPilot"))
$packageFiles = @($packageManifest.files)
Check "A5 published package excludes docs directory" ((-not (Test-Path "docs")) -and (-not ($packageFiles -contains "docs")))
$readme = [System.IO.File]::ReadAllText((Resolve-Path "README.md").Path, [System.Text.Encoding]::UTF8)
Check "A6 README exposes only beginner command surface" (($readme -match "English Quick Start") -and ($readme -match "/veripilot:pilot") -and ($readme -match "/veripilot:veripilot-doctor") -and (-not ($readme -match "/veripilot:ir|/veripilot:select|/veripilot:veripilot-status|/veripilot:pilot status|/veripilot:pilot resume")))
Check "A7 README gives Windows npm.cmd fallback" (($readme -match "npm\.cmd install -g @deveco/deveco-cli@latest") -and ($readme -match "npm\.ps1"))
Check "A8 README verifies Claude plugin list" (($readme -match "/plugin list") -and ($readme -match "verikit") -and ($readme -match "veripilot") -and ($readme -match "user scope|project scope|user or project scope"))
$bFiles = @("skills/ir-generation/SKILL.md", "skills/kit-selection/SKILL.md", "commands/ir.md", "commands/select.md")
Check "B1 selection-chain files exist" (@($bFiles | Where-Object { -not (Test-Path $_) }).Count -eq 0)
Check "B2 agent has MODE routing" ([bool]((Get-Content "agents/harmony-app-builder.md" -Raw) -match "MODE"))
$cFiles = @("skills/sr-decomposition/SKILL.md", "skills/prd-synthesis/SKILL.md", "skills/deveco-cli/SKILL.md", "commands/pilot.md", "commands/veripilot-doctor.md", "lib/workspace-config.js")
Check "C1 pipeline files exist" (@($cFiles | Where-Object { -not (Test-Path $_) }).Count -eq 0)
Check "C2 commands declare skill trace rule" (((Get-Content "commands/pilot.md" -Raw) -match "skill_trace_rule") -and ((Get-Content "commands/select.md" -Raw) -match "skill_trace_rule") -and ((Get-Content "commands/ir.md" -Raw) -match "skill_trace_rule"))
Check "C3 trace rule is owned by commands and agent, not stage skill files" (((Get-Content "commands/pilot.md" -Raw) -match "skill_trace_rule") -and ((Get-Content "agents/harmony-app-builder.md" -Raw) -match "Skill invocation trace contract"))
Check "C4 agent knows skill trace contract" ((Get-Content "agents/harmony-app-builder.md" -Raw) -match "Skill invocation trace contract")
$pilotCommand = Get-Content "commands/pilot.md" -Raw
$builderAgent = Get-Content "agents/harmony-app-builder.md" -Raw
Check "C4b dev command workflow is removed" (-not (Test-Path "commands/dev.md"))
Check "C4c pilot command defaults project to Claude directory" (($pilotCommand -match "-Project .*optional") -and ($pilotCommand -match "current Claude project directory") -and ($pilotCommand -match "workspaceConfig\.resolveProjectRoot"))
Check "C4d pilot command forbids implicit child project directories" (($pilotCommand -match "Do not append") -and ($pilotCommand -match "VERIPILOT_APP_NAME") -and ($pilotCommand -match "child path"))
Check "C5 static-gate templates require milestone scope" (($pilotCommand -match "static-gate\.js.*--milestone") -and ($builderAgent -match "static-gate\.js.*--milestone"))
Check "C6 workflow declares external build boundary" (($pilotCommand -match "Build/sign/run is external|external adapter|外部 adapter") -and ($builderAgent -match "external adapter"))
Check "C6b commands route external adapters through capability registry/runner" (($pilotCommand -match "capability-registry\.js list") -and ($pilotCommand -match "capability-runner\.js"))
$doctorCommand = Get-Content "commands/veripilot-doctor.md" -Raw
Check "C6c doctor command checks VeriKit and deveco-cli" (($doctorCommand -match "veripilot-doctor\.js") -and ($doctorCommand -match "verikit-command\.js --doctor") -and ($doctorCommand -match "capability-runner\.js deveco\.cli doctor") -and (-not ($doctorCommand -match "harmony\.cli")))
Check "C6c2 doctor command writes artifacts under Claude project" (($doctorCommand -match "CLAUDE_PROJECT_DIR") -and ($doctorCommand -match "VeriPilotWorkspace/doctor/artifacts") -and (-not ($doctorCommand -cmatch "workspace/doctor/artifacts")))
Check "C6c3 doctor command avoids noisy beginner output" ((-not ($doctorCommand -match "Gaps")) -and (-not ($doctorCommand -match "command-line-tools")) -and (-not ($doctorCommand -match "hilog")) -and (-not ($doctorCommand -match "Emulator\.bat")))
Check "C6c4 doctor command does not prompt about empty devices" ((-not ($doctorCommand -match "device-list|hdc-targets|empty connected-device|connected-device list|no_targets|设备列表为空|启动模拟器|连接设备")))
$devecoSkill = if (Test-Path "skills/deveco-cli/SKILL.md") { Get-Content "skills/deveco-cli/SKILL.md" -Raw } else { "" }
$adapterDevecoSkill = if (Test-Path "adapters/deveco-cli/skills/deveco-cli/SKILL.md") { Get-Content "adapters/deveco-cli/skills/deveco-cli/SKILL.md" -Raw } else { "" }
Check "C6d root deveco-cli skill teaches full DevEco workflow" (($devecoSkill -match "preflight") -and ($devecoSkill -match "emulator-start") -and ($devecoSkill -match "dump-layout") -and ($devecoSkill -match "click-by-layout") -and ($devecoSkill -match "debug signing"))
Check "C6e root deveco-cli skill separates project root from app metadata" (($devecoSkill -match "workspaceConfig\.resolveProjectRoot") -and ($devecoSkill -match "Do not append") -and ($devecoSkill -match "VERIPILOT_APP_NAME"))
Check "C6f deveco-cli skills require runtime evidence closure before visual deferral" (($devecoSkill -match "Runtime Evidence Closure") -and ($devecoSkill -match "Do not write.*visual-deferral") -and ($adapterDevecoSkill -match "Runtime Evidence Closure") -and ($adapterDevecoSkill -match "Do not write.*visual-deferral"))
$settingsFragment = [System.IO.File]::ReadAllText((Resolve-Path "hooks/settings-fragment.json").Path, [System.Text.Encoding]::UTF8) | ConvertFrom-Json
Check "C7 settings fragment registers only VeriPilot core hook" ((-not ($settingsFragment.hooks.PSObject.Properties.Name -contains "PreToolUse")) -and ($settingsFragment.hooks.PreCompact.Count -gt 0) -and (($settingsFragment.hooks.PreCompact[0].hooks[0].command) -match "context-metrics\.cjs"))
Check "C8 setup scripts removed from core" ((-not (Test-Path "setup.ps1")) -and (-not (Test-Path "setup.sh")))
$reviewAgentFiles = @("agents/veripilot-doc-author.md", "agents/veripilot-domain-reviewer.md", "agents/veripilot-contract-architect.md", "agents/veripilot-critic-verifier.md")
Check "C9 machine review role agents exist" (@($reviewAgentFiles | Where-Object { -not (Test-Path $_) }).Count -eq 0)
$readinessScript = Get-Content "lib/pilot-readiness.js" -Raw
Check "C10 readiness routes empty projects to external adapter" (($readinessScript -match "external_project_missing") -and ($readinessScript -match "external .*adapter") -and ($readinessScript -match "build-profile\.json5"))
$irSkill = Get-Content "skills/ir-generation/SKILL.md" -Raw
$irCommand = Get-Content "commands/ir.md" -Raw
Check "IRG1 IR skill treats project as context, not scope limiter" (($irSkill -match "Project context, not scope limiter") -and ($irSkill -match "not scope limiter"))
Check "IRG2 IR skill has domain archetype playbook" (($irSkill -match "Domain Archetype Playbook") -and ($irSkill -match "commerce / local service") -and ($irSkill -match "Commerce Baseline"))
Check "IRG3 IR command supports reference quality target" (($irCommand -match "-Reference") -and ($irSkill -match "Reference style, not content copy"))
Check "IRG4 IR skill prevents config-only blockers" (($irSkill -match "AGC Client ID") -and ($irSkill -match "NeedsClarification") -and ($irCommand -match "API Key"))
Check "IRG5 IR skill defines delivery format contract" (($irSkill -match "IR Delivery Format Contract") -and ($irSkill -match "Reference Parity Contract") -and ($irSkill -match "Acceptance Checklist Contract"))
Check "IRG6 IR command requires format parity pass" (($irCommand -match "Format Parity Pass") -and ($irCommand -match "F-xx") -and ($irCommand -match "AC-xx"))
$pilotQaSource = Get-Content "lib/pilot-qa.js" -Raw
$pilotAutoSource = Get-Content "lib/pilot-auto.js" -Raw
$workspaceReadmeSource = Get-Content "lib/workspace-readme.js" -Raw
Check "IRG7 pilot flow exposes current-req gate commands" (($irSkill -match "/veripilot:pilot approve") -and ($irSkill -match "/veripilot:pilot feedback <") -and (-not ($irSkill -match "/veripilot:pilot approve <req-id>|/veripilot:pilot feedback <req-id>")) -and (-not ($irSkill -match "(^|[^:])/ir (approve|feedback|auto)")))
Check "IRG8 QA reports use shared current-req pilot commands" (($pilotQaSource -match "formatUserOptions") -and (-not ($pilotQaSource -match 'approve \$\{id\}|feedback \$\{id\}|back \$\{id\}')) -and (-not ($pilotQaSource -match "(^|[^:])/pilot (approve|feedback|back|pause)")))
Check "IRG9 auto reports use shared current-req pilot commands" (($pilotAutoSource -match "formatUserOptions") -and (-not ($pilotAutoSource -match 'approve \$\{id\}|feedback \$\{id\}|back \$\{id\}')) -and (-not ($pilotAutoSource -match "(^|[^:])/pilot (approve|feedback|back|pause)")))
Check "IRG10 workspace README keeps next commands on pilot surface" (($workspaceReadmeSource -match 'formatPilotCommand\("<request>"\)') -and ($workspaceReadmeSource -match 'formatPilotCommand\("approve"\)') -and ($workspaceReadmeSource -match 'formatPilotCommand\("back"') -and (-not ($workspaceReadmeSource -match '/veripilot:ir|\$\{reqId\} build_loop')))

# --- 2. scripts --help health ---
foreach ($s in @("state", "contract-check", "static-gate", "lock", "registry", "golden-eval", "verikit-command", "veripilot-doctor", "pilot-check", "pilot-qa", "pilot-auto", "pilot-review", "pilot-flow", "pilot-evidence", "pilot-trace", "pilot-metrics", "pilot-readiness", "pilot-relations", "pilot-scope", "ir-lifecycle", "ir-coverage", "workspace-readme", "capability-registry", "capability-runner")) {
    node "lib/$s.js" --help *> $null
    Check ("S1 lib/{0}.js --help" -f $s) ($LASTEXITCODE -eq 0)
}
node tests/workspace-config-test.js *> $null
Check "S1b workspace resolver defaults and overrides" ($LASTEXITCODE -eq 0)
$verikitResolverTest = node tests/verikit-command-test.js
Check "S1c VeriKit resolver supports Claude plugin scopes" (($LASTEXITCODE -eq 0) -and (($verikitResolverTest | Out-String) -match "verikit-command-test: 3 PASS")) ($verikitResolverTest | Out-String)
$pilotProtocolTest = node tests/pilot-protocol-test.js
Check "S1d pilot protocol formats current-req commands and labels" (($LASTEXITCODE -eq 0) -and (($pilotProtocolTest | Out-String) -match "pilot-protocol-test: 4 PASS")) ($pilotProtocolTest | Out-String)
$pilotProtocolIntegrationTest = node tests/pilot-protocol-integration-test.js
Check "S1e pilot protocol integrates lifecycle and evidence guards" (($LASTEXITCODE -eq 0) -and (($pilotProtocolIntegrationTest | Out-String) -match "pilot-protocol-integration-test: 3 PASS")) ($pilotProtocolIntegrationTest | Out-String)
Check "S2 toolchain directory removed from core" (-not (Test-Path "toolchain"))
Check "S3 capability adapter protocol schemas exist without docs directory" ((-not (Test-Path "docs")) -and (Test-Path "schemas/veripilot.capability.v1.schema.json") -and (Test-Path "schemas/veripilot.adapter-doctor.v1.schema.json") -and (Test-Path "schemas/veripilot.adapter-result.v1.schema.json"))
$verikitDoctorRaw = node lib/verikit-command.js --doctor
$verikitDoctorExit = $LASTEXITCODE
$verikitDoctor = $null
try { $verikitDoctor = $verikitDoctorRaw | ConvertFrom-Json -ErrorAction Stop } catch {}
Check "S4 verikit-command emits adapter doctor version info" (($verikitDoctorExit -eq 0) -and ($null -ne $verikitDoctor) -and ($verikitDoctor.schema_version -eq "veripilot.adapter_doctor.v1") -and ($verikitDoctor.status -eq "available") -and ($verikitDoctor.tools[0].name -eq "VeriKit CLI") -and ($null -ne $verikitDoctor.tools[0].version)) $verikitDoctorRaw
$veripilotDoctorRaw = node lib/veripilot-doctor.js --json
$veripilotDoctorExit = $LASTEXITCODE
$veripilotDoctor = $null
try { $veripilotDoctor = $veripilotDoctorRaw | ConvertFrom-Json -ErrorAction Stop } catch {}
$veripilotDoctorNeedsHelp = ($null -ne $veripilotDoctor) -and ($veripilotDoctor.status -ne "ok")
Check "S4a veripilot-doctor reports installable dependency gaps" (($null -ne $veripilotDoctor) -and ($veripilotDoctor.schema_version -eq "veripilot.doctor.v1") -and (@("ok", "blocked", "missing") -contains $veripilotDoctor.status) -and ($null -ne $veripilotDoctor.verikit) -and ($null -ne $veripilotDoctor.deveco_studio) -and ($null -ne $veripilotDoctor.deveco_cli) -and ((-not $veripilotDoctorNeedsHelp) -or (@($veripilotDoctor.remediation).Count -gt 0))) $veripilotDoctorRaw
Check "S4b veripilot-doctor suggests npm.cmd fallback on Windows" (($null -ne $veripilotDoctor) -and ($veripilotDoctor.deveco_cli.install_hint -match "npm\.cmd"))
node lib/capability-registry.js validate "adapters/deveco-cli/veripilot.capability.json" *> $null
Check "S5 deveco-cli adapter manifest validates" ($LASTEXITCODE -eq 0)
$devecoManifest = Get-Content "adapters/deveco-cli/veripilot.capability.json" -Raw | ConvertFrom-Json
$devecoManifestCommands = @($devecoManifest.commands.PSObject.Properties.Name)
Check "S5a deveco-cli adapter exposes preflight and runtime automation commands" (($devecoManifestCommands -contains "preflight") -and ($devecoManifestCommands -contains "hdc-targets") -and ($devecoManifestCommands -contains "emulator-start") -and ($devecoManifestCommands -contains "emulator-stop") -and ($devecoManifestCommands -contains "swipe") -and ($devecoManifestCommands -contains "input-text") -and ($devecoManifestCommands -contains "key-event") -and ($devecoManifestCommands -contains "click-by-layout"))
$devecoDoctorRaw = node lib/capability-runner.js deveco.cli doctor --json
$devecoDoctorExit = $LASTEXITCODE
$devecoDoctor = $null
try { $devecoDoctor = $devecoDoctorRaw | ConvertFrom-Json -ErrorAction Stop } catch {}
$devecoAdapter = if ($null -ne $devecoDoctor) { $devecoDoctor.adapter_json } else { $null }
$devecoTools = if ($null -ne $devecoAdapter) { @($devecoAdapter.tools) } else { @() }
$devecoCapabilities = if ($null -ne $devecoAdapter) { @($devecoAdapter.capabilities) } else { @() }
$devecoCliTool = @($devecoTools | Where-Object { $_.name -eq "command-line-tools" } | Select-Object -First 1)
$devecoHdcTool = @($devecoTools | Where-Object { $_.name -eq "hdc" } | Select-Object -First 1)
Check "S6 deveco-cli doctor detects SDK and hdc without hard-coded API" (($devecoDoctorExit -eq 0) -and ($null -ne $devecoAdapter) -and ($devecoAdapter.schema_version -eq "veripilot.adapter_doctor.v1") -and (@("available", "partial") -contains $devecoAdapter.status) -and ($devecoCliTool.Count -eq 1) -and ($null -ne $devecoCliTool[0].version) -and ($null -ne $devecoCliTool[0].api_version) -and ($devecoHdcTool.Count -eq 1)) $devecoDoctorRaw
Check "S7 deveco-cli doctor exposes UI evidence commands" (($devecoCapabilities -contains "screenshot") -and ($devecoCapabilities -contains "dump-layout") -and ($devecoCapabilities -contains "click") -and ($devecoCapabilities -contains "unlock") -and ($devecoCapabilities -contains "aa-start")) $devecoDoctorRaw
$devecoPreflightArtifacts = Join-Path $env:TEMP ("devecopreflight-" + [guid]::NewGuid().ToString("N").Substring(0, 8))
$devecoPreflightRaw = node lib/capability-runner.js deveco.cli preflight --project $root --artifacts $devecoPreflightArtifacts --json
$devecoPreflightExit = $LASTEXITCODE
$devecoPreflight = $null
try { $devecoPreflight = $devecoPreflightRaw | ConvertFrom-Json -ErrorAction Stop } catch {}
$devecoPreflightJson = if ($null -ne $devecoPreflight) { $devecoPreflight.adapter_json } else { $null }
Check "S7a deveco-cli preflight reports probed capability states without requiring a device" (($devecoPreflightExit -eq 0) -and ($null -ne $devecoPreflightJson) -and ($devecoPreflightJson.schema_version -eq "veripilot.adapter_result.v1") -and ($devecoPreflightJson.status -eq "ok") -and ($null -ne $devecoPreflightJson.preflight) -and ($devecoPreflightJson.preflight.probe_status -eq "probed") -and ($null -ne $devecoPreflightJson.preflight.toolchain.devecocli.status) -and ($null -ne $devecoPreflightJson.preflight.device_targets.status) -and ($devecoPreflightJson.preflight.signing.debug.required -eq $false)) $devecoPreflightRaw
Remove-Item -Recurse -Force $devecoPreflightArtifacts -ErrorAction SilentlyContinue
$devecoAdapterSource = Get-Content "adapters/deveco-cli/bin/deveco-cli-adapter.js" -Raw
Check "S7b deveco-cli preflight does not warn about empty device targets" (-not ($devecoAdapterSource -match "No hdc target is currently connected|runtime evidence needs an emulator"))
Check "S8 deveco-cli adapter uses devecocli primary path and no hvigor/ohpm direct build" (($devecoAdapterSource -match "devecocli") -and ($devecoAdapterSource -match "--project-path") -and ($devecoAdapterSource -match "docs-catalog") -and ($devecoAdapterSource -match "snapshot_display") -and (-not ($devecoAdapterSource -match "createArkTsScaffold")) -and (-not ($devecoAdapterSource -match "hvigorw")) -and (-not ($devecoAdapterSource -match "ohpm")))
$builtInAdapterDirs = @(Get-ChildItem "adapters" -Directory | Select-Object -ExpandProperty Name)
Check "S9 deveco-cli is the only built-in HarmonyOS toolchain adapter" (($builtInAdapterDirs.Count -eq 1) -and ($builtInAdapterDirs[0] -eq "deveco-cli"))
Check "S10 deveco-cli adapter exposes command-surface drift controls" (($devecoAdapterSource -match "detectDevEcoSurface") -and ($devecoAdapterSource -match "cli_commands") -and ($devecoAdapterSource -match "VERIPILOT_DEVECO_CREATE_ARGS") -and ($devecoAdapterSource -match "VERIPILOT_DEVECO_BUILD_ARGS") -and ($devecoAdapterSource -match "VERIPILOT_DEVECO_RUN_ARGS") -and ($devecoAdapterSource -match "VERIPILOT_DEVECO_LOG_ARGS"))
Check "S11 schemas and evidence helper support generic HAP artifacts" (((Get-Content "schemas/veripilot.capability.v1.schema.json" -Raw) -match "hap_artifact") -and ((Get-Content "schemas/veripilot.adapter-result.v1.schema.json" -Raw) -match "hap_artifact") -and ((Get-Content "lib/pilot-evidence.js" -Raw) -match "hap_artifact"))

# --- 2b. capability adapter registry/runner smoke test (temp dir) ---
$capRoot = Join-Path $env:TEMP ("captest-" + [guid]::NewGuid().ToString("N").Substring(0, 8))
$capDir = Join-Path $capRoot "fake-echo"
New-Item -ItemType Directory -Path (Join-Path $capDir "bin") -Force | Out-Null
@'
const fs = require("fs");
const path = require("path");
const args = process.argv.slice(2);
const cmd = args[0] || "none";
const pIdx = args.indexOf("--project");
const project = pIdx >= 0 ? args[pIdx + 1] : "";
const aIdx = args.indexOf("--artifacts");
const artifacts = aIdx >= 0 ? args[aIdx + 1] : "";
if (cmd === "doctor") {
  console.log(JSON.stringify({
    schema_version: "veripilot.adapter_doctor.v1",
    status: "available",
    adapter_version: "0.1.0",
    tools: [{ name: "fake-tool", version: "1.2.3", api_version: 24, path: project }]
  }));
  process.exit(0);
}
if (cmd === "build") {
  fs.mkdirSync(artifacts, { recursive: true });
  const buildLog = path.join(artifacts, "build.log");
  fs.writeFileSync(buildLog, "BUILD SUCCESS\n");
  if (process.env.FAKE_FAIL === "1") {
    const staleHap = path.join(artifacts, "stale-entry-default-signed.hap");
    fs.writeFileSync(staleHap, "STALE HAP\n");
    console.log(JSON.stringify({
      schema_version: "veripilot.adapter_result.v1",
      status: "failed",
      project,
      tools: [{ name: "fake-tool", version: "1.2.3", api_version: 24 }],
      artifacts: [
        { type: "build_log", path: buildLog, milestone: "M1" },
        { type: "signed_hap", path: staleHap, milestone: "M1" }
      ],
      errors: ["fake build failed"]
    }));
    process.exit(1);
  }
  console.log(JSON.stringify({
    schema_version: "veripilot.adapter_result.v1",
    status: "ok",
    project,
    tools: [{ name: "fake-tool", version: "1.2.3", api_version: 24 }],
    artifacts: [{ type: "build_log", path: buildLog, milestone: "M1" }]
  }));
  process.exit(0);
}
console.log(JSON.stringify({ schema_version: "veripilot.adapter_result.v1", status: "failed" }));
process.exit(2);
'@ | Out-File (Join-Path $capDir "bin/fake-adapter.js") -Encoding utf8
@'
{
  "schema_version": "veripilot.capability.v1",
  "id": "fake.echo",
  "name": "Fake Echo Adapter",
  "kind": "test-adapter",
  "version": "0.1.0",
  "discovery": [
    {
      "path": "${capability_dir}",
      "expects": ["bin/fake-adapter.js"]
    }
  ],
  "commands": {
    "doctor": {
      "argv": ["node", "${capability_dir}/bin/fake-adapter.js", "doctor", "--project", "${project}"],
      "output_schema": "veripilot.adapter_doctor.v1"
    },
    "build": {
      "argv": ["node", "${capability_dir}/bin/fake-adapter.js", "build", "--project", "${project}", "--artifacts", "${artifacts}"],
      "output_schema": "veripilot.adapter_result.v1",
      "evidence": ["build_log"]
    }
  }
}
'@ | Out-File (Join-Path $capDir "veripilot.capability.json") -Encoding utf8
$badCapRoot = Join-Path $env:TEMP ("capbad-" + [guid]::NewGuid().ToString("N").Substring(0, 8))
New-Item -ItemType Directory -Path $badCapRoot -Force | Out-Null
@'
{
  "schema_version": "veripilot.capability.v1",
  "id": "bad.evidence",
  "name": "Bad Evidence",
  "kind": "test-adapter",
  "version": "0.1.0",
  "commands": {
    "doctor": {
      "argv": ["node", "x.js"],
      "evidence": ["unknown_kind"]
    }
  }
}
'@ | Out-File (Join-Path $badCapRoot "veripilot.capability.json") -Encoding utf8
node lib/capability-registry.js validate (Join-Path $badCapRoot "veripilot.capability.json") *> $null
Check "CAP0 capability registry rejects unknown evidence type" ($LASTEXITCODE -ne 0)
Remove-Item -Recurse -Force $badCapRoot
$oldCapabilityPaths = $env:VERIPILOT_CAPABILITY_PATHS
try {
    $env:VERIPILOT_CAPABILITY_PATHS = $capRoot
    node lib/capability-registry.js validate (Join-Path $capDir "veripilot.capability.json") *> $null
    Check "CAP1 capability manifest validates" ($LASTEXITCODE -eq 0)
    $capListRaw = node lib/capability-registry.js list --json
    $capListExit = $LASTEXITCODE
    $capList = $null
    try { $capList = $capListRaw | ConvertFrom-Json -ErrorAction Stop } catch {}
    $capListText = ($capListRaw | Out-String)
    Check "CAP2 capability registry discovers env manifest" (($capListExit -eq 0) -and ($null -ne $capList) -and ($capListText -match '"id":\s*"fake\.echo"') -and ($capListText -match '"status":\s*"available"')) $capListText
    $capDoctorRaw = node lib/capability-registry.js doctor fake.echo --json
    $capDoctorExit = $LASTEXITCODE
    $capDoctor = $null
    try { $capDoctor = $capDoctorRaw | ConvertFrom-Json -ErrorAction Stop } catch {}
    Check "CAP3 capability doctor reports availability" (($capDoctorExit -eq 0) -and ($null -ne $capDoctor) -and ($capDoctor.status -eq "available") -and ($capDoctor.checks[0].ok -eq $true)) $capDoctorRaw
    $capDryRaw = node lib/capability-runner.js fake.echo doctor --project $capDir --dry-run --json
    $capDryExit = $LASTEXITCODE
    $capDry = $null
    try { $capDry = $capDryRaw | ConvertFrom-Json -ErrorAction Stop } catch {}
    Check "CAP4 capability runner resolves argv without executing" (($capDryExit -eq 0) -and ($null -ne $capDry) -and ($capDry.dry_run -eq $true) -and (($capDry.argv -join " ") -match "fake-adapter\.js")) $capDryRaw
    $capRunRaw = node lib/capability-runner.js fake.echo doctor --project $capDir --json
    $capRunExit = $LASTEXITCODE
    $capRun = $null
    $capRunStdout = $null
    try { $capRun = $capRunRaw | ConvertFrom-Json -ErrorAction Stop } catch {}
    if ($null -ne $capRun) { try { $capRunStdout = $capRun.stdout | ConvertFrom-Json -ErrorAction Stop } catch {} }
    Check "CAP5 capability runner executes adapter and captures version output" (($capRunExit -eq 0) -and ($null -ne $capRun) -and ($null -ne $capRunStdout) -and ($capRun.exit_code -eq 0) -and ($capRun.adapter_json.schema_version -eq "veripilot.adapter_doctor.v1") -and ($capRunStdout.tools[0].version -eq "1.2.3") -and ($capRunStdout.tools[0].api_version -eq 24)) $capRunRaw
    $capProject = Join-Path $capRoot "claude-project"
    New-Item -ItemType Directory -Path $capProject -Force | Out-Null
    $oldClaudeProjectDirCap = $env:CLAUDE_PROJECT_DIR
    try {
        $env:CLAUDE_PROJECT_DIR = $capProject
        $capRelRaw = node lib/capability-runner.js fake.echo build --artifacts "VeriPilotWorkspace/doctor/artifacts" --json
        $capRelExit = $LASTEXITCODE
        $capRel = $null
        try { $capRel = $capRelRaw | ConvertFrom-Json -ErrorAction Stop } catch {}
        $expectedRelArtifact = Join-Path $capProject "VeriPilotWorkspace/doctor/artifacts/build.log"
        Check "CAP5a relative artifacts resolve under Claude project" (($capRelExit -eq 0) -and ($null -ne $capRel) -and (Test-Path $expectedRelArtifact) -and ($capRel.argv -contains (Split-Path $expectedRelArtifact -Parent))) $capRelRaw
        Check "CAP5b capability runner defaults project to Claude project root" (($capRelExit -eq 0) -and ($null -ne $capRel) -and ($capRel.argv -contains $capProject) -and ($capRel.adapter_json.project -eq $capProject)) $capRelRaw
    } finally {
        if ($null -eq $oldClaudeProjectDirCap) { Remove-Item Env:CLAUDE_PROJECT_DIR -ErrorAction SilentlyContinue } else { $env:CLAUDE_PROJECT_DIR = $oldClaudeProjectDirCap }
    }
    $capReq = Join-Path $capRoot "req"
    $capOut = Join-Path $capRoot "adapter-out"
    New-Item -ItemType Directory -Path $capReq -Force | Out-Null
    $capBuildRaw = node lib/capability-runner.js fake.echo build --req-dir $capReq --artifacts $capOut --milestone M1 --archive-evidence --json
    $capBuildExit = $LASTEXITCODE
    $capBuild = $null
    try { $capBuild = $capBuildRaw | ConvertFrom-Json -ErrorAction Stop } catch {}
    Check "CAP6 capability runner archives standard adapter evidence" (($capBuildExit -eq 0) -and ($null -ne $capBuild) -and ($capBuild.adapter_json.schema_version -eq "veripilot.adapter_result.v1") -and ($capBuild.archived_evidence[0].ok -eq $true) -and (Test-Path (Join-Path $capReq "artifacts/m1-build.log"))) $capBuildRaw
    $capCallLog = Get-Content (Join-Path $capReq "artifacts/capability-calls.jsonl") -Raw
    Check "CAP6a capability runner records external call trace" (($capBuild.capability_call -eq "artifacts/capability-calls.jsonl") -and ($capCallLog -match '"capability":"fake\.echo"') -and ($capCallLog -match '"command":"build"') -and ($capCallLog -match '"phase":"build_loop"') -and ($capCallLog -match '"status":"ok"'))
    $capFailReq = Join-Path $capRoot "req-fail"
    $capFailOut = Join-Path $capRoot "adapter-fail-out"
    New-Item -ItemType Directory -Path $capFailReq -Force | Out-Null
    $env:FAKE_FAIL = "1"
    $capFailRaw = node lib/capability-runner.js fake.echo build --req-dir $capFailReq --artifacts $capFailOut --milestone M1 --archive-evidence --json
    $capFailExit = $LASTEXITCODE
    Remove-Item Env:FAKE_FAIL -ErrorAction SilentlyContinue
    $capFail = $null
    try { $capFail = $capFailRaw | ConvertFrom-Json -ErrorAction Stop } catch {}
    Check "CAP6b capability runner skips evidence from failed adapter" (($capFailExit -ne 0) -and ($null -ne $capFail) -and ($capFail.adapter_json.status -eq "failed") -and (@($capFail.archived_evidence | Where-Object { $_.ok -eq $true }).Count -eq 0) -and (-not (Test-Path (Join-Path $capFailReq "artifacts/m1-build.log"))) -and (-not (Test-Path (Join-Path $capFailReq "artifacts/m1-entry-default-signed.hap")))) $capFailRaw
    $capFailCallLog = Get-Content (Join-Path $capFailReq "artifacts/capability-calls.jsonl") -Raw
    Check "CAP6c capability runner records failed external call trace" (($capFail.capability_call -eq "artifacts/capability-calls.jsonl") -and ($capFailCallLog -match '"status":"failed"') -and ($capFailCallLog -match '"command":"build"'))
} finally {
    Remove-Item Env:FAKE_FAIL -ErrorAction SilentlyContinue
    if ($null -eq $oldCapabilityPaths) { Remove-Item Env:VERIPILOT_CAPABILITY_PATHS -ErrorAction SilentlyContinue } else { $env:VERIPILOT_CAPABILITY_PATHS = $oldCapabilityPaths }
    Remove-Item -Recurse -Force $capRoot
}

# --- 3. golden recall regression (10 cases) ---
node lib/golden-eval.js --golden tests/golden-mini.json
Check "G1 golden-mini 10 cases" ($LASTEXITCODE -eq 0)

# --- 4. workspace registry smoke test (VeriPilotWorkspace is runtime-generated) ---
$wtmp = Join-Path $env:TEMP ("wsdefault-" + [guid]::NewGuid().ToString("N").Substring(0, 8))
New-Item -ItemType Directory -Path $wtmp -Force | Out-Null
$oldClaudeProjectDirW1 = $env:CLAUDE_PROJECT_DIR
try {
    $env:CLAUDE_PROJECT_DIR = $wtmp
    node lib/registry.js init *> $null
    $w1Exit = $LASTEXITCODE
    $w1Registry = Join-Path $wtmp "VeriPilotWorkspace/registry.json"
    Check "W1 registry default uses VeriPilotWorkspace in Claude project dir" (($w1Exit -eq 0) -and (Test-Path $w1Registry))
} finally {
    if ($null -eq $oldClaudeProjectDirW1) { Remove-Item Env:CLAUDE_PROJECT_DIR -ErrorAction SilentlyContinue } else { $env:CLAUDE_PROJECT_DIR = $oldClaudeProjectDirW1 }
    Remove-Item -Recurse -Force $wtmp
}

# --- 5. state-machine re-entry unit tests (temp dir) ---
$tmp = Join-Path $env:TEMP ("fwtest-" + [guid]::NewGuid().ToString("N").Substring(0, 8))
New-Item -ItemType Directory -Path $tmp -Force | Out-Null
"ir" | Out-File "$tmp/IR.md" -Encoding utf8
"sr" | Out-File "$tmp/SR.md" -Encoding utf8
"km" | Out-File "$tmp/kit-map.md" -Encoding utf8
node lib/state.js init $tmp test-req R3 dummy-project *> $null
node lib/state.js advance $tmp S3 done --input "$tmp/kit-map.md" *> $null
$r1 = node lib/state.js resume $tmp
Check "M1 re-entry: S1-S3 artifacts, no PRD -> resume from S4" ($r1 -eq "resume from S4") $r1
"prd" | Out-File "$tmp/PRD.md" -Encoding utf8
"half" | Out-File "$tmp/PRD.md.tmp" -Encoding utf8       # half-written artifact
$r2 = node lib/state.js resume $tmp
Check "M2 re-entry: half-written PRD (.tmp leftover) -> resume from S4" ($r2 -eq "resume from S4") $r2
Remove-Item "$tmp/PRD.md.tmp"
$hashBefore = (node lib/state.js get $tmp | ConvertFrom-Json).inputs_hash
"km-changed" | Out-File "$tmp/kit-map.md" -Encoding utf8  # upstream input changed
node lib/state.js advance $tmp S4 done --input "$tmp/kit-map.md" *> $null
$hashAfter = (node lib/state.js get $tmp | ConvertFrom-Json).inputs_hash
Check "M3 inputs_hash detects upstream change" ($hashBefore -ne $hashAfter)
"status" | Out-File "$tmp/prd-status.md" -Encoding utf8
@'
{
  "stage": "qa_failed",
  "current_loop": "qa_loop",
  "gate_status": "awaiting_user",
  "milestones": {
    "M1": { "status": "qa_failed" }
  }
}
'@ | Out-File "$tmp/pilot-state.json" -Encoding utf8
node lib/state.js advance $tmp S7 done --input "$tmp/prd-status.md" *> $null
$r3 = node lib/state.js resume $tmp
Check "M4 re-entry: S7/done with qa_failed pilot-state is not complete" ($r3 -eq "resume from S7") $r3
@'
{
  "stage": "qa_accepted",
  "current_loop": "qa_loop",
  "gate_status": "ready_to_advance",
  "milestones": {
    "M1": { "status": "accepted" }
  }
}
'@ | Out-File "$tmp/pilot-state.json" -Encoding utf8
$r4 = node lib/state.js resume $tmp
Check "M5 re-entry: S7/done with accepted milestones is complete" ($r4 -eq "done (nothing to resume)") $r4
node lib/workspace-readme.js update $tmp --milestone M1 *> $null
$readmeManual = Get-Content "$tmp/README.md" -Raw
Check "M6 workspace README helper creates a readable navigation entrypoint" (($LASTEXITCODE -eq 0) -and ($readmeManual -match "veripilot.workspace_readme.v1") -and ($readmeManual -match "IR\.md") -and ($readmeManual -match "PRD\.md"))
$readmeAutoTmp = Join-Path $env:TEMP ("readmetest-" + [guid]::NewGuid().ToString("N").Substring(0, 8))
New-Item -ItemType Directory -Path $readmeAutoTmp -Force | Out-Null
node lib/state.js init $readmeAutoTmp readme-req R3 readme-project *> $null
$readmeAfterInit = Get-Content "$readmeAutoTmp/README.md" -Raw
Check "M7 state init maintains workspace README" (($LASTEXITCODE -eq 0) -and ($readmeAfterInit -match "readme-req") -and ($readmeAfterInit -match "readme-project"))
node lib/pilot-evidence.js summary $readmeAutoTmp --milestone M1 --text "readme evidence refresh" *> $null
$readmeAfterEvidence = Get-Content "$readmeAutoTmp/README.md" -Raw
Check "M8 evidence writes refresh workspace README artifacts" (($LASTEXITCODE -eq 0) -and ($readmeAfterEvidence -match "artifacts/m1-milestone-summary\.md"))
Remove-Item -Recurse -Force $readmeAutoTmp

# --- 5a. empty workspace registry should be a clean first-run state ---
$regtmp = Join-Path $env:TEMP ("regtest-" + [guid]::NewGuid().ToString("N").Substring(0, 8))
$regws = Join-Path $regtmp "VeriPilotWorkspace"
node lib/registry.js init --workspace $regws *> $null
$regInitExit = $LASTEXITCODE
$regList = node lib/registry.js list --workspace $regws
$regListExit = $LASTEXITCODE
Check "R1 registry init creates empty workspace on first run" (($regInitExit -eq 0) -and ($regListExit -eq 0) -and (Test-Path (Join-Path $regws "registry.json")) -and ($regList -match "total: 0")) $regList
Remove-Item -Recurse -Force $regtmp

# --- 5b. IR generation lifecycle unit tests (temp dir) ---
$irtmp = Join-Path $env:TEMP ("irtest-" + [guid]::NewGuid().ToString("N").Substring(0, 8))
New-Item -ItemType Directory -Path $irtmp -Force | Out-Null
@"
# Flower Commerce App IR

Status: Draft

## Product Overview
Local flower ecommerce app.

## User Roles And Permissions
Guest and registered user.

## User Journeys And Functional Requirements
Browse flowers, order delivery, view store map, and receive festival reminders.

## Information Architecture
Home, Detail, Store Map, Account.

## Data Model And Interfaces
Products, stores, orders, favorites.

## Permission Matrix
Location, calendar, account authorization.

## External Configuration
Huawei account and map service configuration.

## Non-Functional Requirements
Performance, security, accessibility.

## Acceptance Criteria
Each core journey has observable checks.

## Technical Implementation Notes
HarmonyOS kits are selected later in selection_loop.

## Change Log
v0.1 initial draft.
"@ | Out-File "$irtmp/IR.md" -Encoding utf8
node lib/ir-lifecycle.js init $irtmp --status draft --source "flower app" *> $null
node lib/ir-lifecycle.js status $irtmp *> $null
Check "IR1 draft IR is not plan-ready" ($LASTEXITCODE -ne 0)
node lib/state.js init $irtmp irtest R3 dummy-project *> $null
node lib/ir-lifecycle.js confirm $irtmp *> $null
Check "IR2 non-auto IR confirm requires explicit approve command" ($LASTEXITCODE -ne 0)
node lib/ir-lifecycle.js confirm $irtmp --approval-command "/veripilot:pilot flower app" *> $null
Check "IR2a repeated base command is not IR approval" ($LASTEXITCODE -ne 0)
node lib/state.js advance $irtmp S2 running *> $null
Check "IR2b state cannot enter plan_loop before explicit IR approval" ($LASTEXITCODE -ne 0)
$irApproveCommand = "/veripilot:pilot approve"
node lib/ir-lifecycle.js confirm $irtmp --approval-command $irApproveCommand *> $null
Check "IR2c explicit approved IR passes lifecycle check" ($LASTEXITCODE -eq 0)
node lib/state.js advance $irtmp S2 running *> $null
Check "IR2d state can enter plan_loop after explicit IR approval" ($LASTEXITCODE -eq 0)
$irReadyNoReviewRaw = node lib/pilot-readiness.js $irtmp --phase plan --json
$irReadyNoReviewExit = $LASTEXITCODE
$irReadyNoReview = $irReadyNoReviewRaw | ConvertFrom-Json
$irReadyNoReviewMiss = @($irReadyNoReview.missing | Where-Object { $_.item -eq "machine review IR_generation_loop" }).Count
Check "IR3 plan readiness blocks confirmed IR without machine review" (($irReadyNoReviewExit -ne 0) -and ($irReadyNoReviewMiss -eq 1)) $irReadyNoReviewRaw
$irReviewPass = ApproveReviewLoop $irtmp "IR_generation_loop"
node lib/pilot-readiness.js $irtmp --phase plan --json *> $null
Check "IR3b plan readiness accepts confirmed and machine-reviewed IR" (($irReviewPass -eq $true) -and ($LASTEXITCODE -eq 0))
Add-Content "$irtmp/IR.md" "`nManual direct edit."
node lib/ir-lifecycle.js status $irtmp --write *> $null
Check "IR4 direct edit after confirm requires review" ($LASTEXITCODE -ne 0)
$irst = Get-Content "$irtmp/ir-state.json" -Raw | ConvertFrom-Json
Check "IR5 drift updates ir-state to needs_review" ($irst.confirmation_status -eq "needs_review") $irst.confirmation_status
node lib/pilot-readiness.js $irtmp --phase plan --json *> $null
Check "IR6 plan readiness blocks unreviewed IR drift" ($LASTEXITCODE -ne 0)
node lib/ir-lifecycle.js confirm $irtmp --auto *> $null
Check "IR7 interactive IR cannot auto-confirm without auto mode" ($LASTEXITCODE -ne 0)
$irAutoTmp = Join-Path $env:TEMP ("irautotest-" + [guid]::NewGuid().ToString("N").Substring(0, 8))
New-Item -ItemType Directory -Path $irAutoTmp -Force | Out-Null
Copy-Item "$irtmp/IR.md" "$irAutoTmp/IR.md"
node lib/ir-lifecycle.js init $irAutoTmp --status draft --source "flower app" --mode auto *> $null
node lib/ir-lifecycle.js confirm $irAutoTmp --auto *> $null
node lib/pilot-readiness.js $irAutoTmp --phase plan --json *> $null
Check "IR8 auto-confirmed IR still needs machine review" ($LASTEXITCODE -ne 0)
$irAutoReviewPass = ApproveReviewLoop $irAutoTmp "IR_generation_loop"
node lib/pilot-readiness.js $irAutoTmp --phase plan --json *> $null
Check "IR8b auto-confirmed and reviewed IR can enter plan_loop" (($irAutoReviewPass -eq $true) -and ($LASTEXITCODE -eq 0))
Remove-Item -Recurse -Force $irAutoTmp

$granTmp = Join-Path $env:TEMP ("granchoice-" + [guid]::NewGuid().ToString("N").Substring(0, 8))
New-Item -ItemType Directory -Path $granTmp -Force | Out-Null
@"
# SR

> Milestone Granularity: normal
> Recommended: true
> Source: user_prompt_required

## SR-1 Add
- Acceptance: BASE_OK
"@ | Out-File "$granTmp/SR.md" -Encoding utf8
@"
# Pilot Plan

## 3. Milestones

### M1: Add
Contains SR:
- SR-1: Add
"@ | Out-File "$granTmp/PilotPlan.md" -Encoding utf8
@"
{
  "schema_version": "veripilot.relations.v1",
  "nodes": [
    { "id": "M1", "type": "milestone" },
    { "id": "SR-1", "type": "sr" }
  ],
  "edges": [
    { "from": "M1", "to": "SR-1", "type": "contains", "strength": "hard", "reason": "M1 owns SR-1" }
  ]
}
"@ | Out-File "$granTmp/relations.json" -Encoding utf8
$granMissingRaw = node lib/pilot-readiness.js $granTmp --phase selection --milestone M1 --json
$granMissingExit = $LASTEXITCODE
$granMissing = $granMissingRaw | ConvertFrom-Json
$granMissingCount = @($granMissing.missing | Where-Object { $_.item -eq "granularity choice" }).Count
Check "IR9 selection readiness blocks missing non-auto granularity choice" (($granMissingExit -ne 0) -and ($granMissingCount -eq 1)) $granMissingRaw
node lib/pilot-evidence.js granularity-choice $granTmp --mode user --selected normal --recommended normal --reason "user chose normal" *> $null
$granReviewPass = ApproveReviewLoop $granTmp "plan_loop"
node lib/pilot-readiness.js $granTmp --phase selection --milestone M1 --json *> $null
Check "IR10 selection readiness accepts recorded granularity choice" (($granReviewPass -eq $true) -and ($LASTEXITCODE -eq 0))
Remove-Item -Recurse -Force $granTmp
@"
# Flower Commerce App IR

## Product Overview
### Product Positioning
Local commerce app.
### Target Users
Guest and Registered User.
### Value Proposition
Fast local delivery.

## User Roles And Permissions
Guest, Registered User, Privacy, Runtime Permissions.

## User Journeys And Functional Requirements
User Story: browse and purchase.
Product List, Search, scan, voice, Browse History, Store Map, Product Detail, price, description, Favorite, Purchase, Order, Payment, Delivery, Address, Notification, Calendar, Payment Password, Biometric, AES, Asset, Share, Contacts, Photo Review, Photo Picker.

## Information Architecture
Page Structure and Navigation.

## Data Model And Interfaces
Local Storage, Preferences, Network API, fallback, mock.

## Permission Matrix
Declarative Permissions, Runtime Permissions, module.json5, Location Permission, Notification Permission, Calendar Permission, Microphone.

## External Configuration
External Configuration, AGC, API Key, Client ID.

## Non-Functional Requirements
Performance, Security, Accessibility, Compatibility.

## Acceptance Criteria
- [ ] Core journey works.

## Technical Implementation Notes
Kit Usage Checklist: account-kit, map-kit, location-kit, notification-kit, calendar-kit, scan-kit, share-kit, contacts-kit, asset-store-kit.

## Change Log
v0.1
"@ | Out-File "$irtmp/IR.md" -Encoding utf8
node lib/ir-coverage.js "$irtmp/IR.md" --profile commerce-local *> $null
Check "IR8 coverage accepts commerce-local complete IR" ($LASTEXITCODE -eq 0)
@"
# Thin IR
Product List only.
"@ | Out-File "$irtmp/IR.md" -Encoding utf8
node lib/ir-coverage.js "$irtmp/IR.md" --profile commerce-local *> $null
Check "IR9 coverage rejects thin commerce-local IR" ($LASTEXITCODE -ne 0)
Remove-Item -Recurse -Force $irtmp

# --- 6. lock stale unit tests (temp dir) ---
$lockJson = '{"owner_pid": 999999999, "created_at": "2026-01-01T00:00:00Z", "req_id": "dead"}'
$lockJson | Out-File "$tmp/.veripilot.lock" -Encoding utf8
$lc = node lib/lock.js check $tmp
Check "L1 dead-pid lock detected as stale" ($lc -eq "stale") $lc
node lib/lock.js acquire $tmp seize-test *> $null
Check "L2 stale lock can be seized" ($LASTEXITCODE -eq 0)
$lc2 = node lib/lock.js check $tmp
Check "L3 after seize lock is held" ([bool]($lc2 -match "held by pid")) $lc2
node lib/lock.js release $tmp *> $null
Check "L4 after release lock is free" ((node lib/lock.js check $tmp) -eq "free")
Remove-Item -Recurse -Force $tmp

# --- 7. pilot protocol unit tests (temp dir) ---
$ptmp = Join-Path $env:TEMP ("pilottest-" + [guid]::NewGuid().ToString("N").Substring(0, 8))
New-Item -ItemType Directory -Path $ptmp -Force | Out-Null
@"
# Pilot Plan

## 3. Milestones

### M1: Base
Contains SR:
- SR-1: Base feature

Acceptance summary:
- SR-1: BASE_OK
"@ | Out-File "$ptmp/PilotPlan.md" -Encoding utf8
@"
## SR-1

Description: Base feature
"@ | Out-File "$ptmp/SR.md" -Encoding utf8
@"
{
  "schema_version": "veripilot.relations.v1",
  "nodes": [
    { "id": "M1", "type": "milestone" },
    { "id": "SR-1", "type": "sr" }
  ],
  "edges": [
    { "from": "M1", "to": "SR-1", "type": "contains", "strength": "hard", "reason": "M1 owns SR-1 scope" }
  ]
}
"@ | Out-File "$ptmp/relations.json" -Encoding utf8
@"
# PRD

## Feature Kit Mapping Table
Must output files

## Data Structures And Keys

## Permission Matrix

## Acceptance Checklist
| SR | Acceptance |
| SR-1 | BASE_OK |
"@ | Out-File "$ptmp/PRD.md" -Encoding utf8
node lib/pilot-check.js $ptmp --state --write *> $null
Check "P1 pilot-check passes minimal PilotPlan/SR/PRD" ($LASTEXITCODE -eq 0)
$pst = Get-Content "$ptmp/pilot-state.json" -Raw | ConvertFrom-Json
Check "P2 pilot-check initializes pilot-state milestone" ($pst.milestones.M1.srs[0] -eq "SR-1")
Check "P2b pilot-check records normalized relation graph" (($pst.relationships.schema_version -eq "veripilot.relations.v1") -and ($pst.relationships.edges[0].type -eq "contains"))
@"
# PRD

## Feature Kit Mapping Table
Must output files
- entry/src/main/ets/pages/Index.ets
| SR | Kit | Implementation |
| SR-1 | arkui | TextInput + Button |

## Data Structures And Keys
none

## Permission Matrix
none

## Acceptance Checklist
| SR | Acceptance |
| SR-1 | BASE_OK |
"@ | Out-File "$ptmp/PRD.md" -Encoding utf8
node lib/contract-check.js $ptmp *> $null
Check "P3 contract-check rejects list-only file mapping" ($LASTEXITCODE -ne 0)
@"
# PRD

## Feature Kit Mapping Table
Must output files
| SR | Kit | Must output files |
| SR-1 | arkui | entry/src/main/ets/pages/Index.ets |

## Data Structures And Keys
none

## Permission Matrix
none

## Acceptance Checklist
| SR | Acceptance |
| SR-1 | BASE_OK |
"@ | Out-File "$ptmp/PRD.md" -Encoding utf8
node lib/contract-check.js $ptmp *> $null
Check "P3b contract-check accepts machine-readable file mapping table" ($LASTEXITCODE -eq 0)
node lib/pilot-check.js $ptmp --approve-plan *> $null
Check "P4 pilot-check approve-plan locks current plan" ($LASTEXITCODE -eq 0)
$pstApproved = Get-Content "$ptmp/pilot-state.json" -Raw | ConvertFrom-Json
node lib/pilot-check.js $ptmp --state *> $null
Check "P5 approve-plan avoids hash self-reference drift" (($LASTEXITCODE -eq 0) -and ($pstApproved.approved_plan_hash -eq $pstApproved.current_plan_hash))
Remove-Item "$ptmp/PRD.md"
node lib/pilot-check.js $ptmp --approve-plan *> $null
Check "P5b approve-plan does not require contract_loop PRD" ($LASTEXITCODE -eq 0)
@"
# PRD

## Feature Kit Mapping Table
| SR | Kit | Must output files |
| SR-1 | arkui | entry/src/main/ets/pages/Index.ets |

## Data Structures And Keys
none

## Permission Matrix
none

## Acceptance Checklist
| SR | Acceptance |
| SR-1 | BASE_OK |
"@ | Out-File "$ptmp/PRD.md" -Encoding utf8
@"
| SR | build-signed |
| SR-1 | PASS |
"@ | Out-File "$ptmp/prd-status.md" -Encoding utf8
New-Item -ItemType Directory -Path "$ptmp/artifacts" -Force | Out-Null
New-Item -ItemType Directory -Path "$ptmp/entry/src/main/ets/pages" -Force | Out-Null
"import x from 'x';`n// BASE_OK" | Out-File "$ptmp/entry/src/main/ets/pages/Index.ets" -Encoding utf8
"hap" | Out-File "$ptmp/source.hap" -Encoding utf8
node lib/pilot-evidence.js copy $ptmp --type signed_hap --source "$ptmp/source.hap" --milestone M1 *> $null
node lib/pilot-qa.js $ptmp --project $ptmp --milestone M1 --write *> $null
Check "P6 pilot-qa rejects incomplete evidence classes" (($LASTEXITCODE -ne 0) -and ((Get-Content "$ptmp/qa-report.md" -Raw) -match "build_log: missing"))
"exit_code=1`nerror=spawnSync C:\Program Files\Huawei\command-line-tools\bin\hvigorw.bat EINVAL`nBUILD FAILED" | Out-File "$ptmp/source-failed-build.log" -Encoding utf8
node lib/pilot-evidence.js copy $ptmp --type build_log --source "$ptmp/source-failed-build.log" --milestone M1 *> $null
node lib/pilot-qa.js $ptmp --project $ptmp --milestone M1 --write *> $null
$failedBuildReport = Get-Content "$ptmp/qa-report.md" -Raw
Check "P6a pilot-qa rejects failed build logs as build evidence" (($LASTEXITCODE -ne 0) -and ($failedBuildReport -match "invalid_build_log") -and ($failedBuildReport -match "build_log: missing"))
node lib/pilot-evidence.js skill-call $ptmp --milestone M0 --subtask "IR-generation" --agent claude --phase ir_generation_loop --skill ir-generation --reason "legacy M0 test" --input "x" --output "IR.md" *> $null
Check "P6a2 pilot-evidence rejects legacy M0 skill-call milestone before QA" (($LASTEXITCODE -ne 0) -and (-not (Test-Path "$ptmp/artifacts/skill-calls.jsonl")))
Remove-Item "$ptmp/artifacts/skill-calls.jsonl" -ErrorAction SilentlyContinue
Remove-Item "$ptmp/artifacts/m1-build.log" -ErrorAction SilentlyContinue
"fake preview png screenshot evidence" | Out-File "$ptmp/artifacts/m1-preview-screenshot.png" -Encoding utf8
node lib/pilot-qa.js $ptmp --project $ptmp --milestone M1 --write *> $null
Check "P6b pilot-qa ignores preview screenshot as runtime app screenshot" (($LASTEXITCODE -ne 0) -and ((Get-Content "$ptmp/qa-report.md" -Raw) -match "app_screenshot: missing"))
Remove-Item "$ptmp/artifacts/m1-preview-screenshot.png"
"BUILD SUCCESSFUL" | Out-File "$ptmp/source-build.log" -Encoding utf8
"verify-app exit 0" | Out-File "$ptmp/source-verify.log" -Encoding utf8
"fake png screenshot evidence" | Out-File "$ptmp/source-screen.png" -Encoding utf8
node lib/pilot-evidence.js copy $ptmp --type build_log --source "$ptmp/source-build.log" --milestone M1 *> $null
node lib/pilot-evidence.js copy $ptmp --type verify_output --source "$ptmp/source-verify.log" --milestone M1 *> $null
node lib/pilot-evidence.js summary $ptmp --milestone M1 --text "M1 task summary" *> $null
node lib/pilot-evidence.js test-result $ptmp --milestone M1 --text "qa test result pass" *> $null
node lib/pilot-evidence.js human-confirmation $ptmp --milestone M1 --action approve --text "user approved plan and QA gate" *> $null
node lib/pilot-evidence.js review-note $ptmp --milestone M1 --reviewer veripilot-review --text "independent review found no extra blocker" *> $null
node lib/pilot-evidence.js skill-call $ptmp --milestone M1 --sr SR-1 --subtask "SR-1 selection" --turn-id "turn-select-1" --turn-index 1 --agent main --phase selection_loop --skill kit-selection --reason "SR-1 requires Kit dispatch" --input "SR-1" --output "arkui" *> $null
node lib/pilot-qa.js $ptmp --project $ptmp --milestone M1 --write *> $null
$missingBuildSkillReport = Get-Content "$ptmp/qa-report.md" -Raw
Check "P6f pilot-qa rejects missing build_loop implementation trace" (($LASTEXITCODE -ne 0) -and ($missingBuildSkillReport -match "build_loop implementation trace"))
node lib/pilot-evidence.js agent-call $ptmp --milestone M1 --sr SR-1 --subtask "SR-1 build" --turn-id "turn-build-1" --turn-index 1 --agent harmony-app-builder --phase build_loop --reason "implement M1 current milestone" --input "SR-1" --output "BASE_OK" *> $null
node lib/pilot-qa.js $ptmp --project $ptmp --milestone M1 --write *> $null
$missingCapabilityReport = Get-Content "$ptmp/qa-report.md" -Raw
Check "P6g pilot-qa rejects missing external build capability trace" (($LASTEXITCODE -ne 0) -and ($missingCapabilityReport -match "external build capability trace"))
node lib/pilot-evidence.js capability-call $ptmp --milestone M1 --capability deveco.cli --command build --phase build_loop --status ok --exit-code 0 --project $ptmp --artifacts "m1-build.log" *> $null
"fake preview png screenshot evidence" | Out-File "$ptmp/artifacts/m1-preview-screenshot.png" -Encoding utf8
node lib/pilot-qa.js $ptmp --project $ptmp --milestone M1 --write *> $null
$previewReport = Get-Content "$ptmp/qa-report.md" -Raw
Check "P6c pilot-qa rejects preview-only visual evidence" (($LASTEXITCODE -ne 0) -and ($previewReport -match "Decision: rejected") -and ($previewReport -match "app_screenshot: missing"))
Remove-Item "$ptmp/artifacts/m1-preview-screenshot.png"
node lib/pilot-evidence.js visual-deferral $ptmp --milestone M1 --mode final --text "user chose final manual DevEco Studio visual acceptance" *> $null
$runtimeAvailablePreflight = @{
    schema_version = "veripilot.capability_call.v1"
    generated_at = "2026-06-30T00:00:00.000Z"
    milestone = "M1"
    phase = "qa_loop"
    capability = "deveco.cli"
    command = "preflight"
    status = "ok"
    exit_code = 0
    adapter_status = "ok"
    adapter_summary = @{
        toolchain = @{
            devecocli = @{ status = "available" }
            hdc = @{ status = "available" }
            emulator_tool = @{ status = "available" }
        }
        device_targets = @{ status = "no_targets"; targets = @() }
        emulators = @{
            status = "available"
            instances = @(
                "Name               Status   Serial  Device Type  OS Version",
                "-----------------  -------  ------  -----------  -------------------",
                "Veripilot Pura 90  stopped  -       phone        HarmonyOS 6.1.1(24)"
            )
        }
    }
} | ConvertTo-Json -Depth 8 -Compress
Remove-Item "$ptmp/artifacts/milestone-m1-human-confirmation.md" -ErrorAction SilentlyContinue
Add-Content "$ptmp/artifacts/capability-calls.jsonl" $runtimeAvailablePreflight
node lib/pilot-qa.js $ptmp --project $ptmp --milestone M1 --write *> $null
$visualDeferredWithoutRuntimeAttemptReport = Get-Content "$ptmp/qa-report.md" -Raw
Check "P6d pilot-qa rejects visual deferral when DevEco runtime path is available but untried" (($LASTEXITCODE -ne 0) -and ($visualDeferredWithoutRuntimeAttemptReport -match "Decision: rejected") -and ($visualDeferredWithoutRuntimeAttemptReport -match "runtime evidence attempt"))
node lib/pilot-evidence.js capability-call $ptmp --milestone M1 --capability deveco.cli --command screenshot --phase qa_loop --status failed --exit-code 1 --project $ptmp --artifacts "screenshot.log" *> $null
node lib/pilot-qa.js $ptmp --project $ptmp --milestone M1 --write *> $null
$visualDeferredReport = Get-Content "$ptmp/qa-report.md" -Raw
$visualDeferredState = Get-Content "$ptmp/pilot-state.json" -Raw | ConvertFrom-Json
Check "P6e pilot-qa allows visual deferral after runtime evidence attempt" (($LASTEXITCODE -eq 0) -and ($visualDeferredReport -match "Decision: visual_deferred") -and ($visualDeferredState.gate_status -eq "ready_to_advance_with_visual_debt") -and ($visualDeferredState.milestones.M1.status -eq "accepted") -and ($visualDeferredState.visual_acceptance_debt.status -eq "deferred_to_final_manual_acceptance"))
Remove-Item "$ptmp/artifacts/milestone-m1-human-confirmation.md" -ErrorAction SilentlyContinue
node lib/pilot-qa.js $ptmp --project $ptmp --milestone M1 --write *> $null
$visualDeferredNoHumanReport = Get-Content "$ptmp/qa-report.md" -Raw
Check "P6f pilot-qa keeps visual deferral stable after runtime attempt and auto run ends" (($LASTEXITCODE -eq 0) -and ($visualDeferredNoHumanReport -match "Decision: visual_deferred") -and ($visualDeferredNoHumanReport -match "covered by explicit visual_deferral"))
node lib/pilot-evidence.js human-confirmation $ptmp --milestone M1 --action approve --text "user approved plan and QA gate" *> $null
node lib/pilot-evidence.js screenshot $ptmp --milestone M1 --source "$ptmp/source-screen.png" *> $null
node lib/pilot-qa.js $ptmp --project $ptmp --milestone M1 --write *> $null
Check "P7 pilot-qa accepts complete evidence classes" ($LASTEXITCODE -eq 0)
$pstQa = Get-Content "$ptmp/pilot-state.json" -Raw | ConvertFrom-Json
Check "P8 pilot-qa records ready gate status" ($pstQa.gate_status -eq "ready_to_advance")
Check "P8b pilot-qa records independent review notes" (((Get-Content "$ptmp/qa-report.md" -Raw) -match "veripilot_review_notes: artifacts/m1-review-notes.md") -and ($pstQa.review_notes[0] -eq "artifacts/m1-review-notes.md"))

$qaScopeTmp = Join-Path $env:TEMP ("qascope-" + [guid]::NewGuid().ToString("N").Substring(0, 8))
New-Item -ItemType Directory -Path "$qaScopeTmp/entry/src/main/ets/pages" -Force | Out-Null
@"
# Pilot Plan

## 3. Milestones

### M1: Current
Contains SR:
- SR-1: Current feature

### M2: Future
Contains SR:
- SR-2: Future feature
"@ | Out-File "$qaScopeTmp/PilotPlan.md" -Encoding utf8
@"
# PRD

## Feature Kit Mapping Table
| SR | Kit | Must output files |
| SR-1 | arkui | entry/src/main/ets/pages/Index.ets |
| SR-2 | arkui | entry/src/main/ets/pages/Index.ets |

## Permission Matrix
none

## Acceptance Checklist
| Milestone | SR | Acceptance |
| M1 | SR-1 | BASE_OK |
| M2 | SR-2 | FUTURE_OK |
"@ | Out-File "$qaScopeTmp/PRD.md" -Encoding utf8
@"
| SR | build |
| SR-1 | PASS |
"@ | Out-File "$qaScopeTmp/prd-status.md" -Encoding utf8
@"
import x from 'x';
// BASE_OK
// FUTURE_OK
"@ | Out-File "$qaScopeTmp/entry/src/main/ets/pages/Index.ets" -Encoding utf8
"hap" | Out-File "$qaScopeTmp/source.hap" -Encoding utf8
"BUILD SUCCESSFUL exit_code=0" | Out-File "$qaScopeTmp/source-build.log" -Encoding utf8
"verify-app exit 0" | Out-File "$qaScopeTmp/source-verify.log" -Encoding utf8
"fake png screenshot evidence" | Out-File "$qaScopeTmp/source-screen.png" -Encoding utf8
node lib/pilot-evidence.js copy $qaScopeTmp --type hap_artifact --source "$qaScopeTmp/source.hap" --milestone M1 *> $null
node lib/pilot-evidence.js copy $qaScopeTmp --type build_log --source "$qaScopeTmp/source-build.log" --milestone M1 *> $null
node lib/pilot-evidence.js copy $qaScopeTmp --type verify_output --source "$qaScopeTmp/source-verify.log" --milestone M1 *> $null
node lib/pilot-evidence.js screenshot $qaScopeTmp --milestone M1 --source "$qaScopeTmp/source-screen.png" *> $null
node lib/pilot-evidence.js summary $qaScopeTmp --milestone M1 --text "M1 summary" *> $null
node lib/pilot-evidence.js test-result $qaScopeTmp --milestone M1 --text "M1 tests pass" *> $null
node lib/pilot-evidence.js human-confirmation $qaScopeTmp --milestone M1 --action approve --text "approved" *> $null
node lib/pilot-evidence.js skill-call $qaScopeTmp --milestone M1 --sr SR-1 --subtask "SR-1 selection" --turn-id "turn-select-1" --turn-index 1 --agent main --phase selection_loop --skill kit-selection --reason "dispatch SR-1" --input "SR-1" --output "arkui" *> $null
node lib/pilot-evidence.js agent-call $qaScopeTmp --milestone M1 --sr SR-1 --subtask "SR-1 build" --turn-id "turn-build-1" --turn-index 1 --agent harmony-app-builder --phase build_loop --reason "implemented M1 only" --input "SR-1" --output "BASE_OK" *> $null
node lib/pilot-evidence.js capability-call $qaScopeTmp --milestone M1 --capability deveco.cli --command build --phase build_loop --status ok --exit-code 0 --project $qaScopeTmp --artifacts "m1-build.log" *> $null
$qaScopeRaw = node lib/pilot-qa.js $qaScopeTmp --project $qaScopeTmp --milestone M1 2>&1
$qaScopeExit = $LASTEXITCODE
Check "P8c pilot-qa rejects future milestone source anchors" (($qaScopeExit -ne 0) -and ($qaScopeRaw -match "milestone scope clean") -and ($qaScopeRaw -match "FUTURE_OK"))
Remove-Item -Recurse -Force $qaScopeTmp

$qaTraceTmp = Join-Path $env:TEMP ("qatrace-" + [guid]::NewGuid().ToString("N").Substring(0, 8))
New-Item -ItemType Directory -Path "$qaTraceTmp/entry/src/main/ets/pages" -Force | Out-Null
@"
# Pilot Plan

## 3. Milestones

### M1: Current
Contains SR:
- SR-1: Current feature

### M2: Future
Contains SR:
- SR-2: Future feature
"@ | Out-File "$qaTraceTmp/PilotPlan.md" -Encoding utf8
@"
# PRD

## Feature Kit Mapping Table
| SR | Kit | Must output files |
| SR-1 | arkui | entry/src/main/ets/pages/Index.ets |
| SR-2 | arkui | entry/src/main/ets/pages/Index.ets |

## Permission Matrix
none

## Acceptance Checklist
| Milestone | SR | Acceptance |
| M1 | SR-1 | BASE_OK |
| M2 | SR-2 | FUTURE_OK |
"@ | Out-File "$qaTraceTmp/PRD.md" -Encoding utf8
@"
| SR | build |
| SR-1 | PASS |
"@ | Out-File "$qaTraceTmp/prd-status.md" -Encoding utf8
@"
import x from 'x';
// BASE_OK
"@ | Out-File "$qaTraceTmp/entry/src/main/ets/pages/Index.ets" -Encoding utf8
"hap" | Out-File "$qaTraceTmp/source.hap" -Encoding utf8
"BUILD SUCCESSFUL exit_code=0" | Out-File "$qaTraceTmp/source-build.log" -Encoding utf8
"verify-app exit 0" | Out-File "$qaTraceTmp/source-verify.log" -Encoding utf8
"fake png screenshot evidence" | Out-File "$qaTraceTmp/source-screen.png" -Encoding utf8
node lib/pilot-evidence.js copy $qaTraceTmp --type hap_artifact --source "$qaTraceTmp/source.hap" --milestone M1 *> $null
node lib/pilot-evidence.js copy $qaTraceTmp --type build_log --source "$qaTraceTmp/source-build.log" --milestone M1 *> $null
node lib/pilot-evidence.js copy $qaTraceTmp --type verify_output --source "$qaTraceTmp/source-verify.log" --milestone M1 *> $null
node lib/pilot-evidence.js screenshot $qaTraceTmp --milestone M1 --source "$qaTraceTmp/source-screen.png" *> $null
node lib/pilot-evidence.js summary $qaTraceTmp --milestone M1 --text "M1 summary" *> $null
node lib/pilot-evidence.js test-result $qaTraceTmp --milestone M1 --text "M1 tests pass" *> $null
node lib/pilot-evidence.js human-confirmation $qaTraceTmp --milestone M1 --action approve --text "approved" *> $null
node lib/pilot-evidence.js skill-call $qaTraceTmp --milestone M1 --sr SR-1 --subtask "SR-1 selection" --turn-id "turn-select-1" --turn-index 1 --agent main --phase selection_loop --skill kit-selection --reason "dispatch SR-1" --input "SR-1" --output "arkui" *> $null
node lib/pilot-evidence.js agent-call $qaTraceTmp --milestone M1 --sr SR-1 --subtask "SR-1 build" --turn-id "turn-build-1" --turn-index 1 --agent harmony-app-builder --phase build_loop --reason "implemented M1 only" --input "SR-1" --output "BASE_OK" *> $null
node lib/pilot-evidence.js agent-call $qaTraceTmp --milestone M2 --sr SR-2 --subtask "SR-2 build" --turn-id "turn-build-2" --turn-index 2 --agent harmony-app-builder --phase build_loop --reason "future milestone was built too early" --input "SR-2" --output "FUTURE_OK" *> $null
node lib/pilot-evidence.js capability-call $qaTraceTmp --milestone M1 --capability deveco.cli --command build --phase build_loop --status ok --exit-code 0 --project $qaTraceTmp --artifacts "m1-build.log" *> $null
$qaTraceRaw = node lib/pilot-qa.js $qaTraceTmp --project $qaTraceTmp --milestone M1 2>&1
$qaTraceExit = $LASTEXITCODE
Check "P8d pilot-qa rejects future milestone build trace before current acceptance" (($qaTraceExit -ne 0) -and ($qaTraceRaw -match "future milestone build trace") -and ($qaTraceRaw -match "M2"))
Remove-Item -Recurse -Force $qaTraceTmp

$qaCapTmp = Join-Path $env:TEMP ("qacap-" + [guid]::NewGuid().ToString("N").Substring(0, 8))
New-Item -ItemType Directory -Path "$qaCapTmp/entry/src/main/ets/pages" -Force | Out-Null
@"
# Pilot Plan

## 3. Milestones

### M1: Current
Contains SR:
- SR-1: Current feature

### M2: Future
Contains SR:
- SR-2: Future feature
"@ | Out-File "$qaCapTmp/PilotPlan.md" -Encoding utf8
@"
# PRD

## Feature Kit Mapping Table
| SR | Kit | Must output files |
| SR-1 | arkui | entry/src/main/ets/pages/Index.ets |
| SR-2 | arkui | entry/src/main/ets/pages/Index.ets |

## Permission Matrix
none

## Acceptance Checklist
| Milestone | SR | Acceptance |
| M1 | SR-1 | BASE_OK |
| M2 | SR-2 | FUTURE_OK |
"@ | Out-File "$qaCapTmp/PRD.md" -Encoding utf8
@"
| SR | build |
| SR-1 | PASS |
"@ | Out-File "$qaCapTmp/prd-status.md" -Encoding utf8
@"
import x from 'x';
// BASE_OK
"@ | Out-File "$qaCapTmp/entry/src/main/ets/pages/Index.ets" -Encoding utf8
"hap" | Out-File "$qaCapTmp/source.hap" -Encoding utf8
"BUILD SUCCESSFUL exit_code=0" | Out-File "$qaCapTmp/source-build.log" -Encoding utf8
"verify-app exit 0" | Out-File "$qaCapTmp/source-verify.log" -Encoding utf8
"fake png screenshot evidence" | Out-File "$qaCapTmp/source-screen.png" -Encoding utf8
node lib/pilot-evidence.js copy $qaCapTmp --type hap_artifact --source "$qaCapTmp/source.hap" --milestone M1 *> $null
node lib/pilot-evidence.js copy $qaCapTmp --type build_log --source "$qaCapTmp/source-build.log" --milestone M1 *> $null
node lib/pilot-evidence.js copy $qaCapTmp --type verify_output --source "$qaCapTmp/source-verify.log" --milestone M1 *> $null
node lib/pilot-evidence.js screenshot $qaCapTmp --milestone M1 --source "$qaCapTmp/source-screen.png" *> $null
node lib/pilot-evidence.js summary $qaCapTmp --milestone M1 --text "M1 summary" *> $null
node lib/pilot-evidence.js test-result $qaCapTmp --milestone M1 --text "M1 tests pass" *> $null
node lib/pilot-evidence.js human-confirmation $qaCapTmp --milestone M1 --action approve --text "approved" *> $null
node lib/pilot-evidence.js skill-call $qaCapTmp --milestone M1 --sr SR-1 --subtask "SR-1 selection" --turn-id "turn-select-1" --turn-index 1 --agent main --phase selection_loop --skill kit-selection --reason "dispatch SR-1" --input "SR-1" --output "arkui" *> $null
node lib/pilot-evidence.js agent-call $qaCapTmp --milestone M1 --sr SR-1 --subtask "SR-1 build" --turn-id "turn-build-1" --turn-index 1 --agent harmony-app-builder --phase build_loop --reason "implemented M1 only" --input "SR-1" --output "BASE_OK" *> $null
node lib/pilot-evidence.js capability-call $qaCapTmp --milestone M1 --capability deveco.cli --command build --phase build_loop --status ok --exit-code 0 --project $qaCapTmp --artifacts "m1-build.log" *> $null
node lib/pilot-evidence.js capability-call $qaCapTmp --milestone M2 --capability deveco.cli --command build --phase build_loop --status ok --exit-code 0 --project $qaCapTmp --artifacts "m2-build.log" *> $null
$qaCapRaw = node lib/pilot-qa.js $qaCapTmp --project $qaCapTmp --milestone M1 2>&1
$qaCapExit = $LASTEXITCODE
Check "P8e pilot-qa rejects future milestone capability trace before current acceptance" (($qaCapExit -ne 0) -and ($qaCapRaw -match "future milestone capability trace") -and ($qaCapRaw -match "M2"))
Remove-Item -Recurse -Force $qaCapTmp

$qaPrevTmp = Join-Path $env:TEMP ("qaprev-" + [guid]::NewGuid().ToString("N").Substring(0, 8))
New-Item -ItemType Directory -Path "$qaPrevTmp/entry/src/main/ets/pages" -Force | Out-Null
@"
# Pilot Plan

## 3. Milestones

### M1: Previous
Contains SR:
- SR-1: Previous feature

### M2: Current
Contains SR:
- SR-2: Current feature
"@ | Out-File "$qaPrevTmp/PilotPlan.md" -Encoding utf8
@"
# PRD

## Feature Kit Mapping Table
| SR | Kit | Must output files |
| SR-2 | arkui | entry/src/main/ets/pages/Index.ets |

## Permission Matrix
none

## Acceptance Checklist
| Milestone | SR | Acceptance |
| M2 | SR-2 | CURRENT_OK |
"@ | Out-File "$qaPrevTmp/PRD.md" -Encoding utf8
@"
| SR | build |
| SR-2 | PASS |
"@ | Out-File "$qaPrevTmp/prd-status.md" -Encoding utf8
@'
{
  "milestones": {
    "M1": { "status": "pending", "srs": ["SR-1"] },
    "M2": { "status": "in_progress", "srs": ["SR-2"] }
  },
  "current_milestone": "M2"
}
'@ | Out-File "$qaPrevTmp/pilot-state.json" -Encoding utf8
@"
import x from 'x';
// CURRENT_OK
"@ | Out-File "$qaPrevTmp/entry/src/main/ets/pages/Index.ets" -Encoding utf8
"hap" | Out-File "$qaPrevTmp/source.hap" -Encoding utf8
"BUILD SUCCESSFUL exit_code=0" | Out-File "$qaPrevTmp/source-build.log" -Encoding utf8
"verify-app exit 0" | Out-File "$qaPrevTmp/source-verify.log" -Encoding utf8
"fake png screenshot evidence" | Out-File "$qaPrevTmp/source-screen.png" -Encoding utf8
node lib/pilot-evidence.js copy $qaPrevTmp --type hap_artifact --source "$qaPrevTmp/source.hap" --milestone M2 *> $null
node lib/pilot-evidence.js copy $qaPrevTmp --type build_log --source "$qaPrevTmp/source-build.log" --milestone M2 *> $null
node lib/pilot-evidence.js copy $qaPrevTmp --type verify_output --source "$qaPrevTmp/source-verify.log" --milestone M2 *> $null
node lib/pilot-evidence.js screenshot $qaPrevTmp --milestone M2 --source "$qaPrevTmp/source-screen.png" *> $null
node lib/pilot-evidence.js summary $qaPrevTmp --milestone M2 --text "M2 summary" *> $null
node lib/pilot-evidence.js test-result $qaPrevTmp --milestone M2 --text "M2 tests pass" *> $null
node lib/pilot-evidence.js human-confirmation $qaPrevTmp --milestone M2 --action approve --text "approved" *> $null
node lib/pilot-evidence.js skill-call $qaPrevTmp --milestone M2 --sr SR-2 --subtask "SR-2 selection" --turn-id "turn-select-2" --turn-index 1 --agent main --phase selection_loop --skill kit-selection --reason "dispatch SR-2" --input "SR-2" --output "arkui" *> $null
node lib/pilot-evidence.js agent-call $qaPrevTmp --milestone M2 --sr SR-2 --subtask "SR-2 build" --turn-id "turn-build-2" --turn-index 1 --agent harmony-app-builder --phase build_loop --reason "implemented M2" --input "SR-2" --output "CURRENT_OK" *> $null
node lib/pilot-evidence.js capability-call $qaPrevTmp --milestone M2 --capability deveco.cli --command build --phase build_loop --status ok --exit-code 0 --project $qaPrevTmp --artifacts "m2-build.log" *> $null
$qaPrevRaw = node lib/pilot-qa.js $qaPrevTmp --project $qaPrevTmp --milestone M2 2>&1
$qaPrevExit = $LASTEXITCODE
Check "P8f pilot-qa rejects current milestone before previous milestone accepted" (($qaPrevExit -ne 0) -and ($qaPrevRaw -match "previous milestones accepted") -and ($qaPrevRaw -match "M1"))
Remove-Item -Recurse -Force $qaPrevTmp

Remove-Item "$ptmp/artifacts/milestone-m1-human-confirmation.md"
node lib/pilot-qa.js $ptmp --project $ptmp --milestone M1 --write --auto *> $null
Check "P9 pilot-qa auto mode does not require human confirmation" (($LASTEXITCODE -eq 0) -and ((Get-Content "$ptmp/qa-report.md" -Raw) -match "human_confirmation_answers: not_required"))
$pstAutoPass = Get-Content "$ptmp/pilot-state.json" -Raw | ConvertFrom-Json
Check "P9b pilot-qa records VeriPilot auto-run acceptance attempt" (($pstAutoPass.veripilot_auto.status -eq "running") -and ($pstAutoPass.veripilot_auto.run_id -match "^vpa-") -and ($pstAutoPass.milestones.M1.acceptance.total_attempts -ge 1) -and (Test-Path "$ptmp/artifacts/veripilot-auto-events.jsonl"))
node lib/pilot-auto.js start $ptmp --run-id vpa-default --current-loop qa_loop *> $null
$pstAutoDefault = Get-Content "$ptmp/pilot-state.json" -Raw | ConvertFrom-Json
Check "P9c pilot-auto default milestone acceptance limit is 3" (($LASTEXITCODE -eq 0) -and ($pstAutoDefault.veripilot_auto.acceptance_limit_default -eq 3))
$autocfgWs = Join-Path $env:TEMP ("autocfg-" + [guid]::NewGuid().ToString("N").Substring(0, 8))
$autocfgReq = Join-Path $autocfgWs "req"
New-Item -ItemType Directory -Path $autocfgReq -Force | Out-Null
"{}" | Out-File "$autocfgReq/pilot-state.json" -Encoding utf8
node lib/pilot-auto.js config --workspace $autocfgWs --acceptance-limit 4 *> $null
node lib/pilot-auto.js start $autocfgReq --run-id vpa-configured --current-loop qa_loop *> $null
$pstAutoConfigured = Get-Content "$autocfgReq/pilot-state.json" -Raw | ConvertFrom-Json
Check "P9c2 pilot-auto uses configured global default limit" (($LASTEXITCODE -eq 0) -and ($pstAutoConfigured.veripilot_auto.acceptance_limit_default -eq 4))
Remove-Item -Recurse -Force $autocfgWs
node lib/pilot-auto.js start $ptmp --run-id vpa-disabled --current-loop qa_loop --disable-loop qa_loop *> $null
node lib/pilot-qa.js $ptmp --project $ptmp --milestone M1 --write --auto *> $null
$pstAutoDisabled = Get-Content "$ptmp/pilot-state.json" -Raw | ConvertFrom-Json
$disabledReport = Get-Content "$ptmp/qa-report.md" -Raw
Check "P9c3 pilot-qa ends auto run when qa_loop is disabled" (($LASTEXITCODE -ne 0) -and ($pstAutoDisabled.veripilot_auto.status -eq "ended") -and ($pstAutoDisabled.veripilot_auto.end_reason -eq "auto_loop_disabled") -and ($disabledReport -match "human_confirmation_answers: missing"))
Remove-Item "$ptmp/artifacts/m1-build.log" -ErrorAction SilentlyContinue
node lib/pilot-auto.js start $ptmp --limit 2 --run-id vpa-limit --current-loop qa_loop *> $null
node lib/pilot-qa.js $ptmp --project $ptmp --milestone M1 --write --auto *> $null
$qaAutoExit1 = $LASTEXITCODE
$pstAutoLimit1 = Get-Content "$ptmp/pilot-state.json" -Raw | ConvertFrom-Json
node lib/pilot-qa.js $ptmp --project $ptmp --milestone M1 --write --auto *> $null
$qaAutoExit2 = $LASTEXITCODE
$pstAutoLimit2 = Get-Content "$ptmp/pilot-state.json" -Raw | ConvertFrom-Json
$autoEvents = Get-Content "$ptmp/artifacts/veripilot-auto-events.jsonl" -Raw
Check "P9d pilot-qa counts current VeriPilot auto run attempts" (($qaAutoExit1 -ne 0) -and ($pstAutoLimit1.veripilot_auto.status -eq "running") -and ($pstAutoLimit1.milestones.M1.acceptance.current_auto_run_id -eq "vpa-limit") -and ($pstAutoLimit1.milestones.M1.acceptance.current_auto_attempts -eq 1) -and ($pstAutoLimit1.milestones.M1.acceptance.current_auto_limit -eq 2))
Check "P9e pilot-qa stops auto when milestone limit is reached" (($qaAutoExit2 -ne 0) -and ($pstAutoLimit2.veripilot_auto.status -eq "ended") -and ($pstAutoLimit2.veripilot_auto.end_reason -eq "auto_acceptance_limit_reached") -and ($pstAutoLimit2.last_blocker.type -eq "auto_acceptance_limit_reached") -and ($pstAutoLimit2.milestones.M1.acceptance.current_auto_attempts -eq 2))
Check "P9f pilot-auto writes attempt and stop events" (($autoEvents -match "milestone_acceptance_attempt") -and ($autoEvents -match "auto_acceptance_limit_reached") -and ($autoEvents -match "veripilot_auto_run_stop"))
node lib/pilot-qa.js $ptmp --project $ptmp --milestone M1 --write --auto *> $null
$pstAutoEnded = Get-Content "$ptmp/pilot-state.json" -Raw | ConvertFrom-Json
Check "P9g ended VeriPilot auto run is not restarted by bare --auto" (($LASTEXITCODE -ne 0) -and ($pstAutoEnded.veripilot_auto.status -eq "ended") -and ($pstAutoEnded.milestones.M1.acceptance.current_auto_attempts -eq 2))
@"
import x from 'x';
@Component
struct Bad {
  onDelete: (id: number) => void = (id: number): void => {};
  build() {
    // BASE_OK
  }
}
"@ | Out-File "$ptmp/entry/src/main/ets/pages/Index.ets" -Encoding utf8
node lib/static-gate.js $ptmp --project $ptmp *> $null
Check "P10 static-gate rejects ArkTS runtime callback defaults" ($LASTEXITCODE -ne 0)
@"
import x from 'x';
@Component
struct BadImplicitReturn {
  build() {
    ToDoItem({
      task: new TaskItem(1, 'x'),
      onDelete: (id: number) => {
        // BASE_OK
      }
    })
  }
}
"@ | Out-File "$ptmp/entry/src/main/ets/pages/Index.ets" -Encoding utf8
node lib/static-gate.js $ptmp --project $ptmp *> $null
Check "P10a0 static-gate rejects ArkTS implicit typed arrow return" ($LASTEXITCODE -ne 0)
$permTmp = Join-Path $env:TEMP ("pilotperm-" + [guid]::NewGuid().ToString("N").Substring(0, 8))
New-Item -ItemType Directory -Path "$permTmp/entry/src/main/ets/pages" -Force | Out-Null
New-Item -ItemType Directory -Path "$permTmp/entry/src/main" -Force | Out-Null
@"
# PRD

## Feature Kit Mapping Table
| SR | Kit | Must output files |
| SR-1 | arkui | entry/src/main/ets/pages/Index.ets |

## Permission Matrix
none

## Acceptance Checklist
| SR | Acceptance |
| SR-1 | BASE_OK |
"@ | Out-File "$permTmp/PRD.md" -Encoding utf8
"import x from 'x';`n// BASE_OK" | Out-File "$permTmp/entry/src/main/ets/pages/Index.ets" -Encoding utf8
@"
{
  "module": {
    "requestPermissions": [
      { "name": "ohos.permission.INTERNET" }
    ]
  }
}
"@ | Out-File "$permTmp/entry/src/main/module.json5" -Encoding utf8
node lib/static-gate.js $permTmp --project $permTmp *> $null
Check "P10a static-gate rejects module permissions not declared in PRD" ($LASTEXITCODE -ne 0)
"{ `"module`": {} }" | Out-File "$permTmp/entry/src/main/module.json5" -Encoding utf8
New-Item -ItemType Directory -Path "$permTmp/VeriPilotWorkspace/old" -Force | Out-Null
@"
{
  "module": {
    "requestPermissions": [
      { "name": "ohos.permission.INTERNET" }
    ]
  }
}
"@ | Out-File "$permTmp/VeriPilotWorkspace/old/module.json5" -Encoding utf8
node lib/static-gate.js $permTmp --project $permTmp *> $null
Check "P10a1 static-gate ignores VeriPilotWorkspace artifacts" ($LASTEXITCODE -eq 0)
Remove-Item -Recurse -Force $permTmp
@"
# Pilot Plan

## 3. Milestones

### M1: Add
- SR-1: Add item

### M2: Delete
- SR-2: Delete item
"@ | Out-File "$ptmp/PilotPlan.md" -Encoding utf8
@"
{
  "schema_version": "veripilot.relations.v1",
  "nodes": [
    { "id": "M1", "type": "milestone" },
    { "id": "M2", "type": "milestone" },
    { "id": "SR-1", "type": "sr" },
    { "id": "SR-2", "type": "sr" }
  ],
  "edges": [
    { "from": "M1", "to": "SR-1", "type": "contains", "strength": "hard", "reason": "M1 owns SR-1 scope" },
    { "from": "M2", "to": "SR-2", "type": "contains", "strength": "hard", "reason": "M2 owns SR-2 scope" },
    { "from": "M2", "to": "M1", "type": "sequenced_after", "strength": "soft", "reason": "M2 is implemented after M1 for review order only" }
  ]
}
"@ | Out-File "$ptmp/relations.json" -Encoding utf8
@"
# PRD

## Feature Kit Mapping Table
| SR | Kit | Must output files |
| SR-1 | arkui | entry/src/main/ets/pages/Index.ets |
| SR-2 | arkui | entry/src/main/ets/pages/Index.ets |

## Permission Matrix
none

## Acceptance Checklist

### M1 SR-1
- TODO_ADD_OK

### M2 SR-2
- TODO_DELETE_OK
"@ | Out-File "$ptmp/PRD.md" -Encoding utf8
@"
import x from 'x';
// TODO_ADD_OK
"@ | Out-File "$ptmp/entry/src/main/ets/pages/Index.ets" -Encoding utf8
node lib/static-gate.js $ptmp --project $ptmp --milestone M1 *> $null
Check "P10b static-gate milestone scope ignores future PRDCHECK anchors" ($LASTEXITCODE -eq 0)
node lib/static-gate.js $ptmp --project $ptmp *> $null
Check "P10c static-gate global scope still catches all PRDCHECK anchors" ($LASTEXITCODE -ne 0)
@"
# PRD

## Feature Kit Mapping Table
| SR | Kit | Must output files |
| SR-1 | arkui | entry/src/main/ets/pages/Index.ets |
| SR-2 | arkui | entry/src/main/ets/pages/Index.ets |

## Permission Matrix
none

## Acceptance Checklist
| Milestone | SR | Acceptance |
| M1 | SR-1 | TODO_ADD_OK |
| M2 | SR-2 | TODO_DELETE_OK |
"@ | Out-File "$ptmp/PRD.md" -Encoding utf8
@"
import x from 'x';
// TODO_ADD_OK
"@ | Out-File "$ptmp/entry/src/main/ets/pages/Index.ets" -Encoding utf8
node lib/pilot-scope.js $ptmp --project $ptmp --milestone M1 *> $null
Check "P10d pilot-scope allows current milestone evidence in shared file" ($LASTEXITCODE -eq 0)
@"
# PRD

## Feature Kit Mapping Table
| SR | Kit | Must output files |
| SR-1 | arkui | entry/src/main/ets/pages/Index.ets |
| SR-2 | arkui | entry/src/main/ets/pages/Index.ets |

## Permission Matrix
none

## Acceptance Checklist
| Milestone | SR | Acceptance |
| M1 | SR-1 | TODO_ADD_OK |
| M2 | SR-2 | TODO_DELETE_OK |

## Red Lines
- M2 must not be implemented during M1. Historical notes may mention TODO_ADD_OK and TODO_DELETE_OK, but scope ownership comes from §6 only.
"@ | Out-File "$ptmp/PRD.md" -Encoding utf8
node lib/pilot-scope.js $ptmp --project $ptmp --milestone M1 *> $null
Check "P10d2 pilot-scope ignores PRDCHECK mentions outside acceptance section" ($LASTEXITCODE -eq 0)
New-Item -ItemType Directory -Path "$ptmp/VeriPilotWorkspace/trace" -Force | Out-Null
'{"note":"TODO_DELETE_OK appears in trajectory evidence, not implementation source"}' | Out-File "$ptmp/VeriPilotWorkspace/trace/trajectory.json" -Encoding utf8
node lib/pilot-scope.js $ptmp --project $ptmp --milestone M1 *> $null
Check "P10d3 pilot-scope ignores VeriPilot evidence workspace copies" ($LASTEXITCODE -eq 0)
Add-Content "$ptmp/entry/src/main/ets/pages/Index.ets" "// TODO_DELETE_OK"
node lib/pilot-scope.js $ptmp --project $ptmp --milestone M1 *> $null
Check "P10e pilot-scope rejects future milestone evidence in shared file" ($LASTEXITCODE -ne 0)
node lib/pilot-scope.js $ptmp --project $ptmp --milestone M1 --write *> $null
$scopeState = Get-Content "$ptmp/pilot-state.json" -Raw | ConvertFrom-Json
Check "P10f pilot-scope records milestone scope blocker" (($LASTEXITCODE -ne 0) -and ($scopeState.last_blocker.type -eq "milestone_scope_violation") -and ($scopeState.scope_guard.future_hits[0].mark -eq "TODO_DELETE_OK"))
"km" | Out-File "$ptmp/kit-map.md" -Encoding utf8
node lib/pilot-readiness.js $ptmp --phase build --milestone M1 --project $ptmp --json *> $null
Check "P10g pilot-readiness blocks build on milestone scope violation" ($LASTEXITCODE -ne 0)
Remove-Item "$ptmp/PRD.md"
node lib/pilot-readiness.js $ptmp --phase build --milestone M1 --json *> $null
Check "P10h pilot-readiness blocks build before PRD exists" ($LASTEXITCODE -ne 0)
@"
# PRD

## Feature Kit Mapping Table
Must output files
- entry/src/main/ets/pages/Index.ets
| SR | Kit | Implementation |
| SR-1 | arkui | TextInput + Button |

## Data Structures And Keys
none

## Permission Matrix
none

## Acceptance Checklist
| SR | Acceptance |
| SR-1 | BASE_OK |
"@ | Out-File "$ptmp/PRD.md" -Encoding utf8
$badReadinessRaw = node lib/pilot-readiness.js $ptmp --phase build --milestone M1 --project $ptmp --json
$badReadinessExit = $LASTEXITCODE
$badReadiness = $badReadinessRaw | ConvertFrom-Json
$badReadinessContractMiss = @($badReadiness.missing | Where-Object { $_.item -eq "PRD contract" }).Count
Check "P10i pilot-readiness blocks build on invalid PRD mapping protocol" (($badReadinessExit -ne 0) -and ($badReadinessContractMiss -eq 1))
@"
# PRD

## Feature Kit Mapping Table
| SR | Kit | Must output files |
| SR-1 | arkui | entry/src/main/ets/pages/Index.ets |

## Permission Matrix
none

## Acceptance Checklist
| SR | Acceptance |
| SR-1 | BASE_OK |
"@ | Out-File "$ptmp/PRD.md" -Encoding utf8
$pst.approved_plan_hash = $pst.current_plan_hash
$pst | ConvertTo-Json -Depth 8 | Out-File "$ptmp/pilot-state.json" -Encoding utf8
Add-Content "$ptmp/PilotPlan.md" "`n- SR-2: Changed scope"
node lib/pilot-flow.js next $ptmp *> $null
Check "P11a pilot-flow blocks unrecorded approved plan drift" ($LASTEXITCODE -ne 0)
$liveDriftReadinessRaw = node lib/pilot-readiness.js $ptmp --phase build --milestone M1 --project $ptmp --json
$liveDriftReadinessExit = $LASTEXITCODE
$liveDriftReadiness = $liveDriftReadinessRaw | ConvertFrom-Json
$liveDriftMiss = @($liveDriftReadiness.missing | Where-Object { $_.item -eq "PilotPlan.md" }).Count
Check "P11b pilot-readiness blocks live approved plan drift" (($liveDriftReadinessExit -ne 0) -and ($liveDriftMiss -eq 1))
node lib/pilot-check.js $ptmp --state --write *> $null
Check "P11 pilot-check detects approved plan drift" ($LASTEXITCODE -ne 0)
$pst2 = Get-Content "$ptmp/pilot-state.json" -Raw | ConvertFrom-Json
Check "P12 plan drift records blocker" ($pst2.last_blocker.type -eq "plan_drift")
Remove-Item -Recurse -Force $ptmp

$pdep = Join-Path $env:TEMP ("pilotdep-" + [guid]::NewGuid().ToString("N").Substring(0, 8))
New-Item -ItemType Directory -Path $pdep -Force | Out-Null
@"
# Pilot Plan

Milestone Granularity: fine
Recommended: true
Source: auto_selected_recommended
Granularity Reason: high-risk feature needs smaller milestone review slices

## 3. Milestones

### M1: Foundation
Priority: P1
Relation: provides the data entry used by later milestones
Planning reason: offline-verifiable foundation runs first
Contains SR:
- SR-1: Foundation

### M2: Dependent
Depends on: M1
Priority: P2
Relation: uses M1 before adding dependent UI
Planning reason: depends on accepted foundation evidence
Contains SR:
- SR-2: Dependent feature

## 3.1 Relation Analysis
- Dependencies: M2 depends on M1
- Containment: M1 contains SR-1; M2 contains SR-2
"@ | Out-File "$pdep/PilotPlan.md" -Encoding utf8
@"
{
  "schema_version": "veripilot.relations.v1",
  "nodes": [
    { "id": "M1", "type": "milestone", "title": "Foundation" },
    { "id": "M2", "type": "milestone", "title": "Dependent" },
    { "id": "SR-1", "type": "sr" },
    { "id": "SR-2", "type": "sr" }
  ],
  "edges": [
    { "from": "M1", "to": "SR-1", "type": "contains", "strength": "hard", "reason": "M1 owns SR-1 foundation scope" },
    { "from": "M2", "to": "SR-2", "type": "contains", "strength": "hard", "reason": "M2 owns SR-2 dependent scope" },
    { "from": "M2", "to": "M1", "type": "requires", "strength": "hard", "reason": "M2 needs accepted M1 foundation evidence" },
    { "from": "M2", "to": "M1", "type": "sequenced_after", "strength": "soft", "reason": "M2 also follows M1 in review order" }
  ]
}
"@ | Out-File "$pdep/relations.json" -Encoding utf8
@"
{
  "milestones": {
    "M1": { "status": "pending", "srs": ["SR-1"] },
    "M2": { "status": "pending", "srs": ["SR-2"] }
  }
}
"@ | Out-File "$pdep/pilot-state.json" -Encoding utf8
node lib/pilot-flow.js enter-build $pdep --milestone M2 --write *> $null
Check "P13 pilot-flow blocks dependent milestone before dependency accepted" ($LASTEXITCODE -ne 0)
$depState = Get-Content "$pdep/pilot-state.json" -Raw | ConvertFrom-Json
$depState.milestones.M1.status = "accepted"
$depState | ConvertTo-Json -Depth 8 | Out-File "$pdep/pilot-state.json" -Encoding utf8
node lib/pilot-flow.js enter-build $pdep --milestone M2 --write *> $null
Check "P14 pilot-flow allows dependent milestone after dependency accepted" ($LASTEXITCODE -eq 0)
$depState2 = Get-Content "$pdep/pilot-state.json" -Raw | ConvertFrom-Json
Check "P15 pilot-flow records plan granularity" ($depState2.plan_granularity -eq "fine") $depState2.plan_granularity
Check "P16 pilot-flow records milestone priority" ($depState2.milestones.M2.priority -eq "P2") $depState2.milestones.M2.priority
Check "P17 pilot-flow records relation notes" ([bool]($depState2.milestones.M2.relation_notes[0] -match "uses M1")) ($depState2.milestones.M2.relation_notes -join "; ")
Check "P17b pilot-flow records containment separately" (($depState2.milestones.M2.contains_srs[0] -eq "SR-2") -and ([bool]($depState2.milestones.M2.containment_notes[0] -match "SR-2"))) ($depState2.milestones.M2.contains_srs -join ",")
Check "P17c pilot-flow does not pollute last milestone with relation summary SRs" (($depState2.milestones.M2.srs.Count -eq 1) -and ($depState2.milestones.M2.srs[0] -eq "SR-2")) ($depState2.milestones.M2.srs -join ",")
Check "P18 pilot-flow records last planning trace" (($depState2.last_planning_trace.milestone -eq "M2") -and ($depState2.last_planning_trace.granularity -eq "fine"))
Check "P18b pilot-flow records recommended granularity source" (($depState2.plan_granularity_recommended -eq $true) -and ($depState2.plan_granularity_source -eq "auto_selected_recommended"))
node lib/pilot-relations.js validate $pdep *> $null
Check "P18c pilot-relations validates normalized graph" ($LASTEXITCODE -eq 0)
@"
# Kit Map

## SR-2 Dependent feature
| field | value |
|------|----|
| **selected_kits** | arkui |
| **confidence** | auto-pass |
| **new_recall_needed** | no |
"@ | Out-File "$pdep/kit-map.md" -Encoding utf8
node lib/pilot-evidence.js skill-call $pdep --milestone M2 --sr SR-2 --subtask "SR-2 Dependent feature" --turn-id "turn-3" --turn-index 3 --agent main --phase selection_loop --skill kit-selection --reason "SR-2 requires ArkUI component dispatch" --input "SR-2" --output "arkui" *> $null
node lib/pilot-evidence.js agent-call $pdep --milestone M2 --sr SR-2 --subtask "SR-2 Dependent feature" --turn-id "turn-build-3" --turn-index 4 --agent harmony-app-builder --phase build_loop --reason "implemented scoped SR-2" --input "SR-2" --output "files/status" *> $null
node lib/pilot-evidence.js capability-call $pdep --milestone M2 --capability deveco.cli --command build --phase build_loop --status ok --exit-code 0 --project $pdep --artifacts "m2-build.log" *> $null
$preflightRecord = @{
    schema_version = "veripilot.capability_call.v1"
    generated_at = "2026-06-25T00:00:00.000Z"
    milestone = "M2"
    phase = "qa_loop"
    capability = "deveco.cli"
    command = "preflight"
    status = "ok"
    exit_code = 0
    adapter_status = "ok"
    project = $pdep
    artifacts_dir = "external"
    evidence = @("verify_output")
    adapter_artifacts = @()
    archived_evidence = @()
    adapter_summary = @{
        probe_status = "probed"
        toolchain = @{
            devecocli = @{ status = "available"; version = "1.0.0" }
            hdc = @{ status = "available" }
            emulator_tool = @{ status = "available" }
        }
        device_targets = @{ status = "no_targets"; targets = @() }
        emulators = @{ status = "not_started"; instances = @() }
        signing = @{
            debug = @{ required = $false; status = "not_required" }
            release = @{ required = $true; status = "missing" }
        }
    }
} | ConvertTo-Json -Depth 8 -Compress
Add-Content "$pdep/artifacts/capability-calls.jsonl" $preflightRecord
$trace = node lib/pilot-trace.js $pdep --milestone M2
Check "P19 pilot-trace prints user-visible summary" (($LASTEXITCODE -eq 0) -and ($trace -match "VeriPilot Trace") -and ($trace -match "Milestone granularity: fine \(recommended\)") -and ($trace -match "Milestone granularity source: auto_selected_recommended") -and ($trace -match "Kit dispatch trace") -and ($trace -match "Skill invocation trace") -and ($trace -match "Implementation agent trace") -and ($trace -match "External capability trace"))
$traceJson = node lib/pilot-trace.js $pdep --milestone M2 --json | ConvertFrom-Json
Check "P20 pilot-trace emits stable JSON schema" (($LASTEXITCODE -eq 0) -and ($traceJson.schema_version -eq "veripilot.trace.v1") -and ($traceJson.loop.current -eq "build_loop") -and ($traceJson.granularity.value -eq "fine") -and ($traceJson.containment.srs[0] -eq "SR-2") -and ($traceJson.relation_graph.schema_version -eq "veripilot.relations.v1") -and ($traceJson.relation_graph.current_milestone_edges[0].from -eq "M2") -and ($traceJson.kit_dispatch.status -eq "present") -and ($traceJson.kit_dispatch.items[0].sr -eq "SR-2") -and ($traceJson.kit_dispatch.items[0].selected_kits[0] -eq "arkui") -and ($traceJson.skills.status -eq "recorded") -and ($traceJson.skills.calls[0].skill -eq "kit-selection") -and ($traceJson.skills.calls[0].subtask -eq "SR-2 Dependent feature") -and ($traceJson.skills.by_subtask[0].key -eq "SR-2 Dependent feature") -and ($traceJson.skills.by_turn[0].key -eq "turn-3") -and ($traceJson.agents.status -eq "recorded") -and ($traceJson.agents.calls[0].agent -eq "harmony-app-builder") -and ($traceJson.agents.by_subtask[0].key -eq "SR-2 Dependent feature") -and ($traceJson.capabilities.status -eq "recorded") -and ($traceJson.capabilities.calls[0].capability -eq "deveco.cli") -and ($traceJson.capabilities.by_command[0].key -eq "build") -and ($traceJson.capabilities.preflight.status -eq "probed") -and ($traceJson.capabilities.preflight.device_targets.status -eq "no_targets") -and ($traceJson.capabilities.preflight.signing.debug.required -eq $false))
Check "P20aa pilot-trace prints external preflight without inventing device/signing blockers" (($trace -match "External capability preflight: probed") -and ($trace -match "device_targets=no_targets") -and ($trace -match "debug_signing=not_required"))
$traceNoteCount = @($traceJson.containment.notes).Count
$traceUniqueNoteCount = @($traceJson.containment.notes | Select-Object -Unique).Count
Check "P20a pilot-trace deduplicates containment notes" ($traceNoteCount -eq $traceUniqueNoteCount)
node lib/pilot-metrics.js build $pdep --milestone M2 --stage build.ps1 --duration-ms 1200 --compile-duration-ms 900 --exit-code 0 --project $pdep *> $null
$metricBuildExit = $LASTEXITCODE
node lib/pilot-metrics.js context-compression $pdep --window-tokens 123456 --source test-hook --trigger precompact --session-id sess-1 *> $null
$metricCompactExit = $LASTEXITCODE
$metricsState = Get-Content "$pdep/pilot-state.json" -Raw | ConvertFrom-Json
$metricsLines = @(Get-Content "$pdep/artifacts/runtime-metrics.jsonl")
Check "P20b pilot-metrics records build and context compression summary" (($metricBuildExit -eq 0) -and ($metricCompactExit -eq 0) -and ($metricsLines.Count -eq 2) -and ($metricsState.runtime_metrics.build.count -eq 1) -and ($metricsState.runtime_metrics.build.total_duration_ms -eq 1200) -and ($metricsState.runtime_metrics.build.total_compile_duration_ms -eq 900) -and ($metricsState.runtime_metrics.build.by_stage.'build.ps1'.count -eq 1) -and ($metricsState.runtime_metrics.context_compression.count -eq 1) -and ($metricsState.runtime_metrics.context_compression.last_window_tokens -eq 123456) -and ($metricsState.runtime_metrics.context_compression.known_window_token_count -eq 1))
$metricsStatsRaw = node lib/pilot-metrics.js stats $pdep --json
$metricsStatsExit = $LASTEXITCODE
$metricsStats = $metricsStatsRaw | ConvertFrom-Json
Check "P20c pilot-metrics stats reads append-only JSONL" (($metricsStatsExit -eq 0) -and ($metricsStats.record_count -eq 2) -and ($metricsStats.build.count -eq 1) -and ($metricsStats.build.total_compile_duration_ms -eq 900) -and ($metricsStats.context_compression.max_window_tokens -eq 123456))
$metricsTraceRaw = node lib/pilot-trace.js $pdep --milestone M2 --json
$metricsTraceExit = $LASTEXITCODE
$metricsTraceJson = $metricsTraceRaw | ConvertFrom-Json
Check "P20d pilot-trace exposes runtime metrics summary" (($metricsTraceExit -eq 0) -and ($metricsTraceJson.runtime_metrics.build.count -eq 1) -and ($metricsTraceJson.runtime_metrics.context_compression.last_window_tokens -eq 123456))
$hookWs = Join-Path $env:TEMP ("metrichook-" + [guid]::NewGuid().ToString("N").Substring(0, 8))
$hookReq = Join-Path $hookWs "req"
New-Item -ItemType Directory -Path $hookReq -Force | Out-Null
'{"milestones":{"M1":{"status":"pending"}}}' | Out-File "$hookReq/pilot-state.json" -Encoding utf8
$oldClaudeProjectDir = $env:CLAUDE_PROJECT_DIR
$oldVeriPilotReqDir = $env:VERIPILOT_REQ_DIR
try {
    $env:CLAUDE_PROJECT_DIR = $root
    $env:VERIPILOT_REQ_DIR = $hookReq
    $hookPayload = @{ hook_event_name = "PreCompact"; session_id = "sess-hook"; usage = @{ total_tokens = 4567 } } | ConvertTo-Json -Depth 6
    $hookOutRaw = $hookPayload | node hooks/context-metrics.cjs
    $hookExit = $LASTEXITCODE
} finally {
    if ($null -eq $oldClaudeProjectDir) { Remove-Item Env:CLAUDE_PROJECT_DIR -ErrorAction SilentlyContinue } else { $env:CLAUDE_PROJECT_DIR = $oldClaudeProjectDir }
    if ($null -eq $oldVeriPilotReqDir) { Remove-Item Env:VERIPILOT_REQ_DIR -ErrorAction SilentlyContinue } else { $env:VERIPILOT_REQ_DIR = $oldVeriPilotReqDir }
}
$hookAllow = (($hookOutRaw | Out-String).Trim()) | ConvertFrom-Json
$hookState = Get-Content "$hookReq/pilot-state.json" -Raw | ConvertFrom-Json
$hookMetrics = Get-Content "$hookReq/artifacts/runtime-metrics.jsonl" -Raw
Check "P20e context metrics hook records PreCompact token count" (($hookExit -eq 0) -and ($hookAllow.continue -eq $true) -and ($hookState.runtime_metrics.context_compression.count -eq 1) -and ($hookState.runtime_metrics.context_compression.last_window_tokens -eq 4567) -and ($hookMetrics -match '"token_field":"usage.total_tokens"'))
$hookProject = Join-Path $env:TEMP ("metricproject-" + [guid]::NewGuid().ToString("N").Substring(0, 8))
New-Item -ItemType Directory -Path $hookProject -Force | Out-Null
$oldClaudeProjectDirP20f = $env:CLAUDE_PROJECT_DIR
$oldVeriPilotReqDirP20f = $env:VERIPILOT_REQ_DIR
$oldVeriPilotWorkspaceRootP20f = $env:VERIPILOT_WORKSPACE_ROOT
try {
    $env:CLAUDE_PROJECT_DIR = $hookProject
    Remove-Item Env:VERIPILOT_REQ_DIR -ErrorAction SilentlyContinue
    Remove-Item Env:VERIPILOT_WORKSPACE_ROOT -ErrorAction SilentlyContinue
    $hookDefaultPayload = @{ hook_event_name = "PreCompact"; session_id = "sess-default"; usage = @{ total_tokens = 9876 } } | ConvertTo-Json -Depth 6
    $hookDefaultOutRaw = $hookDefaultPayload | node hooks/context-metrics.cjs
    $hookDefaultExit = $LASTEXITCODE
} finally {
    if ($null -eq $oldClaudeProjectDirP20f) { Remove-Item Env:CLAUDE_PROJECT_DIR -ErrorAction SilentlyContinue } else { $env:CLAUDE_PROJECT_DIR = $oldClaudeProjectDirP20f }
    if ($null -eq $oldVeriPilotReqDirP20f) { Remove-Item Env:VERIPILOT_REQ_DIR -ErrorAction SilentlyContinue } else { $env:VERIPILOT_REQ_DIR = $oldVeriPilotReqDirP20f }
    if ($null -eq $oldVeriPilotWorkspaceRootP20f) { Remove-Item Env:VERIPILOT_WORKSPACE_ROOT -ErrorAction SilentlyContinue } else { $env:VERIPILOT_WORKSPACE_ROOT = $oldVeriPilotWorkspaceRootP20f }
}
$hookDefaultAllow = (($hookDefaultOutRaw | Out-String).Trim()) | ConvertFrom-Json
$hookDefaultWorkspace = Join-Path $hookProject "VeriPilotWorkspace"
$hookDefaultMetrics = Join-Path $hookDefaultWorkspace "runtime-metrics.jsonl"
Check "P20f context metrics hook does not create VeriPilotWorkspace before first use" (($hookDefaultExit -eq 0) -and ($hookDefaultAllow.continue -eq $true) -and (-not (Test-Path $hookDefaultWorkspace)) -and (-not (Test-Path $hookDefaultMetrics)))
New-Item -ItemType Directory -Path $hookDefaultWorkspace -Force | Out-Null
$oldClaudeProjectDirP20g = $env:CLAUDE_PROJECT_DIR
$oldVeriPilotReqDirP20g = $env:VERIPILOT_REQ_DIR
$oldVeriPilotWorkspaceRootP20g = $env:VERIPILOT_WORKSPACE_ROOT
try {
    $env:CLAUDE_PROJECT_DIR = $hookProject
    Remove-Item Env:VERIPILOT_REQ_DIR -ErrorAction SilentlyContinue
    Remove-Item Env:VERIPILOT_WORKSPACE_ROOT -ErrorAction SilentlyContinue
    $hookExistingPayload = @{ hook_event_name = "PreCompact"; session_id = "sess-existing"; usage = @{ total_tokens = 6789 } } | ConvertTo-Json -Depth 6
    $hookExistingOutRaw = $hookExistingPayload | node hooks/context-metrics.cjs
    $hookExistingExit = $LASTEXITCODE
} finally {
    if ($null -eq $oldClaudeProjectDirP20g) { Remove-Item Env:CLAUDE_PROJECT_DIR -ErrorAction SilentlyContinue } else { $env:CLAUDE_PROJECT_DIR = $oldClaudeProjectDirP20g }
    if ($null -eq $oldVeriPilotReqDirP20g) { Remove-Item Env:VERIPILOT_REQ_DIR -ErrorAction SilentlyContinue } else { $env:VERIPILOT_REQ_DIR = $oldVeriPilotReqDirP20g }
    if ($null -eq $oldVeriPilotWorkspaceRootP20g) { Remove-Item Env:VERIPILOT_WORKSPACE_ROOT -ErrorAction SilentlyContinue } else { $env:VERIPILOT_WORKSPACE_ROOT = $oldVeriPilotWorkspaceRootP20g }
}
$hookExistingAllow = (($hookExistingOutRaw | Out-String).Trim()) | ConvertFrom-Json
$hookExistingMetricsText = if (Test-Path $hookDefaultMetrics) { Get-Content $hookDefaultMetrics -Raw } else { "" }
Check "P20g context metrics hook records workspace metrics after VeriPilotWorkspace exists" (($hookExistingExit -eq 0) -and ($hookExistingAllow.continue -eq $true) -and (Test-Path $hookDefaultMetrics) -and ($hookExistingMetricsText -match '"session_id":"sess-existing"'))
Remove-Item -Recurse -Force $hookProject
Remove-Item -Recurse -Force $hookWs
Remove-Item -Recurse -Force $pdep

$prel = Join-Path $env:TEMP ("pilotrel-" + [guid]::NewGuid().ToString("N").Substring(0, 8))
New-Item -ItemType Directory -Path $prel -Force | Out-Null
@"
# Pilot Plan

## 3. Milestones

### M1: One
Contains SR:
- SR-1: One

### M2: Two
Contains SR:
- SR-2: Two
"@ | Out-File "$prel/PilotPlan.md" -Encoding utf8
@"
## SR-1
## SR-2
"@ | Out-File "$prel/SR.md" -Encoding utf8
@"
{
  "schema_version": "veripilot.relations.v1",
  "nodes": [
    { "id": "M1", "type": "milestone" },
    { "id": "M2", "type": "milestone" },
    { "id": "SR-1", "type": "sr" },
    { "id": "SR-2", "type": "sr" }
  ],
  "edges": [
    { "from": "M1", "to": "SR-1", "type": "contains", "strength": "hard", "reason": "M1 owns SR-1" },
    { "from": "M2", "to": "SR-2", "type": "contains", "strength": "hard", "reason": "M2 owns SR-2" },
    { "from": "M1", "to": "M2", "type": "requires", "strength": "hard", "reason": "cycle test" },
    { "from": "M2", "to": "M1", "type": "requires", "strength": "hard", "reason": "cycle test" }
  ]
}
"@ | Out-File "$prel/relations.json" -Encoding utf8
node lib/pilot-relations.js validate $prel *> $null
Check "P21 pilot-relations rejects hard dependency cycle" ($LASTEXITCODE -ne 0)
@"
{
  "schema_version": "veripilot.relations.v1",
  "nodes": [
    { "id": "M1", "type": "milestone" },
    { "id": "M2", "type": "milestone" },
    { "id": "SR-1", "type": "sr" },
    { "id": "SR-2", "type": "sr" }
  ],
  "edges": [
    { "from": "M1", "to": "SR-1", "type": "contains", "strength": "hard", "reason": "M1 owns SR-1" },
    { "from": "M2", "to": "SR-2", "type": "contains", "strength": "hard", "reason": "M2 owns SR-2" },
    { "from": "M2", "to": "M1", "type": "sequenced_after", "strength": "soft", "reason": "review order only, not a build dependency" }
  ]
}
"@ | Out-File "$prel/relations.json" -Encoding utf8
node lib/pilot-relations.js validate $prel *> $null
Check "P22 pilot-relations accepts soft sequencing without hard dependency" ($LASTEXITCODE -eq 0)
Remove-Item -Recurse -Force $prel

# --- 8. pre-build machine review unit tests (temp dir) ---
$rvtmp = Join-Path $env:TEMP ("pilotreview-" + [guid]::NewGuid().ToString("N").Substring(0, 8))
New-Item -ItemType Directory -Path $rvtmp -Force | Out-Null
@"
# Pilot Plan

## 3. Milestones

### M1: Reviewed plan
Contains SR:
- SR-1: Reviewed feature
"@ | Out-File "$rvtmp/PilotPlan.md" -Encoding utf8
@"
## SR-1
- Acceptance: REVIEW_OK
"@ | Out-File "$rvtmp/SR.md" -Encoding utf8
@"
{
  "schema_version": "veripilot.relations.v1",
  "nodes": [
    { "id": "M1", "type": "milestone" },
    { "id": "SR-1", "type": "sr" }
  ],
  "edges": [
    { "from": "M1", "to": "SR-1", "type": "contains", "strength": "hard", "reason": "M1 owns SR-1" }
  ]
}
"@ | Out-File "$rvtmp/relations.json" -Encoding utf8
node lib/pilot-evidence.js granularity-choice $rvtmp --mode user --selected normal --recommended normal --reason "review fixture granularity" *> $null
$rvStatus0 = node lib/pilot-review.js status $rvtmp --loop plan_loop --json | ConvertFrom-Json
Check "P23 pilot-review default limit is 3 before start" (($LASTEXITCODE -eq 0) -and ($rvStatus0.status -eq "not_started") -and ($rvStatus0.limit -eq 3))
node lib/pilot-review.js start $rvtmp --loop plan_loop --trigger initial --limit 2 *> $null
Check "P24 pilot-review starts bounded plan review" ($LASTEXITCODE -eq 0)
$rvStarted = node lib/pilot-review.js status $rvtmp --loop plan_loop --json | ConvertFrom-Json
Check "P24b pilot-review generates distinct role agent prompts" (($rvStarted.agent_tasks.doc_author.agent_name -eq "veripilot-doc-author") -and ($rvStarted.agent_tasks.domain_reviewer.agent_name -eq "veripilot-domain-reviewer") -and ($rvStarted.agent_tasks.contract_architect.agent_name -eq "veripilot-contract-architect") -and ($rvStarted.agent_tasks.critic_verifier.agent_name -eq "veripilot-critic-verifier") -and (Test-Path $rvStarted.agent_tasks.doc_author.prompt_file) -and (Test-Path $rvStarted.agent_tasks.critic_verifier.prompt_file))
node lib/pilot-review.js record $rvtmp --loop plan_loop --role doc_author --verdict approve --text "missing agent should fail" *> $null
Check "P24c pilot-review requires role agent identity" ($LASTEXITCODE -ne 0)
node lib/pilot-review.js record $rvtmp --loop plan_loop --role critic_verifier --agent $rvStarted.agent_tasks.critic_verifier.agent_id --verdict approve --text "too early" *> $null
Check "P24d pilot-review blocks critic before reviewer prerequisites" ($LASTEXITCODE -ne 0)
node lib/pilot-review.js record $rvtmp --loop plan_loop --role doc_author --agent $rvStarted.agent_tasks.domain_reviewer.agent_id --verdict approve --text "wrong agent should fail" *> $null
Check "P24e pilot-review requires matching generated agent id" ($LASTEXITCODE -ne 0)
node lib/pilot-review.js record $rvtmp --loop plan_loop --role doc_author --agent $rvStarted.agent_tasks.doc_author.agent_id --verdict approve --text "author self-check" *> $null
node lib/pilot-review.js record $rvtmp --loop plan_loop --role domain_reviewer --agent $rvStarted.agent_tasks.domain_reviewer.agent_id --verdict approve --text "domain review pass" *> $null
node lib/pilot-review.js record $rvtmp --loop plan_loop --role contract_architect --agent $rvStarted.agent_tasks.contract_architect.agent_id --verdict approve --text "contract review pass" *> $null
node lib/pilot-review.js record $rvtmp --loop plan_loop --role critic_verifier --agent $rvStarted.agent_tasks.critic_verifier.agent_id --verdict iterate --text "needs one more pass" *> $null
$rvState1 = Get-Content "$rvtmp/pilot-state.json" -Raw | ConvertFrom-Json
Check "P25 pilot-review records iterate verdict" (($LASTEXITCODE -eq 0) -and ($rvState1.machine_reviews.plan_loop.status -eq "needs_iteration") -and ($rvState1.machine_reviews.plan_loop.current_iteration -eq 1))
node lib/pilot-review.js check $rvtmp --loop plan_loop *> $null
Check "P26 pilot-review check fails before approval" ($LASTEXITCODE -ne 0)
node lib/pilot-review.js next $rvtmp --loop plan_loop *> $null
Check "P26b pilot-review next requires artifact revision" ($LASTEXITCODE -ne 0)
Add-Content "$rvtmp/PilotPlan.md" "`nReview iteration edit."
node lib/pilot-review.js next $rvtmp --loop plan_loop *> $null
Check "P27 pilot-review advances to next iteration" ($LASTEXITCODE -eq 0)
$rvNext = node lib/pilot-review.js status $rvtmp --loop plan_loop --json | ConvertFrom-Json
Check "P27b pilot-review regenerates agent prompts per iteration" (($rvNext.agent_tasks.doc_author.agent_id -match ":i2$") -and (Test-Path $rvNext.agent_tasks.domain_reviewer.prompt_file))
foreach ($role in @("doc_author", "domain_reviewer", "contract_architect")) {
    $agentId = $rvNext.agent_tasks.$role.agent_id
    node lib/pilot-review.js record $rvtmp --loop plan_loop --role $role --agent $agentId --verdict approve --text "$role pass" *> $null
}
node lib/pilot-review.js record $rvtmp --loop plan_loop --role critic_verifier --agent $rvNext.agent_tasks.critic_verifier.agent_id --verdict approve --text "final approve" *> $null
node lib/pilot-review.js check $rvtmp --loop plan_loop *> $null
$rvCheckApproved = $LASTEXITCODE
$rvState2 = Get-Content "$rvtmp/pilot-state.json" -Raw | ConvertFrom-Json
Check "P28 pilot-review approves current artifact hash" (($rvCheckApproved -eq 0) -and ($rvState2.machine_reviews.plan_loop.status -eq "approved") -and (Test-Path "$rvtmp/artifacts/veripilot-review-events.jsonl") -and (Test-Path "$rvtmp/artifacts/plan-loop-review-notes.md"))
$rvTraceJson = node lib/pilot-trace.js $rvtmp --milestone M1 --json | ConvertFrom-Json
Check "P29 pilot-trace exposes machine review state" (($LASTEXITCODE -eq 0) -and ($rvTraceJson.machine_review.loops.plan_loop.status -eq "approved") -and ($rvTraceJson.machine_review.loops.plan_loop.iteration -eq 2) -and ($rvTraceJson.machine_review.loops.plan_loop.records[0].agent_id -match "veripilot-doc-author"))
Add-Content "$rvtmp/PilotPlan.md" "`nPost-review drift."
node lib/pilot-review.js check $rvtmp --loop plan_loop *> $null
Check "P30 pilot-review detects stale approved document" ($LASTEXITCODE -ne 0)
$rvStaleState = Get-Content "$rvtmp/pilot-state.json" -Raw | ConvertFrom-Json
$rvStaleStatus = node lib/pilot-review.js status $rvtmp --loop plan_loop --json | ConvertFrom-Json
Check "P30b pilot-review marks stale state after failed check" (($rvStaleState.machine_reviews.plan_loop.status -eq "stale") -and ($rvStaleState.last_blocker.type -eq "machine_review_stale") -and ($rvStaleStatus.status -eq "stale"))
$rvStaleReadyRaw = node lib/pilot-readiness.js $rvtmp --phase selection --json
$rvStaleReadyExit = $LASTEXITCODE
$rvStaleReady = $rvStaleReadyRaw | ConvertFrom-Json
$rvStaleReadyMiss = @($rvStaleReady.missing | Where-Object { $_.item -eq "machine review plan_loop" }).Count
Check "P30c pilot-readiness blocks stale existing machine review" (($rvStaleReadyExit -ne 0) -and ($rvStaleReadyMiss -eq 1))
node lib/pilot-review.js start $rvtmp --loop build_loop *> $null
Check "P31 pilot-review rejects build_loop" ($LASTEXITCODE -ne 0)

$rvRoll = Join-Path $env:TEMP ("pilotreviewroll-" + [guid]::NewGuid().ToString("N").Substring(0, 8))
New-Item -ItemType Directory -Path $rvRoll -Force | Out-Null
Copy-Item "$rvtmp/SR.md" "$rvRoll/SR.md"
Copy-Item "$rvtmp/relations.json" "$rvRoll/relations.json"
@"
# Pilot Plan

## 3. Milestones

### M1: Rollup plan
Contains SR:
- SR-1: Reviewed feature
"@ | Out-File "$rvRoll/PilotPlan.md" -Encoding utf8
node lib/pilot-evidence.js granularity-choice $rvRoll --mode user --selected normal --recommended normal --reason "review fixture granularity" *> $null
node lib/pilot-review.js start $rvRoll --loop plan_loop --trigger initial --limit 2 *> $null
$rvRollStarted = node lib/pilot-review.js status $rvRoll --loop plan_loop --json | ConvertFrom-Json
node lib/pilot-review.js record $rvRoll --loop plan_loop --role doc_author --agent $rvRollStarted.agent_tasks.doc_author.agent_id --verdict approve --text "author pass" *> $null
node lib/pilot-review.js record $rvRoll --loop plan_loop --role domain_reviewer --agent $rvRollStarted.agent_tasks.domain_reviewer.agent_id --verdict iterate --text "domain gap requires machine edit" *> $null
node lib/pilot-review.js record $rvRoll --loop plan_loop --role contract_architect --agent $rvRollStarted.agent_tasks.contract_architect.agent_id --verdict approve --text "contract pass" *> $null
node lib/pilot-review.js record $rvRoll --loop plan_loop --role critic_verifier --agent $rvRollStarted.agent_tasks.critic_verifier.agent_id --verdict approve --text "critic cannot override domain iterate" *> $null
$rvRollState = Get-Content "$rvRoll/pilot-state.json" -Raw | ConvertFrom-Json
Check "P31a pilot-review non-critic iterate forces next iteration" (($LASTEXITCODE -eq 0) -and ($rvRollState.machine_reviews.plan_loop.status -eq "needs_iteration") -and ($rvRollState.machine_reviews.plan_loop.final_verdict -eq "iterate") -and ($rvRollState.machine_reviews.plan_loop.unresolved_records[0].role -eq "domain_reviewer"))
Remove-Item -Recurse -Force $rvRoll

$rvPar = Join-Path $env:TEMP ("pilotreviewpar-" + [guid]::NewGuid().ToString("N").Substring(0, 8))
New-Item -ItemType Directory -Path $rvPar -Force | Out-Null
Copy-Item "$rvtmp/SR.md" "$rvPar/SR.md"
Copy-Item "$rvtmp/relations.json" "$rvPar/relations.json"
@"
# Pilot Plan

## 3. Milestones

### M1: Parallel plan
Contains SR:
- SR-1: Reviewed feature
"@ | Out-File "$rvPar/PilotPlan.md" -Encoding utf8
node lib/pilot-evidence.js granularity-choice $rvPar --mode user --selected normal --recommended normal --reason "review fixture granularity" *> $null
node lib/pilot-review.js start $rvPar --loop plan_loop --trigger initial --limit 2 *> $null
$rvParStarted = node lib/pilot-review.js status $rvPar --loop plan_loop --json | ConvertFrom-Json
node lib/pilot-review.js record $rvPar --loop plan_loop --role doc_author --agent $rvParStarted.agent_tasks.doc_author.agent_id --verdict approve --text "author pass" *> $null
$env:RV_PAR_DIR = $rvPar
$env:RV_PAR_DOMAIN_AGENT = $rvParStarted.agent_tasks.domain_reviewer.agent_id
$env:RV_PAR_CONTRACT_AGENT = $rvParStarted.agent_tasks.contract_architect.agent_id
$rvParSpawnFile = Join-Path $rvPar "spawn-records.js"
@'
const { spawn } = require("child_process");
const reqDir = process.env.RV_PAR_DIR;
const jobs = [
  ["record", reqDir, "--loop", "plan_loop", "--role", "domain_reviewer", "--agent", process.env.RV_PAR_DOMAIN_AGENT, "--verdict", "approve", "--text", "domain-pass"],
  ["record", reqDir, "--loop", "plan_loop", "--role", "contract_architect", "--agent", process.env.RV_PAR_CONTRACT_AGENT, "--verdict", "approve", "--text", "contract-pass"]
];
let remaining = jobs.length;
let exitCode = 0;
for (const args of jobs) {
  const child = spawn(process.execPath, ["lib/pilot-review.js", ...args], { cwd: process.cwd(), stdio: "ignore" });
  child.on("exit", code => {
    if (code !== 0) exitCode = code || 1;
    remaining -= 1;
    if (remaining === 0) process.exit(exitCode);
  });
  child.on("error", () => {
    exitCode = 1;
    remaining -= 1;
    if (remaining === 0) process.exit(exitCode);
  });
}
'@ | Out-File $rvParSpawnFile -Encoding utf8
node $rvParSpawnFile
$rvParSpawnExit = $LASTEXITCODE
Remove-Item Env:\RV_PAR_DIR
Remove-Item Env:\RV_PAR_DOMAIN_AGENT
Remove-Item Env:\RV_PAR_CONTRACT_AGENT
$rvParMid = node lib/pilot-review.js status $rvPar --loop plan_loop --json | ConvertFrom-Json
node lib/pilot-review.js record $rvPar --loop plan_loop --role critic_verifier --agent $rvParStarted.agent_tasks.critic_verifier.agent_id --verdict approve --text "parallel records preserved" *> $null
$rvParFinal = node lib/pilot-review.js status $rvPar --loop plan_loop --json | ConvertFrom-Json
Check "P31b pilot-review preserves concurrent reviewer records" (($rvParSpawnExit -eq 0) -and (@($rvParMid.records).Count -eq 3) -and ($rvParFinal.status -eq "approved") -and (@($rvParFinal.records).Count -eq 4))
Remove-Item -Recurse -Force $rvPar

$rvcfgWs = Join-Path $env:TEMP ("reviewcfg-" + [guid]::NewGuid().ToString("N").Substring(0, 8))
$rvcfgReq = Join-Path $rvcfgWs "req"
New-Item -ItemType Directory -Path $rvcfgReq -Force | Out-Null
"# IR`n" | Out-File "$rvcfgReq/IR.md" -Encoding utf8
node lib/pilot-review.js config --workspace $rvcfgWs --machine-review-limit 5 *> $null
node lib/pilot-review.js start $rvcfgReq --loop IR_generation_loop --trigger initial *> $null
$rvCfgState = Get-Content "$rvcfgReq/ir-state.json" -Raw | ConvertFrom-Json
Check "P32 pilot-review uses configured global default limit" (($LASTEXITCODE -eq 0) -and ($rvCfgState.machine_reviews.IR_generation_loop.limit -eq 5))
Remove-Item -Recurse -Force $rvcfgWs
Remove-Item -Recurse -Force $rvtmp

# --- summary ---
if ($failures -eq 0) { Write-Output "framework-test: ALL PASS"; exit 0 }
else { Write-Output ("framework-test: {0} FAIL" -f $failures); exit 1 }
