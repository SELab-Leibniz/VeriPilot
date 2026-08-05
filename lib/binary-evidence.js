#!/usr/bin/env node
// binary-evidence.js - structural validation for QA-authoritative binary artifacts.
const fs = require("fs");
const path = require("path");
const zlib = require("zlib");
const crypto = require("crypto");

let crcTable = null;
function crc32(buffer) {
  if (!crcTable) {
    crcTable = Array.from({ length: 256 }, (_, value) => {
      let crc = value;
      for (let bit = 0; bit < 8; bit += 1) crc = (crc & 1) ? (0xedb88320 ^ (crc >>> 1)) : (crc >>> 1);
      return crc >>> 0;
    });
  }
  let crc = 0xffffffff;
  for (const byte of buffer) crc = crcTable[(crc ^ byte) & 0xff] ^ (crc >>> 8);
  return (crc ^ 0xffffffff) >>> 0;
}

const MAX_HAP_ENTRIES = 100000;
const MAX_HAP_EXPANDED_BYTES = 512 * 1024 * 1024;
const MAX_MANIFEST_BYTES = 8 * 1024 * 1024;
const MAX_IMAGE_DIMENSION = 32768;
const MAX_IMAGE_PIXELS = 40000000;

function safeImageDimensions(width, height) {
  return Number.isInteger(width) && Number.isInteger(height)
    && width > 0 && height > 0
    && width <= MAX_IMAGE_DIMENSION && height <= MAX_IMAGE_DIMENSION
    && width * height <= MAX_IMAGE_PIXELS;
}

function findZipEndRecord(buffer) {
  if (buffer.length < 22) return -1;
  const minimum = Math.max(0, buffer.length - 65557);
  for (let offset = buffer.length - 22; offset >= minimum; offset -= 1) {
    if (buffer.readUInt32LE(offset) !== 0x06054b50) continue;
    const commentLength = buffer.readUInt16LE(offset + 20);
    if (offset + 22 + commentLength === buffer.length) return offset;
  }
  return -1;
}

