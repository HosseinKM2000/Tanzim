const state = {
  config: null,
  isWindows: true,
  defaultVoicesDir: "",
  activeFolder: "",
  voices: [],
  items: [],
  activeVoiceId: null,
  highlightedVoiceName: null,
  processing: false,
  pickingFolder: false,
  recording: false,
  mediaRecorder: null,
  recordedChunks: [],
};

const $ = (id) => document.getElementById(id);

function faNum(n) {
  return Number(n || 0).toLocaleString("fa-IR");
}

function showBanner(text, { tone = "info", progress = null, actionLabel = "", onAction = null } = {}) {
  const banner = $("statusBanner");
  banner.classList.remove("hidden", "is-error", "is-warn");
  if (tone === "error") banner.classList.add("is-error");
  if (tone === "warn") banner.classList.add("is-warn");
  $("statusBannerText").textContent = text;

  const track = $("progressTrack");
  if (progress !== null) {
    track.classList.remove("hidden");
    $("progressFill").style.width = `${Math.max(4, Math.min(100, Math.round(progress)))}%`;
  } else {
    track.classList.add("hidden");
  }

  const actionBtn = $("btnBannerAction");
  if (actionLabel && onAction) {
    actionBtn.textContent = actionLabel;
    actionBtn.classList.remove("hidden");
    actionBtn.onclick = onAction;
  } else {
    actionBtn.classList.add("hidden");
    actionBtn.onclick = null;
  }
}

function hideBanner() {
  $("statusBanner").classList.add("hidden");
}

const studioWindow = new EventSource("/api/window");

async function api(url, options = {}) {
  let resp;
  try {
    resp = await fetch(url, {
      headers: { "Content-Type": "application/json", ...(options.headers || {}) },
      ...options,
    });
  } catch {
    throw new Error('ارتباط با برنامه روی ویندوز قطع شده است. فایل اجرایی را دوباره باز کنید و از پنجره جدید استفاده کنید.');
  }
  const ct = resp.headers.get("content-type") || "";
  if (ct.includes("application/json")) {
    const data = await resp.json();
    if (!resp.ok) throw new Error(data.error || "خطا در ارتباط با سرور محلی");
    return data;
  }
  if (!resp.ok) throw new Error("خطا در عملیات سرور");
  return resp;
}

function validateRowClient(row) {
  const errs = [];
  const name = String(row.name || "").trim();
  if (!name) errs.push("نام محصول خالی است");
  if (name.length > 200) errs.push("نام بیش از ۲۰۰ کاراکتر است");
  const qty = Number(row.quantity);
  if (!Number.isInteger(qty) || qty < 0) errs.push("تعداد نامعتبر است");
  for (const [k, label] of [
    ["salePrice", "قیمت فروش"],
    ["purchasePrice", "قیمت خرید"],
  ]) {
    if (row[k] !== null && row[k] !== "" && row[k] !== undefined) {
      const n = Number(row[k]);
      if (!Number.isInteger(n) || n < 0) errs.push(`${label} نامعتبر است`);
    }
  }
  return errs;
}

function updateProviderBadge() {
  const cfg = state.config;
  if (!cfg) return;
  const label =
    cfg.provider === "gemini_direct"
      ? `Gemini (${cfg.geminiModel})`
      : cfg.provider === "dongi_stt_chat"
        ? `DongiGPT STT + ${cfg.dongiModel}`
        : `DongiGPT (${cfg.dongiModel})`;
  $("providerBadge").textContent = label;
}

