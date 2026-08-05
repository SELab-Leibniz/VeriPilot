#!/usr/bin/env node
"use strict";

const assert = require("assert");
const fs = require("fs");
const path = require("path");
const semantic = require("../lib/semantic-integrity.js");

const SOURCE_HASH = semantic.sha("request-v1");
const EVIDENCE_HASH = semantic.sha("counterexample-v1");
const SOURCE_ARTIFACT = Object.freeze({
  artifact_id: "request-main",
  path: "input/request.md",
  sha256: SOURCE_HASH,
  kind: "requirements"
});
const IR_BINDING = Object.freeze({ path: "IR.md", sha256: SOURCE_HASH });

function sourceRef(overrides = {}) {
  return {
    artifact_id: "request-main",
    path: "input/request.md",
    sha256: SOURCE_HASH,
    locator: "section:offline",
    ...overrides
  };
}

function claim(id, overrides = {}) {
  return {
    claim_id: id,
    kind: "functional",
    statement: `Requirement ${id} must remain satisfied.`,
    authority: "baseline",
    priority: "must",
    applicability: "delivery",
    status: "active",
    source_refs: [sourceRef()],
    ...overrides
  };
}

function decision(id = "DEC-authority") {
  return {
    decision_id: id,
    rationale: "The authorized reviewer approved this semantic change.",
    decided_by: "review-owner",
    decided_at: "2026-08-05T12:00:00.000Z",
    evidence_refs: [{ path: "artifacts/decision-approval.json", sha256: semantic.sha(`approval:${id}`) }]
  };
}

function discrepancy(overrides = {}) {
  return {
    discrepancy_id: "DISC-offline",
    claim_ids: ["INT-offline"],
    conflict_type: "observed_counterexample",
    asserted_by: { component_id: "build-qa", stage_id: "stage-3" },
    evidence_refs: [{ path: "artifacts/runtime-evidence.json", sha256: EVIDENCE_HASH }],
    owner: "requirements-owner",
    status: "open",
    resolution: null,
    ...overrides
  };
}

function capsule(options = {}) {
  return semantic.createCapsule({
    request_id: "request-semantic-test",
    root_origin: "orchestrated",
    closure_scope: "global",
    source_bundle: { artifacts: [SOURCE_ARTIFACT] },
    claims: [claim("INT-offline"), claim("INT-export")],
    ...options
  });
}

function preservedRecords(ids = ["INT-offline", "INT-export"]) {
  return ids.map(id => ({
    input_claim_id: id,
    disposition: "preserved",
    output_claim_ids: [id],
    rationale: "The stage preserves this claim without semantic changes."
  }));
}

function codes(result) {
  return result.diagnostics.map(item => item.code);
}

function expectCapsuleError(build, expectedCode) {
  assert.throws(build, error => error
    && error.code === "semantic_capsule_invalid"
    && error.diagnostics.some(item => item.code === expectedCode));
}

function expectCanonicalFailure(result) {
  assert(codes(result).includes("canonical_form_invalid"), JSON.stringify(result.diagnostics, null, 2));
}

function resealCapsule(base, change) {
  return semantic.seal({ ...base, ...change, semantic_head: null }, "semantic_head");
}

function resealTransition(base, change) {
  return semantic.seal({ ...base, ...change, transition_hash: null }, "transition_hash");
}

// Claim IDs normalize Unicode and whitespace, but reject incomplete identities.
const generatedId = semantic.claimId("request.md", "section:1", "Save   tasks offline");
assert.strictEqual(generatedId, semantic.claimId("request.md", "section:1", "Save tasks offline"));
assert.match(generatedId, /^INT-[A-F0-9]{32}$/);
assert.throws(() => semantic.claimId("request.md", "", "Save tasks offline"), TypeError);
assert.throws(() => semantic.claimId(7, "section:1", "Save tasks offline"), TypeError);

// Canonical construction is order-independent for set-like contract collections.
const originalClaim = claim("INT-offline");
const deterministicA = capsule({ claims: [originalClaim, claim("INT-export")] });
const deterministicB = capsule({
  source_bundle: { artifacts: [{ kind: "requirements", sha256: SOURCE_HASH, path: "input/request.md", artifact_id: "request-main" }] },
  claims: [claim("INT-export"), claim("INT-offline", { statement: "  Requirement INT-offline   must remain satisfied.  " })]
});
assert.strictEqual(deterministicA.semantic_head, deterministicB.semantic_head);
const normalizedDecisionCapsule = capsule({ decisions: [decision("DEC-whitespace")] });
const whitespaceDecision = decision("DEC-whitespace");
whitespaceDecision.rationale = `  ${whitespaceDecision.rationale.replace(/ /g, "   ")}  `;
whitespaceDecision.decided_by = "  review-owner  ";
const whitespaceDecisionCapsule = capsule({ decisions: [whitespaceDecision] });
assert.strictEqual(normalizedDecisionCapsule.semantic_head, whitespaceDecisionCapsule.semantic_head);
const secondPrecisionDecision = decision("DEC-whitespace");
secondPrecisionDecision.decided_at = "2026-08-05T12:00:00Z";
const secondPrecisionDecisionCapsule = capsule({ decisions: [secondPrecisionDecision] });
assert.strictEqual(normalizedDecisionCapsule.semantic_head, secondPrecisionDecisionCapsule.semantic_head);
assert.strictEqual(secondPrecisionDecisionCapsule.decisions[0].decided_at, "2026-08-05T12:00:00.000Z");
assert.strictEqual(semantic.verifyCapsule(deterministicA).ok, true);
assert(Object.isFrozen(deterministicA));
assert(Object.isFrozen(deterministicA.claims[0]));
assert(!Object.isFrozen(originalClaim));
assert(!Object.isFrozen(originalClaim.source_refs[0]));
assert(Object.isFrozen(semantic.PROTOCOL_CONTRACT));
assert(Object.isFrozen(semantic.PROTOCOL_CONTRACT.dispositions));

// A valid hash is not sufficient: every set-like capsule collection has one
// constructor-canonical representation.
expectCanonicalFailure(semantic.verifyCapsule(resealCapsule(deterministicA, {
  claims: [...deterministicA.claims].reverse()
})));
expectCanonicalFailure(semantic.verifyCapsule(resealCapsule(deterministicA, {
  required_capabilities: [...deterministicA.required_capabilities].reverse()
})));

// Source artifacts may retain multiple identity metadata fields, but claim
// references collapse every verified alias to the artifact's one preferred
// locator (artifact_id, then path, then uri).
const pathAliasCapsule = capsule({
  claims: ["INT-offline", "INT-export"].map(id => claim(id, {
    source_refs: [{
      path: "input/request.md",
      sha256: SOURCE_HASH,
      locator: "section:offline"
    }]
  }))
});
assert.strictEqual(pathAliasCapsule.semantic_head, deterministicA.semantic_head);
for (const item of pathAliasCapsule.claims) {
  assert.strictEqual(item.source_refs[0].artifact_id, "request-main");
  assert.strictEqual(Object.prototype.hasOwnProperty.call(item.source_refs[0], "path"), false);
}
const persistedPathAlias = deterministicA.claims.map((item, index) => index === 0
  ? {
      ...item,
      source_refs: item.source_refs.map(ref => {
        const { artifact_id, ...rest } = ref;
        return { ...rest, path: "input/request.md" };
      })
    }
  : item);
assert(codes(semantic.verifyCapsule(resealCapsule(deterministicA, {
  claims: persistedPathAlias
}))).includes("claim_source_locator_noncanonical"));
const persistedAliasDuplicate = deterministicA.claims.map((item, index) => index === 0
  ? {
      ...item,
      source_refs: [
        item.source_refs[0],
        {
          path: "input/request.md",
          sha256: SOURCE_HASH,
          locator: item.source_refs[0].locator
        }
      ]
    }
  : item);
