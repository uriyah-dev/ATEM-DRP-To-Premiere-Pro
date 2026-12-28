// Ported from drp_to_stacked_xml.py in faithncode/drp-trimmer
// https://github.com/faithncode/drp-trimmer - MIT License, Copyright (c) 2026 faithncode
"use strict";

const fs = require("fs");
const path = require("path");
const { pathToFileURL } = require("url");

function xmlEscape(str) {
  return String(str)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function parseVideoMode(videoMode) {
  let width = 1920;
  let height = 1080;
  let fps = 30.0;

  if (videoMode && typeof videoMode === "string") {
    if (videoMode.includes("2160") || videoMode.toLowerCase().includes("4k")) {
      width = 3840;
      height = 2160;
    } else if (videoMode.includes("720")) {
      width = 1280;
      height = 720;
    }

    const match = videoMode.match(/(\d+(?:\.\d+)?)$/);
    if (match) {
      const parsed = parseFloat(match[1]);
      if (!Number.isNaN(parsed) && parsed > 0) {
        fps = parsed;
      }
    }
  }

  return { width, height, fps };
}

function tcToFrames(tc, fps) {
  const parts = String(tc).split(":").map((x) => parseInt(x, 10));
  if (parts.length < 4 || parts.some(Number.isNaN)) {
    throw new Error(`Invalid timecode: ${tc}`);
  }
  const [h, m, s, f] = parts;
  return Math.round((h * 3600 + m * 60 + s) * fps) + f;
}

function extractTakeTag(sources) {
  for (const s of Object.values(sources)) {
    if (s && s.type === "Video" && s.file) {
      const m = String(s.file).match(/(\d+)\.[^.]+$/);
      if (m) return m[1];
    }
  }
  return "";
}

/**
 * Parse a .drp file into one or more independent recording sessions (timelines).
 * ATEM ISO appends a new header line (with `version` and/or `recordingId`) each
 * time Record is pressed again under the same project.
 */
function parseDrpSessions(drpPath) {
  const raw = fs.readFileSync(drpPath, "utf8").replace(/^\uFEFF/, "");
  const lines = raw.split(/\r?\n/);

  const sessions = [];
  let cur = null;

  function startNewSession(obj) {
    if (cur && cur.records.length > 0) {
      sessions.push(cur);
    }
    cur = {
      index: sessions.length,
      recordingId: obj.recordingId || null,
      videoMode: obj.videoMode || null,
      sources: {},
      curMeb: {},
      records: [],
      mebEvents: [],
    };
  }

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i].trim();
    if (!line) continue;

    let obj;
    try {
      obj = JSON.parse(line);
    } catch (err) {
      throw new Error(
        `Error reading line ${i + 1} of the DRP file. Make sure this is an ATEM ISO DRP file.`
      );
    }

    const isNewHeader =
      cur === null ||
      obj.version !== undefined ||
      (obj.recordingId !== undefined &&
        cur.recordingId !== null &&
        obj.recordingId !== cur.recordingId);

    if (isNewHeader) {
      startNewSession(obj);
    }

    if (obj.videoMode) {
      cur.videoMode = obj.videoMode;
    }
    if (obj.recordingId && !cur.recordingId) {
      cur.recordingId = obj.recordingId;
    }

    if (Array.isArray(obj.sources)) {
      for (const s of obj.sources) {
        const idx = s._index_;
        if (idx === undefined) continue;
        cur.sources[idx] = Object.assign(cur.sources[idx] || {}, s);
      }
    }

    if (Array.isArray(obj.mixEffectBlocks) && obj.mixEffectBlocks.length > 0) {
      const meb0 = obj.mixEffectBlocks[0];
      const changed = {};
      let hasChange = false;
      for (const key of ["source", "transitionActive", "transitionType"]) {
        if (Object.prototype.hasOwnProperty.call(meb0, key)) {
          changed[key] = meb0[key];
          hasChange = true;
        }
      }
      if (hasChange) {
        Object.assign(cur.curMeb, changed);
        if (obj.masterTimecode) {
          cur.mebEvents.push([obj.masterTimecode, Object.assign({}, cur.curMeb)]);
        }
      }
    }

    if (obj.masterTimecode) {
      cur.records.push([
        obj.masterTimecode,
        cur.curMeb.source !== undefined ? cur.curMeb.source : null,
      ]);
    }
  }

  if (cur && cur.records.length > 0) {
    sessions.push(cur);
  }

  if (sessions.length === 0) {
    throw new Error("No timelines were found in the DRP file.");
  }

  return sessions;
}