function renderVoices() {
  const list = $("voiceList");
  const count = state.voices.length;
  $("voiceCountLabel").textContent = `${faNum(count)} فایل آماده`;
  $("btnClearVoices").disabled = count === 0 || state.processing;
  $("btnProcess").disabled = count === 0 || state.processing;

  const folderBar = $("folderPathBar");
  if (state.activeFolder) {
    folderBar.textContent = state.activeFolder;
    folderBar.classList.remove("hidden");
  } else {
    folderBar.classList.add("hidden");
  }

  if (!count) {
    list.innerHTML = `
      <div class="empty-queue">
        <div class="empty-icon" aria-hidden="true">
          <svg viewBox="0 0 24 24" width="28" height="28" fill="none" stroke="currentColor" stroke-width="1.6">
            <path d="M12 3a3 3 0 0 0-3 3v6a3 3 0 0 0 6 0V6a3 3 0 0 0-3-3Z" />
            <path d="M19 10v2a7 7 0 0 1-14 0v-2" />
            <line x1="12" y1="19" x2="12" y2="22" />
          </svg>
        </div>
        <p class="empty-title">فایل‌های صوتی را اینجا رها کنید</p>
        <p class="empty-desc">پشتیبانی از OGG، M4A، MP3، WAV و ضبط مستقیم میکروفون</p>
        <button id="btnEmptyPickFolder" class="btn btn-secondary btn-sm" type="button">انتخاب پوشه از ویندوز</button>
      </div>`;
    $("btnEmptyPickFolder")?.addEventListener("click", () => $("btnPickFolder").click());
    $("playerDock").classList.add("hidden");
    return;
  }

  list.innerHTML = "";
  for (const v of state.voices) {
    const el = document.createElement("div");
    el.className =
      "voice-item" +
      (v.id === state.activeVoiceId ? " is-active" : "") +
      (v.status === "error" ? " is-error" : "");
    el.innerHTML = `
      <div class="voice-item-top">
        <button class="voice-play-btn" type="button" title="پخش صدا" aria-label="پخش">▶</button>
        <span class="voice-name" dir="ltr" title="${v.name}">${v.name}</span>
        ${v.recordedTime ? `<span class="voice-time">${v.recordedTime}</span>` : ""}
        <button class="voice-remove" type="button" title="حذف از صف" aria-label="حذف">×</button>
      </div>
      ${v.error ? `<div class="voice-error-preview">خطا: ${escapeHtml(v.error)}</div>` : v.transcript ? `<div class="voice-transcript-preview">${escapeHtml(v.transcript)}</div>` : ""}
    `;

    el.addEventListener("click", (e) => {
      if (e.target.closest(".voice-remove")) return;
      selectAndPlayVoice(v, Boolean(e.target.closest(".voice-play-btn")));
    });

    el.querySelector(".voice-remove").addEventListener("click", async (e) => {
      e.stopPropagation();
      const res = await api(`/api/voices/${encodeURIComponent(v.id)}`, { method: "DELETE" });
      state.voices = res.voices;
      if (state.activeVoiceId === v.id) {
        state.activeVoiceId = null;
        $("playerDock").classList.add("hidden");
      }
      renderVoices();
    });

    list.appendChild(el);
  }
}

function selectAndPlayVoice(voice, autoPlay = true) {
  state.activeVoiceId = voice.id;
  state.highlightedVoiceName = voice.name;
  $("playerDock").classList.remove("hidden");
  $("playerTitle").textContent = voice.name;
  $("playerTranscript").textContent = voice.transcript || "برای مشاهده متن، پردازش را اجرا کنید.";
  const player = $("audioPlayer");
  player.src = `/api/audio/${encodeURIComponent(voice.id)}`;
  if (autoPlay) player.play().catch(() => {});
  renderVoices();
  renderGrid();
}

