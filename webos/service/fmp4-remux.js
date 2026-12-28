"use strict";

/* Zero-dependency lossless MP4 -> Fragmented MP4 (fMP4) remuxer for Hongguo webOS MSE seamless playback.
 * Runs inside the local Node.js 16 webOS JS service (no FFmpeg, no re-encoding, ~20ms per short drama episode).
 * Normalizes track IDs (video=1, audio=2) so consecutive episodes append seamlessly into one MediaSource SourceBuffer.
 */

// Adapted from Nightskycv, hongguo-tv-releases #392 (LG C4 tested).
var crypto = require("crypto");
function readUInt64BE(buf, off) {
  var hi = buf.readUInt32BE(off);
  var lo = buf.readUInt32BE(off + 4);
  return hi * 4294967296 + lo;
}

function writeUInt64BE(buf, val, off) {
  var v = Math.max(0, Math.floor(Number(val) || 0));
  var hi = Math.floor(v / 4294967296);
  var lo = v - hi * 4294967296;
  buf.writeUInt32BE(hi >>> 0, off);
  buf.writeUInt32BE(lo >>> 0, off + 4);
}

function parseBoxes(buf, start, end) {
  var list = [];
  var pos = start;
  while (pos + 8 <= end) {
    var size = buf.readUInt32BE(pos);
    var type = buf.toString("ascii", pos + 4, pos + 8);
    var hdr = 8;
    if (size === 1) {
      if (pos + 16 > end) break;
      size = readUInt64BE(buf, pos + 8);
      hdr = 16;
    } else if (size === 0) {
      size = end - pos;
    }
    if (size < hdr || pos + size > end) break;
    if (list.length >= 10000) throw new Error("Excessive MP4 boxes");
    list.push({
      type: type,
      start: pos,
      size: size,
      headerSize: hdr,
      payload: pos + hdr,
      end: pos + size
    });
    pos += size;
  }
  return list;
}

function findBox(buf, start, end, type) {
  var list = parseBoxes(buf, start, end);
  for (var i = 0; i < list.length; i++) {
    if (list[i].type === type) return list[i];
  }
  return null;
}

function findPath(buf, box, types) {
  var cur = box;
  for (var i = 0; i < types.length; i++) {
    if (!cur) return null;
    cur = findBox(buf, cur.payload, cur.end, types[i]);
  }
  return cur;
}

function makeBox(type, payloads) {
  var parts = Array.isArray(payloads) ? payloads : [payloads];
  var total = 8;
  for (var i = 0; i < parts.length; i++) total += parts[i].length;
  var out = Buffer.alloc(total);
  out.writeUInt32BE(total >>> 0, 0);
  out.write(type, 4, 4, "ascii");
  var off = 8;
  for (var j = 0; j < parts.length; j++) {
    parts[j].copy(out, off);
    off += parts[j].length;
  }
  return out;
}

function makeFullBox(type, version, flags, payloads) {
  var vf = Buffer.alloc(4);
  vf.writeUInt32BE(((version & 0xff) << 24) | (flags & 0xffffff), 0);
  var parts = [vf];
  if (Array.isArray(payloads)) {
    for (var i = 0; i < payloads.length; i++) parts.push(payloads[i]);
  } else if (payloads && payloads.length) {
    parts.push(payloads);
  }
  return makeBox(type, parts);
}

/* ======================== Codec String Extraction (RFC 6381) ======================== */

function hex2(n) {
  var s = (n & 0xff).toString(16);
  return s.length < 2 ? "0" + s : s;
}

function reverseByteBits(b) {
  var out = 0;
  for (var i = 0; i < 8; i++) {
    if (b & (1 << i)) out |= 1 << (7 - i);
  }
  return out;
}