assert(codes(semantic.verifyCapsule(resealCapsule(deterministicA, {
  claims: persistedAliasDuplicate
}))).includes("claim_source_alias_duplicate"));
expectCapsuleError(() => capsule({ claims: [claim("INT-alias-duplicate", {
  source_refs: [
    { artifact_id: "request-main", sha256: SOURCE_HASH, locator: "section:offline" },
    { path: "input/request.md", sha256: SOURCE_HASH, locator: "section:offline" }
  ]
})] }), "reference_duplicate");

const SECOND_SOURCE_HASH = semantic.sha("request-v2");
const secondSource = {
  artifact_id: "request-secondary",
  path: "input/secondary.md",
  sha256: SECOND_SOURCE_HASH,
  kind: "requirements"
};
const secondSourceRef = {
  artifact_id: "request-secondary",
  path: "input/secondary.md",
  sha256: SECOND_SOURCE_HASH,
  locator: "section:secondary"
};
const multiSourceCapsule = capsule({
  source_bundle: { artifacts: [SOURCE_ARTIFACT, secondSource] },
  claims: [claim("INT-offline", { source_refs: [sourceRef(), secondSourceRef] }), claim("INT-export")]
});
const offlineIndex = multiSourceCapsule.claims.findIndex(item => item.claim_id === "INT-offline");
const reversedClaimRefs = multiSourceCapsule.claims.map((item, index) => index === offlineIndex
  ? { ...item, source_refs: [...item.source_refs].reverse() }
  : item);
expectCanonicalFailure(semantic.verifyCapsule(resealCapsule(multiSourceCapsule, { claims: reversedClaimRefs })));
const reversedSourceBundle = semantic.seal({
  ...multiSourceCapsule.source_bundle,
  artifacts: [...multiSourceCapsule.source_bundle.artifacts].reverse(),
  bundle_hash: null
}, "bundle_hash");
expectCanonicalFailure(semantic.verifyCapsule(resealCapsule(multiSourceCapsule, { source_bundle: reversedSourceBundle })));

const decisionCapsule = capsule({ decisions: [{
  ...decision("DEC-order-a"),
  evidence_refs: [
    { path: "artifacts/order-a.json", sha256: semantic.sha("order-a") },
    { path: "artifacts/order-b.json", sha256: semantic.sha("order-b") }
  ]
}, decision("DEC-order-b")] });
expectCanonicalFailure(semantic.verifyCapsule(resealCapsule(decisionCapsule, {
  decisions: [...decisionCapsule.decisions].reverse()
})));
const multiEvidenceDecisionIndex = decisionCapsule.decisions.findIndex(item => item.evidence_refs.length > 1);
const reversedCapsuleDecisionEvidence = decisionCapsule.decisions.map((item, index) => index === multiEvidenceDecisionIndex
  ? { ...item, evidence_refs: [...item.evidence_refs].reverse() }
  : item);
expectCanonicalFailure(semantic.verifyCapsule(resealCapsule(decisionCapsule, {
  decisions: reversedCapsuleDecisionEvidence
})));
const discrepancyCapsule = capsule({ discrepancies: [
  discrepancy({
    claim_ids: ["INT-offline", "INT-export"],
    evidence_refs: [
      { path: "artifacts/runtime-evidence.json", sha256: EVIDENCE_HASH },
      { path: "artifacts/secondary-evidence.json", sha256: semantic.sha("secondary-evidence") }
    ]
  }),
  discrepancy({ discrepancy_id: "DISC-export", claim_ids: ["INT-export"] })
] });
expectCanonicalFailure(semantic.verifyCapsule(resealCapsule(discrepancyCapsule, {
  discrepancies: [...discrepancyCapsule.discrepancies].reverse()
})));
const multiClaimDiscrepancyIndex = discrepancyCapsule.discrepancies.findIndex(item => item.claim_ids.length > 1);
const reversedDiscrepancyClaims = discrepancyCapsule.discrepancies.map((item, index) => index === multiClaimDiscrepancyIndex
  ? { ...item, claim_ids: [...item.claim_ids].reverse() }
  : item);
expectCanonicalFailure(semantic.verifyCapsule(resealCapsule(discrepancyCapsule, {
  discrepancies: reversedDiscrepancyClaims
})));
const reversedDiscrepancyEvidence = discrepancyCapsule.discrepancies.map((item, index) => index === multiClaimDiscrepancyIndex
  ? { ...item, evidence_refs: [...item.evidence_refs].reverse() }
  : item);
expectCanonicalFailure(semantic.verifyCapsule(resealCapsule(discrepancyCapsule, {
  discrepancies: reversedDiscrepancyEvidence
})));

const whitespaceClaimIndex = deterministicA.claims.findIndex(item => item.claim_id === "INT-offline");
const whitespaceClaims = deterministicA.claims.map((item, index) => index === whitespaceClaimIndex
  ? { ...item, statement: `  ${item.statement.replace(/ /g, "   ")}  ` }
  : item);
expectCanonicalFailure(semantic.verifyCapsule(resealCapsule(deterministicA, { claims: whitespaceClaims })));
const conditionalCapsule = capsule({ claims: [
  claim("INT-conditional", {
    conditions: ["network unavailable", "user signed in"],
    quantifiers: { minimum: 1, unit: "saved item", subject: "offline queue" }
  })
] });
const reversedConditions = conditionalCapsule.claims.map(item => ({
  ...item,
  conditions: [...item.conditions].reverse()
}));
expectCanonicalFailure(semantic.verifyCapsule(resealCapsule(conditionalCapsule, { claims: reversedConditions })));
const whitespaceQuantifiers = conditionalCapsule.claims.map(item => ({
  ...item,
  quantifiers: { ...item.quantifiers, unit: `  ${item.quantifiers.unit}  ` }
}));
expectCanonicalFailure(semantic.verifyCapsule(resealCapsule(conditionalCapsule, { claims: whitespaceQuantifiers })));
const noConditionsCapsule = capsule({ claims: [claim("INT-optional-conditions")] });
const emptyConditionsCapsule = capsule({ claims: [claim("INT-optional-conditions", { conditions: [] })] });
assert.strictEqual(noConditionsCapsule.semantic_head, emptyConditionsCapsule.semantic_head);
assert.strictEqual(Object.prototype.hasOwnProperty.call(emptyConditionsCapsule.claims[0], "conditions"), false);
expectCanonicalFailure(semantic.verifyCapsule(resealCapsule(noConditionsCapsule, {
  claims: noConditionsCapsule.claims.map(item => ({ ...item, conditions: [] }))
})));
const exactQuantifierCapsule = capsule({ claims: [claim("INT-exact-quantity", {
  quantifiers: { exact: 1, unit: "saved item", subject: "offline queue" }
})] });
const equalRangeQuantifierCapsule = capsule({ claims: [claim("INT-exact-quantity", {
  quantifiers: { minimum: 1, maximum: 1, unit: "saved item", subject: "offline queue" }
})] });
assert.strictEqual(exactQuantifierCapsule.semantic_head, equalRangeQuantifierCapsule.semantic_head);
assert.strictEqual(equalRangeQuantifierCapsule.claims[0].quantifiers.exact, 1);
expectCanonicalFailure(semantic.verifyCapsule(resealCapsule(exactQuantifierCapsule, {
  claims: exactQuantifierCapsule.claims.map(item => ({
    ...item,
    quantifiers: {
      minimum: 1,
      maximum: 1,
      unit: item.quantifiers.unit,
      subject: item.quantifiers.subject
    }
  }))
})));
const nonCanonicalDecisionTime = resealCapsule(normalizedDecisionCapsule, {
  decisions: normalizedDecisionCapsule.decisions.map(item => ({
    ...item,
    decided_at: "2026-08-05T12:00:00Z"
  }))
});
expectCanonicalFailure(semantic.verifyCapsule(nonCanonicalDecisionTime));
const impossibleDecisionTime = decision("DEC-invalid-date");
impossibleDecisionTime.decided_at = "2026-02-30T12:00:00Z";
expectCapsuleError(() => capsule({ decisions: [impossibleDecisionTime] }), "decision_time_invalid");
const orderedHistory = [
  {
    component_id: "component-z",
    stage_id: "stage-2",
    input_semantic_head: semantic.sha("history-input-z"),
    transition_hash: semantic.sha("history-transition-z"),
    verification_hash: semantic.sha("history-verification-z")
  },
  {
    component_id: "component-a",
    stage_id: "stage-3",
    input_semantic_head: semantic.sha("history-input-a"),
    transition_hash: semantic.sha("history-transition-a"),
    verification_hash: semantic.sha("history-verification-a")
  }
];
const historyCapsule = capsule({ history: orderedHistory });
assert.deepStrictEqual(historyCapsule.history.map(item => item.component_id), ["component-z", "component-a"]);