function escapeHtml(str) {
  return String(str ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function renderGrid() {
  const tbody = $("inventoryBody");
  const query = ($("searchInput").value || "").trim().toLowerCase();
  const onlyReview = $("chkOnlyReview").checked;

  let totalQty = 0;
  let reviewCount = 0;
  let errorCount = 0;

  for (const item of state.items) {
    item.errors = validateRowClient(item);
    totalQty += Number(item.quantity) || 0;
    if (item.needsReview) reviewCount += 1;
    if (item.errors.length) errorCount += 1;
  }

  $("statTotalRows").textContent = faNum(state.items.length);
  $("statTotalQty").textContent = faNum(totalQty);
  $("statReviewRows").textContent = faNum(reviewCount);
  $("statErrorRows").textContent = faNum(errorCount);
  $("btnExportXlsx").disabled = state.items.length === 0 || errorCount > 0;
  $("btnMergeDuplicates").disabled = state.items.length < 2;

  const filtered = state.items.filter((item) => {
    if (onlyReview && !item.needsReview && !item.errors.length) return false;
    if (query) {
      const hay = `${item.name} ${item.description} ${item.note} ${(item.sources || []).join(" ")}`.toLowerCase();
      if (!hay.includes(query)) return false;
    }
    return true;
  });

  if (!filtered.length) {
    tbody.innerHTML = `
      <tr class="empty-table-row">
        <td colspan="9">
          <div class="empty-grid-state">
            <p>${state.items.length ? "ردیفی با این فیلتر پیدا نشد." : "هنوز کالایی استخراج نشده است."}</p>
            <span>${state.items.length ? "عبارت جستجو یا فیلتر بررسی را تغییر دهید." : "پوشه وویس‌ها را انتخاب کنید و «پردازش وویس‌ها» را بزنید، یا فایل اکسل آماده را باز کنید."}</span>
          </div>
        </td>
      </tr>`;
    return;
  }

  tbody.innerHTML = "";
  filtered.forEach((item, visibleIndex) => {
    const tr = document.createElement("tr");
    const isHighlighted =
      state.highlightedVoiceName &&
      Array.isArray(item.sources) &&
      item.sources.includes(state.highlightedVoiceName);

    if (item.errors.length) tr.classList.add("row-error");
    else if (item.needsReview) tr.classList.add("row-review");
    if (isHighlighted) tr.classList.add("row-highlighted");

    const statusHtml = item.errors.length
      ? `<span class="status-badge badge-err">${escapeHtml(item.errors.join("؛ "))}</span>`
      : item.needsReview
        ? `<span class="status-badge badge-warn">${escapeHtml((item.reviewReasons || ["نیازمند بررسی"]).join("؛ "))}</span>`
        : `<span class="status-badge badge-ok">آماده ثبت</span>`;

    const sourcesText = (item.sources || []).join(" + ");

    tr.innerHTML = `
      <td class="col-idx">${faNum(visibleIndex + 1)}</td>
      <td><input class="cell-input" data-field="name" value="${escapeHtml(item.name)}" /></td>
      <td><input class="cell-input cell-num" data-field="quantity" type="number" min="0" step="1" value="${item.quantity ?? 0}" /></td>
      <td><input class="cell-input" data-field="unit" value="${escapeHtml(item.unit || "عدد")}" /></td>
      <td><input class="cell-input cell-num" data-field="salePrice" type="number" min="0" step="1" placeholder="—" value="${item.salePrice ?? ""}" /></td>
      <td><input class="cell-input cell-num" data-field="purchasePrice" type="number" min="0" step="1" placeholder="—" value="${item.purchasePrice ?? ""}" /></td>
      <td><input class="cell-input" data-field="description" value="${escapeHtml(item.description || "")}" /></td>
      <td>
        ${statusHtml}
        ${sourcesText ? `<div class="source-chip">${escapeHtml(sourcesText)}</div>` : ""}
      </td>
      <td class="col-del"><button class="row-del-btn" type="button" title="حذف ردیف">×</button></td>
    `;

    tr.querySelectorAll(".cell-input").forEach((input) => {
      input.addEventListener("change", () => {
        const field = input.dataset.field;
        if (field === "quantity") {
          item.quantity = input.value === "" ? 0 : parseInt(input.value, 10);
        } else if (field === "salePrice" || field === "purchasePrice") {
          item[field] = input.value === "" ? null : parseInt(input.value, 10);
        } else {
          item[field] = input.value.trim();
          if (field === "unit" && /^واحد\s*:/.test(item.description || "")) {
            item.description = `واحد: ${item.unit}`;
          }
        }
        item.needsReview = false;
        renderGrid();
      });
    });

    tr.querySelector(".row-del-btn").addEventListener("click", () => {
      state.items = state.items.filter((x) => x.id !== item.id);
      renderGrid();
    });

    tbody.appendChild(tr);
  });
}

async function loadFolder(folderPath) {
  if (!folderPath) return;
  try {
    const res = await api("/api/voices/load-folder", {
      method: "POST",
      body: JSON.stringify({ folderPath }),
    });
    state.activeFolder = res.folderPath;
    state.voices = res.voices;
    state.activeVoiceId = null;
    renderVoices();
    if (res.voices.length) {
      showBanner(`${faNum(res.voices.length)} فایل صوتی از پوشه (و زیرپوشه‌ها) بارگذاری شد.`);
    } else {
      showBanner(
        "در پوشه انتخاب‌شده هیچ فایل صوتی پشتیبانی‌شده‌ای پیدا نشد. فرمت‌های قابل قبول: OGG، OPUS، MP3، WAV، M4A، AAC، WEBM، FLAC",
        { tone: "warn" },
      );
    }
  } catch (err) {
    showBanner(err.message, { tone: "error" });
  }
}

async function handlePickFolder() {
  if (state.pickingFolder) return;
  state.pickingFolder = true;
  showBanner("پنجره انتخاب پوشه در ویندوز باز شد؛ پوشه حاوی وویس‌ها را انتخاب کنید...");
  try {
    const res = await api("/api/dialog/folder", { method: "POST", body: "{}" });
    if (res.busy) return;
    if (!res.path) {
      hideBanner();
      return;
    }
    showBanner("در حال خواندن فایل‌های صوتی پوشه...");
    await loadFolder(res.path);
  } catch (err) {
    showBanner(err.message, { tone: "error" });
  } finally {
    state.pickingFolder = false;
  }
}

function fileToBase64(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result || ""));
    reader.onerror = () => reject(new Error(`خطا در خواندن فایل ${file.name}`));
    reader.readAsDataURL(file);
  });
}