function parseHvcCCodec(buf, start, end, entryType) {
  // hvcC configurationVersion(1) + profile_space/tier/profile_idc(1) + compat(4) + constraints(6) + level_idc(1)
  if (end - start < 13) return entryType + ".1.6.L93.B0";
  var b1 = buf[start + 1];
  var profileSpace = (b1 >> 6) & 0x03;
  var tierFlag = (b1 >> 5) & 0x01;
  var profileIdc = b1 & 0x1f;
  var spaceStr = ["", "A", "B", "C"][profileSpace] || "";

  // General profile compatibility flags (32-bit bit-reversed hex, lowercase, no leading zeros)
  var compat = 0;
  for (var i = 0; i < 4; i++) {
    compat = (compat * 256) + reverseByteBits(buf[start + 2 + (3 - i)]);
  }
  var compatHex = (compat >>> 0).toString(16);

  var tierChar = tierFlag ? "H" : "L";
  var levelIdc = buf[start + 12];

  // Constraint indicator bytes (6 bytes, strip trailing zero bytes)
  var constraints = [];
  for (var j = 0; j < 6; j++) {
    constraints.push(buf[start + 6 + j]);
  }
  while (constraints.length > 1 && constraints[constraints.length - 1] === 0) {
    constraints.pop();
  }
  var cStr = constraints
    .map(function (v) {
      return v.toString(16).toUpperCase();
    })
    .join(".");

  return entryType + "." + spaceStr + profileIdc + "." + compatHex + "." + tierChar + levelIdc + "." + cStr;
}

function parseEsdsCodec(buf, start, end) {
  // Skip version+flags (4 bytes)
  var pos = start + 4;
  var objType = 0x40;
  var audioObjType = 2;

  function readDescrLen() {
    var len = 0;
    for (var i = 0; i < 4 && pos < end; i++) {
      var b = buf[pos++];
      len = (len << 7) | (b & 0x7f);
      if ((b & 0x80) === 0) break;
    }
    return len;
  }

  while (pos + 2 < end) {
    var tag = buf[pos++];
    var len = readDescrLen();
    if (tag === 0x03) {
      // ES_DescrTag: ES_ID(2) + flags(1)
      if (pos + 3 > end) break;
      var flags = buf[pos + 2];
      pos += 3;
      if (flags & 0x80) pos += 2; // streamDependenceFlag
      if (flags & 0x40 && pos < end) pos += 1 + buf[pos]; // URL_Flag
      if (flags & 0x20) pos += 2; // OCRstreamFlag
    } else if (tag === 0x04) {
      // DecoderConfigDescrTag: objectTypeIndication(1) + streamType/bufSize/bitrate(12)
      if (pos + 13 > end) break;
      objType = buf[pos];
      pos += 13;
    } else if (tag === 0x05) {
      // DecSpecificInfoTag -> AudioSpecificConfig
      if (pos < end) {
        var first = buf[pos];
        var aot = (first >> 3) & 0x1f;
        if (aot === 31 && pos + 1 < end) {
          aot = 32 + (((first & 0x07) << 3) | ((buf[pos + 1] >> 5) & 0x07));
        }
        if (aot > 0) audioObjType = aot;
      }
      break;
    } else {
      pos += len;
    }
  }

  if (objType === 0x40) {
    return "mp4a.40." + audioObjType;
  }
  return "mp4a." + hex2(objType);
}

function extractCodecFromStsd(buf, stsdBox, kind) {
  if (!stsdBox || stsdBox.end - stsdBox.payload < 16) return "";
  var entries = parseBoxes(buf, stsdBox.payload + 8, stsdBox.end);
  if (!entries.length) return "";
  var entry = entries[0];
  var t = entry.type;

  if (kind === "vide") {
    var childStart = entry.payload + 78;
    if (t === "avc1" || t === "avc3") {
      var avcC = findBox(buf, childStart, entry.end, "avcC");
      if (avcC && avcC.end - avcC.payload >= 4) {
        return (
          t +
          "." +
          hex2(buf[avcC.payload + 1]) +
          hex2(buf[avcC.payload + 2]) +
          hex2(buf[avcC.payload + 3])
        );
      }
      return t + ".42E01E";
    }
    if (t === "hvc1" || t === "hev1") {
      var hvcC = findBox(buf, childStart, entry.end, "hvcC");
      if (hvcC) return parseHvcCCodec(buf, hvcC.payload, hvcC.end, t);
      return t + ".1.6.L93.B0";
    }
    return t;
  }

  if (kind === "soun") {
    if (t === "mp4a") {
      // AudioSampleEntry header size varies by version: v0=28, v1=44, v2=64
      var ver = entry.end - entry.payload >= 10 ? buf.readUInt16BE(entry.payload + 8) : 0;
      var headerExtra = ver === 1 ? 44 : ver === 2 ? 64 : 28;
      var esds = findBox(buf, entry.payload + headerExtra, entry.end, "esds");
      if (!esds && headerExtra !== 28) {
        esds = findBox(buf, entry.payload + 28, entry.end, "esds");
      }
      if (esds) return parseEsdsCodec(buf, esds.payload, esds.end);
      return "mp4a.40.2";
    }
    return t;
  }

  return "";
}