// Required semantic fields are never silently defaulted into validity.
const authorityMissing = claim("INT-no-authority");
delete authorityMissing.authority;
expectCapsuleError(() => capsule({ claims: [authorityMissing] }), "required_field_missing");
expectCapsuleError(() => capsule({ claims: [claim("INT-bad-authority", { authority: "trusted-ish" })] }), "claim_authority_invalid");
expectCapsuleError(() => capsule({ claims: [claim("INT-unsafe/id")] }), "safe_id_invalid");
expectCapsuleError(() => capsule({ claims: [claim("INT-whitespace-only", { kind: "   " })] }), "string_invalid");

// Captured and higher-authority claims are content-bound to the sealed source
// bundle. Bundle metadata is authoritative: caller omissions or contradictions
// normalize to the same persisted source reference.
const metadataCanonical = capsule({ claims: [claim("INT-metadata", { source_refs: [sourceRef()] })] });
const metadataOmitted = capsule({ claims: [claim("INT-metadata", {
  source_refs: [{ path: "input/request.md", locator: "section:offline" }]
})] });
const metadataContradicted = capsule({ claims: [claim("INT-metadata", {
  source_refs: [sourceRef({ sha256: semantic.sha("other"), revision: "invented-r1", kind: "design" })]
})] });
assert.strictEqual(metadataCanonical.semantic_head, metadataOmitted.semantic_head);
assert.strictEqual(metadataCanonical.semantic_head, metadataContradicted.semantic_head);
assert.strictEqual(metadataOmitted.claims[0].source_refs[0].sha256, SOURCE_HASH);
assert.strictEqual(metadataOmitted.claims[0].source_refs[0].kind, "requirements");
const revisionBoundSource = { ...SOURCE_ARTIFACT, revision: "request-r1" };
const revisionBoundCapsule = capsule({
  source_bundle: { artifacts: [revisionBoundSource] },
  claims: [claim("INT-revision-bound", { source_refs: [sourceRef({ revision: "request-r1", kind: "requirements" })] })]
});
const revisionOmittedCapsule = capsule({
  source_bundle: { artifacts: [revisionBoundSource] },
  claims: [claim("INT-revision-bound", { source_refs: [{ artifact_id: "request-main", locator: "section:offline" }] })]
});
assert.strictEqual(revisionBoundCapsule.semantic_head, revisionOmittedCapsule.semantic_head);
assert.strictEqual(revisionBoundCapsule.claims[0].source_refs[0].revision, "request-r1");
assert.strictEqual(revisionBoundCapsule.claims[0].source_refs[0].kind, "requirements");
const persistedMetadataOmission = revisionBoundCapsule.claims.map(item => ({
  ...item,
  source_refs: item.source_refs.map(ref => {
    const { revision, ...rest } = ref;
    return rest;
  })
}));
assert(codes(semantic.verifyCapsule(resealCapsule(revisionBoundCapsule, {
  claims: persistedMetadataOmission
}))).includes("claim_source_revision_mismatch"));
expectCapsuleError(() => capsule({
  source_bundle: { artifacts: [] },
  claims: [claim("INT-unbound")]
}), "source_bundle_empty");

// Low-authority bootstrap remains usable while retaining an explicit locator.
const advisory = semantic.bootstrapCapsule({
  request_id: "request-advisory-test",
  source_bundle: { artifacts: [] },
  claims: [claim("INT-advisory", {
    authority: "advisory",
    source_refs: [{ path: "input/untrusted-note.md" }]
  })]
});
assert.strictEqual(advisory.closure_scope, "local");
assert.strictEqual(semantic.verifyCapsule(advisory).ok, true);
expectCapsuleError(() => semantic.bootstrapCapsule({
  request_id: "request-global-bootstrap",
  closure_scope: "global",
  source_bundle: { artifacts: [SOURCE_ARTIFACT] },
  claims: [claim("INT-bootstrap-global")]
}), "global_scope_origin_invalid");
assert.throws(() => semantic.bootstrapCapsule({
  request_id: "request-forged-bootstrap",
  root_origin: "orchestrated",
  closure_scope: "global",
  source_bundle: { artifacts: [SOURCE_ARTIFACT] },
  claims: [claim("INT-forged-bootstrap")]
}), error => error && error.code === "bootstrap_root_origin_invalid");

// Unknown fields fail closed at the capsule and nested object levels.
const rootUnknown = resealCapsule(deterministicA, { smuggled_state: true });
assert(codes(semantic.verifyCapsule(rootUnknown)).includes("unknown_field"));
expectCapsuleError(() => capsule({ claims: [claim("INT-unknown", { undocumented: true })] }), "unknown_field");
expectCapsuleError(() => capsule({ claims: [claim("INT-ref-unknown", {
  source_refs: [sourceRef({ transport_hint: "ignore" })]
})] }), "unknown_field");
expectCapsuleError(() => capsule({ claims: [claim("INT-ref-duplicate", {
  source_refs: [sourceRef(), sourceRef()]
})] }), "reference_duplicate");
expectCapsuleError(() => capsule({ claims: [claim("INT-quantifier-unknown", {
  quantifiers: { minimum: 1, hidden_limit: 2 }
})] }), "unknown_field");
expectCapsuleError(() => capsule({ policy: { ...semantic.DEFAULT_POLICY, bypass: true } }), "unknown_field");
expectCapsuleError(() => capsule({ policy: { ...semantic.DEFAULT_POLICY, forbid_silent_authority_change: false } }), "policy_relaxed");