function extractDissolves(mebEvents, fps, lookahead = 10) {
  const dissolves = [];
  const n = mebEvents.length;

  for (let i = 0; i < n; i++) {
    const [tc, c] = mebEvents[i];
    if (c.transitionActive !== true) continue;
    const outgoing = c.source;
    const ttype = c.transitionType;

    const limit = Math.min(i + 1 + lookahead, n);
    for (let j = i + 1; j < limit; j++) {
      const [tc2, c2] = mebEvents[j];
      if (c2.transitionActive === false) {
        const incoming = c2.source;
        if (
          ttype === "Mix" &&
          incoming !== null &&
          incoming !== undefined &&
          incoming !== outgoing
        ) {
          dissolves.push([
            tcToFrames(tc, fps),
            tcToFrames(tc2, fps),
            outgoing,
            incoming,
          ]);
        }
        break;
      }
    }
  }

  return dissolves;
}

function buildSegments(records, sources, fps, carryForwardNonCamera = true) {
  const cameraOfSourceIdx = {};
  for (const [idxStr, s] of Object.entries(sources)) {
    const idx = Number(idxStr);
    const name = s.name || "";
    if (s.type === "Video" && name.startsWith("Camera ")) {
      const camNum = parseInt(name.slice("Camera ".length), 10);
      if (!Number.isNaN(camNum)) {
        cameraOfSourceIdx[idx] = camNum;
      }
    }
  }

  const frames = records.map(([tc, src]) => [tcToFrames(tc, fps), src]);
  let lastCamera = null;
  const effective = [];

  for (const [f, src] of frames) {
    let cam =
      cameraOfSourceIdx[src] !== undefined ? cameraOfSourceIdx[src] : null;
    if (cam === null) {
      if (carryForwardNonCamera && lastCamera !== null) {
        cam = lastCamera;
      } else {
        cam = null;
      }
    } else {
      lastCamera = cam;
    }
    effective.push([f, cam]);
  }

  const segments = [];
  let curCam = effective[0][1];
  let segStart = effective[0][0];

  for (let i = 1; i < effective.length; i++) {
    const [f, cam] = effective[i];
    if (cam !== curCam) {
      segments.push([segStart, f, curCam]);
      segStart = f;
      curCam = cam;
    }
  }
  segments.push([segStart, effective[effective.length - 1][0], curCam]);

  return { segments, cameraOfSourceIdx };
}

function keepRangesForTrack(segments, trackCam, lastFrame) {
  const ranges = [];
  let curStart = null;

  for (const [start, , activeCam] of segments) {
    const show = activeCam !== null && activeCam >= trackCam;
    if (show && curStart === null) {
      curStart = start;
    }
    if (!show && curStart !== null) {
      ranges.push([curStart, start]);
      curStart = null;
    }
  }

  if (curStart !== null) {
    ranges.push([curStart, lastFrame]);
  }

  return ranges;
}

function inferBaseSequenceName(drpPath) {
  const base = path.basename(drpPath, path.extname(drpPath));
  const folder = path.basename(path.dirname(drpPath));
  if (/^untitled$/i.test(base) && folder && folder !== "." && folder !== "/") {
    return folder;
  }
  return base || folder || "ATEM Timeline";
}