/* ======================== Track Sample Table Parser ======================== */

function parseTrack(buf, trakBox) {
  var tkhd = findBox(buf, trakBox.payload, trakBox.end, "tkhd");
  var mdia = findBox(buf, trakBox.payload, trakBox.end, "mdia");
  if (!tkhd || !mdia) return null;

  var hdlr = findBox(buf, mdia.payload, mdia.end, "hdlr");
  var mdhd = findBox(buf, mdia.payload, mdia.end, "mdhd");
  var stbl = findPath(buf, mdia, ["minf", "stbl"]);
  if (!hdlr || !mdhd || !stbl) return null;

  var handlerType = buf.toString("ascii", hdlr.payload + 8, hdlr.payload + 12);
  if (handlerType !== "vide" && handlerType !== "soun") return null;

  // tkhd (note: tkhd.payload starts with 4-byte version+flags)
  var tkVer = buf[tkhd.payload];
  var matrixOff = tkVer === 1 ? tkhd.payload + 52 : tkhd.payload + 40;
  var matrix = Buffer.from(buf.slice(matrixOff, matrixOff + 36));
  var widthFixed = buf.readUInt32BE(matrixOff + 36);
  var heightFixed = buf.readUInt32BE(matrixOff + 40);
  var width = widthFixed >>> 16;
  var height = heightFixed >>> 16;

  // mdhd
  var mdVer = buf[mdhd.payload];
  var timescale = mdVer === 1 ? buf.readUInt32BE(mdhd.payload + 20) : buf.readUInt32BE(mdhd.payload + 12);
  var mdDur = mdVer === 1 ? readUInt64BE(buf, mdhd.payload + 24) : buf.readUInt32BE(mdhd.payload + 16);
  if (!timescale || timescale <= 0) return null;

  // stsd
  var stsd = findBox(buf, stbl.payload, stbl.end, "stsd");
  if (!stsd) return null;
  var stsdRaw = Buffer.from(buf.slice(stsd.start, stsd.end));
  var codec = extractCodecFromStsd(buf, stsd, handlerType);

  // Sample tables
  var stts = findBox(buf, stbl.payload, stbl.end, "stts");
  var ctts = findBox(buf, stbl.payload, stbl.end, "ctts");
  var stsc = findBox(buf, stbl.payload, stbl.end, "stsc");
  var stsz = findBox(buf, stbl.payload, stbl.end, "stsz");
  var stco = findBox(buf, stbl.payload, stbl.end, "stco") || findBox(buf, stbl.payload, stbl.end, "co64");
  var stss = findBox(buf, stbl.payload, stbl.end, "stss");

  if (!stts || !stsc || !stsz || !stco) {
    return {
      kind: handlerType,
      timescale: timescale,
      durationSec: mdDur / timescale,
      width: width,
      height: height,
      widthFixed: widthFixed,
      heightFixed: heightFixed,
      matrix: matrix,
      stsdRaw: stsdRaw,
      codec: codec,
      samples: [],
      hasCtts: false
    };
  }

  // 1) Sample sizes (stsz)
  var defaultSize = buf.readUInt32BE(stsz.payload + 4);
  var sampleCount = buf.readUInt32BE(stsz.payload + 8);
  if (sampleCount > 200000 || (!defaultSize && sampleCount * 4 > stsz.end - stsz.payload - 12)) throw new Error("Invalid sample count");
  if (!sampleCount) return null;

  var sizes = new Uint32Array(sampleCount);
  if (defaultSize > 0) {
    for (var s0 = 0; s0 < sampleCount; s0++) sizes[s0] = defaultSize;
  } else {
    var szPos = stsz.payload + 12;
    for (var s1 = 0; s1 < sampleCount; s1++) {
      sizes[s1] = buf.readUInt32BE(szPos);
      szPos += 4;
    }
  }

  // 2) Chunk offsets (stco / co64)
  var isCo64 = stco.type === "co64";
  var chunkCount = buf.readUInt32BE(stco.payload + 4);
  if (chunkCount > 200000 || chunkCount * (isCo64 ? 8 : 4) > stco.end - stco.payload - 8) throw new Error("Invalid sample table");
  var chunkOffsets = new Array(chunkCount);
  var coPos = stco.payload + 8;
  for (var c0 = 0; c0 < chunkCount; c0++) {
    chunkOffsets[c0] = isCo64 ? readUInt64BE(buf, coPos) : buf.readUInt32BE(coPos);
    coPos += isCo64 ? 8 : 4;
  }

  // 3) Sample-to-chunk (stsc) -> byte offsets for every sample
  var stscCount = buf.readUInt32BE(stsc.payload + 4);
  if (stscCount > 200000 || stscCount * 12 > stsc.end - stsc.payload - 8) throw new Error("Invalid sample table");
  var stscEntries = new Array(stscCount);
  var scPos = stsc.payload + 8;
  for (var sc0 = 0; sc0 < stscCount; sc0++) {
    stscEntries[sc0] = {
      firstChunk: buf.readUInt32BE(scPos),
      samplesPerChunk: buf.readUInt32BE(scPos + 4)
    };
    scPos += 12;
  }

  var offsets = new Array(sampleCount);
  var sIdx = 0;
  for (var ei = 0; ei < stscEntries.length && sIdx < sampleCount; ei++) {
    var firstChunk = stscEntries[ei].firstChunk;
    var spc = stscEntries[ei].samplesPerChunk;
    var nextFirstChunk = ei + 1 < stscEntries.length ? stscEntries[ei + 1].firstChunk : chunkCount + 1;
    for (var ch = firstChunk; ch < nextFirstChunk && ch <= chunkCount && sIdx < sampleCount; ch++) {
      var byteOff = chunkOffsets[ch - 1];
      for (var k = 0; k < spc && sIdx < sampleCount; k++) {
        offsets[sIdx] = byteOff;
        byteOff += sizes[sIdx];
        sIdx++;
      }
    }
  }

  // 4) Sample durations & DTS (stts)
  var sttsCount = buf.readUInt32BE(stts.payload + 4);
  if (sttsCount > 200000 || sttsCount * 8 > stts.end - stts.payload - 8) throw new Error("Invalid sample table");
  var durations = new Uint32Array(sampleCount);
  var dtsList = new Array(sampleCount);
  var tsPos = stts.payload + 8;
  var curDts = 0;
  var ti = 0;
  for (var t0 = 0; t0 < sttsCount && ti < sampleCount; t0++) {
    var cnt = buf.readUInt32BE(tsPos);
    var delta = buf.readUInt32BE(tsPos + 4);
    tsPos += 8;
    for (var m = 0; m < cnt && ti < sampleCount; m++) {
      durations[ti] = delta;
      dtsList[ti] = curDts;
      curDts += delta;
      ti++;
    }
  }
  while (ti < sampleCount) {
    var fallbackDelta = ti > 0 ? durations[ti - 1] : 1;
    durations[ti] = fallbackDelta;
    dtsList[ti] = curDts;
    curDts += fallbackDelta;
    ti++;
  }

  // 5) Composition time offsets (ctts) - supports v0 unsigned & v1 signed
  var ctsOffsets = null;
  var hasCtts = false;
  if (ctts) {
    var ctVer = buf[ctts.payload];
    var ctCount = buf.readUInt32BE(ctts.payload + 4);
  if (ctCount > 200000 || ctCount * 8 > ctts.end - ctts.payload - 8) throw new Error("Invalid sample table");
    if (ctCount > 0) {
      ctsOffsets = new Int32Array(sampleCount);
      var ctPos = ctts.payload + 8;
      var ci = 0;
      for (var c1 = 0; c1 < ctCount && ci < sampleCount; c1++) {
        var cCnt = buf.readUInt32BE(ctPos);
        var cOff = ctVer === 1 ? buf.readInt32BE(ctPos + 4) : buf.readUInt32BE(ctPos + 4);
        ctPos += 8;
        if (cOff !== 0) hasCtts = true;
        for (var cm = 0; cm < cCnt && ci < sampleCount; cm++) {
          ctsOffsets[ci++] = cOff;
        }
      }
    }
  }

  // 6) Sync samples (stss)
  var syncMap = null;
  if (handlerType === "vide" && stss) {
    var ssCount = buf.readUInt32BE(stss.payload + 4);
  if (ssCount > 200000 || ssCount * 4 > stss.end - stss.payload - 8) throw new Error("Invalid sample table");
    syncMap = new Uint8Array(sampleCount);
    var ssPos = stss.payload + 8;
    for (var ss0 = 0; ss0 < ssCount; ss0++) {
      var sampleNum = buf.readUInt32BE(ssPos);
      ssPos += 4;
      if (sampleNum >= 1 && sampleNum <= sampleCount) {
        syncMap[sampleNum - 1] = 1;
      }
    }
  }

  // Normalize initial CTS offset if first keyframe has positive CTS shift (common in B-frame MP4s)
  var ctsShift = 0;
  if (hasCtts && ctsOffsets && ctsOffsets[0] > 0) {
    var minPts = Infinity;
    var checkLimit = Math.min(sampleCount, 16);
    for (var p0 = 0; p0 < checkLimit; p0++) {
      var pts = dtsList[p0] + ctsOffsets[p0];
      if (pts < minPts) minPts = pts;
    }
    if (minPts > 0 && isFinite(minPts)) {
      ctsShift = minPts;
    }
  }

  var bytes = 0;
  var samples = new Array(sampleCount);
  for (var idx = 0; idx < sampleCount; idx++) {
    if (!Number.isSafeInteger(offsets[idx]) || offsets[idx] < 0 || !sizes[idx] || offsets[idx] + sizes[idx] > buf.length || (bytes += sizes[idx]) > buf.length) throw new Error("Invalid sample span");
    samples[idx] = {
      offset: offsets[idx],
      size: sizes[idx],
      duration: durations[idx],
      dts: dtsList[idx],
      cts: hasCtts && ctsOffsets ? ctsOffsets[idx] - ctsShift : 0,
      sync: syncMap ? syncMap[idx] === 1 : true
    };
  }

  return {
    kind: handlerType,
    timescale: timescale,
    totalDuration: curDts,
    durationSec: curDts / timescale,
    width: width,
    height: height,
    widthFixed: widthFixed,
    heightFixed: heightFixed,
    matrix: matrix,
    stsdRaw: stsdRaw,
    codec: codec,
    samples: samples,
    hasCtts: hasCtts
  };
}