// A complete global transition remains provisional until an identity-bound Gate
// consumes and verifies evidence and projection artifacts.
const globalCapsule = capsule();
const forgedGlobalBootstrap = resealCapsule(globalCapsule, { root_origin: "standalone_bootstrap" });
assert(codes(semantic.verifyCapsule(forgedGlobalBootstrap)).includes("global_scope_origin_invalid"));
const preserved = semantic.createTransition(globalCapsule, {
  component_id: "semantic-test",
  stage_id: "stage-1",
  records: preservedRecords(),
  output_claims: [claim("INT-offline"), claim("INT-export")],
  artifact_refs: ["IR.md"],
  artifact_bindings: [IR_BINDING]
});
const closureReport = semantic.verifyTransition(globalCapsule, preserved, {
  evidence_status: "proven",
  projection_status: "complete"
});
assert.strictEqual(closureReport.ok, true);
assert.strictEqual(closureReport.report.semantic_closure, "full");
assert.strictEqual(closureReport.report.release_status, "provisional");
assert.strictEqual(closureReport.report.evidence_status, "not_assessed");
assert.strictEqual(closureReport.report.projection_status, "not_assessed");
assert(codes(closureReport).includes("evidence_status_unbound"));
assert(codes(closureReport).includes("projection_status_unbound"));
assert.strictEqual(semantic.verifyVerificationReport(closureReport.report).ok, true);
const reversedReportDiagnostics = semantic.seal({
  ...closureReport.report,
  diagnostics: [...closureReport.report.diagnostics].reverse(),
  report_hash: null
}, "report_hash");
expectCanonicalFailure(semantic.verifyVerificationReport(reversedReportDiagnostics));
const whitespaceReportDiagnostics = semantic.seal({
  ...closureReport.report,
  diagnostics: closureReport.report.diagnostics.map((item, index) => index === 0
    ? { ...item, message: `  ${item.message}  ` }
    : item),
  report_hash: null
}, "report_hash");
expectCanonicalFailure(semantic.verifyVerificationReport(whitespaceReportDiagnostics));
const duplicateReportDiagnostics = semantic.seal({
  ...closureReport.report,
  diagnostics: [closureReport.report.diagnostics[0], closureReport.report.diagnostics[0]],
  report_hash: null
}, "report_hash");
assert(codes(semantic.verifyVerificationReport(duplicateReportDiagnostics)).includes("verification_diagnostic_duplicate"));
const nullDetailReport = semantic.seal({
  ...closureReport.report,
  diagnostics: closureReport.report.diagnostics.map((item, index) => index === 0
    ? { ...item, path: null }
    : item),
  report_hash: null
}, "report_hash");
const nullDetailResult = semantic.verifyVerificationReport(nullDetailReport);
expectCanonicalFailure(nullDetailResult);
assert(codes(nullDetailResult).includes("verification_diagnostic_detail_invalid"));
assert.strictEqual(semantic.verifyTransition(globalCapsule, preserved).report.release_status, "provisional");
const deferredInputCapsule = capsule({
  claims: [claim("INT-offline", { status: "deferred" }), claim("INT-export")]
});
const preservedDeferred = semantic.createTransition(deferredInputCapsule, {
  component_id: "semantic-test",
  stage_id: "stage-1",
  records: preservedRecords(),
  output_claims: [claim("INT-offline", { status: "deferred" }), claim("INT-export")],
  artifact_refs: ["IR.md"],
  artifact_bindings: [IR_BINDING]
});
const preservedDeferredResult = semantic.verifyTransition(deferredInputCapsule, preservedDeferred);
assert.strictEqual(preservedDeferredResult.ok, true);
assert.strictEqual(preservedDeferredResult.report.semantic_closure, "partial");
assert.strictEqual(preservedDeferredResult.report.release_status, "blocked");
assert(codes(semantic.verifyTransition(globalCapsule, resealTransition(preserved, {
  request_id: "request-other"
}))).includes("transition_request_mismatch"));

// Transition hashing is deterministic across set-like input order.
const preservedReordered = semantic.createTransition(globalCapsule, {
  component_id: "semantic-test",
  stage_id: "stage-1",
  records: [...preservedRecords()].reverse(),
  output_claims: [claim("INT-export"), claim("INT-offline")],
  artifact_refs: ["IR.md"],
  artifact_bindings: [IR_BINDING]
});
assert.strictEqual(preserved.transition_hash, preservedReordered.transition_hash);

const whitespaceTransition = semantic.createTransition(globalCapsule, {
  component_id: "semantic-test",
  stage_id: "stage-1",
  records: preservedRecords().map(item => ({
    ...item,
    rationale: `  ${item.rationale.replace(/ /g, "   ")}  `
  })),
  output_claims: [claim("INT-offline"), claim("INT-export")],
  artifact_refs: ["IR.md"],
  artifact_bindings: [IR_BINDING]
});
assert.strictEqual(preserved.transition_hash, whitespaceTransition.transition_hash);

const orderingDecision = {
  ...decision("DEC-order-transition-a"),
  evidence_refs: [
    { path: "artifacts/decision-a.json", sha256: semantic.sha("decision-a") },
    { path: "artifacts/decision-b.json", sha256: semantic.sha("decision-b") }
  ]
};
const richTransition = semantic.createTransition(globalCapsule, {
  component_id: "semantic-test",
  stage_id: "stage-1",
  records: preservedRecords().map((item, index) => index === 0
    ? { ...item, artifact_refs: ["artifacts/basis-b.json", "artifacts/basis-a.json"] }
    : item),
  output_claims: [claim("INT-offline"), claim("INT-export")],
  decisions: [orderingDecision, decision("DEC-order-transition-b")],
  discrepancies: [
    discrepancy(),
    discrepancy({ discrepancy_id: "DISC-export", claim_ids: ["INT-export"] })
  ],
  artifact_refs: ["SR.md", "IR.md", "artifacts/basis-a.json", "artifacts/basis-b.json"],
  artifact_bindings: [
    { path: "SR.md", sha256: semantic.sha("sr-binding") },
    IR_BINDING,
    { path: "artifacts/basis-a.json", sha256: semantic.sha("basis-a") },
    { path: "artifacts/basis-b.json", sha256: semantic.sha("basis-b") }
  ]
});
for (const field of ["records", "output_claims", "decisions", "discrepancies", "artifact_refs", "artifact_bindings"]) {
  expectCanonicalFailure(semantic.verifyTransition(globalCapsule, resealTransition(richTransition, {
    [field]: [...richTransition[field]].reverse()
  })));
}
const recordWithArtifacts = richTransition.records.findIndex(item => Array.isArray(item.artifact_refs) && item.artifact_refs.length > 1);
const reversedRecordReferences = richTransition.records.map((item, index) => index === recordWithArtifacts
  ? { ...item, artifact_refs: [...item.artifact_refs].reverse() }
  : item);
expectCanonicalFailure(semantic.verifyTransition(globalCapsule, resealTransition(richTransition, {
  records: reversedRecordReferences
})));
const decisionWithEvidence = richTransition.decisions.findIndex(item => item.evidence_refs.length > 1);
const reversedDecisionEvidence = richTransition.decisions.map((item, index) => index === decisionWithEvidence
  ? { ...item, evidence_refs: [...item.evidence_refs].reverse() }
  : item);
expectCanonicalFailure(semantic.verifyTransition(globalCapsule, resealTransition(richTransition, {
  decisions: reversedDecisionEvidence
})));
const whitespaceRecords = preserved.records.map((item, index) => index === 0
  ? { ...item, rationale: `  ${item.rationale}  ` }
  : item);
