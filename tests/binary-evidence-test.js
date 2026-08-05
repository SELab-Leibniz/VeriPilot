#!/usr/bin/env node
const assert = require("assert");
const fs = require("fs");
const os = require("os");
const path = require("path");
const zlib = require("zlib");

const binaryEvidence = require("../lib/binary-evidence");

function inspectBuffer(buffer, extension, type) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "vp-binary-evidence-"));
  try {
    const file = path.join(root, `evidence${extension}`);
    fs.writeFileSync(file, buffer);
    return binaryEvidence.inspectEvidenceFile(file, type);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
}

function testEvidencePathMustRemainSingleLinkAndNoFollow() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "vp-binary-path-safety-"));
  try {
    const source = path.join(root, "source.png");
    const hardLink = path.join(root, "hard-link.png");
    const symlink = path.join(root, "symlink.png");
    fs.writeFileSync(source, testPng());
    try {
      fs.linkSync(source, hardLink);
      const hardLinkResult = binaryEvidence.inspectEvidenceFile(hardLink, "app_screenshot");
      assert.strictEqual(hardLinkResult.ok, false);
      assert.match(hardLinkResult.reason, /single-link/);
    } catch (error) {
      if (!["EPERM", "ENOTSUP", "EOPNOTSUPP", "ENOSYS"].includes(error && error.code)) throw error;
    }
    if (process.platform !== "win32") {
      fs.symlinkSync(source, symlink);
      const symlinkResult = binaryEvidence.inspectEvidenceFile(symlink, "app_screenshot");
      assert.strictEqual(symlinkResult.ok, false);
      assert.match(symlinkResult.reason, /single-link|regular file/);
    }
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
}

function zipArchive(entries) {
  const localParts = [];
  const centralParts = [];
  let localOffset = 0;
  for (const entry of entries) {
    const { name, payload, method = 0 } = entry;
    const compressed = entry.compressed || (method === 8 ? zlib.deflateRawSync(payload) : payload);
    const nameBytes = Buffer.from(name, "utf8");
    const crc = binaryEvidence.crc32(payload);
    const local = Buffer.alloc(30 + nameBytes.length);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(0x0800, 6);
    local.writeUInt16LE(method, 8);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(compressed.length, 18);
    local.writeUInt32LE(payload.length, 22);
    local.writeUInt16LE(nameBytes.length, 26);
    nameBytes.copy(local, 30);
    localParts.push(local, compressed);

    const central = Buffer.alloc(46 + nameBytes.length);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(20, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt16LE(0x0800, 8);
    central.writeUInt16LE(method, 10);
    central.writeUInt32LE(crc, 16);
    central.writeUInt32LE(compressed.length, 20);
    central.writeUInt32LE(payload.length, 24);
    central.writeUInt16LE(nameBytes.length, 28);
    central.writeUInt32LE(localOffset, 42);
    nameBytes.copy(central, 46);
    centralParts.push(central);
    localOffset += local.length + compressed.length;
  }
  const centralDirectory = Buffer.concat(centralParts);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(entries.length, 8);
  eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(centralDirectory.length, 12);
  eocd.writeUInt32LE(localOffset, 16);
  return Buffer.concat([...localParts, centralDirectory, eocd]);
}

function zipWithPayload(name, payload, method, compressed) {
  return zipArchive([{ name, payload, method, compressed }]);
}

function storedZip(name, payload) {
  return zipWithPayload(name, payload, 0, payload);
}

function harmonyManifest() {
  return Buffer.from(JSON.stringify({
    app: { bundleName: "com.example.veripilot", versionCode: 1, versionName: "1.0.0" },
    module: { name: "entry", type: "entry", deviceTypes: ["phone"] }
  }));
}

function validHap(manifestMethod = 0) {
  return zipArchive([
    { name: "module.json", payload: harmonyManifest(), method: manifestMethod },
    { name: "ets/modules.abc", payload: Buffer.from("PANDA\0\0\0VERIPILOT") }
  ]);
}

function bareVp8x(width, height) {
  const buffer = Buffer.alloc(30);
  buffer.write("RIFF", 0, "ascii");
  buffer.writeUInt32LE(22, 4);
  buffer.write("WEBP", 8, "ascii");
  buffer.write("VP8X", 12, "ascii");
  buffer.writeUInt32LE(10, 16);
  buffer.writeUIntLE(width - 1, 24, 3);
  buffer.writeUIntLE(height - 1, 27, 3);
  return buffer;
}

function truncatedVp8(width, height) {
  const buffer = Buffer.alloc(30);
  buffer.write("RIFF", 0, "ascii");
  buffer.writeUInt32LE(22, 4);
  buffer.write("WEBP", 8, "ascii");
  buffer.write("VP8 ", 12, "ascii");
  buffer.writeUInt32LE(10, 16);
  buffer[20] = 0x30;
  buffer[23] = 0x9d;
  buffer[24] = 0x01;
  buffer[25] = 0x2a;
  buffer.writeUInt16LE(width, 26);
  buffer.writeUInt16LE(height, 28);
  return buffer;
}

function pngChunk(type, data) {
  const typeBytes = Buffer.from(type, "ascii");
  const chunk = Buffer.alloc(12 + data.length);
  chunk.writeUInt32BE(data.length, 0);
  typeBytes.copy(chunk, 4);
  data.copy(chunk, 8);
  chunk.writeUInt32BE(binaryEvidence.crc32(Buffer.concat([typeBytes, data])), 8 + data.length);
  return chunk;
}

function testPng(options = {}) {
  const bitDepth = options.bitDepth ?? 8;
  const colorType = options.colorType ?? 6;
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(1, 0);
  ihdr.writeUInt32BE(1, 4);
  ihdr[8] = bitDepth;
  ihdr[9] = colorType;
  ihdr[10] = options.compression ?? 0;
  ihdr[11] = options.filterMethod ?? 0;
  ihdr[12] = options.interlace ?? 0;
  const channels = { 0: 1, 2: 3, 3: 1, 4: 2, 6: 4 }[colorType] || 1;
  const rowBytes = Math.ceil(channels * bitDepth / 8);
  const scanline = Buffer.alloc(rowBytes + 1);
  scanline[0] = options.rowFilter ?? 0;
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    pngChunk("IHDR", ihdr),
    pngChunk("IDAT", zlib.deflateSync(scanline)),
    pngChunk("IEND", Buffer.alloc(0))
  ]);
}