const AUDIO_FILE_RE = /\.(ogg|opus|mp3|wav|m4a|aac|webm|flac)$/i;
const UPLOAD_CHUNK_BYTES = 25 * 1024 * 1024;

async function uploadAudioFiles(fileList, { sourceKind = "upload" } = {}) {
  const files = Array.from(fileList || []).filter((f) => AUDIO_FILE_RE.test(f.name || ""));
  if (!files.length) {
    showBanner("فایل صوتی پشتیبانی‌شده‌ای انتخاب نشد. فرمت‌های قابل قبول: OGG، OPUS، MP3، WAV، M4A، AAC، WEBM، FLAC", {
      tone: "warn",
    });
    return;
  }
  showBanner(`در حال افزودن ${faNum(files.length)} فایل صوتی...`);
  try {
    let addedTotal = 0;
    let payload = [];
    let chunkBytes = 0;

    const flushChunk = async () => {
      if (!payload.length) return;
      const res = await api("/api/voices/upload", {
        method: "POST",
        body: JSON.stringify({ files: payload, append: sourceKind !== "folder" || addedTotal > 0 }),
      });
      if (sourceKind === "folder") state.activeFolder = files[0].webkitRelativePath.split("/")[0];
      addedTotal += res.addedCount || 0;
      state.voices = res.voices;
      payload = [];
      chunkBytes = 0;
      renderVoices();
    };

    for (const f of files) {
      const dataBase64 = await fileToBase64(f);
      payload.push({
        name: f.name,
        lastModified: f.lastModified,
        dataBase64,
        sourceKind,
      });
      chunkBytes += f.size || 0;
      if (chunkBytes >= UPLOAD_CHUNK_BYTES) await flushChunk();
    }
    await flushChunk();

    if (addedTotal) {
      showBanner(`${faNum(addedTotal)} فایل صوتی به صف اضافه شد.`);
    } else {
      showBanner("هیچ فایل صوتی جدیدی اضافه نشد.", { tone: "warn" });
    }
  } catch (err) {
    showBanner(err.message, { tone: "error" });
  }
}