expectCanonicalFailure(semantic.verifyTransition(globalCapsule, resealTransition(preserved, {
  records: whitespaceRecords
})));
const optionalRecordAliases = semantic.createTransition(globalCapsule, {
  component_id: "semantic-test",
  stage_id: "stage-1",
  records: preservedRecords().map(item => ({
    ...item,
    decision_ref: null,
    artifact_refs: []
  })),
  output_claims: [claim("INT-offline"), claim("INT-export")],
  artifact_refs: ["IR.md"],
  artifact_bindings: [IR_BINDING]
});
assert.strictEqual(optionalRecordAliases.transition_hash, preserved.transition_hash);
for (const item of optionalRecordAliases.records) {
  assert.strictEqual(Object.prototype.hasOwnProperty.call(item, "decision_ref"), false);
  assert.strictEqual(Object.prototype.hasOwnProperty.call(item, "artifact_refs"), false);
}
expectCanonicalFailure(semantic.verifyTransition(globalCapsule, resealTransition(preserved, {
  records: preserved.records.map((item, index) => index === 0
    ? { ...item, decision_ref: null, artifact_refs: [] }
    : item)
})));
for (const invalidRef of ["./IR.md", "artifacts\\basis.json", "../IR.md"]) {
  const invalidRootRef = resealTransition(preserved, { artifact_refs: [invalidRef] });
  assert(codes(semantic.verifyTransition(globalCapsule, invalidRootRef)).includes("artifact_ref_invalid"), invalidRef);
  const invalidRecordRef = resealTransition(preserved, {
    records: preserved.records.map((item, index) => index === 0
      ? { ...item, artifact_refs: [invalidRef] }
      : item)
  });
  assert(codes(semantic.verifyTransition(globalCapsule, invalidRecordRef)).includes("artifact_ref_invalid"), invalidRef);
}
const unboundRecordArtifact = resealTransition(preserved, {
  records: preserved.records.map((item, index) => index === 0
    ? { ...item, artifact_refs: ["artifacts/unbound-record.json"] }
    : item)
});
assert(codes(semantic.verifyTransition(globalCapsule, unboundRecordArtifact)).includes("artifact_ref_unbound"));
assert(codes(semantic.verifyTransition(globalCapsule, resealTransition(preserved, {
  artifact_bindings: [{ path: "SR.md", sha256: semantic.sha("unlisted-binding") }]
}))).includes("artifact_binding_ref_missing"));
assert(codes(semantic.verifyTransition(globalCapsule, resealTransition(preserved, {
  artifact_bindings: []
}))).includes("artifact_binding_missing"));
assert(codes(semantic.verifyTransition(globalCapsule, resealTransition(preserved, {
  artifact_bindings: [{ path: "IR.md", sha256: "not-a-hash" }]
}))).includes("reference_hash_invalid"));
for (const locator of [
  { artifact_id: "IR.md", sha256: semantic.sha("artifact-id-binding") },
  { uri: "https://example.invalid/IR.md", sha256: semantic.sha("uri-binding") }
]) {
  assert(codes(semantic.verifyTransition(globalCapsule, resealTransition(preserved, {
    artifact_bindings: [locator]
  }))).includes("artifact_binding_path_invalid"));
}
for (const metadata of [
  { kind: "plan" },
  { revision: "revision-1" },
  { locator: "workspace" }
]) {
  const result = semantic.verifyTransition(globalCapsule, resealTransition(preserved, {
    artifact_bindings: [{ ...IR_BINDING, ...metadata }]
  }));
  assert.strictEqual(result.ok, false);
  assert(codes(result).includes("unknown_field"));
}

const applied = semantic.applyTransition(globalCapsule, preserved);
assert.notStrictEqual(applied.semantic_head, globalCapsule.semantic_head);
assert.strictEqual(applied.history.length, 1);
assert.strictEqual(applied.history[0].transition_hash, preserved.transition_hash);
assert(Object.isFrozen(applied.history[0]));

// Silent loss, semantic drift, scope escalation, and orphan output all block.
const silentDrop = semantic.transitionEnvelope({
  capsule: globalCapsule,
  component_id: "semantic-test",
  stage_id: "stage-1",
  records: preservedRecords(["INT-offline"]),
  output_claims: [claim("INT-offline")]
});
assert(codes(semantic.verifyTransition(globalCapsule, silentDrop)).includes("silent_claim_drop"));

const changed = semantic.transitionEnvelope({
  capsule: globalCapsule,
  component_id: "semantic-test",
  stage_id: "stage-1",
  records: preservedRecords(),
  output_claims: [claim("INT-offline", { statement: "A materially different requirement." }), claim("INT-export")]
});
assert(codes(semantic.verifyTransition(globalCapsule, changed)).includes("retained_claim_semantics_changed"));

const localTransition = semantic.transitionEnvelope({
  capsule: advisory,
  component_id: "semantic-test",
  stage_id: "stage-1",
  closure_scope: "global",
  records: preservedRecords(["INT-advisory"]),
  output_claims: [claim("INT-advisory", {
    authority: "advisory",
    source_refs: [{ path: "input/untrusted-note.md" }]
  })]
});
assert(codes(semantic.verifyTransition(advisory, localTransition)).includes("closure_scope_escalation"));

const orphan = semantic.transitionEnvelope({
  capsule: globalCapsule,
  component_id: "semantic-test",
  stage_id: "stage-1",
  records: preservedRecords(),
  output_claims: [claim("INT-offline"), claim("INT-export"), claim("INT-orphan")]
});
assert(codes(semantic.verifyTransition(globalCapsule, orphan)).includes("orphan_output_claim"));

const recordUnknown = resealTransition(preserved, {
  records: [{ ...preserved.records[0], secret_override: true }, preserved.records[1]]
});
assert(codes(semantic.verifyTransition(globalCapsule, recordUnknown)).includes("unknown_field"));

// Authority changes require a timestamped explicit decision.
const escalatedOutput = claim("INT-offline-refined", { authority: "authoritative" });
const silentAuthority = semantic.transitionEnvelope({
  capsule: globalCapsule,
  component_id: "semantic-test",
  stage_id: "stage-1",
  records: [
    {
      input_claim_id: "INT-offline",
      disposition: "refined",
      output_claim_ids: ["INT-offline-refined"],
      rationale: "Refined for verification."
    },
    ...preservedRecords(["INT-export"])
  ],
  output_claims: [escalatedOutput, claim("INT-export")]
});
assert(codes(semantic.verifyTransition(globalCapsule, silentAuthority)).includes("silent_authority_change"));

// Same-authority lineage is not enough: an unrelated refinement requires an
// explicit evidence-bound decision and can never self-promote to release.
const unrelatedRefinement = semantic.transitionEnvelope({
  capsule: globalCapsule,
  component_id: "semantic-test",
  stage_id: "stage-1",
  records: [
    {
      input_claim_id: "INT-offline",
      disposition: "refined",
      output_claim_ids: ["INT-admin-only"],
      rationale: "Attempted silent scope reduction."
    },
    ...preservedRecords(["INT-export"])
  ],
  output_claims: [claim("INT-admin-only", { statement: "Only administrators may use offline mode." }), claim("INT-export")]
});
const unrelatedResult = semantic.verifyTransition(globalCapsule, unrelatedRefinement, {
  evidence_status: "proven",
  projection_status: "complete"
});
assert(codes(unrelatedResult).includes("semantic_change_without_decision"));
assert.strictEqual(unrelatedResult.report.release_status, "blocked");

const authorized = semantic.createTransition(globalCapsule, {
  component_id: "semantic-test",
  stage_id: "stage-1",
  records: [
    {
      input_claim_id: "INT-offline",
      disposition: "refined",
      output_claim_ids: ["INT-offline-refined"],
      rationale: "Refined under an explicit authority decision.",
      decision_ref: "DEC-authority"
    },
    ...preservedRecords(["INT-export"])
  ],
  output_claims: [escalatedOutput, claim("INT-export")],
  decisions: [decision()]
});
assert.strictEqual(semantic.verifyTransition(globalCapsule, authorized).ok, true);

const missingDecisionTime = decision("DEC-no-time");
delete missingDecisionTime.decided_at;
const malformedDecision = semantic.transitionEnvelope({
  capsule: globalCapsule,
  component_id: "semantic-test",
  stage_id: "stage-1",
  records: preservedRecords(),
  output_claims: [claim("INT-offline"), claim("INT-export")],
  decisions: [missingDecisionTime]
});
assert(codes(semantic.verifyTransition(globalCapsule, malformedDecision)).includes("required_field_missing"));

// Disposition cardinality and unresolved-claim retention are explicit.
const invalidSplit = semantic.transitionEnvelope({
  capsule: globalCapsule,
  component_id: "semantic-test",
  stage_id: "stage-1",
  records: [
    { input_claim_id: "INT-offline", disposition: "split", output_claim_ids: ["INT-offline-a"], rationale: "Invalid one-way split." },
    ...preservedRecords(["INT-export"])
  ],
  output_claims: [claim("INT-offline-a"), claim("INT-export")]
});
assert(codes(semantic.verifyTransition(globalCapsule, invalidSplit)).includes("transition_mapping_invalid"));