function inspectDrpTimelines(drpPath) {
  const sessions = parseDrpSessions(drpPath);
  const baseName = inferBaseSequenceName(drpPath);

  return sessions.map((sess, i) => {
    const { width, height, fps } = parseVideoMode(sess.videoMode);
    const startTc = sess.records[0][0];
    const endTc = sess.records[sess.records.length - 1][0];
    const firstFrame = tcToFrames(startTc, fps);
    const lastFrame = tcToFrames(endTc, fps);
    const totalFrames = Math.max(1, lastFrame - firstFrame);
    const takeTag = extractTakeTag(sess.sources);
    const seqName =
      sessions.length > 1
        ? `${baseName} ${takeTag || String(i + 1).padStart(2, "0")}`
        : baseName;

    return {
      index: i,
      name: seqName,
      recordingId: sess.recordingId || "",
      takeTag,
      startTc,
      endTc,
      width,
      height,
      fps,
      totalFrames,
      durationSeconds: totalFrames / fps,
    };
  });
}

function collectSearchDirs(mediaRoot, relFile, extraSearchDirs) {
  const seen = new Set();
  const dirs = [];

  function addDir(d) {
    if (!d) return;
    const resolved = path.resolve(d);
    if (seen.has(resolved)) return;
    if (fs.existsSync(resolved)) {
      try {
        if (fs.statSync(resolved).isDirectory()) {
          seen.add(resolved);
          dirs.push(resolved);
        }
      } catch (e) {}
    }
  }

  const exactDir = path.dirname(path.resolve(mediaRoot, relFile));
  addDir(exactDir);
  addDir(mediaRoot);

  const ignoreSubdirRe =
    /^(Adobe Premiere Pro|Media Cache|Peak Files|\.|node_modules|__MACOSX)/i;

  for (const extra of extraSearchDirs || []) {
    if (!extra) continue;
    addDir(path.join(extra, "Video ISO Files"));
    addDir(extra);
    try {
      if (fs.existsSync(extra) && fs.statSync(extra).isDirectory()) {
        for (const entry of fs.readdirSync(extra)) {
          if (ignoreSubdirRe.test(entry)) continue;
          addDir(path.join(extra, entry));
        }
      }
    } catch (e) {}
  }

  return dirs;
}

function resolveCameraFilePath(
  mediaRoot,
  relFile,
  camNum,
  sessionIndex,
  extraSearchDirs
) {
  const exact = path.resolve(mediaRoot, relFile);
  if (fs.existsSync(exact)) {
    return { fullPath: exact, found: true };
  }

  const ext = path.extname(exact);
  const stem = path.basename(exact, ext);
  const takeFromStem = stem.match(/[ _-](\d{2})$/);
  const expectedTake = takeFromStem
    ? takeFromStem[1]
    : String(sessionIndex + 1).padStart(2, "0");

  // Candidate filenames in priority order: exact name, without "01", with "01"/"_01"
  const candidateNames = [path.basename(exact)];
  if (/[ _-]01$/.test(stem)) {
    candidateNames.push(stem.replace(/[ _-]01$/, "") + ext);
  }
  if (!takeFromStem) {
    candidateNames.push(`${stem} ${expectedTake}${ext}`);
    candidateNames.push(`${stem}_${expectedTake}${ext}`);
  }

  const searchDirs = collectSearchDirs(mediaRoot, relFile, extraSearchDirs);

  // Pass 1: exact filename (or 01/non-01 variant) in any search directory
  for (const dir of searchDirs) {
    for (const name of candidateNames) {
      const cand = path.join(dir, name);
      if (fs.existsSync(cand)) {
        return { fullPath: cand, found: true };
      }
    }
  }

  // Pass 2: scan search directories for matching CAM <N> + take number
  const camRe = new RegExp(`\\bCAM\\s*${camNum}\\b`, "i");
  const takeRe = new RegExp(`[ _-]${expectedTake}\\.[^.]+$`, "i");

  for (const dir of searchDirs) {
    try {
      const entries = fs.readdirSync(dir).filter((f) => {
        return !f.startsWith("._") && /\.(mp4|mov|mxf|mkv)$/i.test(f);
      });
      const camMatches = entries.filter((f) => camRe.test(f));

      const exactTakeMatch = camMatches.find((f) => takeRe.test(f));
      if (exactTakeMatch) {
        return { fullPath: path.join(dir, exactTakeMatch), found: true };
      }

      if (expectedTake === "01") {
        const noTakeMatch = camMatches.find(
          (f) => !/[ _-]\d{2}\.[^.]+$/.test(f)
        );
        if (noTakeMatch) {
          return { fullPath: path.join(dir, noTakeMatch), found: true };
        }
      }
    } catch (e) {}
  }

  return { fullPath: exact, found: false };
}