async function collectDroppedAudioFiles(dataTransfer) {
  const items = Array.from(dataTransfer?.items || []);
  const entries = items
    .map((item) => (typeof item.webkitGetAsEntry === "function" ? item.webkitGetAsEntry() : null))
    .filter(Boolean);
  if (!entries.length) {
    return Array.from(dataTransfer?.files || []).filter((f) => AUDIO_FILE_RE.test(f.name || ""));
  }

  const out = [];
  const readEntry = async (entry) => {
    if (entry.isFile) {
      const file = await new Promise((resolve, reject) => entry.file(resolve, reject));
      if (AUDIO_FILE_RE.test(file.name || "")) out.push(file);
      return;
    }
    if (entry.isDirectory) {
      const reader = entry.createReader();
      while (true) {
        const batch = await new Promise((resolve, reject) => reader.readEntries(resolve, reject));
        if (!batch.length) break;
        for (const child of batch) await readEntry(child);
      }
    }
  };
  for (const entry of entries) await readEntry(entry);
  return out;
}

async function handleToggleRecording() {
  if (state.recording && state.mediaRecorder) {
    state.mediaRecorder.stop();
    return;
  }
  try {
    const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
    state.recordedChunks = [];
    const mimeType = MediaRecorder.isTypeSupported("audio/webm;codecs=opus")
      ? "audio/webm;codecs=opus"
      : "audio/webm";
    const recorder = new MediaRecorder(stream, { mimeType });
    state.mediaRecorder = recorder;
    state.recording = true;
    $("btnRecord").classList.add("btn-recording");
    $("btnRecordLabel").textContent = "توقف ضبط";
    showBanner("در حال ضبط صدا... نام کالا و تعداد را بگویید و سپس توقف ضبط را بزنید.", { tone: "warn" });

    recorder.ondataavailable = (ev) => {
      if (ev.data && ev.data.size > 0) state.recordedChunks.push(ev.data);
    };
    recorder.onstop = async () => {
      stream.getTracks().forEach((t) => t.stop());
      state.recording = false;
      $("btnRecord").classList.remove("btn-recording");
      $("btnRecordLabel").textContent = "ضبط صدا";
      const blob = new Blob(state.recordedChunks, { type: "audio/webm" });
      const now = new Date();
      const pad = (n) => String(n).padStart(2, "0");
      const name = `VOICE_${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}_${pad(now.getHours())}${pad(now.getMinutes())}${pad(now.getSeconds())}.webm`;
      const dataBase64 = await fileToBase64(new File([blob], name, { type: "audio/webm" }));
      const res = await api("/api/voices/upload", {
        method: "POST",
        body: JSON.stringify({
          files: [{ name, lastModified: Date.now(), dataBase64, sourceKind: "record" }],
          append: true,
        }),
      });
      state.voices = res.voices;
      renderVoices();
      showBanner(`وویس جدید (${name}) ضبط و به صف اضافه شد.`);
    };
    recorder.start();
  } catch (err) {
    showBanner(`دسترسی به میکروفون ممکن نشد: ${err.message}`, { tone: "error" });
  }
}