const deferred = semantic.createTransition(globalCapsule, {
  component_id: "semantic-test",
  stage_id: "stage-1",
  records: [
    { input_claim_id: "INT-offline", disposition: "deferred", output_claim_ids: ["INT-offline"], rationale: "Awaiting a product decision." },
    ...preservedRecords(["INT-export"])
  ],
  output_claims: [claim("INT-offline"), claim("INT-export")]
});
const deferredResult = semantic.verifyTransition(globalCapsule, deferred, { evidence_status: "proven", projection_status: "complete" });
assert.strictEqual(deferredResult.ok, true);
assert.strictEqual(deferredResult.report.semantic_closure, "partial");
assert.strictEqual(deferredResult.report.release_status, "blocked");

const validSplit = semantic.createTransition(globalCapsule, {
  component_id: "semantic-test",
  stage_id: "stage-1",
  records: [
    {
      input_claim_id: "INT-offline",
      disposition: "split",
      output_claim_ids: ["INT-offline-data", "INT-offline-ui"],
      rationale: "Split the requirement into independently verifiable claims.",
      decision_ref: "DEC-split"
    },
    ...preservedRecords(["INT-export"])
  ],
  output_claims: [claim("INT-offline-data"), claim("INT-offline-ui"), claim("INT-export")],
  decisions: [decision("DEC-split")]
});
assert.strictEqual(semantic.verifyTransition(globalCapsule, validSplit).ok, true);
const splitRecordIndex = validSplit.records.findIndex(item => item.disposition === "split");
const reversedSplitOutputs = validSplit.records.map((item, index) => index === splitRecordIndex
  ? { ...item, output_claim_ids: [...item.output_claim_ids].reverse() }
  : item);
expectCanonicalFailure(semantic.verifyTransition(globalCapsule, resealTransition(validSplit, {
  records: reversedSplitOutputs
})));

const createdTransition = semantic.createTransition(globalCapsule, {
  component_id: "semantic-test",
  stage_id: "stage-1",
  records: preservedRecords(),
  output_claims: [
    claim("INT-offline"),
    claim("INT-export"),
    claim("INT-created-a"),
    claim("INT-created-b")
  ],
  created_records: [
    {
      output_claim_id: "INT-created-a",
      source_claim_ids: ["INT-offline", "INT-export"],
      rationale: "Create a reviewed derived claim.",
      decision_ref: "DEC-create"
    },
    {
      output_claim_id: "INT-created-b",
      source_claim_ids: ["INT-offline"],
      rationale: "Create a second reviewed derived claim.",
      decision_ref: "DEC-create"
    }
  ],
  decisions: [decision("DEC-create")]
});
expectCanonicalFailure(semantic.verifyTransition(globalCapsule, resealTransition(createdTransition, {
  created_records: [...createdTransition.created_records].reverse()
})));
const multiSourceCreatedIndex = createdTransition.created_records.findIndex(item => item.source_claim_ids.length > 1);
const reversedCreatedSources = createdTransition.created_records.map((item, index) => index === multiSourceCreatedIndex
  ? { ...item, source_claim_ids: [...item.source_claim_ids].reverse() }
  : item);
expectCanonicalFailure(semantic.verifyTransition(globalCapsule, resealTransition(createdTransition, {
  created_records: reversedCreatedSources
})));

const advisoryOutputClaim = id => claim(id, {
  authority: "advisory",
  source_refs: [{ path: "input/untrusted-note.md" }]
});
const advisoryCreatedBase = semantic.createTransition(advisory, {
  component_id: "semantic-test",
  stage_id: "stage-1",
  records: preservedRecords(["INT-advisory"]),
  output_claims: [advisoryOutputClaim("INT-advisory"), advisoryOutputClaim("INT-advisory-derived")],
  created_records: [{
    output_claim_id: "INT-advisory-derived",
    source_claim_ids: ["INT-advisory"],
    rationale: "Record a low-authority derived observation."
  }]
});
const advisoryCreatedAliases = semantic.createTransition(advisory, {
  component_id: "semantic-test",
  stage_id: "stage-1",
  records: preservedRecords(["INT-advisory"]),
  output_claims: [advisoryOutputClaim("INT-advisory"), advisoryOutputClaim("INT-advisory-derived")],
  created_records: [{
    output_claim_id: "INT-advisory-derived",
    source_claim_ids: ["INT-advisory"],
    rationale: "Record a low-authority derived observation.",
    decision_ref: null,
    artifact_refs: []
  }]
});
assert.strictEqual(advisoryCreatedBase.transition_hash, advisoryCreatedAliases.transition_hash);
assert.strictEqual(Object.prototype.hasOwnProperty.call(advisoryCreatedAliases.created_records[0], "decision_ref"), false);
assert.strictEqual(Object.prototype.hasOwnProperty.call(advisoryCreatedAliases.created_records[0], "artifact_refs"), false);
expectCanonicalFailure(semantic.verifyTransition(advisory, resealTransition(advisoryCreatedBase, {
  created_records: advisoryCreatedBase.created_records.map(item => ({
    ...item,
    decision_ref: null,
    artifact_refs: []
  }))
})));
const unboundCreatedArtifactRef = resealTransition(advisoryCreatedBase, {
  created_records: advisoryCreatedBase.created_records.map(item => ({
    ...item,
    artifact_refs: ["artifacts/derived.json"]
  }))
});
assert(codes(semantic.verifyTransition(advisory, unboundCreatedArtifactRef)).includes("artifact_ref_unbound"));
const invalidCreatedArtifactRef = resealTransition(advisoryCreatedBase, {
  created_records: advisoryCreatedBase.created_records.map(item => ({
    ...item,
    artifact_refs: ["./artifacts/derived.json"]
  }))
});
assert(codes(semantic.verifyTransition(advisory, invalidCreatedArtifactRef)).includes("artifact_ref_invalid"));

const validMerge = semantic.createTransition(globalCapsule, {
  component_id: "semantic-test",
  stage_id: "stage-1",
  records: [
    { input_claim_id: "INT-offline", disposition: "merged", output_claim_ids: ["INT-combined"], rationale: "Merge related acceptance behavior.", decision_ref: "DEC-merge" },
    { input_claim_id: "INT-export", disposition: "merged", output_claim_ids: ["INT-combined"], rationale: "Merge related acceptance behavior.", decision_ref: "DEC-merge" }
  ],
  output_claims: [claim("INT-combined")],
  decisions: [decision("DEC-merge")]
});
assert.strictEqual(semantic.verifyTransition(globalCapsule, validMerge).ok, true);

for (const terminalDisposition of ["rejected", "not_applicable"]) {
  const terminalDecision = `DEC-terminal-${terminalDisposition}`;
  const terminal = semantic.createTransition(globalCapsule, {
    component_id: "semantic-test",
    stage_id: "stage-1",
    records: [
      { input_claim_id: "INT-offline", disposition: terminalDisposition, output_claim_ids: [], rationale: "Explicitly dispositioned after review.", decision_ref: terminalDecision },
      ...preservedRecords(["INT-export"])
    ],
    output_claims: [claim("INT-export")],
    decisions: [decision(terminalDecision)]
  });
  assert.strictEqual(semantic.verifyTransition(globalCapsule, terminal).ok, true);
}

