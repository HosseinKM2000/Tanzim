import { execFile } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);

export const SUPPORTED_AUDIO_EXTENSIONS = new Set([
  ".ogg",
  ".opus",
  ".mp3",
  ".wav",
  ".m4a",
  ".aac",
  ".webm",
  ".flac",
]);

const MIME_BY_EXT = {
  ".ogg": "audio/ogg",
  ".opus": "audio/ogg",
  ".mp3": "audio/mpeg",
  ".wav": "audio/wav",
  ".m4a": "audio/mp4",
  ".aac": "audio/aac",
  ".webm": "audio/webm",
  ".flac": "audio/flac",
};

const FORMAT_BY_EXT = {
  ".ogg": "ogg",
  ".opus": "ogg",
  ".mp3": "mp3",
  ".wav": "wav",
  ".m4a": "m4a",
  ".aac": "aac",
  ".webm": "webm",
  ".flac": "flac",
};

export function mimeForAudioFile(fileName) {
  const ext = path.extname(fileName || "").toLowerCase();
  return MIME_BY_EXT[ext] || "application/octet-stream";
}

export function formatForAudioFile(fileName) {
  const ext = path.extname(fileName || "").toLowerCase();
  return FORMAT_BY_EXT[ext] || "ogg";
}

export function extractVoiceTimestampSortKey(fileName, fallbackMtimeMs = 0) {
  // Matches patterns like VOICE_20261203_162132_631.ogg or PTT-20261203-WA0001.opus
  const match = String(fileName).match(/(20\d{2})(\d{2})(\d{2})[_-](\d{2})(\d{2})(\d{2})(?:[_-](\d{1,3}))?/);
  if (match) {
    const [, y, mo, d, h, mi, s, ms = "000"] = match;
    return `${y}${mo}${d}${h}${mi}${s}${ms.padEnd(3, "0")}`;
  }
  const padded = String(Math.floor(fallbackMtimeMs)).padStart(15, "0");
  return `9_${padded}_${fileName}`;
}

export function formatDisplayTimeFromFilename(fileName) {
  const match = String(fileName).match(/20\d{2}\d{2}\d{2}[_-](\d{2})(\d{2})(\d{2})/);
  if (!match) return "";
  return `${match[1]}:${match[2]}:${match[3]}`;
}

export function scanAudioFolder(folderPath, { recursive = true } = {}) {
  if (!folderPath || !fs.existsSync(folderPath)) {
    throw new Error("پوشه انتخاب‌شده وجود ندارد.");
  }
  const stat = fs.statSync(folderPath);
  if (!stat.isDirectory()) {
    throw new Error("مسیر انتخاب‌شده یک پوشه نیست.");
  }

  const files = [];
  const visitedDirs = new Set();

  const visit = (dirPath) => {
    let realDir = dirPath;
    try {
      realDir = fs.realpathSync(dirPath);
    } catch {
      // Keep the original path when realpath is unavailable.
    }
    if (visitedDirs.has(realDir)) return;
    visitedDirs.add(realDir);

    let entries;
    try {
      entries = fs.readdirSync(dirPath, { withFileTypes: true });
    } catch {
      return;
    }

    for (const entry of entries) {
      if (entry.name.startsWith(".")) continue;
      const fullPath = path.join(dirPath, entry.name);
      if (entry.isDirectory()) {
        if (recursive) visit(fullPath);
        continue;
      }
      if (!entry.isFile()) continue;
      const ext = path.extname(entry.name).toLowerCase();
      if (!SUPPORTED_AUDIO_EXTENSIONS.has(ext)) continue;
      let fstat;
      try {
        fstat = fs.statSync(fullPath);
      } catch {
        continue;
      }
      files.push({
        name: entry.name,
        fullPath,
        size: fstat.size,
        mtimeMs: fstat.mtimeMs,
        mimeType: mimeForAudioFile(entry.name),
        recordedTime: formatDisplayTimeFromFilename(entry.name),
        sortKey: extractVoiceTimestampSortKey(entry.name, fstat.mtimeMs),
      });
    }
  };

  visit(folderPath);
  files.sort((a, b) => a.sortKey.localeCompare(b.sortKey, "en") || a.name.localeCompare(b.name, "en"));
  return files;
}

let ffmpegChecked = null;
export async function hasFfmpeg() {
  if (ffmpegChecked !== null) return ffmpegChecked;
  try {
    await execFileAsync("ffmpeg", ["-version"], { timeout: 4000, windowsHide: true });
    ffmpegChecked = true;
  } catch {
    ffmpegChecked = false;
  }
  return ffmpegChecked;
}

/**
 * Converts arbitrary audio bytes (e.g. .ogg/.opus/.webm/.m4a) into compact 16kHz mono MP3
 * for maximum compatibility with OpenAI-style `input_audio` gateways (DongiGPT) and lower token/payload size.
 */
export async function prepareAudioPayload(buffer, fileName, { convertToMp3 = true } = {}) {
  const ext = path.extname(fileName || ".ogg").toLowerCase() || ".ogg";
  const alreadyMp3OrWav = ext === ".mp3" || ext === ".wav";
  if (!convertToMp3 || alreadyMp3OrWav || !(await hasFfmpeg())) {
    return {
      buffer,
      format: formatForAudioFile(fileName),
      mimeType: mimeForAudioFile(fileName),
      converted: false,
    };
  }

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "tanzim-voice-"));
  const inPath = path.join(tmpDir, `in${ext}`);
  const outPath = path.join(tmpDir, "out.mp3");
  try {
    fs.writeFileSync(inPath, buffer);
    await execFileAsync(
      "ffmpeg",
      ["-y", "-i", inPath, "-ac", "1", "-ar", "16000", "-b:a", "48k", outPath],
      { timeout: 20000, windowsHide: true },
    );
    const convertedBuf = fs.readFileSync(outPath);
    return {
      buffer: convertedBuf,
      format: "mp3",
      mimeType: "audio/mpeg",
      converted: true,
    };
  } catch {
    return {
      buffer,
      format: formatForAudioFile(fileName),
      mimeType: mimeForAudioFile(fileName),
      converted: false,
    };
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}