async function handleProcessVoices() {
  if (!state.voices.length || state.processing) return;
  const cfg = state.config;
  const missingCred =
    cfg?.provider === "gemini_direct" ? !cfg.hasGeminiApiKey : !cfg?.hasDongiToken;
  if (missingCred) {
    showBanner("برای پردازش وویس‌ها ابتدا توکن DongiGPT یا کلید Gemini را در تنظیمات وارد کنید.", {
      tone: "warn",
      actionLabel: "باز کردن تنظیمات",
      onAction: openSettingsModal,
    });
    return;
  }

  state.processing = true;
  renderVoices();
  showBanner("ارسال وویس‌ها برای پردازش هوش مصنوعی...", { progress: 6 });

  try {
    const start = await api("/api/process", { method: "POST", body: JSON.stringify({}) });
    const jobId = start.jobId;

    while (true) {
      await new Promise((r) => setTimeout(r, 700));
      const job = await api(`/api/jobs/${encodeURIComponent(jobId)}`);
      const pct = job.total ? (job.completed / job.total) * 100 : 15;
      if (job.status === "running") {
        showBanner(job.message || "در حال پردازش...", { progress: pct });
        continue;
      }
      if (job.status === "error") {
        throw new Error(job.error || "پردازش صوتی ناموفق بود");
      }
      if (job.status === "done") {
        state.items = job.result.items || [];
        state.voices = job.result.voices || state.voices;
        const failedFiles = job.result.failedFiles || [];
        const stats = job.result.stats || {};
        renderVoices();
        renderGrid();
        const extraNotes = [];
        if (stats.repairedJsonCount) extraNotes.push(`${faNum(stats.repairedJsonCount)} پاسخ اصلاح خودکار شد`);
        if (stats.splits) extraNotes.push(`${faNum(stats.splits)} تقسیم دسته خودکار`);
        const suffix = extraNotes.length ? ` (${extraNotes.join("، ")})` : "";
        if (failedFiles.length) {
          showBanner(
            `پردازش با هشدار انجام شد: ${faNum(state.items.length)} کالا استخراج شد اما ${faNum(failedFiles.length)} وویس ناموفق بود و در صف مشخص شده است.${suffix}`,
            { tone: "warn" },
          );
        } else {
          showBanner(
            `پردازش کامل شد: ${faNum(state.items.length)} قلم کالا از ${faNum(state.voices.length)} وویس آماده شد.${suffix}`,
          );
        }
        break;
      }
    }
  } catch (err) {
    showBanner(err.message, {
      tone: "error",
      actionLabel: "بررسی تنظیمات",
      onAction: openSettingsModal,
    });
  } finally {
    state.processing = false;
    renderVoices();
  }
}

async function handleExportXlsx() {
  if (!state.items.length) return;
  try {
    const includeAuditAndCsv = $("chkIncludeAudit").checked;
    if (state.isWindows) {
      const res = await api("/api/export/xlsx", {
        method: "POST",
        body: JSON.stringify({
          items: state.items,
          saveWithDialog: true,
          includeAuditAndCsv,
        }),
      });
      if (res.cancelled || res.busy) return;
      showBanner(`فایل اکسل آماده ورود به تنظیم ذخیره شد: ${res.savedPath}`);
    } else {
      const resp = await api("/api/export/xlsx", {
        method: "POST",
        body: JSON.stringify({ items: state.items, saveWithDialog: false }),
      });
      const blob = await resp.blob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = "tanzim-voice-import.xlsx";
      a.click();
      URL.revokeObjectURL(url);
      showBanner("فایل اکسل آماده ورود به تنظیم دانلود شد.");
    }
  } catch (err) {
    showBanner(err.message, { tone: "error" });
  }
}

function toggleProviderFields() {
  const provider = $("cfgProvider").value;
  $("dongiFields").classList.toggle("hidden", provider === "gemini_direct");
  $("geminiFields").classList.toggle("hidden", provider !== "gemini_direct");
  $("sttUrlRow").classList.toggle("hidden", provider !== "dongi_stt_chat");
}