const authoritativeCapsule = capsule({
  claims: [claim("INT-offline", { authority: "authoritative" }), claim("INT-export")]
});
const unauthorizedTerminal = semantic.transitionEnvelope({
  capsule: authoritativeCapsule,
  component_id: "semantic-test",
  stage_id: "stage-1",
  records: [
    { input_claim_id: "INT-offline", disposition: "not_applicable", output_claim_ids: [], rationale: "Attempted authority bypass." },
    ...preservedRecords(["INT-export"])
  ],
  output_claims: [claim("INT-export")]
});
assert(codes(semantic.verifyTransition(authoritativeCapsule, unauthorizedTerminal)).includes("authoritative_terminal_without_decision"));

const mixedAuthorityCapsule = capsule({
  claims: [claim("INT-offline"), claim("INT-export", { authority: "authoritative" })]
});
const mixedAuthorityMerge = semantic.transitionEnvelope({
  capsule: mixedAuthorityCapsule,
  component_id: "semantic-test",
  stage_id: "stage-1",
  records: [
    { input_claim_id: "INT-offline", disposition: "merged", output_claim_ids: ["INT-combined-authority"], rationale: "Attempted mixed-authority merge." },
    { input_claim_id: "INT-export", disposition: "merged", output_claim_ids: ["INT-combined-authority"], rationale: "Attempted mixed-authority merge." }
  ],
  output_claims: [claim("INT-combined-authority", { authority: "authoritative" })]
});
assert(codes(semantic.verifyTransition(mixedAuthorityCapsule, mixedAuthorityMerge)).includes("mixed_authority_without_decision"));

const droppedDeferred = semantic.transitionEnvelope({
  capsule: globalCapsule,
  component_id: "semantic-test",
  stage_id: "stage-1",
  records: [
    { input_claim_id: "INT-offline", disposition: "deferred", output_claim_ids: [], rationale: "Invalidly dropped while deferred." },
    ...preservedRecords(["INT-export"])
  ],
  output_claims: [claim("INT-export")]
});
assert(codes(semantic.verifyTransition(globalCapsule, droppedDeferred)).includes("retained_claim_identity_changed"));

// Open discrepancies are evidence-bound, owned, and block release.
const disputedCapsule = capsule({ discrepancies: [discrepancy()] });
const disputedTransition = semantic.createTransition(disputedCapsule, {
  component_id: "semantic-test",
  stage_id: "stage-1",
  records: preservedRecords(),
  output_claims: [claim("INT-offline"), claim("INT-export")]
});
const disputedResult = semantic.verifyTransition(disputedCapsule, disputedTransition, {
  evidence_status: "proven",
  projection_status: "complete"
});
assert.strictEqual(disputedResult.report.discrepancy_status, "open");
assert.strictEqual(disputedResult.report.release_status, "blocked");

const validConflict = semantic.createTransition(disputedCapsule, {
  component_id: "semantic-test",
  stage_id: "stage-1",
  records: [
    { input_claim_id: "INT-offline", disposition: "conflicted", output_claim_ids: ["INT-offline"], rationale: "Retain the claim while its discrepancy is open." },
    ...preservedRecords(["INT-export"])
  ],
  output_claims: [claim("INT-offline"), claim("INT-export")]
});
assert.strictEqual(semantic.verifyTransition(disputedCapsule, validConflict).ok, true);
assert.strictEqual(semantic.verifyTransition(disputedCapsule, validConflict).report.semantic_closure, "partial");

expectCapsuleError(() => capsule({ discrepancies: [discrepancy({ claim_ids: ["INT-unknown"] })] }), "discrepancy_claim_unknown");
expectCapsuleError(() => capsule({ discrepancies: [discrepancy({ owner: "unsafe/owner" })] }), "safe_id_invalid");
expectCapsuleError(() => capsule({ discrepancies: [discrepancy({
  asserted_by: { component_id: "build-qa", stage_id: "stage-3", hidden_actor: "x" }
})] }), "unknown_field");

const resolved = discrepancy({
  status: "resolved",
  resolution: {
    basis: "decision",
    rationale: "The owner accepted the documented behavior.",
    decision_ref: "DEC-resolve"
  }
});
const decisionResolutionBase = capsule({
  decisions: [decision("DEC-resolve")],
  discrepancies: [resolved]
});
const decisionResolutionEmptyEvidence = capsule({
  decisions: [decision("DEC-resolve")],
  discrepancies: [discrepancy({
    status: "resolved",
    resolution: {
      basis: "decision",
      rationale: "The owner accepted the documented behavior.",
      decision_ref: "DEC-resolve",
      evidence_refs: []
    }
  })]
});
assert.strictEqual(decisionResolutionBase.semantic_head, decisionResolutionEmptyEvidence.semantic_head);
assert.strictEqual(Object.prototype.hasOwnProperty.call(
  decisionResolutionEmptyEvidence.discrepancies[0].resolution,
  "evidence_refs"
), false);
expectCanonicalFailure(semantic.verifyCapsule(resealCapsule(decisionResolutionBase, {
  discrepancies: decisionResolutionBase.discrepancies.map(item => ({
    ...item,
    resolution: { ...item.resolution, evidence_refs: [] }
  }))
})));
const observedResolution = discrepancy({
  status: "resolved",
  resolution: {
    basis: "observed_evidence",
    rationale: "The counterexample was reproduced and corrected.",
    evidence_refs: [{ path: "artifacts/resolution.json", sha256: semantic.sha("resolution") }]
  }
});
const observedResolutionBase = capsule({ discrepancies: [observedResolution] });
const observedResolutionNullDecision = capsule({ discrepancies: [discrepancy({
  status: "resolved",
  resolution: {
    ...observedResolution.resolution,
    decision_ref: null
  }
})] });
assert.strictEqual(observedResolutionBase.semantic_head, observedResolutionNullDecision.semantic_head);
expectCanonicalFailure(semantic.verifyCapsule(resealCapsule(observedResolutionBase, {
  discrepancies: observedResolutionBase.discrepancies.map(item => ({
    ...item,
    resolution: { ...item.resolution, decision_ref: null }
  }))
})));
const resolvingTransition = semantic.createTransition(disputedCapsule, {
  component_id: "semantic-test",
  stage_id: "stage-1",
  records: preservedRecords(),
  output_claims: [claim("INT-offline"), claim("INT-export")],
  decisions: [decision("DEC-resolve")],
  discrepancies: [resolved]
});
const resolvedResult = semantic.verifyTransition(disputedCapsule, resolvingTransition, {
  evidence_status: "proven",
  projection_status: "complete"
});
assert.strictEqual(resolvedResult.ok, true);
assert.strictEqual(resolvedResult.report.discrepancy_status, "resolved");
assert.strictEqual(resolvedResult.report.release_status, "provisional");
assert.strictEqual(semantic.applyTransition(disputedCapsule, resolvingTransition).discrepancies[0].status, "resolved");

expectCapsuleError(() => capsule({ decisions: [decision("DEC-source")], discrepancies: [discrepancy({
  status: "resolved",
  resolution: { basis: "authoritative_source", rationale: "Resolved without binding the source." }
})] }), "resolution_evidence_missing");

// A conflicted disposition requires an open discrepancy for the same claim.
const conflictWithoutDiscrepancy = semantic.transitionEnvelope({
  capsule: globalCapsule,
  component_id: "semantic-test",
  stage_id: "stage-1",
  records: [
    { input_claim_id: "INT-offline", disposition: "conflicted", output_claim_ids: ["INT-offline"], rationale: "A conflict was reported." },
    ...preservedRecords(["INT-export"])
  ],
  output_claims: [claim("INT-offline"), claim("INT-export")]
});
assert(codes(semantic.verifyTransition(globalCapsule, conflictWithoutDiscrepancy)).includes("conflicted_claim_discrepancy_missing"));