function testValidBinaryFixturesRemainAccepted() {
  assert.deepStrictEqual(inspectBuffer(validHap(), ".hap", "hap_artifact"), { ok: true, kind: "hap", entries: 2 });
  assert.deepStrictEqual(inspectBuffer(validHap(8), ".hap", "hap_artifact"), { ok: true, kind: "hap", entries: 2 });

  const jpeg = Buffer.from("ffd8ffe000104a46494600010200000100010000fffe00104c61766336322e32382e31303200ffdb0043000804040404040505050505050606060606060606060606060607070708080807070706060707080808080909090808080809090a0a0a0c0c0b0b0e0e0e111114ffc4004b00010100000000000000000000000000000007010100000000000000000000000000000000100100000000000000000000000000000000110100000000000000000000000000000000ffc00011080002000203012200021100031100ffda000c03010002110311003f00bf800fffd9", "hex");
  assert.deepStrictEqual(inspectBuffer(jpeg, ".jpg", "app_screenshot"), { ok: true, kind: "jpeg", width: 2, height: 2 });

  const webp = Buffer.from("UklGRiQAAABXRUJQVlA4IBgAAAAwAQCdASoCAAIAAgA0JaQAA3AA/vuUAAA=", "base64");
  let webpResult = inspectBuffer(webp, ".webp", "app_screenshot");
  assert.strictEqual(webpResult.ok, false);
  assert.match(webpResult.reason, /not accepted without a bundled/);
  const losslessWebp = Buffer.from("UklGRh4AAABXRUJQVlA4TBEAAAAvAUAAAAfQ//73v/+BiOh/AAA=", "base64");
  webpResult = inspectBuffer(losslessWebp, ".webp", "app_screenshot");
  assert.strictEqual(webpResult.ok, false);
  assert.match(webpResult.reason, /not accepted without a bundled/);

  assert.deepStrictEqual(inspectBuffer(testPng(), ".png", "app_screenshot"), { ok: true, kind: "png", width: 1, height: 1 });
}

function testHapRejectsForgedMetadataAndPayload() {
  const valid = validHap();
  const nameLength = Buffer.byteLength("module.json");
  const payloadOffset = 30 + nameLength;

  const corruptedPayload = Buffer.from(valid);
  corruptedPayload[payloadOffset] ^= 0xff;
  let result = inspectBuffer(corruptedPayload, ".hap", "hap_artifact");
  assert.strictEqual(result.ok, false);
  assert.match(result.reason, /CRC/);

  const forgedLocalSize = Buffer.from(valid);
  forgedLocalSize.writeUInt32LE(1, 18);
  result = inspectBuffer(forgedLocalSize, ".hap", "hap_artifact");
  assert.strictEqual(result.ok, false);
  assert.match(result.reason, /local sizes|metadata differ/i);

  result = inspectBuffer(storedZip("module.json", Buffer.from("not-json")), ".hap", "hap_artifact");
  assert.strictEqual(result.ok, false);
  assert.match(result.reason, /recognizable Harmony/);

  result = inspectBuffer(storedZip("../module.json", Buffer.from("{}")), ".hap", "hap_artifact");
  assert.strictEqual(result.ok, false);
  assert.match(result.reason, /unsafe|invalid entry name/);

  const manifest = Buffer.from("{}");
  const deflatedWithJunk = Buffer.concat([zlib.deflateRawSync(manifest), Buffer.from("junk")]);
  result = inspectBuffer(zipWithPayload("module.json", manifest, 8, deflatedWithJunk), ".hap", "hap_artifact");
  assert.strictEqual(result.ok, false);
  assert.match(result.reason, /trailing data/);

  result = inspectBuffer(zipArchive([
    { name: "module.json", payload: Buffer.from("{}") },
    { name: "ets/modules.abc", payload: Buffer.from("PANDA") }
  ]), ".hap", "hap_artifact");
  assert.strictEqual(result.ok, false);
  assert.match(result.reason, /recognizable Harmony/);

  result = inspectBuffer(zipWithPayload("module.json", harmonyManifest(), 0, harmonyManifest()), ".hap", "hap_artifact");
  assert.strictEqual(result.ok, false);
  assert.match(result.reason, /no compiled bytecode/);

  result = inspectBuffer(validHap(), ".hap", "signed_hap");
  assert.strictEqual(result.ok, false);
  assert.match(result.reason, /cannot prove signature validity/);
}