function openSettingsModal() {
  const cfg = state.config || {};
  $("cfgProvider").value = cfg.provider || "dongi_multimodal";
  $("cfgDongiToken").value = cfg.hasDongiToken ? "__KEEP__" : "";
  $("cfgDongiModel").value = cfg.dongiModel || "netarz-gemini-3.1-flash-lite";
  $("cfgDongiChatUrl").value = cfg.dongiChatUrl || "";
  $("cfgDongiSttUrl").value = cfg.dongiSttUrl || "";
  $("cfgUseLocal").checked = Boolean(cfg.useLocalFallback);
  $("cfgConvertFfmpeg").checked = cfg.convertAudioWithFfmpeg !== false;
  $("cfgBatchSize").value = cfg.batchSize || 4;
  $("cfgGeminiKey").value = cfg.hasGeminiApiKey ? "__KEEP__" : "";
  $("cfgGeminiModel").value = cfg.geminiModel || "gemini-2.5-flash";
  $("cfgIndustry").value = cfg.industryContext || "";
  $("cfgUnitPlacement").value = cfg.unitPlacement || "description";
  $("testResultBox").classList.add("hidden");
  toggleProviderFields();
  $("settingsModal").classList.remove("hidden");
}

function closeSettingsModal() {
  $("settingsModal").classList.add("hidden");
}

function collectSettingsFromForm() {
  return {
    provider: $("cfgProvider").value,
    dongiToken: $("cfgDongiToken").value.trim(),
    dongiModel: $("cfgDongiModel").value.trim(),
    dongiChatUrl: $("cfgDongiChatUrl").value.trim(),
    dongiSttUrl: $("cfgDongiSttUrl").value.trim(),
    useLocalFallback: $("cfgUseLocal").checked,
    convertAudioWithFfmpeg: $("cfgConvertFfmpeg").checked,
    batchSize: Number($("cfgBatchSize").value) || 4,
    geminiApiKey: $("cfgGeminiKey").value.trim(),
    geminiModel: $("cfgGeminiModel").value.trim(),
    industryContext: $("cfgIndustry").value.trim(),
    unitPlacement: $("cfgUnitPlacement").value,
  };
}