// Verification reports fail closed on status and nested diagnostic extensions.
const badStatusReport = semantic.seal({ ...closureReport.report, release_status: "probably", report_hash: null }, "report_hash");
assert(codes(semantic.verifyVerificationReport(badStatusReport)).includes("verification_status_invalid"));
const arrayHashReport = semantic.seal({
  ...closureReport.report,
  transition_hash: [closureReport.report.transition_hash],
  report_hash: null
}, "report_hash");
assert(codes(semantic.verifyVerificationReport(arrayHashReport)).includes("verification_binding_invalid"));
const unboundProvisionalReport = semantic.seal({
  ...closureReport.report,
  request_id: null,
  component_id: null,
  stage_id: null,
  semantic_head: null,
  transition_hash: null,
  integrity_status: "verified",
  release_status: "provisional",
  report_hash: null
}, "report_hash");
const unboundProvisionalResult = semantic.verifyVerificationReport(unboundProvisionalReport);
assert(codes(unboundProvisionalResult).includes("verification_integrity_inconsistent"));
assert(codes(unboundProvisionalResult).includes("verification_release_inconsistent"));
const badDiagnosticReport = semantic.seal({
  ...closureReport.report,
  diagnostics: [{ code: "test_code", message: "test", blocking: false, hidden: true }],
  report_hash: null
}, "report_hash");
assert(codes(semantic.verifyVerificationReport(badDiagnosticReport)).includes("unknown_field"));

// Verifiers consume untrusted persisted JSON and must return a sealed failure
// report instead of throwing while trying to embed malformed diagnostic values.
for (const [badCapsule, badTransition] of [
  [null, null],
  [[], []],
  [{ claims: [{ obligations: {} }] }, { claims: [{ obligations: {} }] }],
  [{ discrepancies: [{}] }, { discrepancies: [{}] }],
  [{ semantic_head: [Number.POSITIVE_INFINITY] }, { transition_hash: [Number.POSITIVE_INFINITY] }],
  [{ semantic_head: Number.NaN }, {
    component_id: { attacker: true },
    stage_id: ["stage-1"],
    closure_scope: { global: true },
    transition_hash: Number.NEGATIVE_INFINITY
  }],
  [{
    ...globalCapsule,
    claims: globalCapsule.claims.map((item, index) => index === 0
      ? { ...item, applicability: Number.POSITIVE_INFINITY }
      : item)
  }, preserved],
  [globalCapsule, {
    ...preserved,
    output_claims: preserved.output_claims.map((item, index) => index === 0
      ? { ...item, quantifiers: { exact: Number.POSITIVE_INFINITY } }
      : item)
  }],
  [globalCapsule, semantic.seal({ ...preserved, output_claims: [{}], transition_hash: null }, "transition_hash")],
  [globalCapsule, semantic.seal({ ...preserved, records: [{}], transition_hash: null }, "transition_hash")]
]) {
  let malformedResult;
  assert.doesNotThrow(() => { malformedResult = semantic.verifyTransition(badCapsule, badTransition); });
  assert.strictEqual(malformedResult.ok, false);
  assert.strictEqual(malformedResult.report.release_status, "blocked");
  assert.strictEqual(semantic.verifyVerificationReport(malformedResult.report).ok, true);
}
const cyclicInput = {};
cyclicInput.self = cyclicInput;
assert.doesNotThrow(() => semantic.verifyCapsule(cyclicInput));
assert.strictEqual(semantic.verifyCapsule(cyclicInput).ok, false);
assert.doesNotThrow(() => semantic.verifyVerificationReport(cyclicInput));
assert.strictEqual(semantic.verifyVerificationReport(cyclicInput).ok, false);

// Schemas are parseable and strict at every contract root.
const commonSchema = JSON.parse(fs.readFileSync(path.join(__dirname, "..", "schemas", "semantic-common.v1.schema.json"), "utf8"));
assert.strictEqual(commonSchema.$defs.nonEmptyString.pattern, "\\S");
for (const name of [
  "semantic-common.v1.schema.json",
  "semantic-capsule.v1.schema.json",
  "semantic-transition.v1.schema.json",
  "semantic-discrepancy.v1.schema.json",
  "semantic-verification.v1.schema.json"
]) {
  const schema = JSON.parse(fs.readFileSync(path.join(__dirname, "..", "schemas", name), "utf8"));
  if (schema.type === "object") assert.strictEqual(schema.additionalProperties, false, `${name} root must be strict`);
}
const semanticCommonSchema = JSON.parse(fs.readFileSync(path.join(__dirname, "..", "schemas", "semantic-common.v1.schema.json"), "utf8"));
const semanticCapsuleSchema = JSON.parse(fs.readFileSync(path.join(__dirname, "..", "schemas", "semantic-capsule.v1.schema.json"), "utf8"));
const semanticTransitionSchema = JSON.parse(fs.readFileSync(path.join(__dirname, "..", "schemas", "semantic-transition.v1.schema.json"), "utf8"));
assert.strictEqual(semanticCommonSchema.$defs.sourceArtifact.additionalProperties, false);
assert.strictEqual(Object.prototype.hasOwnProperty.call(semanticCommonSchema.$defs.sourceArtifact.properties, "locator"), false);
assert.strictEqual(Array.isArray(semanticCommonSchema.$defs.reference.oneOf), true);
assert.strictEqual(Object.prototype.hasOwnProperty.call(semanticCommonSchema.$defs.reference, "anyOf"), false);
assert.strictEqual(semanticCommonSchema.$defs.claim.properties.conditions.minItems, 1);
assert.strictEqual(semanticCommonSchema.$defs.decision.properties.decided_at.pattern.includes("?:"), false);
assert.strictEqual(semanticCommonSchema.$defs.transitionRecord.properties.artifact_refs.items.$ref, "#/$defs/safeRelativePath");
assert.strictEqual(semanticCommonSchema.$defs.createdRecord.properties.artifact_refs.items.$ref, "#/$defs/safeRelativePath");
assert.strictEqual(semanticCapsuleSchema.properties.request_id.$ref, "semantic-common.v1.schema.json#/$defs/safeId");
assert(semanticCapsuleSchema.allOf.some(rule => rule.if && rule.if.properties && rule.if.properties.closure_scope
  && rule.then && rule.then.properties && rule.then.properties.root_origin.const === "orchestrated"));
const artifactBindingSchema = semanticTransitionSchema.properties.artifact_bindings.items;
assert.strictEqual(artifactBindingSchema.additionalProperties, false);
assert.deepStrictEqual(artifactBindingSchema.required, ["path", "sha256"]);
assert.deepStrictEqual(Object.keys(artifactBindingSchema.properties).sort(), ["path", "sha256"]);
assert.strictEqual(artifactBindingSchema.properties.path.$ref, "semantic-common.v1.schema.json#/$defs/safeRelativePath");
assert.strictEqual(artifactBindingSchema.properties.sha256.$ref, "semantic-common.v1.schema.json#/$defs/taggedSha256");
assert.strictEqual(semanticCommonSchema.$defs.diagnosticDetail.oneOf.some(item => item.type === "null"), false);
const semanticPath = new RegExp(semanticCommonSchema.$defs.safeRelativePath.pattern, "u");
assert.strictEqual(semanticPath.test("input/request.md"), true);
for (const invalidPath of ["../request.md", "input/con", "input/a:b", "input/a.", `input/${"a".repeat(256)}`]) {
  assert.strictEqual(semanticPath.test(invalidPath), false, invalidPath);
}

assert.deepStrictEqual(semantic.semanticArtifactMetadata({
  authority: "baseline",
  semantic_head: globalCapsule.semantic_head,
  closure_scope: "global",
  unknown_transport_detail: "not-propagated"
}), {
  authority: "baseline",
  semantic_head: globalCapsule.semantic_head,
  closure_scope: "global"
});

console.log("semantic-integrity-test: PASS");