function testJpegRequiresACompleteFrameScan() {
  const jpeg = Buffer.from("ffd8ffe000104a46494600010200000100010000fffe00104c61766336322e32382e31303200ffdb0043000804040404040505050505050606060606060606060606060607070708080807070706060707080808080909090808080809090a0a0a0c0c0b0b0e0e0e111114ffc4004b00010100000000000000000000000000000007010100000000000000000000000000000000100100000000000000000000000000000000110100000000000000000000000000000000ffc00011080002000203012200021100031100ffda000c03010002110311003f00bf800fffd9", "hex");
  const scan = jpeg.indexOf(Buffer.from([0xff, 0xda]));
  assert(scan > 0);
  const frameOnly = Buffer.concat([jpeg.subarray(0, scan), Buffer.from([0xff, 0xd9])]);
  let result = inspectBuffer(frameOnly, ".jpeg", "app_screenshot");
  assert.strictEqual(result.ok, false);
  assert.match(result.reason, /complete frame scan|ends before/);

  const scanLength = jpeg.readUInt16BE(scan + 2);
  const emptyScan = Buffer.concat([jpeg.subarray(0, scan + 2 + scanLength), Buffer.from([0xff, 0xd9])]);
  result = inspectBuffer(emptyScan, ".jpg", "app_screenshot");
  assert.strictEqual(result.ok, false);
  assert.match(result.reason, /no entropy-coded data/);

  for (const [precision, sampling, spectralStart, spectralEnd] of [
    [8, 0x11, 0, 63],
    [0, 0x11, 0, 63],
    [8, 0x00, 0, 63],
    [8, 0x11, 200, 1]
  ]) {
    const forged = Buffer.from([
      0xff, 0xd8, 0xff, 0xc0, 0x00, 0x0b, precision, 0x00, 0x01, 0x00, 0x01,
      0x01, 0x01, sampling, 0x00, 0xff, 0xda, 0x00, 0x08, 0x01, 0x01, 0x00,
      spectralStart, spectralEnd, 0x00, 0x01, 0xff, 0xd9
    ]);
    result = inspectBuffer(forged, ".jpg", "app_screenshot");
    assert.strictEqual(result.ok, false, `forged JPEG accepted: precision=${precision} sampling=${sampling}`);
  }
}

function testWebpRequiresBoundedImagePayload() {
  let result = inspectBuffer(bareVp8x(2, 2), ".webp", "app_screenshot");
  assert.strictEqual(result.ok, false);
  assert.match(result.reason, /no unique complete image payload/);

  result = inspectBuffer(truncatedVp8(2, 2), ".webp", "app_screenshot");
  assert.strictEqual(result.ok, false);
  assert.match(result.reason, /payload is malformed or truncated/);

  const malformedChunk = bareVp8x(2, 2);
  malformedChunk.writeUInt32LE(11, 16);
  result = inspectBuffer(malformedChunk, ".webp", "app_screenshot");
  assert.strictEqual(result.ok, false);
  assert.match(result.reason, /chunk table is malformed or truncated/);

  const truncatedVp8l = Buffer.from("5249464612000000574542505650384c060000002f0000000000", "hex");
  result = inspectBuffer(truncatedVp8l, ".webp", "app_screenshot");
  assert.strictEqual(result.ok, false);
  assert.match(result.reason, /VP8L frame payload is malformed or truncated/);
}

function testPngRejectsInvalidSemanticFieldsAndScanlines() {
  for (const png of [
    testPng({ colorType: 2, bitDepth: 1 }),
    testPng({ compression: 1 }),
    testPng({ filterMethod: 1 }),
    testPng({ interlace: 2 }),
    testPng({ rowFilter: 5 })
  ]) {
    const result = inspectBuffer(png, ".png", "app_screenshot");
    assert.strictEqual(result.ok, false, "semantically invalid PNG must fail closed");
  }
}

const tests = [
  testEvidencePathMustRemainSingleLinkAndNoFollow,
  testValidBinaryFixturesRemainAccepted,
  testHapRejectsForgedMetadataAndPayload,
  testJpegRequiresACompleteFrameScan,
  testWebpRequiresBoundedImagePayload,
  testPngRejectsInvalidSemanticFieldsAndScanlines
];

for (const test of tests) {
  test();
  console.log(`PASS ${test.name}`);
}
console.log(`binary-evidence-test: ${tests.length} PASS`);