function normalizedZipName(rawName, utf8) {
  const decoded = rawName.toString(utf8 ? "utf8" : "latin1").replace(/\\/g, "/");
  if (!decoded || decoded.includes("\0") || (utf8 && decoded.includes("\ufffd"))
      || decoded.startsWith("/") || /^[A-Za-z]:\//.test(decoded)) return null;
  const parts = decoded.split("/");
  if (parts.some(part => part === "..")) return null;
  return decoded;
}

function inspectZipDataDescriptor(buffer, offset, entry, centralOffset) {
  const candidates = [];
  if (offset + 16 <= centralOffset && buffer.readUInt32LE(offset) === 0x08074b50) candidates.push(offset + 4);
  candidates.push(offset);
  for (const start of candidates) {
    if (start + 12 > centralOffset) continue;
    if (buffer.readUInt32LE(start) === entry.crc
        && buffer.readUInt32LE(start + 4) === entry.compressedSize
        && buffer.readUInt32LE(start + 8) === entry.uncompressedSize) {
      return start + 12;
    }
  }
  return -1;
}

function decodeZipEntry(buffer, entry) {
  const compressed = buffer.subarray(entry.dataStart, entry.dataEnd);
  let payload;
  try {
    if (entry.method === 0) {
      if (entry.compressedSize !== entry.uncompressedSize) return { ok: false, reason: "stored entry sizes differ" };
      payload = compressed;
    } else if (entry.method === 8) {
      const decoded = zlib.inflateRawSync(compressed, { info: true, maxOutputLength: entry.uncompressedSize + 1 });
      if (decoded.engine.bytesWritten !== compressed.length) return { ok: false, reason: "compressed payload contains trailing data" };
      payload = decoded.buffer;
    } else {
      return { ok: false, reason: `unsupported compression method ${entry.method}` };
    }
  } catch {
    return { ok: false, reason: "compressed payload is not decodable" };
  }
  if (payload.length !== entry.uncompressedSize) return { ok: false, reason: "decoded size does not match metadata" };
  if (crc32(payload) !== entry.crc) return { ok: false, reason: "payload CRC does not match metadata" };
  return { ok: true, payload };
}

function isHarmonyManifest(document) {
  if (!document || typeof document !== "object" || Array.isArray(document)) return false;
  const app = document.app;
  const module = document.module;
  if (!app || typeof app !== "object" || Array.isArray(app)
      || !module || typeof module !== "object" || Array.isArray(module)) return false;
  const bundleName = String(app.bundleName || "");
  const versionCode = app.versionCode ?? app.version?.code;
  const versionName = String(app.versionName ?? app.version?.name ?? "");
  const moduleName = String(module.name || module.distro?.moduleName || "");
  const moduleType = String(module.type || module.distro?.moduleType || "").toLowerCase();
  const deviceTypes = module.deviceTypes || module.deviceType;
  return /^[A-Za-z][A-Za-z0-9_]*(?:\.[A-Za-z][A-Za-z0-9_]*)+$/.test(bundleName)
    && Number.isInteger(versionCode) && versionCode > 0
    && versionName.length > 0 && versionName.length <= 127
    && /^[A-Za-z][A-Za-z0-9_]{0,127}$/.test(moduleName)
    && ["entry", "feature"].includes(moduleType)
    && Array.isArray(deviceTypes) && deviceTypes.length > 0
    && deviceTypes.every(device => typeof device === "string" && /^[A-Za-z][A-Za-z0-9_-]*$/.test(device));
}

function inspectHap(buffer) {
  const eocd = findZipEndRecord(buffer);
  if (eocd < 0) return { ok: false, reason: "HAP has no valid ZIP end record" };
  const disk = buffer.readUInt16LE(eocd + 4);
  const centralDisk = buffer.readUInt16LE(eocd + 6);
  const diskEntries = buffer.readUInt16LE(eocd + 8);
  const entries = buffer.readUInt16LE(eocd + 10);
  const centralSize = buffer.readUInt32LE(eocd + 12);
  const centralOffset = buffer.readUInt32LE(eocd + 16);
  if (disk || centralDisk || diskEntries !== entries || entries === 0xffff
      || centralSize === 0xffffffff || centralOffset === 0xffffffff) {
    return { ok: false, reason: "HAP ZIP uses unsupported multi-disk or ZIP64 metadata" };
  }
  if (!entries || entries > MAX_HAP_ENTRIES || centralOffset + centralSize !== eocd) {
    return { ok: false, reason: "HAP ZIP is empty or has an invalid central directory" };
  }
  let cursor = centralOffset;
  const names = [];
  const seenNames = new Set();
  const parsedEntries = [];
  let expandedBytes = 0;
  for (let index = 0; index < entries; index += 1) {
    if (cursor + 46 > eocd || buffer.readUInt32LE(cursor) !== 0x02014b50) {
      return { ok: false, reason: "HAP ZIP central directory is malformed" };
    }
    const flags = buffer.readUInt16LE(cursor + 8);
    const method = buffer.readUInt16LE(cursor + 10);
    const crc = buffer.readUInt32LE(cursor + 16);
    const compressedSize = buffer.readUInt32LE(cursor + 20);
    const uncompressedSize = buffer.readUInt32LE(cursor + 24);
    const nameLength = buffer.readUInt16LE(cursor + 28);
    const extraLength = buffer.readUInt16LE(cursor + 30);
    const commentLength = buffer.readUInt16LE(cursor + 32);
    const diskStart = buffer.readUInt16LE(cursor + 34);
    const localOffset = buffer.readUInt32LE(cursor + 42);
    const end = cursor + 46 + nameLength + extraLength + commentLength;
    if (!nameLength || end > eocd || diskStart || compressedSize === 0xffffffff
        || uncompressedSize === 0xffffffff || localOffset === 0xffffffff
        || localOffset + 30 > centralOffset || buffer.readUInt32LE(localOffset) !== 0x04034b50) {
      return { ok: false, reason: "HAP ZIP entry is malformed" };
    }
    if ((flags & ~0x080e) !== 0) return { ok: false, reason: "HAP ZIP entry uses unsupported or encrypted flags" };
    if (method !== 0 && method !== 8) return { ok: false, reason: `HAP ZIP uses unsupported compression method ${method}` };
    if (method === 0 && (flags & 0x0006)) return { ok: false, reason: "HAP ZIP stored entry has invalid compression flags" };
    const rawName = buffer.subarray(cursor + 46, cursor + 46 + nameLength);
    const name = normalizedZipName(rawName, Boolean(flags & 0x0800));
    if (!name) return { ok: false, reason: "HAP ZIP contains an unsafe or invalid entry name" };
    const nameKey = name.toLowerCase();
    if (seenNames.has(nameKey)) return { ok: false, reason: "HAP ZIP contains duplicate entry names" };
    seenNames.add(nameKey);
    names.push(name);
    expandedBytes += uncompressedSize;
    if (!Number.isSafeInteger(expandedBytes) || expandedBytes > MAX_HAP_EXPANDED_BYTES) {
      return { ok: false, reason: "HAP ZIP expanded data exceeds the safety limit" };
    }

    const localFlags = buffer.readUInt16LE(localOffset + 6);
    const localMethod = buffer.readUInt16LE(localOffset + 8);
    const localCrc = buffer.readUInt32LE(localOffset + 14);
    const localCompressedSize = buffer.readUInt32LE(localOffset + 18);
    const localUncompressedSize = buffer.readUInt32LE(localOffset + 22);
    const localNameLength = buffer.readUInt16LE(localOffset + 26);
    const localExtraLength = buffer.readUInt16LE(localOffset + 28);
    const localNameStart = localOffset + 30;
    const dataStart = localNameStart + localNameLength + localExtraLength;
    const dataEnd = dataStart + compressedSize;
    if (localFlags !== flags || localMethod !== method || localNameLength !== nameLength
        || dataStart > centralOffset || dataEnd > centralOffset
        || !buffer.subarray(localNameStart, localNameStart + localNameLength).equals(rawName)) {
      return { ok: false, reason: "HAP ZIP local and central entry metadata differ" };
    }
    if (!(flags & 0x0008) && (localCrc !== crc || localCompressedSize !== compressedSize
        || localUncompressedSize !== uncompressedSize)) {
      return { ok: false, reason: "HAP ZIP local sizes or CRC differ from the central directory" };
    }
    if ((flags & 0x0008) && ((localCrc !== 0 && localCrc !== crc)
        || (localCompressedSize !== 0 && localCompressedSize !== compressedSize)
        || (localUncompressedSize !== 0 && localUncompressedSize !== uncompressedSize))) {
      return { ok: false, reason: "HAP ZIP deferred local metadata conflicts with the central directory" };
    }
    let rangeEnd = dataEnd;
    if (flags & 0x0008) {
      rangeEnd = inspectZipDataDescriptor(buffer, dataEnd, { crc, compressedSize, uncompressedSize }, centralOffset);
      if (rangeEnd < 0) return { ok: false, reason: "HAP ZIP data descriptor does not match the central directory" };
    }
    parsedEntries.push({ name, method, crc, compressedSize, uncompressedSize, dataStart, dataEnd, rangeStart: localOffset, rangeEnd });
    cursor = end;
  }
  if (cursor !== centralOffset + centralSize) return { ok: false, reason: "HAP ZIP central directory size does not match" };
  const ranges = parsedEntries.map(entry => [entry.rangeStart, entry.rangeEnd]).sort((left, right) => left[0] - right[0]);
  for (let index = 1; index < ranges.length; index += 1) {
    if (ranges[index][0] < ranges[index - 1][1]) return { ok: false, reason: "HAP ZIP local entries overlap" };
  }
  let hasManifest = false;
  let hasRuntimePayload = false;
  for (const entry of parsedEntries) {
    const decoded = decodeZipEntry(buffer, entry);
    if (!decoded.ok) return { ok: false, reason: `HAP ZIP entry ${entry.name}: ${decoded.reason}` };
    if (/(^|\/)(?:module|config)\.json$/i.test(entry.name)) {
      if (!decoded.payload.length || decoded.payload.length > MAX_MANIFEST_BYTES) {
        return { ok: false, reason: "HAP ZIP manifest is empty or exceeds the safety limit" };
      }
      try {
        const document = JSON.parse(decoded.payload.toString("utf8").replace(/^\ufeff/, ""));
        if (!isHarmonyManifest(document)) throw new Error("not a Harmony manifest");
      } catch {
        return { ok: false, reason: "HAP ZIP manifest is not a recognizable Harmony module/config manifest" };
      }
      hasManifest = true;
    } else if (decoded.payload.length && /(?:^|\/)(?:[^/]+\.abc|[^/]+\.so|resources\.index)$/i.test(entry.name)) {
      hasRuntimePayload = true;
    }
  }
  if (!hasManifest) return { ok: false, reason: "HAP ZIP has no recognizable Harmony module.json or config.json manifest" };
  if (!hasRuntimePayload) return { ok: false, reason: "HAP ZIP has no compiled bytecode, native library, or resources.index payload" };
  return { ok: true, kind: "hap", entries: names.length };
}
function inspectPng(buffer) {
  const signature = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  if (buffer.length < 45 || !buffer.subarray(0, 8).equals(signature)) return { ok: false, reason: "invalid PNG signature or truncated file" };
  let cursor = 8;
  let ihdr = null;
  const idat = [];
  let paletteEntries = 0;
  let sawPlte = false;
  let sawIdat = false;
  let idatEnded = false;
  let ended = false;
  while (cursor + 12 <= buffer.length) {
    const length = buffer.readUInt32BE(cursor);
    const end = cursor + 12 + length;
    if (end > buffer.length) return { ok: false, reason: "PNG chunk exceeds file bounds" };
    const type = buffer.subarray(cursor + 4, cursor + 8).toString("ascii");
    const data = buffer.subarray(cursor + 8, cursor + 8 + length);
    const expectedCrc = buffer.readUInt32BE(cursor + 8 + length);
    if (!/^[A-Za-z]{4}$/.test(type) || !/[A-Z]/.test(type[2])) return { ok: false, reason: "PNG chunk type is invalid" };
    if (crc32(buffer.subarray(cursor + 4, cursor + 8 + length)) !== expectedCrc) return { ok: false, reason: `PNG ${type} CRC mismatch` };
    if (!ihdr && type !== "IHDR") return { ok: false, reason: "PNG IHDR must be first" };
    if (sawIdat && type !== "IDAT" && type !== "IEND") idatEnded = true;
    if (type === "IHDR") {
      if (ihdr || length !== 13) return { ok: false, reason: "PNG IHDR is malformed" };
      ihdr = {
        width: data.readUInt32BE(0),
        height: data.readUInt32BE(4),
        bitDepth: data[8],
        colorType: data[9],
        compression: data[10],
        filter: data[11],
        interlace: data[12]
      };
      if (!safeImageDimensions(ihdr.width, ihdr.height)) return { ok: false, reason: "PNG dimensions are invalid or exceed the safety limit" };
      const validDepths = {
        0: [1, 2, 4, 8, 16],
        2: [8, 16],
        3: [1, 2, 4, 8],
        4: [8, 16],
        6: [8, 16]
      };
      if (!validDepths[ihdr.colorType] || !validDepths[ihdr.colorType].includes(ihdr.bitDepth)) {
        return { ok: false, reason: "PNG color type and bit depth combination is invalid" };
      }
      if (ihdr.compression !== 0 || ihdr.filter !== 0 || ![0, 1].includes(ihdr.interlace)) {
        return { ok: false, reason: "PNG compression, filter, or interlace method is invalid" };
      }
    } else if (type === "PLTE") {
      if (sawPlte || sawIdat || !length || length % 3 !== 0 || length > 768 || [0, 4].includes(ihdr.colorType)) {
        return { ok: false, reason: "PNG PLTE chunk is malformed or misplaced" };
      }
      sawPlte = true;
      paletteEntries = length / 3;
      if (ihdr.colorType === 3 && paletteEntries > 2 ** ihdr.bitDepth) {
        return { ok: false, reason: "PNG palette exceeds the indexed bit depth" };
      }
    } else if (type === "IDAT") {
      if (idatEnded || (ihdr.colorType === 3 && !sawPlte)) return { ok: false, reason: "PNG IDAT chunks are nonconsecutive or precede the required palette" };
      sawIdat = true;
      if (length) idat.push(data);
    } else if (type === "IEND") {
      if (length !== 0) return { ok: false, reason: "PNG IEND is malformed" };
      ended = true;
      cursor = end;
      break;
    } else if (/[A-Z]/.test(type[0])) {
      return { ok: false, reason: `PNG contains unsupported critical chunk ${type}` };
    }
    cursor = end;
  }
  if (!ihdr || !idat.length || !ended || cursor !== buffer.length || (ihdr.colorType === 3 && !paletteEntries)) {
    return { ok: false, reason: "PNG is missing IHDR, image data, required palette, or IEND" };
  }
  const channels = { 0: 1, 2: 3, 3: 1, 4: 2, 6: 4 }[ihdr.colorType];
  const bitsPerPixel = channels * ihdr.bitDepth;
  const passes = ihdr.interlace === 0
    ? [{ x: 0, y: 0, dx: 1, dy: 1 }]
    : [
      { x: 0, y: 0, dx: 8, dy: 8 }, { x: 4, y: 0, dx: 8, dy: 8 },
      { x: 0, y: 4, dx: 4, dy: 8 }, { x: 2, y: 0, dx: 4, dy: 4 },
      { x: 0, y: 2, dx: 2, dy: 4 }, { x: 1, y: 0, dx: 2, dy: 2 },
      { x: 0, y: 1, dx: 1, dy: 2 }
    ];
  const passRows = passes.map(pass => {
    const width = ihdr.width <= pass.x ? 0 : Math.ceil((ihdr.width - pass.x) / pass.dx);
    const height = ihdr.height <= pass.y ? 0 : Math.ceil((ihdr.height - pass.y) / pass.dy);
    return { width, height, rowBytes: Math.ceil(width * bitsPerPixel / 8) };
  }).filter(pass => pass.width && pass.height);
  const expected = passRows.reduce((total, pass) => total + (pass.rowBytes + 1) * pass.height, 0);
  let pixels;
  try {
    const compressed = Buffer.concat(idat);
    const decoded = zlib.inflateSync(compressed, { info: true, maxOutputLength: expected + 1 });
    if (decoded.engine.bytesWritten !== compressed.length) return { ok: false, reason: "PNG compressed stream contains trailing data" };
    pixels = decoded.buffer;
  }
  catch { return { ok: false, reason: "PNG image data is not decodable" }; }
  if (!pixels.length || pixels.length !== expected) return { ok: false, reason: "PNG decoded pixel length does not match its dimensions" };
  let pixelCursor = 0;
  for (const pass of passRows) {
    for (let row = 0; row < pass.height; row += 1) {
      if (pixels[pixelCursor] > 4) return { ok: false, reason: "PNG scanline uses an invalid filter byte" };
      pixelCursor += pass.rowBytes + 1;
    }
  }
  return { ok: true, kind: "png", width: ihdr.width, height: ihdr.height };
}
function parseJpegQuantizationTables(buffer, start, end, tables) {
  let cursor = start;
  while (cursor < end) {
    const info = buffer[cursor];
    cursor += 1;
    const precision = info >>> 4;
    const id = info & 0x0f;
    if (precision > 1 || id > 3) return false;
    const byteLength = precision ? 128 : 64;
    if (cursor + byteLength > end) return false;
    tables.add(id);
    cursor += byteLength;
  }
  return cursor === end;
}

function parseJpegHuffmanTables(buffer, start, end, tables) {
  let cursor = start;
  while (cursor < end) {
    if (cursor + 17 > end) return false;
    const info = buffer[cursor];
    cursor += 1;
    const tableClass = info >>> 4;
    const id = info & 0x0f;
    if (tableClass > 1 || id > 3) return false;
    const counts = Array.from(buffer.subarray(cursor, cursor + 16));
    cursor += 16;
    const symbolCount = counts.reduce((sum, count) => sum + count, 0);
    if (!symbolCount || symbolCount > 256 || cursor + symbolCount > end) return false;
    const symbols = buffer.subarray(cursor, cursor + symbolCount);
    cursor += symbolCount;
    const byLength = Array.from({ length: 17 }, () => new Map());
    let code = 0;
    let symbolIndex = 0;
    for (let bitLength = 1; bitLength <= 16; bitLength += 1) {
      const count = counts[bitLength - 1];
      if (code + count > 2 ** bitLength) return false;
      for (let index = 0; index < count; index += 1) {
        byLength[bitLength].set(code + index, symbols[symbolIndex]);
        symbolIndex += 1;
      }
      code = (code + count) << 1;
    }
    tables.set(`${tableClass}:${id}`, byLength);
  }
  return cursor === end;
}

function jpegBitReader(bytes) {
  let position = 0;
  return {
    readBits(count) {
      if (count < 0 || position + count > bytes.length * 8) return null;
      let value = 0;
      for (let index = 0; index < count; index += 1) {
        value = value * 2 + ((bytes[position >>> 3] >>> (7 - (position & 7))) & 1);
        position += 1;
      }
      return value;
    },
    validPadding() {
      const remaining = bytes.length * 8 - position;
      if (remaining >= 8) return false;
      while (position < bytes.length * 8) {
        if (this.readBits(1) !== 1) return false;
      }
      return true;
    }
  };
}

function decodeJpegHuffman(reader, table) {
  let code = 0;
  for (let bitLength = 1; bitLength <= 16; bitLength += 1) {
    const bit = reader.readBits(1);
    if (bit === null) return null;
    code = code * 2 + bit;
    if (table[bitLength].has(code)) return table[bitLength].get(code);
  }
  return null;
}

function decodeSequentialJpegScan(scan, frame, huffmanTables, restartInterval) {
  const maxH = Math.max(...frame.components.map(component => component.h));
  const maxV = Math.max(...frame.components.map(component => component.v));
  let mcuColumns;
  let mcuRows;
  let blocks;
  if (scan.components.length > 1) {
    mcuColumns = Math.ceil(frame.width / (8 * maxH));
    mcuRows = Math.ceil(frame.height / (8 * maxV));
    blocks = scan.components.flatMap(component => Array(component.h * component.v).fill(component));
  } else {
    const component = scan.components[0];
    mcuColumns = Math.ceil(frame.width * component.h / (8 * maxH));
    mcuRows = Math.ceil(frame.height * component.v / (8 * maxV));
    blocks = [component];
  }
  const totalMcus = mcuColumns * mcuRows;
  const segmentMcuCounts = [];
  let remaining = totalMcus;
  if (restartInterval) {
    while (remaining > 0) {
      const count = Math.min(restartInterval, remaining);
      segmentMcuCounts.push(count);
      remaining -= count;
    }
  } else {
    segmentMcuCounts.push(totalMcus);
  }
  if (scan.segments.length !== segmentMcuCounts.length) return false;
  if (scan.restartMarkers.length !== Math.max(0, segmentMcuCounts.length - 1)) return false;
  for (let index = 0; index < scan.restartMarkers.length; index += 1) {
    if (scan.restartMarkers[index] !== 0xd0 + (index % 8)) return false;
  }
  for (let segmentIndex = 0; segmentIndex < scan.segments.length; segmentIndex += 1) {
    const reader = jpegBitReader(Buffer.from(scan.segments[segmentIndex]));
    for (let mcu = 0; mcu < segmentMcuCounts[segmentIndex]; mcu += 1) {
      for (const component of blocks) {
        const dcTable = huffmanTables.get(`0:${component.dcTable}`);
        const acTable = huffmanTables.get(`1:${component.acTable}`);
        if (!dcTable || !acTable) return false;
        const dcSize = decodeJpegHuffman(reader, dcTable);
        if (dcSize === null || dcSize > (frame.precision === 8 ? 11 : 15)
            || reader.readBits(dcSize) === null) return false;
        let coefficient = 1;
        while (coefficient < 64) {
          const symbol = decodeJpegHuffman(reader, acTable);
          if (symbol === null) return false;
          const run = symbol >>> 4;
          const size = symbol & 0x0f;
          if (size === 0) {
            if (run === 0) break;
            if (run !== 15) return false;
            coefficient += 16;
          } else {
            if (size > 10) return false;
            coefficient += run;
            if (coefficient >= 64 || reader.readBits(size) === null) return false;
            coefficient += 1;
          }
        }
        if (coefficient > 64) return false;
      }
    }
    if (!reader.validPadding()) return false;
  }
  return true;
}

function inspectJpeg(buffer) {
  if (buffer.length < 16 || buffer[0] !== 0xff || buffer[1] !== 0xd8 || buffer[buffer.length - 2] !== 0xff || buffer[buffer.length - 1] !== 0xd9) {
    return { ok: false, reason: "JPEG is truncated or missing SOI/EOI" };
  }
  let cursor = 2;
  let frame = null;
  let activeScan = null;
  let sawScan = false;
  let restartInterval = 0;
  const quantizationTables = new Set();
  const huffmanTables = new Map();
  const scannedComponents = new Set();
  while (cursor < buffer.length) {
    if (activeScan) {
      if (buffer[cursor] !== 0xff) {
        activeScan.segments[activeScan.segments.length - 1].push(buffer[cursor]);
        cursor += 1;
        continue;
      }
      const markerStart = cursor;
      while (cursor < buffer.length && buffer[cursor] === 0xff) cursor += 1;
      if (cursor >= buffer.length) return { ok: false, reason: "JPEG entropy stream is truncated" };
      const scanMarker = buffer[cursor];
      if (scanMarker === 0x00) {
        activeScan.segments[activeScan.segments.length - 1].push(0xff);
        cursor += 1;
        continue;
      }
      if (scanMarker >= 0xd0 && scanMarker <= 0xd7) {
        if (!restartInterval || !activeScan.segments[activeScan.segments.length - 1].length) {
          return { ok: false, reason: "JPEG restart marker is unexpected or misplaced" };
        }
        activeScan.restartMarkers.push(scanMarker);
        activeScan.segments.push([]);
        cursor += 1;
        continue;
      }
      if (!activeScan.segments.some(segment => segment.length)) return { ok: false, reason: "JPEG scan has no entropy-coded data" };
      if (!decodeSequentialJpegScan(activeScan, frame, huffmanTables, restartInterval)) {
        return { ok: false, reason: "JPEG entropy-coded scan is incomplete or invalid" };
      }
      for (const component of activeScan.components) scannedComponents.add(component.id);
      activeScan = null;
      cursor = markerStart;
      continue;
    }
    if (buffer[cursor] !== 0xff) return { ok: false, reason: "JPEG contains data outside a scan" };
    while (cursor < buffer.length && buffer[cursor] === 0xff) cursor += 1;
    if (cursor >= buffer.length) return { ok: false, reason: "JPEG marker is truncated" };
    const marker = buffer[cursor];
    cursor += 1;
    if (marker === 0x00 || marker === 0xff || marker < 0xc0) return { ok: false, reason: "JPEG marker is invalid" };
    if (marker === 0xd9) {
      const allComponentsScanned = frame && frame.components.every(component => scannedComponents.has(component.id));
      if (cursor !== buffer.length || !frame || !sawScan || !allComponentsScanned) {
        return { ok: false, reason: "JPEG ends before all frame components have a complete scan" };
      }
      return { ok: true, kind: "jpeg", width: frame.width, height: frame.height };
    }
    if (marker === 0xd8 || (marker >= 0xd0 && marker <= 0xd7)) return { ok: false, reason: "JPEG contains a misplaced standalone marker" };
    if (cursor + 2 > buffer.length) return { ok: false, reason: "JPEG segment length is truncated" };
    const length = buffer.readUInt16BE(cursor);
    const end = cursor + length;
    if (length < 2 || end > buffer.length) return { ok: false, reason: "JPEG segment is malformed" };
    if ([0xc0, 0xc1].includes(marker)) {
      if (frame || length < 11) return { ok: false, reason: "JPEG frame header is malformed or duplicated" };
      const precision = buffer[cursor + 2];
      const height = buffer.readUInt16BE(cursor + 3);
      const width = buffer.readUInt16BE(cursor + 5);
      const componentCount = buffer[cursor + 7];
      if ((marker === 0xc0 ? precision !== 8 : ![8, 12].includes(precision))
          || !safeImageDimensions(width, height) || !componentCount || componentCount > 4
          || length !== 8 + 3 * componentCount) {
        return { ok: false, reason: "JPEG frame precision, dimensions, or components are invalid" };
      }
      const components = [];
      const componentIds = new Set();
      let samplingBlocks = 0;
      for (let index = 0; index < componentCount; index += 1) {
        const id = buffer[cursor + 8 + index * 3];
        const sampling = buffer[cursor + 9 + index * 3];
        const h = sampling >>> 4;
        const v = sampling & 0x0f;
        const quantTable = buffer[cursor + 10 + index * 3];
        if (componentIds.has(id) || h < 1 || h > 4 || v < 1 || v > 4 || quantTable > 3) {
          return { ok: false, reason: "JPEG frame sampling or component identifiers are invalid" };
        }
        componentIds.add(id);
        samplingBlocks += h * v;
        components.push({ id, h, v, quantTable, dcTable: null, acTable: null });
      }
      if (samplingBlocks > 10) return { ok: false, reason: "JPEG frame sampling exceeds the MCU limit" };
      frame = { marker, precision, width, height, components };
    } else if ([0xc2, 0xc3, 0xc5, 0xc6, 0xc7, 0xc9, 0xca, 0xcb, 0xcd, 0xce, 0xcf].includes(marker)) {
      return { ok: false, reason: "JPEG progressive, lossless, or arithmetic frames are unsupported for strict evidence validation" };
    } else if (marker === 0xdb) {
      if (!parseJpegQuantizationTables(buffer, cursor + 2, end, quantizationTables)) {
        return { ok: false, reason: "JPEG quantization table segment is malformed" };
      }
    } else if (marker === 0xc4) {
      if (!parseJpegHuffmanTables(buffer, cursor + 2, end, huffmanTables)) {
        return { ok: false, reason: "JPEG Huffman table segment is malformed" };
      }
    } else if (marker === 0xdd) {
      if (length !== 4) return { ok: false, reason: "JPEG restart interval segment is malformed" };
      restartInterval = buffer.readUInt16BE(cursor + 2);
    } else if (marker === 0xda) {
      if (!frame || length < 8) return { ok: false, reason: "JPEG scan header appears before a frame" };
      const componentCount = buffer[cursor + 2];
      if (!componentCount || componentCount > frame.components.length || length !== 6 + 2 * componentCount) {
        return { ok: false, reason: "JPEG scan header is malformed" };
      }
      const components = [];
      const scanIds = new Set();
      for (let index = 0; index < componentCount; index += 1) {
        const id = buffer[cursor + 3 + index * 2];
        const selector = buffer[cursor + 4 + index * 2];
        const dcTable = selector >>> 4;
        const acTable = selector & 0x0f;
        const source = frame.components.find(component => component.id === id);
        if (!source || scanIds.has(id) || dcTable > 3 || acTable > 3
            || !quantizationTables.has(source.quantTable)
            || !huffmanTables.has(`0:${dcTable}`) || !huffmanTables.has(`1:${acTable}`)) {
          return { ok: false, reason: "JPEG scan references missing components, quantization tables, or Huffman tables" };
        }
        scanIds.add(id);
        components.push({ ...source, dcTable, acTable });
      }
      const spectralStart = buffer[cursor + 3 + 2 * componentCount];
      const spectralEnd = buffer[cursor + 4 + 2 * componentCount];
      const approximation = buffer[cursor + 5 + 2 * componentCount];
      if (spectralStart !== 0 || spectralEnd !== 63 || approximation !== 0) {
        return { ok: false, reason: "JPEG sequential scan spectral selection is invalid" };
      }
      if (components.some(component => scannedComponents.has(component.id))) {
        return { ok: false, reason: "JPEG sequential frame component is scanned more than once" };
      }
      sawScan = true;
      activeScan = { components, segments: [[]], restartMarkers: [] };
    }
    cursor = end;
  }
  return { ok: false, reason: "JPEG has no complete decodable frame scan" };
}

function parseVp8Payload(data) {
  if (data.length < 14 || data[3] !== 0x9d || data[4] !== 0x01 || data[5] !== 0x2a) return null;
  const tag = data.readUIntLE(0, 3);
  const firstPartitionSize = tag >>> 5;
  if ((tag & 1) !== 0 || ((tag >>> 1) & 7) > 3 || ((tag >>> 4) & 1) !== 1
      || firstPartitionSize < 3 || 10 + firstPartitionSize >= data.length) return null;
  const width = data.readUInt16LE(6) & 0x3fff;
  const height = data.readUInt16LE(8) & 0x3fff;
  return safeImageDimensions(width, height) ? { width, height } : null;
}

function parseVp8lPayload(data) {
  if (data.length < 10 || data[0] !== 0x2f) return null;
  const bits = data.readUInt32LE(1);
  if ((bits >>> 29) !== 0) return null;
  const width = (bits & 0x3fff) + 1;
  const height = ((bits >>> 14) & 0x3fff) + 1;
  return safeImageDimensions(width, height) ? { width, height } : null;
}

function parseWebpChunks(buffer, start, end) {
  const chunks = [];
  let cursor = start;
  while (cursor < end) {
    if (cursor + 8 > end) return null;
    const type = buffer.subarray(cursor, cursor + 4).toString("ascii");
    const size = buffer.readUInt32LE(cursor + 4);
    const dataStart = cursor + 8;
    const dataEnd = dataStart + size;
    const paddedEnd = dataEnd + (size & 1);
    if (dataEnd < dataStart || paddedEnd > end) return null;
    if ((size & 1) && buffer[dataEnd] !== 0) return null;
    chunks.push({ type, size, data: buffer.subarray(dataStart, dataEnd) });
    cursor = paddedEnd;
  }
  return cursor === end ? chunks : null;
}

function inspectWebp(buffer) {
  if (buffer.length < 20 || buffer.subarray(0, 4).toString("ascii") !== "RIFF" || buffer.subarray(8, 12).toString("ascii") !== "WEBP") {
    return { ok: false, reason: "invalid or truncated WebP container" };
  }
  const declared = buffer.readUInt32LE(4) + 8;
  if (declared !== buffer.length) return { ok: false, reason: "WebP RIFF size does not match" };
  const chunks = parseWebpChunks(buffer, 12, buffer.length);
  if (!chunks || !chunks.length) return { ok: false, reason: "WebP chunk table is malformed or truncated" };

  let canvas = null;
  let flags = 0;
  if (chunks.filter(chunk => chunk.type === "VP8X").length > 1) {
    return { ok: false, reason: "WebP VP8X header is duplicated" };
  }
  if (chunks[0].type === "VP8X") {
    if (chunks[0].size !== 10) return { ok: false, reason: "WebP VP8X header is malformed" };
    flags = chunks[0].data[0];
    if ((flags & 0xc1) !== 0 || chunks[0].data[1] || chunks[0].data[2] || chunks[0].data[3]) {
      return { ok: false, reason: "WebP VP8X reserved fields are invalid" };
    }
    const width = 1 + chunks[0].data.readUIntLE(4, 3);
    const height = 1 + chunks[0].data.readUIntLE(7, 3);
    if (!safeImageDimensions(width, height)) return { ok: false, reason: "WebP canvas dimensions are invalid or exceed the safety limit" };
    canvas = { width, height };
  } else if (chunks.some(chunk => chunk.type === "VP8X")) {
    return { ok: false, reason: "WebP VP8X header must be the first chunk" };
  }

  const images = [];
  let animationHeader = false;
  let animationFrames = 0;
  for (const chunk of chunks) {
    if (chunk.type === "VP8 ") {
      const dimensions = parseVp8Payload(chunk.data);
      if (!dimensions) return { ok: false, reason: "WebP VP8 frame payload is malformed or truncated" };
      images.push(dimensions);
    } else if (chunk.type === "VP8L") {
      const dimensions = parseVp8lPayload(chunk.data);
      if (!dimensions) return { ok: false, reason: "WebP VP8L frame payload is malformed or truncated" };
      images.push(dimensions);
    } else if (chunk.type === "ANIM") {
      if (chunk.size !== 6 || animationHeader) return { ok: false, reason: "WebP animation header is malformed or duplicated" };
      animationHeader = true;
    } else if (chunk.type === "ANMF") {
      if (!canvas || chunk.size < 24) return { ok: false, reason: "WebP animation frame is malformed or truncated" };
      if ((chunk.data[15] & 0xfc) !== 0) return { ok: false, reason: "WebP animation frame reserved flags are invalid" };
      const x = chunk.data.readUIntLE(0, 3) * 2;
      const y = chunk.data.readUIntLE(3, 3) * 2;
      const width = 1 + chunk.data.readUIntLE(6, 3);
      const height = 1 + chunk.data.readUIntLE(9, 3);
      if (!safeImageDimensions(width, height) || x + width > canvas.width || y + height > canvas.height) {
        return { ok: false, reason: "WebP animation frame exceeds its canvas" };
      }
      const frameChunks = parseWebpChunks(chunk.data, 16, chunk.data.length);
      const frameImages = frameChunks && frameChunks.filter(frameChunk => frameChunk.type === "VP8 " || frameChunk.type === "VP8L");
      if (!frameImages || frameImages.length !== 1) return { ok: false, reason: "WebP animation frame has no unique image payload" };
      const dimensions = frameImages[0].type === "VP8 " ? parseVp8Payload(frameImages[0].data) : parseVp8lPayload(frameImages[0].data);
      if (!dimensions || dimensions.width !== width || dimensions.height !== height) {
        return { ok: false, reason: "WebP animation frame payload dimensions do not match" };
      }
      animationFrames += 1;
    }
  }

  const animated = Boolean(flags & 0x02);
  if (animated) {
    if (!canvas || !animationHeader || !animationFrames || images.length) return { ok: false, reason: "WebP animated container is incomplete or inconsistent" };
    return { ok: true, kind: "webp", width: canvas.width, height: canvas.height };
  }
  if (animationHeader || animationFrames || images.length !== 1) return { ok: false, reason: "WebP has no unique complete image payload" };
  if (!canvas && chunks[0].type !== "VP8 " && chunks[0].type !== "VP8L") {
    return { ok: false, reason: "WebP simple image payload must be the first chunk" };
  }
  if (canvas && (canvas.width !== images[0].width || canvas.height !== images[0].height)) {
    return { ok: false, reason: "WebP frame dimensions do not match its canvas" };
  }
  return { ok: true, kind: "webp", width: images[0].width, height: images[0].height };
}
function inspectEvidenceFile(file, type) {
  let buffer;
  let fd = null;
  try {
    const named = fs.lstatSync(file);
    if (!named.isFile() || named.isSymbolicLink() || Number(named.nlink) !== 1) {
      return { ok: false, reason: "evidence is not a single-link regular file" };
    }
    fd = fs.openSync(file, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW || 0));
    const opened = fs.fstatSync(fd);
    const identitySupported = [named.dev, named.ino, opened.dev, opened.ino]
      .every(value => Number.isSafeInteger(value) && value !== 0);
    if (!opened.isFile() || Number(opened.nlink) !== 1
        || (identitySupported && (opened.dev !== named.dev || opened.ino !== named.ino))) {
      return { ok: false, reason: "evidence path changed or is not a single-link regular file" };
    }
    const limit = type === "app_screenshot" ? 64 * 1024 * 1024 : 512 * 1024 * 1024;
    if (opened.size > limit) return { ok: false, reason: "evidence file exceeds the safety size limit" };
    buffer = fs.readFileSync(fd);
    const after = fs.fstatSync(fd);
    const namedAfter = fs.lstatSync(file);
    const afterIdentitySupported = [opened.dev, opened.ino, namedAfter.dev, namedAfter.ino]
      .every(value => Number.isSafeInteger(value) && value !== 0);
    if (!after.isFile() || Number(after.nlink) !== 1 || Number(namedAfter.nlink) !== 1
        || namedAfter.isSymbolicLink()
        || (afterIdentitySupported && (opened.dev !== namedAfter.dev || opened.ino !== namedAfter.ino))
        || after.size !== opened.size || buffer.length !== after.size
        || after.mtimeMs !== opened.mtimeMs || after.ctimeMs !== opened.ctimeMs) {
      return { ok: false, reason: "evidence file changed while being inspected" };
    }
  } catch (error) {
    return { ok: false, reason: error.message };
  } finally {
    if (fd !== null) fs.closeSync(fd);
  }
  const inspected = inspectEvidenceBuffer(buffer, type, file);
  const { sha256: _digest, ...result } = inspected;
  return result;
}
function inspectEvidenceBuffer(buffer, type, fileName = "evidence") {
  if (!Buffer.isBuffer(buffer)) return { ok: false, reason: "binary evidence must be a Buffer" };
  const limit = type === "app_screenshot" ? 64 * 1024 * 1024 : 512 * 1024 * 1024;
  if (buffer.length > limit) return { ok: false, reason: "evidence file exceeds the safety size limit" };
  const digest = crypto.createHash("sha256").update(buffer).digest("hex");
  let result;
  if (type === "signed_hap") {
    result = { ok: false, reason: "signed_hap is a legacy label and cannot prove signature validity; record the package as hap_artifact unless an external signature verifier is available" };
    return { ...result, sha256: digest };
  }
  if (type === "hap_artifact") {
    result = path.extname(fileName).toLowerCase() === ".hap"
      ? inspectHap(buffer)
      : { ok: false, reason: "HAP evidence must use .hap extension" };
    return { ...result, sha256: digest };
  }
  if (type === "app_screenshot") {
    const ext = path.extname(fileName).toLowerCase();
    if (ext === ".png") result = inspectPng(buffer);
    else if (ext === ".jpg" || ext === ".jpeg") result = inspectJpeg(buffer);
    else if (ext === ".webp") {
      const structural = inspectWebp(buffer);
      result = structural.ok
        ? { ok: false, reason: "WebP evidence is not accepted without a bundled VP8/VP8L decoder; convert the screenshot to PNG or sequential JPEG" }
        : structural;
    } else {
      result = { ok: false, reason: "unsupported screenshot extension" };
    }
    return { ...result, sha256: digest };
  }
  return { ok: false, reason: `unsupported binary evidence type: ${type}`, sha256: digest };
}

module.exports = { crc32, inspectEvidenceBuffer, inspectEvidenceFile };