/* ======================== fMP4 Init & Media Segment Builders ======================== */

function buildInitSegment(tracks) {
  var ftypPayload = Buffer.alloc(24);
  ftypPayload.write("isom", 0, 4, "ascii");
  ftypPayload.writeUInt32BE(512, 4);
  ftypPayload.write("isom", 8, 4, "ascii");
  ftypPayload.write("iso6", 12, 4, "ascii");
  ftypPayload.write("mp41", 16, 4, "ascii");
  ftypPayload.write("dash", 20, 4, "ascii");
  var ftyp = makeBox("ftyp", ftypPayload);

  // mvhd (version 0, 96 bytes payload after version/flags)
  var mvhdBody = Buffer.alloc(96);
  mvhdBody.writeUInt32BE(1000, 8); // timescale
  mvhdBody.writeUInt32BE(0, 12); // duration = 0 for fragmented
  mvhdBody.writeUInt32BE(0x00010000, 16); // rate 1.0
  mvhdBody.writeUInt16BE(0x0100, 20); // volume 1.0
  // unity matrix
  mvhdBody.writeUInt32BE(0x00010000, 32);
  mvhdBody.writeUInt32BE(0x00010000, 48);
  mvhdBody.writeUInt32BE(0x40000000, 64);
  mvhdBody.writeUInt32BE(tracks.length + 1, 92); // next_track_id
  var mvhd = makeFullBox("mvhd", 0, 0, mvhdBody);

  var moovChildren = [mvhd];
  var trexList = [];

  for (var i = 0; i < tracks.length; i++) {
    var tr = tracks[i];
    var trackId = tr.trackId;

    // tkhd (version 0, flags=3: enabled + in_movie, 80 bytes body)
    var tkhdBody = Buffer.alloc(80);
    tkhdBody.writeUInt32BE(trackId, 8);
    tkhdBody.writeUInt32BE(0, 16); // duration = 0
    if (tr.kind === "soun") {
      tkhdBody.writeUInt16BE(0x0100, 32); // audio volume
    }
    tr.matrix.copy(tkhdBody, 36, 0, 36);
    tkhdBody.writeUInt32BE(tr.widthFixed >>> 0, 72);
    tkhdBody.writeUInt32BE(tr.heightFixed >>> 0, 76);
    var tkhd = makeFullBox("tkhd", 0, 3, tkhdBody);

    // mdhd (version 0, 20 bytes body)
    var mdhdBody = Buffer.alloc(20);
    mdhdBody.writeUInt32BE(tr.timescale >>> 0, 8);
    mdhdBody.writeUInt32BE(0, 12); // duration = 0
    mdhdBody.writeUInt16BE(0x55c4, 16); // 'und'
    var mdhd = makeFullBox("mdhd", 0, 0, mdhdBody);

    // hdlr
    var hdlrName = tr.kind === "vide" ? "VideoHandler\0" : "SoundHandler\0";
    var hdlrBody = Buffer.alloc(20 + hdlrName.length);
    hdlrBody.write(tr.kind, 4, 4, "ascii");
    hdlrBody.write(hdlrName, 20, hdlrName.length, "ascii");
    var hdlr = makeFullBox("hdlr", 0, 0, hdlrBody);

    // vmhd / smhd
    var mediaHdr =
      tr.kind === "vide"
        ? makeFullBox("vmhd", 0, 1, Buffer.alloc(8))
        : makeFullBox("smhd", 0, 0, Buffer.alloc(4));

    // dinf -> dref -> url
    var urlBox = makeFullBox("url ", 0, 1, Buffer.alloc(0));
    var drefCount = Buffer.alloc(4);
    drefCount.writeUInt32BE(1, 0);
    var dref = makeFullBox("dref", 0, 0, [drefCount, urlBox]);
    var dinf = makeBox("dinf", dref);

    // Empty sample tables required by ISO BMFF init moov
    var zero4 = Buffer.alloc(4);
    var zero8 = Buffer.alloc(8);
    var stts = makeFullBox("stts", 0, 0, zero4);
    var stsc = makeFullBox("stsc", 0, 0, zero4);
    var stsz = makeFullBox("stsz", 0, 0, zero8);
    var stco = makeFullBox("stco", 0, 0, zero4);
    var stbl = makeBox("stbl", [tr.stsdRaw, stts, stsc, stsz, stco]);

    var minf = makeBox("minf", [mediaHdr, dinf, stbl]);
    var mdia = makeBox("mdia", [mdhd, hdlr, minf]);
    var trak = makeBox("trak", [tkhd, mdia]);
    moovChildren.push(trak);

    // trex (20 bytes body)
    var trexBody = Buffer.alloc(20);
    trexBody.writeUInt32BE(trackId, 0);
    trexBody.writeUInt32BE(1, 4); // default_sample_description_index
    trexList.push(makeFullBox("trex", 0, 0, trexBody));
  }

  moovChildren.push(makeBox("mvex", trexList));
  var moov = makeBox("moov", moovChildren);
  return Buffer.concat([ftyp, moov]);
}