function convertDrpToPremiereXml(drpPath, options = {}) {
  const sessions = parseDrpSessions(drpPath);
  const sessionIndex =
    typeof options.sessionIndex === "number" ? options.sessionIndex : 0;

  if (sessionIndex < 0 || sessionIndex >= sessions.length) {
    throw new Error(`Timeline number ${sessionIndex + 1} was not found in the DRP file.`);
  }

  const sess = sessions[sessionIndex];
  const carryForward = options.carryForward !== false;
  const mediaRoot = options.mediaRoot || path.dirname(drpPath);
  const baseName = inferBaseSequenceName(drpPath);
  const takeTag = extractTakeTag(sess.sources);
  const defaultName =
    sessions.length > 1
      ? `${baseName} ${takeTag || String(sessionIndex + 1).padStart(2, "0")}`
      : baseName;
  const projectName = (options.projectName || "").trim() || defaultName;

  const { width, height, fps: detectedFps } = parseVideoMode(sess.videoMode);
  const fps = options.fps || detectedFps;

  const { segments, cameraOfSourceIdx } = buildSegments(
    sess.records,
    sess.sources,
    fps,
    carryForward
  );
  const dissolves = extractDissolves(sess.mebEvents, fps);

  const cameras = Object.values(cameraOfSourceIdx).sort((a, b) => a - b);
  if (cameras.length === 0) {
    throw new Error("No camera sources ('Camera N') were found in the selected timeline.");
  }

  const firstFrame = segments[0][0];
  const lastFrame = segments[segments.length - 1][1];
  const totalFrames = Math.max(1, lastFrame - firstFrame);

  const nameToIdx = {};
  for (const [idxStr, cam] of Object.entries(cameraOfSourceIdx)) {
    nameToIdx[cam] = Number(idxStr);
  }

  const normSegments = segments.map(([s, e, cam]) => [
    s - firstFrame,
    e - firstFrame,
    cam,
  ]);

  const isNtsc = Math.abs(fps - Math.round(fps)) > 0.001;
  const timebase = Math.round(fps);

  function rateBlock(indent) {
    const pad = " ".repeat(indent);
    return (
      `${pad}<rate>\n` +
      `${pad}  <timebase>${timebase}</timebase>\n` +
      `${pad}  <ntsc>${isNtsc ? "TRUE" : "FALSE"}</ntsc>\n` +
      `${pad}</rate>`
    );
  }

  function videoSampleCharacteristics(indent) {
    const pad = " ".repeat(indent);
    return [
      `${pad}<samplecharacteristics>`,
      rateBlock(indent + 2),
      `${pad}  <width>${width}</width>`,
      `${pad}  <height>${height}</height>`,
      `${pad}  <anamorphic>FALSE</anamorphic>`,
      `${pad}  <pixelaspectratio>square</pixelaspectratio>`,
      `${pad}  <fielddominance>none</fielddominance>`,
      `${pad}  <colordepth>24</colordepth>`,
      `${pad}</samplecharacteristics>`,
    ].join("\n");
  }

  const fileUrls = {};
  const fileNames = {};
  const missingFiles = [];

  const extraSearchDirs = Array.isArray(options.extraSearchDirs)
    ? options.extraSearchDirs
    : [];

  for (const cam of cameras) {
    const idx = nameToIdx[cam];
    const s = sess.sources[idx] || {};
    const relFile = s.file || `CAM ${cam}.mp4`;
    const resolved = resolveCameraFilePath(
      mediaRoot,
      relFile,
      cam,
      sessionIndex,
      extraSearchDirs
    );
    if (!resolved.found) {
      missingFiles.push(relFile);
    }
    fileUrls[cam] = pathToFileURL(resolved.fullPath).href;
    fileNames[cam] = path.basename(resolved.fullPath);
  }

  const lines = [];
  lines.push('<?xml version="1.0" encoding="UTF-8"?>');
  lines.push("<!DOCTYPE xmeml>");
  lines.push('<xmeml version="5">');
  lines.push("  <sequence>");
  lines.push(`    <name>${xmlEscape(projectName)}</name>`);
  lines.push(`    <duration>${totalFrames}</duration>`);
  lines.push(rateBlock(4));
  lines.push("    <media>");
  lines.push("      <video>");
  lines.push("        <format>");
  lines.push(videoSampleCharacteristics(10));
  lines.push("        </format>");

  const fileDefined = new Set();
  const bottomCam = cameras[0];

  function fileBlock(cam, indent) {
    const pad = " ".repeat(indent);
    const fid = `file-s${sessionIndex + 1}-cam${cam}`;
    if (fileDefined.has(fid)) {
      return `${pad}<file id="${fid}"/>`;
    }
    fileDefined.add(fid);
    const idx = nameToIdx[cam];
    const name =
      fileNames[cam] ||
      (sess.sources[idx] && sess.sources[idx].name) ||
      `Camera ${cam}`;
    const out = [
      `${pad}<file id="${fid}">`,
      `${pad}  <name>${xmlEscape(name)}</name>`,
      `${pad}  <pathurl>${xmlEscape(fileUrls[cam])}</pathurl>`,
      rateBlock(indent + 2),
      `${pad}  <duration>${totalFrames}</duration>`,
      `${pad}  <media>`,
      `${pad}    <video>`,
      videoSampleCharacteristics(indent + 6),
      `${pad}    </video>`,
    ];
    if (cam === bottomCam) {
      out.push(
        `${pad}    <audio>`,
        `${pad}      <samplecharacteristics>`,
        `${pad}        <depth>16</depth>`,
        `${pad}        <samplerate>48000</samplerate>`,
        `${pad}      </samplecharacteristics>`,
        `${pad}      <channelcount>2</channelcount>`,
        `${pad}    </audio>`
      );
    }
    out.push(`${pad}  </media>`, `${pad}</file>`);
    return out.join("\n");
  }

  let clipCounter = 0;

  function clipItem(cam, start, end, indent, nameSuffix = "") {
    clipCounter += 1;
    const pad = " ".repeat(indent);
    const cid = `clipitem-${clipCounter}`;
    const idx = nameToIdx[cam];
    const name =
      ((sess.sources[idx] && sess.sources[idx].name) || `Camera ${cam}`) +
      nameSuffix;
    return [
      `${pad}<clipitem id="${cid}">`,
      `${pad}  <name>${xmlEscape(name)}</name>`,
      `${pad}  <duration>${totalFrames}</duration>`,
      rateBlock(indent + 2),
      `${pad}  <start>${start}</start>`,
      `${pad}  <end>${end}</end>`,
      `${pad}  <in>${start}</in>`,
      `${pad}  <out>${end}</out>`,
      fileBlock(cam, indent + 2),
      `${pad}</clipitem>`,
    ].join("\n");
  }

  function audioClipItem(cam, start, end, indent, channel) {
    clipCounter += 1;
    const pad = " ".repeat(indent);
    const cid = `clipitem-${clipCounter}`;
    const idx = nameToIdx[cam];
    const name = (sess.sources[idx] && sess.sources[idx].name) || `Camera ${cam}`;
    return [
      `${pad}<clipitem id="${cid}">`,
      `${pad}  <name>${xmlEscape(name)}</name>`,
      `${pad}  <duration>${totalFrames}</duration>`,
      rateBlock(indent + 2),
      `${pad}  <start>${start}</start>`,
      `${pad}  <end>${end}</end>`,
      `${pad}  <in>${start}</in>`,
      `${pad}  <out>${end}</out>`,
      `${pad}  <channelcount>2</channelcount>`,
      fileBlock(cam, indent + 2),
      `${pad}  <sourcetrack>`,
      `${pad}    <mediatype>audio</mediatype>`,
      `${pad}    <trackindex>${channel}</trackindex>`,
      `${pad}  </sourcetrack>`,
      `${pad}</clipitem>`,
    ].join("\n");
  }

  // V1 = bottom camera (full unbroken duration)
  lines.push("        <track>");
  lines.push(clipItem(bottomCam, 0, totalFrames, 10));
  lines.push("        </track>");

  // V2..VN = higher cameras punched out wherever a lower camera is live
  for (const cam of cameras.slice(1)) {
    lines.push("        <track>");
    const ranges = keepRangesForTrack(normSegments, cam, totalFrames);
    for (const [start, end] of ranges) {
      if (end <= start) continue;
      lines.push(clipItem(cam, start, end, 10));
    }
    lines.push("        </track>");
  }

  // Top overlay track for Mix dissolves
  if (dissolves.length > 0) {
    const trackLines = ["        <track>"];
    let hasAny = false;
    for (const [trueF, falseF, outIdx, inIdx] of dissolves) {
      const outCam = cameraOfSourceIdx[outIdx];
      const inCam = cameraOfSourceIdx[inIdx];
      if (outCam === undefined || inCam === undefined) continue;
      const t0 = trueF - firstFrame;
      const t1 = falseF - firstFrame;
      if (t1 <= t0 || t0 < 0 || t1 > totalFrames) continue;
      hasAny = true;
      const mid = t0 + Math.floor((t1 - t0) / 2);
      trackLines.push(clipItem(outCam, t0, mid, 10, " (out)"));
      trackLines.push("          <transitionitem>");
      trackLines.push(`            <start>${t0}</start>`);
      trackLines.push(`            <end>${t1}</end>`);
      trackLines.push("            <alignment>center</alignment>");
      trackLines.push("            <effect>");
      trackLines.push("              <name>Cross Dissolve</name>");
      trackLines.push("              <effectid>Cross Dissolve</effectid>");
      trackLines.push("              <effectcategory>Dissolve</effectcategory>");
      trackLines.push("              <effecttype>transition</effecttype>");
      trackLines.push("              <mediatype>video</mediatype>");
      trackLines.push("            </effect>");
      trackLines.push("          </transitionitem>");
      trackLines.push(clipItem(inCam, mid, t1, 10, " (in)"));
    }
    trackLines.push("        </track>");
    if (hasAny) {
      lines.push(...trackLines);
    }
  }

  lines.push("      </video>");

  // Audio tracks A1 + A2 from bottom camera
  lines.push("      <audio>");
  lines.push("        <format>");
  lines.push("          <samplecharacteristics>");
  lines.push("            <depth>16</depth>");
  lines.push("            <samplerate>48000</samplerate>");
  lines.push("          </samplecharacteristics>");
  lines.push("        </format>");
  for (const ch of [1, 2]) {
    lines.push("        <track>");
    lines.push(audioClipItem(bottomCam, 0, totalFrames, 10, ch));
    lines.push("        </track>");
  }
  lines.push("      </audio>");

  lines.push("    </media>");
  lines.push("  </sequence>");
  lines.push("</xmeml>");

  return {
    xml: lines.join("\n"),
    stats: {
      projectName,
      sessionIndex,
      totalSessions: sessions.length,
      takeTag,
      videoMode: sess.videoMode || `${height}p${fps}`,
      width,
      height,
      fps,
      cameras,
      segmentsCount: segments.length,
      dissolvesCount: dissolves.length,
      totalFrames,
      durationSeconds: totalFrames / fps,
      missingFiles,
    },
  };
}

module.exports = {
  inspectDrpTimelines,
  convertDrpToPremiereXml,
  inferBaseSequenceName,
};
