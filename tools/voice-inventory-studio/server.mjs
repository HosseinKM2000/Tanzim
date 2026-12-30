import { execFile } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { processVoiceBatch, testProviderConnection } from "./lib/ai-client.mjs";
import {
  extractVoiceTimestampSortKey,
  formatDisplayTimeFromFilename,
  hasFfmpeg,
  mimeForAudioFile,
  scanAudioFolder,
  SUPPORTED_AUDIO_EXTENSIONS,
} from "./lib/audio-utils.mjs";
import { loadConfig, redactConfigForClient, saveConfig } from "./lib/config-store.mjs";
import { buildMarkdownAuditReport, normalizeAndMergeItems, validateInventoryRow } from "./lib/processor.mjs";
import { buildTanzimCsvString, exportTanzimXlsxBytes, parseTanzimXlsxBuffer } from "./lib/xlsx-exporter.mjs";

const execFileAsync = promisify(execFile);

function resolveModuleDir() {
  try {
    if (typeof __dirname === "string") return __dirname;
    if (import.meta?.url) return path.dirname(fileURLToPath(import.meta.url));
  } catch {
    // Fallback when running as a Single Executable Application
  }
  return path.dirname(process.execPath);
}

const MODULE_DIR = resolveModuleDir();
const DEFAULT_REPO_ROOT = path.resolve(MODULE_DIR, "..", "..");

const STATIC_MIME = {
  ".html": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "application/javascript; charset=utf-8",
  ".svg": "image/svg+xml",
  ".woff2": "font/woff2",
  ".json": "application/json; charset=utf-8",
};

// Helper injected into Windows dialog scripts. The app window is an Edge process in the
// foreground, so a dialog spawned from this background Node process opens BEHIND Edge and
// the user thinks the picker never appeared. This watches the PowerShell UI thread for its
// native dialog (#32770) and brings it to the foreground as a topmost window.
const DIALOG_FOCUS_CS = `
using System;
using System.Text;
using System.Runtime.InteropServices;
public static class TanzimDialogFocus {
  [DllImport("user32.dll")] public static extern bool SetWindowPos(IntPtr hWnd, IntPtr hWndInsertAfter, int X, int Y, int cx, int cy, uint uFlags);
  [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr hWnd);
  [DllImport("user32.dll")] public static extern bool BringWindowToTop(IntPtr hWnd);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] public static extern int GetClassName(IntPtr hWnd, StringBuilder sb, int max);
  [DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr hWnd);
  [DllImport("kernel32.dll")] public static extern uint GetCurrentThreadId();
  public delegate bool EnumThreadDelegate(IntPtr hWnd, IntPtr lParam);
  [DllImport("user32.dll")] public static extern bool EnumThreadWindows(uint dwThreadId, EnumThreadDelegate lpfn, IntPtr lParam);

  public static void PromoteDialogWhenReady(uint threadId, int timeoutMs) {
    var thread = new System.Threading.Thread(() => {
      var sw = System.Diagnostics.Stopwatch.StartNew();
      while (sw.ElapsedMilliseconds < timeoutMs) {
        IntPtr found = IntPtr.Zero;
        EnumThreadWindows(threadId, (w, l) => {
          if (!IsWindowVisible(w)) return true;
          var sb = new StringBuilder(64);
          GetClassName(w, sb, 64);
          if (sb.ToString() == "#32770") { found = w; return false; }
          return true;
        }, IntPtr.Zero);
        if (found != IntPtr.Zero) {
          // HWND_TOPMOST = -1, SWP_NOSIZE | SWP_NOMOVE | SWP_SHOWWINDOW
          SetWindowPos(found, new IntPtr(-1), 0, 0, 0, 0, 0x0001 | 0x0002 | 0x0040);
          BringWindowToTop(found);
          SetForegroundWindow(found);
          SetWindowPos(found, new IntPtr(-1), 0, 0, 0, 0, 0x0001 | 0x0002 | 0x0040);
          return;
        }
        System.Threading.Thread.Sleep(100);
      }
    });
    thread.IsBackground = true;
    thread.Start();
  }
}
`;

function psQuote(value) {
  return `'${String(value ?? "").replace(/'/g, "''")}'`;
}