function buildTraf(trackId, isVideo, hasCtts, sliceSamples) {
  // tfhd: flags = 0x020000 (default-base-is-moof)
  var tfhdBody = Buffer.alloc(4);
  tfhdBody.writeUInt32BE(trackId, 0);
  var tfhd = makeFullBox("tfhd", 0, 0x020000, tfhdBody);

  // tfdt: version 1 (64-bit baseMediaDecodeTime)
  var tfdtBody = Buffer.alloc(8);
  writeUInt64BE(tfdtBody, sliceSamples[0].dts, 0);
  var tfdt = makeFullBox("tfdt", 1, 0, tfdtBody);

  // trun: flags = data_offset(0x1) | duration(0x100) | size(0x200) | flags(0x400) | [cts(0x800)]
  var trunFlags = 0x000001 | 0x000100 | 0x000200 | 0x000400 | (hasCtts ? 0x000800 : 0);
  var perSampleBytes = hasCtts ? 16 : 12;
  var trunBody = Buffer.alloc(8 + sliceSamples.length * perSampleBytes);
  trunBody.writeUInt32BE(sliceSamples.length >>> 0, 0);
  trunBody.writeInt32BE(0, 4); // data_offset placeholder, patched after moof size is known

  var off = 8;
  var totalBytes = 0;
  for (var i = 0; i < sliceSamples.length; i++) {
    var s = sliceSamples[i];
    trunBody.writeUInt32BE(s.duration >>> 0, off);
    trunBody.writeUInt32BE(s.size >>> 0, off + 4);
    var sFlags = isVideo ? (s.sync ? 0x02000000 : 0x01010000) : 0x02000000;
    trunBody.writeUInt32BE(sFlags >>> 0, off + 8);
    off += 12;
    if (hasCtts) {
      trunBody.writeInt32BE(s.cts | 0, off);
      off += 4;
    }
    totalBytes += s.size;
  }

  var trun = makeFullBox("trun", 1, trunFlags, trunBody);
  var traf = makeBox("traf", [tfhd, tfdt, trun]);
  // Offset of trun's data_offset field inside traf:
  // traf header(8) + tfhd.length + tfdt.length + trun header(8) + vf(4) + sample_count(4)
  var dataOffsetPosInTraf = 8 + tfhd.length + tfdt.length + 16;

  return {
    buf: traf,
    dataOffsetPos: dataOffsetPosInTraf,
    payloadBytes: totalBytes
  };
}