async function init() {
  const boot = await api("/api/bootstrap");
  state.config = boot.config;
  state.isWindows = boot.isWindows;
  state.defaultVoicesDir = boot.defaultVoicesDir || "";
  state.activeFolder = boot.activeFolder || "";
  state.voices = boot.voices || [];

  updateProviderBadge();
  $("ffmpegStatus").textContent = boot.ffmpegAvailable
    ? "FFmpeg فعال (تبدیل خودکار صوت)"
    : "FFmpeg نصب نیست (ارسال مستقیم فایل اصلی)";

  if (state.defaultVoicesDir) {
    const btn = $("btnLoadDefaultVoices");
    btn.classList.remove("hidden");
    btn.addEventListener("click", () => loadFolder(state.defaultVoicesDir));
  }

  renderVoices();
  renderGrid();

  // Bind command bar actions
  $("btnPickFolder").addEventListener("click", () => {
    if ("webkitdirectory" in $("folderInput")) $("folderInput").click();
    else handlePickFolder();
  });
  $("folderInput").addEventListener("change", (event) => {
    const files = Array.from(event.target.files);
    event.target.value = "";
    if (files.length) uploadAudioFiles(files, { sourceKind: "folder" });
  });
  $("btnAddFiles").addEventListener("click", () => $("fileInput").click());
  $("fileInput").addEventListener("change", (e) => {
    uploadAudioFiles(e.target.files);
    e.target.value = "";
  });
  $("btnRecord").addEventListener("click", handleToggleRecording);
  $("btnOpenXlsx").addEventListener("click", () => $("xlsxInput").click());
  $("xlsxInput").addEventListener("change", async (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    try {
      const dataBase64 = await fileToBase64(file);
      const res = await api("/api/import/xlsx", {
        method: "POST",
        body: JSON.stringify({ dataBase64 }),
      });
      state.items = res.items;
      renderGrid();
      showBanner(`${faNum(res.items.length)} ردیف از فایل اکسل «${file.name}» بارگذاری شد.`);
    } catch (err) {
      showBanner(err.message, { tone: "error" });
    }
    e.target.value = "";
  });

  $("btnClearVoices").addEventListener("click", async () => {
    const res = await api("/api/voices/all", { method: "DELETE" });
    state.voices = res.voices;
    state.activeFolder = "";
    state.activeVoiceId = null;
    renderVoices();
  });

  $("btnProcess").addEventListener("click", handleProcessVoices);
  $("btnExportXlsx").addEventListener("click", handleExportXlsx);
  $("btnBannerClose").addEventListener("click", hideBanner);

  // Grid controls
  $("searchInput").addEventListener("input", renderGrid);
  $("chkOnlyReview").addEventListener("change", renderGrid);
  $("btnAddRow").addEventListener("click", () => {
    state.items.push({
      id: `manual_${Date.now()}`,
      name: "",
      sku: "",
      quantity: 1,
      unit: "بسته",
      salePrice: null,
      purchasePrice: null,
      description: "واحد: بسته",
      note: "",
      barcode: "",
      sources: [],
      transcripts: [],
      needsReview: false,
      reviewReasons: [],
      errors: [],
    });
    renderGrid();
  });

  $("btnMergeDuplicates").addEventListener("click", async () => {
    const res = await api("/api/items/merge", {
      method: "POST",
      body: JSON.stringify({
        items: state.items,
        unitPlacement: state.config?.unitPlacement || "description",
      }),
    });
    const before = state.items.length;
    state.items = res.items;
    renderGrid();
    showBanner(
      before === state.items.length
        ? "ردیف هم‌نام تکراری وجود نداشت."
        : `${faNum(before - state.items.length)} ردیف تکراری ادغام شد.`,
    );
  });

  // Drag & Drop audio onto voice pane
  const dropZone = $("voiceDropZone");
  ["dragenter", "dragover"].forEach((evt) =>
    dropZone.addEventListener(evt, (e) => {
      e.preventDefault();
      dropZone.classList.add("drag-over");
    }),
  );
  ["dragleave", "drop"].forEach((evt) =>
    dropZone.addEventListener(evt, (e) => {
      e.preventDefault();
      dropZone.classList.remove("drag-over");
    }),
  );
  dropZone.addEventListener("drop", async (e) => {
    try {
      const dropped = await collectDroppedAudioFiles(e.dataTransfer);
      if (!dropped.length) {
        showBanner("در فایل‌ها یا پوشه رهاشده هیچ فایل صوتی پشتیبانی‌شده‌ای پیدا نشد.", { tone: "warn" });
        return;
      }
      uploadAudioFiles(dropped, { sourceKind: "upload" });
    } catch (err) {
      showBanner(`خواندن فایل‌های رهاشده ممکن نشد: ${err.message}`, { tone: "error" });
    }
  });

  // Settings Modal
  $("btnSettings").addEventListener("click", openSettingsModal);
  $("btnCloseSettings").addEventListener("click", closeSettingsModal);
  $("btnCancelSettings").addEventListener("click", closeSettingsModal);
  $("cfgProvider").addEventListener("change", toggleProviderFields);

  $("btnTestConn").addEventListener("click", async () => {
    const box = $("testResultBox");
    box.className = "test-result";
    box.textContent = "در حال تست اتصال...";
    box.classList.remove("hidden");
    try {
      const res = await api("/api/test-connection", {
        method: "POST",
        body: JSON.stringify(collectSettingsFromForm()),
      });
      box.classList.add(res.ok ? "ok" : "err");
      box.textContent = res.message;
    } catch (err) {
      box.classList.add("err");
      box.textContent = err.message;
    }
  });

  $("settingsForm").addEventListener("submit", async (e) => {
    e.preventDefault();
    try {
      const res = await api("/api/config", {
        method: "POST",
        body: JSON.stringify(collectSettingsFromForm()),
      });
      state.config = res.config;
      updateProviderBadge();
      closeSettingsModal();
      showBanner("تنظیمات ذخیره شد.");
    } catch (error) {
      const box = $("testResultBox");
      box.className = "test-result err";
      box.textContent = error.message;
    }
  });
}

init().catch((err) => showBanner(err.message, { tone: "error" }));