async function runWindowsDialog(bodyLines, { timeout = 300000 } = {}) {
  if (process.platform !== "win32") return null;
  // Pass the script as UTF-16LE base64 (-EncodedCommand) so Persian paths/messages never get
  // mangled by console code pages or command-line quoting.
  const script = [
    "[Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false)",
    "$ErrorActionPreference = 'Stop'",
    "Add-Type -AssemblyName System.Windows.Forms",
    "Add-Type -TypeDefinition @'",
    DIALOG_FOCUS_CS,
    "'@",
    ...bodyLines,
  ].join("\n");
  const encoded = Buffer.from(script, "utf16le").toString("base64");
  try {
    const { stdout } = await execFileAsync(
      "powershell.exe",
      ["-NoProfile", "-STA", "-ExecutionPolicy", "Bypass", "-EncodedCommand", encoded],
      { timeout, windowsHide: true },
    );
    const value = String(stdout || "").replace(/^\uFEFF/, "").trim();
    return value || null;
  } catch (err) {
    if (err && err.killed) {
      throw new Error("پنجره انتخاب فایل بیش از حد باز ماند و بسته شد. لطفاً دوباره تلاش کنید.");
    }
    const detail = String(err?.stderr || err?.message || "")
      .split(/\r?\n/)
      .map((line) => line.trim())
      .find(Boolean);
    throw new Error(
      `باز کردن پنجره انتخاب فایل ویندوز ممکن نشد.${detail ? ` (${detail.slice(0, 200)})` : ""}`,
    );
  }
}

async function pickFolderDialog(initialDir = "") {
  const lines = [
    "$d = New-Object System.Windows.Forms.FolderBrowserDialog",
    `$d.Description = ${psQuote("پوشه حاوی فایل‌های صوتی (وویس‌ها) را انتخاب کنید")}`,
    "$d.ShowNewFolderButton = $false",
  ];
  if (initialDir) {
    lines.push(
      `if (Test-Path -LiteralPath ${psQuote(initialDir)}) { $d.SelectedPath = ${psQuote(initialDir)} }`,
    );
  }
  lines.push(
    "[TanzimDialogFocus]::PromoteDialogWhenReady([TanzimDialogFocus]::GetCurrentThreadId(), 30000)",
    "$result = $d.ShowDialog()",
    "if ($result -eq [System.Windows.Forms.DialogResult]::OK -and $d.SelectedPath) { Write-Output $d.SelectedPath }",
  );
  return runWindowsDialog(lines);
}

async function saveExcelDialog(defaultFileName = "tanzim-voice-import.xlsx", initialDir = "") {
  const lines = [
    "$d = New-Object System.Windows.Forms.SaveFileDialog",
    `$d.Title = ${psQuote("ذخیره فایل اکسل ورود به تنظیم")}`,
    "$d.Filter = 'Excel Workbook (*.xlsx)|*.xlsx'",
    "$d.DefaultExt = 'xlsx'",
    `$d.FileName = ${psQuote(defaultFileName || "tanzim-voice-import.xlsx")}`,
  ];
  if (initialDir) {
    lines.push(
      `if (Test-Path -LiteralPath ${psQuote(initialDir)}) { $d.InitialDirectory = ${psQuote(initialDir)} }`,
    );
  }
  lines.push(
    "[TanzimDialogFocus]::PromoteDialogWhenReady([TanzimDialogFocus]::GetCurrentThreadId(), 30000)",
    "$result = $d.ShowDialog()",
    "if ($result -eq [System.Windows.Forms.DialogResult]::OK -and $d.FileName) { Write-Output $d.FileName }",
  );
  return runWindowsDialog(lines);
}

async function readJsonBody(req, maxBytes = 60 * 1024 * 1024) {
  const chunks = [];
  let total = 0;
  for await (const chunk of req) {
    total += chunk.length;
    if (total > maxBytes) throw new Error("حجم درخواست بیش از حد مجاز است.");
    chunks.push(chunk);
  }
  const raw = Buffer.concat(chunks).toString("utf8");
  return raw ? JSON.parse(raw) : {};
}

function sendJson(res, status, payload) {
  const body = JSON.stringify(payload);
  res.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store",
  });
  res.end(body);
}

function summarizeVoice(v) {
  return {
    id: v.id,
    name: v.name,
    size: v.size,
    mimeType: v.mimeType,
    recordedTime: v.recordedTime,
    sourceKind: v.sourceKind,
    transcript: v.transcript || "",
    status: v.status || "ready",
    error: v.error || null,
  };
}