function remuxMp4ToFmp4(srcBuf) {
  if (!Buffer.isBuffer(srcBuf) || srcBuf.length > 64 * 1024 * 1024) throw new Error("Invalid source size");
  var topBoxes = parseBoxes(srcBuf, 0, srcBuf.length);
  var moov = null;
  var hasMoof = false;
  for (var i = 0; i < topBoxes.length; i++) {
    if (topBoxes[i].type === "moov") moov = topBoxes[i];
    if (topBoxes[i].type === "moof") hasMoof = true;
  }
  if (!moov) throw new Error("MP4 缺少 moov");

  var moovKids = parseBoxes(srcBuf, moov.payload, moov.end);
  var hasMvex = false;
  var videoTrack = null;
  var audioTrack = null;

  for (var j = 0; j < moovKids.length; j++) {
    if (moovKids[j].type === "mvex") hasMvex = true;
    if (moovKids[j].type === "trak") {
      var parsed = parseTrack(srcBuf, moovKids[j]);
      if (!parsed) continue;
      if (parsed.kind === "vide" && !videoTrack) videoTrack = parsed;
      else if (parsed.kind === "soun" && !audioTrack) audioTrack = parsed;
    }
  }

  if (!videoTrack) throw new Error("MP4 缺少有效视频轨");

  var codecs = [];
  if (videoTrack.codec) codecs.push(videoTrack.codec);
  if (audioTrack && audioTrack.codec) codecs.push(audioTrack.codec);
  var mime = 'video/mp4; codecs="' + codecs.join(", ") + '"';
  var codecKey = crypto.createHash("sha256").update([videoTrack.codec, videoTrack.width, videoTrack.height, videoTrack.timescale, audioTrack && audioTrack.codec, audioTrack && audioTrack.timescale].join("|")).digest("hex");
  var duration = Math.max(videoTrack.durationSec || 0, (audioTrack && audioTrack.durationSec) || 0);

  // Native fallback for fragmented inputs whose track IDs cannot be normalized safely.
  if (hasMvex && hasMoof) throw new Error("Already-fragmented source requires native playback");

  if (!videoTrack.samples.length || !videoTrack.codec || duration <= 0 || duration > 3600) throw new Error("MP4 视频轨无效");

  // Assign deterministic track IDs so consecutive episodes match 100% in MSE SourceBuffer
  videoTrack.trackId = 1;
  var activeTracks = [videoTrack];
  if (audioTrack && audioTrack.samples.length) {
    audioTrack.trackId = 2;
    activeTracks.push(audioTrack);
  } else {
    audioTrack = null;
  }

  var initSeg = buildInitSegment(activeTracks);

  // Partition video samples into ~3s GOP-aligned fragments
  var vSamples = videoTrack.samples;
  var aSamples = audioTrack ? audioTrack.samples : [];
  var vRanges = [];
  var segStart = 0;
  var segStartSec = 0;

  for (var vi = 1; vi < vSamples.length; vi++) {
    if (vSamples[vi].sync) {
      var curSec = vSamples[vi].dts / videoTrack.timescale;
      if (curSec - segStartSec >= 3.0) {
        vRanges.push([segStart, vi]);
        segStart = vi;
        segStartSec = curSec;
      }
    }
  }
  vRanges.push([segStart, vSamples.length]);

  var chunks = [initSeg];
  var aCursor = 0;

  for (var segIdx = 0; segIdx < vRanges.length; segIdx++) {
    var vs = vRanges[segIdx][0];
    var ve = vRanges[segIdx][1];
    var vSlice = vSamples.slice(vs, ve);
    var isLastSeg = segIdx === vRanges.length - 1;

    var vEndSec =
      ve < vSamples.length
        ? vSamples[ve].dts / videoTrack.timescale
        : (vSamples[ve - 1].dts + vSamples[ve - 1].duration) / videoTrack.timescale;

    var aSlice = [];
    if (audioTrack) {
      var aStart = aCursor;
      if (isLastSeg) {
        aCursor = aSamples.length;
      } else {
        while (aCursor < aSamples.length && aSamples[aCursor].dts / audioTrack.timescale < vEndSec) {
          aCursor++;
        }
      }
      if (aCursor > aStart) {
        aSlice = aSamples.slice(aStart, aCursor);
      }
    }

    var mfhdBody = Buffer.alloc(4);
    mfhdBody.writeUInt32BE(segIdx + 1, 0);
    var mfhd = makeFullBox("mfhd", 0, 0, mfhdBody);

    var vTraf = buildTraf(videoTrack.trackId, true, videoTrack.hasCtts, vSlice);
    var aTraf = aSlice.length ? buildTraf(audioTrack.trackId, false, false, aSlice) : null;

    var moofParts = aTraf ? [mfhd, vTraf.buf, aTraf.buf] : [mfhd, vTraf.buf];
    var moof = makeBox("moof", moofParts);

    // Patch data_offset inside moof
    var vDataOff = moof.length + 8; // 8 bytes mdat header
    var vTrafStartInMoof = 8 + mfhd.length;
    moof.writeInt32BE(vDataOff, vTrafStartInMoof + vTraf.dataOffsetPos);

    if (aTraf) {
      var aDataOff = vDataOff + vTraf.payloadBytes;
      var aTrafStartInMoof = vTrafStartInMoof + vTraf.buf.length;
      moof.writeInt32BE(aDataOff, aTrafStartInMoof + aTraf.dataOffsetPos);
    }

    var mdatSize = 8 + vTraf.payloadBytes + (aTraf ? aTraf.payloadBytes : 0);
    var mdat = Buffer.alloc(mdatSize);
    mdat.writeUInt32BE(mdatSize >>> 0, 0);
    mdat.write("mdat", 4, 4, "ascii");
    var mOff = 8;
    for (var s1 = 0; s1 < vSlice.length; s1++) {
      var vsmp = vSlice[s1];
      srcBuf.copy(mdat, mOff, vsmp.offset, vsmp.offset + vsmp.size);
      mOff += vsmp.size;
    }
    for (var s2 = 0; s2 < aSlice.length; s2++) {
      var asmp = aSlice[s2];
      srcBuf.copy(mdat, mOff, asmp.offset, asmp.offset + asmp.size);
      mOff += asmp.size;
    }

    chunks.push(moof);
    chunks.push(mdat);
  }

  return {
    buffer: Buffer.concat(chunks),
    info: {
      mime: mime,
      videoCodec: videoTrack.codec || "",
      audioCodec: (audioTrack && audioTrack.codec) || "",
      codecKey: codecKey,
      duration: duration,
      width: videoTrack.width || 0,
      height: videoTrack.height || 0,
      hasAudio: Boolean(audioTrack)
    }
  };
}
module.exports = { remuxMp4ToFmp4: remuxMp4ToFmp4 };