export function createVoiceStudioServer({
  repoRoot = DEFAULT_REPO_ROOT,
  configPath,
  fetchImpl = null,
  embeddedAssets = null,
} = {}) {
  const voices = new Map();
  const jobs = new Map();
  let activeFolder = "";
  let folderDialogOpen = false;
  let saveDialogOpen = false;

  function sortedVoicesList() {
    return Array.from(voices.values()).sort((a, b) => a.sortKey.localeCompare(b.sortKey, "en"));
  }

  function addVoiceEntry({ name, buffer, fullPath = null, size, mtimeMs = Date.now(), sourceKind = "upload" }) {
    const id = crypto.randomUUID();
    const entry = {
      id,
      name,
      buffer: buffer || null,
      fullPath,
      size: size ?? (buffer ? buffer.length : 0),
      mtimeMs,
      mimeType: mimeForAudioFile(name),
      recordedTime: formatDisplayTimeFromFilename(name),
      sortKey: extractVoiceTimestampSortKey(name, mtimeMs),
      sourceKind,
      transcript: "",
      status: "ready",
    };
    voices.set(id, entry);
    return entry;
  }

  function readVoiceBuffer(entry) {
    if (entry.buffer) return entry.buffer;
    if (entry.fullPath && fs.existsSync(entry.fullPath)) {
      return fs.readFileSync(entry.fullPath);
    }
    throw new Error(`فایل صوتی یافت نشد: ${entry.name}`);
  }

  const server = http.createServer(async (req, res) => {
    try {
      const urlObj = new URL(req.url || "/", "http://127.0.0.1");
      const pathname = urlObj.pathname;
      if (req.method === "GET" && pathname === "/api/window") {
        if (!server.listenerCount("studioWindow")) {
          res.writeHead(204).end();
          return;
        }
        res.writeHead(200, { "Content-Type": "text/event-stream", "Cache-Control": "no-store" });
        res.write(": connected\n\n");
        server.emit("studioWindow", res);
        return;
      }

      // Static UI & local Vazirmatn font (supports embedded SEA assets OR disk files)
      if (req.method === "GET" && (pathname === "/" || pathname.startsWith("/ui/") || pathname === "/fonts/Vazirmatn-Variable.woff2")) {
        const assetKey = pathname === "/" ? "/ui/index.html" : pathname;
        const assetsMap = embeddedAssets || globalThis.__TANZIM_VOICE_ASSETS__;
        if (assetsMap && assetsMap[assetKey]) {
          const buf = Buffer.isBuffer(assetsMap[assetKey])
            ? assetsMap[assetKey]
            : Buffer.from(assetsMap[assetKey], "base64");
          const ext = path.extname(assetKey).toLowerCase();
          res.writeHead(200, {
            "Content-Type": STATIC_MIME[ext] || "application/octet-stream",
            "Content-Length": buf.length,
          });
          res.end(buf);
          return;
        }

        let filePath;
        if (pathname === "/fonts/Vazirmatn-Variable.woff2") {
          filePath = path.join(repoRoot, "public", "fonts", "vazirmatn", "Vazirmatn-Variable.woff2");
          if (!fs.existsSync(filePath)) {
            res.writeHead(404);
            res.end();
            return;
          }
        } else {
          const rel = pathname === "/" ? "index.html" : pathname.replace(/^\/ui\//, "");
          const safe = path.normalize(rel).replace(/^(\.\.[/\\])+/, "");
          filePath = path.join(MODULE_DIR, "ui", safe);
          if (!filePath.startsWith(path.join(MODULE_DIR, "ui")) || !fs.existsSync(filePath)) {
            res.writeHead(404);
            res.end("Not found");
            return;
          }
        }
        const ext = path.extname(filePath).toLowerCase();
        res.writeHead(200, { "Content-Type": STATIC_MIME[ext] || "application/octet-stream" });
        fs.createReadStream(filePath).pipe(res);
        return;
      }

      if (req.method === "GET" && pathname === "/api/bootstrap") {
        const cfg = loadConfig(repoRoot, configPath);
        const candidates = [
          cfg.lastFolder,
          path.join(repoRoot, "voices"),
          path.join(path.dirname(process.execPath), "voices"),
        ].filter(Boolean);
        const defaultVoicesDir = candidates.find((p) => fs.existsSync(p)) || "";
        sendJson(res, 200, {
          config: redactConfigForClient(cfg),
          ffmpegAvailable: await hasFfmpeg(),
          isWindows: process.platform === "win32",
          defaultVoicesDir,
          activeFolder,
          voices: sortedVoicesList().map(summarizeVoice),
        });
        return;
      }

      if (req.method === "POST" && pathname === "/api/config") {
        const body = await readJsonBody(req);
        const saved = saveConfig(body, repoRoot, configPath);
        sendJson(res, 200, { ok: true, config: redactConfigForClient(saved) });
        return;
      }

      if (req.method === "POST" && pathname === "/api/test-connection") {
        const body = await readJsonBody(req);
        const current = loadConfig(repoRoot, configPath);
        const candidate = {
          ...current,
          ...body,
          dongiToken: body.dongiToken === "__KEEP__" ? current.dongiToken : body.dongiToken ?? current.dongiToken,
          geminiApiKey: body.geminiApiKey === "__KEEP__" ? current.geminiApiKey : body.geminiApiKey ?? current.geminiApiKey,
        };
        const result = await testProviderConnection(candidate, { fetchImpl });
        sendJson(res, 200, result);
        return;
      }

      if (req.method === "POST" && pathname === "/api/dialog/folder") {
        if (folderDialogOpen) {
          sendJson(res, 200, { path: null, busy: true });
          return;
        }
        folderDialogOpen = true;
        try {
          const cfg = loadConfig(repoRoot, configPath);
          const appDir = globalThis.__TANZIM_VOICE_SEA__ ? path.dirname(process.execPath) : MODULE_DIR;
          const startDir = activeFolder || cfg.lastFolder || appDir;
          const selected = await pickFolderDialog(startDir);
          sendJson(res, 200, { path: selected });
        } finally {
          folderDialogOpen = false;
        }
        return;
      }

      if (req.method === "POST" && pathname === "/api/voices/load-folder") {
        const { folderPath, append = false } = await readJsonBody(req);
        const scanned = scanAudioFolder(folderPath);
        if (!append) voices.clear();
        activeFolder = folderPath;
        saveConfig({ lastFolder: folderPath }, repoRoot, configPath);
        for (const f of scanned) {
          addVoiceEntry({
            name: f.name,
            fullPath: f.fullPath,
            size: f.size,
            mtimeMs: f.mtimeMs,
            sourceKind: "folder",
          });
        }
        sendJson(res, 200, {
          ok: true,
          folderPath,
          voices: sortedVoicesList().map(summarizeVoice),
        });
        return;
      }

      if (req.method === "POST" && pathname === "/api/voices/upload") {
        const { files = [], append = true } = await readJsonBody(req, 120 * 1024 * 1024);
        if (!append) {
          voices.clear();
          activeFolder = "";
        }
        const added = [];
        for (const f of files) {
          const name = path.basename(String(f.name || `record_${Date.now()}.webm`));
          const ext = path.extname(name).toLowerCase();
          if (!SUPPORTED_AUDIO_EXTENSIONS.has(ext)) continue;
          const b64 = String(f.dataBase64 || "").split(",").pop();
          const buffer = Buffer.from(b64, "base64");
          const entry = addVoiceEntry({
            name,
            buffer,
            size: buffer.length,
            mtimeMs: Number(f.lastModified) || Date.now(),
            sourceKind: f.sourceKind || "upload",
          });
          added.push(summarizeVoice(entry));
        }
        sendJson(res, 200, {
          ok: true,
          addedCount: added.length,
          voices: sortedVoicesList().map(summarizeVoice),
        });
        return;
      }

      if (req.method === "DELETE" && pathname.startsWith("/api/voices/")) {
        const id = decodeURIComponent(pathname.slice("/api/voices/".length));
        if (id === "all") {
          voices.clear();
          activeFolder = "";
        } else {
          voices.delete(id);
        }
        sendJson(res, 200, { ok: true, voices: sortedVoicesList().map(summarizeVoice) });
        return;
      }

      if (req.method === "GET" && pathname.startsWith("/api/audio/")) {
        const id = decodeURIComponent(pathname.slice("/api/audio/".length));
        const entry = voices.get(id);
        if (!entry) {
          res.writeHead(404);
          res.end("Not found");
          return;
        }
        const buf = readVoiceBuffer(entry);
        res.writeHead(200, {
          "Content-Type": entry.mimeType,
          "Content-Length": buf.length,
          "Accept-Ranges": "bytes",
          "Cache-Control": "no-store",
        });
        res.end(buf);
        return;
      }

      if (req.method === "POST" && pathname === "/api/import/xlsx") {
        const { dataBase64, filePath } = await readJsonBody(req, 30 * 1024 * 1024);
        let buffer;
        if (filePath && fs.existsSync(filePath)) {
          buffer = fs.readFileSync(filePath);
        } else if (dataBase64) {
          buffer = Buffer.from(String(dataBase64).split(",").pop(), "base64");
        } else {
          sendJson(res, 400, { error: "فایلی برای خواندن ارسال نشد." });
          return;
        }
        const items = await parseTanzimXlsxBuffer(buffer);
        sendJson(res, 200, { ok: true, items });
        return;
      }

      if (req.method === "POST" && pathname === "/api/process") {
        const body = await readJsonBody(req);
        const cfg = loadConfig(repoRoot, configPath);
        const list = sortedVoicesList();
        const selectedIds = Array.isArray(body.voiceIds) && body.voiceIds.length ? new Set(body.voiceIds) : null;
        const targetVoices = selectedIds ? list.filter((v) => selectedIds.has(v.id)) : list;

        if (!targetVoices.length) {
          sendJson(res, 400, { error: "ابتدا حداقل یک فایل صوتی اضافه کنید." });
          return;
        }

        const jobId = crypto.randomUUID();
        const job = {
          id: jobId,
          status: "running",
          completed: 0,
          total: targetVoices.length,
          message: "آماده‌سازی فایل‌های صوتی...",
          result: null,
          error: null,
        };
        jobs.set(jobId, job);

        const preparedList = targetVoices.map((v) => ({
          id: v.id,
          name: v.name,
          recordedTime: v.recordedTime,
          buffer: readVoiceBuffer(v),
        }));

        (async () => {
          try {
            const result = await processVoiceBatch(preparedList, cfg, {
              fetchImpl,
              onProgress: (p) => {
                job.completed = p.completed;
                job.total = p.total;
                job.message = p.message;
              },
            });
            for (const tr of result.transcripts || []) {
              const v = voices.get(tr.id);
              if (v) {
                v.transcript = tr.text;
                v.error = tr.error || null;
                v.status = tr.error ? "error" : "done";
              }
            }
            job.status = "done";
            job.completed = job.total;
            const failCount = (result.failedFiles || []).length;
            job.message = failCount
              ? `تکمیل با هشدار: ${result.items.length} قلم کالا استخراج شد و ${failCount} وویس خطا داشت.`
              : `تکمیل شد: ${result.items.length} قلم کالا استخراج شد.`;
            job.result = {
              items: result.items,
              voices: sortedVoicesList().map(summarizeVoice),
              failedFiles: result.failedFiles || [],
              stats: result.stats || null,
            };
          } catch (err) {
            job.status = "error";
            job.error = err instanceof Error ? err.message : "خطا در پردازش صوتی";
            job.message = job.error;
          }
        })();

        sendJson(res, 202, { ok: true, jobId });
        return;
      }

      if (req.method === "GET" && pathname.startsWith("/api/jobs/")) {
        const jobId = decodeURIComponent(pathname.slice("/api/jobs/".length));
        const job = jobs.get(jobId);
        if (!job) {
          sendJson(res, 404, { error: "پردازش مورد نظر یافت نشد." });
          return;
        }
        sendJson(res, 200, job);
        return;
      }

      if (req.method === "POST" && pathname === "/api/items/merge") {
        const { items = [], unitPlacement = "description" } = await readJsonBody(req);
        const merged = normalizeAndMergeItems(items, { unitPlacement });
        sendJson(res, 200, { ok: true, items: merged });
        return;
      }

      if (req.method === "POST" && pathname === "/api/export/xlsx") {
        const { items = [], saveWithDialog = false, savePath = "", includeAuditAndCsv = true } = await readJsonBody(req);
        if (!Array.isArray(items) || !items.length) {
          sendJson(res, 400, { error: "هیچ ردیفی برای خروجی گرفتن وجود ندارد." });
          return;
        }
        const invalidRows = [];
        items.forEach((item, idx) => {
          const errs = validateInventoryRow(item);
          if (errs.length) invalidRows.push({ row: idx + 1, errors: errs });
        });
        if (invalidRows.length) {
          sendJson(res, 400, {
            error: `برخی ردیف‌ها خطای اعتبارسنجی دارند (ردیف ${invalidRows[0].row}: ${invalidRows[0].errors.join("، ")})`,
            invalidRows,
          });
          return;
        }

        const xlsxBuf = await exportTanzimXlsxBytes(items);

        if (saveWithDialog || savePath) {
          const cfg = loadConfig(repoRoot, configPath);
          const defaultDir = activeFolder || cfg.lastFolder || process.cwd();
          const stamp = new Date().toISOString().slice(0, 10);
          let targetPath = savePath;
          if (!targetPath) {
            if (saveDialogOpen) {
              sendJson(res, 200, { ok: false, busy: true });
              return;
            }
            saveDialogOpen = true;
            try {
              targetPath = await saveExcelDialog(`tanzim-voices-${stamp}.xlsx`, defaultDir);
            } finally {
              saveDialogOpen = false;
            }
          }
          if (!targetPath) {
            sendJson(res, 200, { ok: false, cancelled: true });
            return;
          }
          fs.writeFileSync(targetPath, xlsxBuf);
          const extraPaths = [];
          if (includeAuditAndCsv) {
            const baseNoExt = targetPath.replace(/\.xlsx$/i, "");
            const csvPath = `${baseNoExt}.csv`;
            const mdPath = `${baseNoExt}-audit.md`;
            fs.writeFileSync(csvPath, buildTanzimCsvString(items), "utf8");
            fs.writeFileSync(mdPath, buildMarkdownAuditReport(items, sortedVoicesList()), "utf8");
            extraPaths.push(csvPath, mdPath);
          }
          sendJson(res, 200, { ok: true, savedPath: targetPath, extraPaths });
          return;
        }

        res.writeHead(200, {
          "Content-Type": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
          "Content-Disposition": 'attachment; filename="tanzim-voice-import.xlsx"',
          "Content-Length": xlsxBuf.length,
        });
        res.end(xlsxBuf);
        return;
      }

      if (req.method === "POST" && pathname === "/api/shutdown") {
        sendJson(res, 200, { ok: true });
        setTimeout(() => process.exit(0), 150);
        return;
      }

      res.writeHead(404);
      res.end("Not found");
    } catch (err) {
      sendJson(res, 500, { error: err instanceof Error ? err.message : "خطای داخلی سرور" });
    }
  });

  server.hasActiveWork = () => folderDialogOpen || saveDialogOpen ||
    [...jobs.values()].some(job => job.status === "running");
  return server;
}

export function startDesktopApp({ embeddedAssets = null, noLaunch = false } = {}) {
  const requestedPort = Number(process.env.VOICE_STUDIO_PORT || 0);
  const server = createVoiceStudioServer({ embeddedAssets });

  server.listen(requestedPort, "127.0.0.1", () => {
    const addr = server.address();
    const port = typeof addr === "object" && addr ? addr.port : requestedPort;
    const url = `http://127.0.0.1:${port}/`;
    if (process.stdout?.writable) {
      console.log(`Tanzim Voice Inventory Studio listening on ${url}`);
    }

    if (!noLaunch && process.platform === "win32") {
      // Edge may hand the window to an existing process and exit immediately.
      let windows = 0;
      function closeWhenIdle() {
        if (windows) return;
        if (server.hasActiveWork()) {
          closeTimer = setTimeout(closeWhenIdle, 30000);
          return;
        }
        server.close();
      }
      let closeTimer = setTimeout(closeWhenIdle, 120000);
      server.on("studioWindow", response => {
        clearTimeout(closeTimer);
        windows++;
        const ping = setInterval(() => response.write(": ping\n\n"), 20000);
        response.once("close", () => {
          clearInterval(ping);
          if (--windows === 0) closeTimer = setTimeout(closeWhenIdle, 60000);
        });
      });
      const edgeCandidates = [
        "C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe",
        "C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe",
      ];
      const edgeExe = edgeCandidates.find((p) => fs.existsSync(p));
      const profileDir = path.join(
        process.env.LOCALAPPDATA || process.env.TEMP || MODULE_DIR,
        "TanzimVoiceStudio",
        "EdgeAppProfile",
      );
      fs.mkdirSync(profileDir, { recursive: true });
      if (edgeExe) {
        const child = execFile(
          edgeExe,
          [
            `--app=${url}`,
            `--user-data-dir=${profileDir}`,
            "--window-size=1360,860",
            "--no-first-run",
            "--disable-features=TranslateUI",
          ],
          (error) => { if (error && !windows) execFile("cmd.exe", ["/c", "start", "", url]); },
        );
        child.unref?.();
      } else {
        execFile("cmd.exe", ["/c", "start", "", url]);
      }
    }
  });
  return server;
}

const isDirectRun = (() => {
  try {
    if (globalThis.__TANZIM_VOICE_SEA__) return false;
    return Boolean(process.argv[1] && import.meta?.url && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url));
  } catch {
    return false;
  }
})();

if (isDirectRun) {
  startDesktopApp({ noLaunch: process.argv.includes("--no-launch") });
}
