import { prepareAudioPayload } from "./audio-utils.mjs";
import { httpRequest } from "./http-client.mjs";
import { parseLlmJsonReply, validateLlmBatchPayload } from "./json-repair.mjs";
import { normalizeAndMergeItems, normalizePersianText } from "./processor.mjs";

const SINGLE_STEP_SYSTEM_PROMPT = `شما متخصص انبارداری و ثبت موجودی فروشگاه‌های ایرانی (به‌ویژه لوازم یدکی، ابزار، پوشاک و پخش عمده) برای سامانه «تنظیم» هستید.
وظیفه شما شنیدن دقیق فایل‌های صوتی فارسی انبارگردانی و تبدیل آن‌ها به یک JSON کاملاً معتبر و فشرده است.

قوانین الزامی:
1. هر فایل صوتی به ترتیب زمانی شماره‌گذاری شده است (مثلاً [1] VOICE_...). متن دقیق هر فایل را در transcripts برگردانید.
2. اصطلاحات تخصصی بازار ایران را دقیق بنویسید (مثلاً «خار رودری ۲۰۶ فوم‌دار»، «دیاق رادیات ۲۰۶ با لاستیک»، «بخار روغن XU7P»، «اورینگ ترموستات پژو»، «میکروسوئیچ سیم‌دار»، «گیره کاپوت پژو»).
3. اگر گوینده در یک وویس خودش را اصلاح کرد (مثل «۲۰ بسته... معذرت ۱۰ بسته»)، فقط عدد اصلاح‌شده نهایی (10) را ثبت کنید و در review_reasons توضیح کوتاه بنویسید.
4. اگر در وویس بعدی گفت «۵ بسته دیگه» یا «۵۰۰ عدد دیگه، جمعاً ۱۵۰۰ عدد» که ادامهٔ وویس قبلی است، آن را به عنوان ردیف جدید تکرار نکنید؛ مقدار را تجمیع کنید و نام هر دو فایل را در sources قرار دهید.
5. اگر در یک وویس دو سایز/مدل جدا گفته شد (مثل «بخار روغن ایکس‌یو‌پی ۵ عدد بزرگ، ۵ عدد کوچک»)، آن‌ها را به دو ردیف جداگانه تفکیک کنید.
6. واحد شمارش (بسته، عدد، کارتن، جعبه، دست، جفت، متر، کیلوگرم) را دقیق تشخیص دهید.
7. اگر قیمتی گفته نشد، sale_price و purchase_price را null بگذارید. هرگز قیمت یا کالای خیالی نسازید.
8. اگر ابتدای صدا بریده بود یا نام قطعه کمی مبهم بود، بهترین نام واقعی را بنویسید، needs_review را true بگذارید و دلیل را در review_reasons بنویسید.
9. فقط یک JSON کاملاً استاندارد (RFC 8259) بدون هیچ متن اضافه یا markdown برگردانید و هرگز از گیومه دوتایی ("") داخل متن‌ها بدون escape استفاده نکنید:
{"transcripts":[{"file":"نام فایل","text":"متن دقیق"}],"items":[{"name":"نام کالا","quantity":10,"unit":"بسته","sale_price":null,"purchase_price":null,"sources":["نام فایل"],"needs_review":false,"review_reasons":[]}]}`;

const CONSOLIDATE_TEXT_PROMPT = `شما متخصص انبارداری فارسی برای سامانه «تنظیم» هستید.
فهرست زیر متن پیاده‌شدهٔ چند وویس انبارگردانی به ترتیب زمانی است (ممکن است متن خام برخی واژه‌های تخصصی را اشتباه تایپ کرده باشد؛ آن‌ها را بر اساس صنف فروشگاه اصلاح کنید).
آن‌ها را با رعایت دقیق قواعد زیر به یک JSON کاملاً معتبر (RFC 8259) تبدیل کنید:
1. اصلاحات شفاهی داخل یک وویس (مثل «۲۰ بسته، معذرت ۱۰ بسته») را اعمال کنید و فقط مقدار نهایی را ثبت کنید.
2. وویس‌های تکمیلی (مثل «۵ بسته دیگه» یا «۵۰۰ عدد دیگه جمعاً ۱۵۰۰») را با ردیف هم‌نام قبلی تجمیع کنید و همه فایل‌های منبع را در sources بیاورید.
3. وویس‌هایی که بیش از یک کالا/سایز دارند (مثل «۵ عدد بزرگ، ۵ عدد کوچک») را به ردیف‌های مجزا تفکیک کنید.
4. نام قطعات تخصصی را با نگارش استاندارد فارسی بنویسید، اعداد را انگلیسی و صحیح برگردانید، و هرگز قیمت یا کالایی که در متن نیست اختراع نکنید.
5. فقط یک JSON معتبر بدون متن اضافی برگردانید:
{"items":[{"name":"نام کالا","quantity":10,"unit":"بسته","sale_price":null,"purchase_price":null,"sources":["VOICE_..."],"needs_review":false,"review_reasons":[]}]}`;

const JSON_REPAIR_SYSTEM_PROMPT = `شما یک ابزار اصلاح سینتکس JSON هستید.
متن زیر یک خروجی JSON معیوب از استخراج اقلام انبار است. بدون تغییر دادن داده‌ها، نام کالاها یا اعداد، فقط خطاهای نگارشی JSON (کاما، براکت، آکولاد یا گیومه) را اصلاح کنید و صرفاً JSON معتبر برگردانید.`;

export function extractJsonFromLlmReply(rawText) {
  return parseLlmJsonReply(rawText).data;
}

function extractChatReply(data) {
  return (
    data?.reply ||
    data?.content ||
    data?.message?.content ||
    data?.choices?.[0]?.message?.content ||
    ""
  );
}

function dongiChatCandidates(config) {
  const urls = [];
  if (config.useLocalFallback && config.dongiLocalChatUrl) urls.push(config.dongiLocalChatUrl);
  if (config.dongiChatUrl) urls.push(config.dongiChatUrl);
  if (config.useLocalFallback === false && !config.dongiChatUrl && config.dongiLocalChatUrl) {
    urls.push(config.dongiLocalChatUrl);
  }
  return Array.from(new Set(urls.filter(Boolean)));
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function callDongiChat(config, messages, { maxTokens = 6000, timeoutMs = 120000, fetchImpl = null } = {}) {
  if (!config.dongiToken) {
    throw new Error("توکن DongiGPT در تنظیمات وارد نشده است.");
  }
  const urls = dongiChatCandidates(config);
  if (!urls.length) throw new Error("آدرس API چت DongiGPT تنظیم نشده است.");

  const body = JSON.stringify({
    model: config.dongiModel || "netarz-gemini-3.1-flash-lite",
    messages,
    temperature: 0,
    max_tokens: maxTokens,
  });

  let lastError = null;
  for (const url of urls) {
    try {
      const resp = await httpRequest(url, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${config.dongiToken}`,
          "Content-Type": "application/json",
        },
        body,
        timeoutMs,
        fetchImpl,
      });
      if (!resp.ok) {
        const err = new Error(`خطای سرور DongiGPT (${resp.status}): ${resp.text.slice(0, 260)}`);
        err.httpStatus = resp.status;
        throw err;
      }
      const data = JSON.parse(resp.text);
      const reply = extractChatReply(data);
      if (!reply) throw new Error("پاسخ متنی از DongiGPT دریافت نشد.");
      return String(reply);
    } catch (err) {
      lastError = err;
    }
  }
  throw lastError || new Error("اتصال به DongiGPT برقرار نشد.");
}

async function callDongiStt(config, fileObj, { timeoutMs = 60000, fetchImpl = null } = {}) {
  if (!config.dongiToken) throw new Error("توکن DongiGPT در تنظیمات وارد نشده است.");
  if (!config.dongiSttUrl) throw new Error("آدرس اندپوینت تبدیل صوت به متن (STT) تنظیم نشده است.");

  const prepared = await prepareAudioPayload(fileObj.buffer, fileObj.name, {
    convertToMp3: Boolean(config.convertAudioWithFfmpeg),
  });
  const outName = prepared.converted ? `${fileObj.name}.mp3` : fileObj.name;
  const resp = await httpRequest(config.dongiSttUrl, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${config.dongiToken}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      file_base64: prepared.buffer.toString("base64"),
      filename: outName,
      mime: prepared.mimeType,
      language: "fa",
    }),
    timeoutMs,
    fetchImpl,
  });
  if (!resp.ok) {
    throw new Error(`خطای سرویس STT (${resp.status}): ${resp.text.slice(0, 240)}`);
  }
  try {
    const parsed = JSON.parse(resp.text);
    return normalizePersianText(parsed.text || parsed.transcript || parsed.result || parsed.markdown || "");
  } catch {
    return normalizePersianText(resp.text);
  }
}

async function callGeminiDirectAudioBatch(config, batchFiles, previousItemHint, { timeoutMs = 120000, fetchImpl = null, strictHint = false } = {}) {
  if (!config.geminiApiKey) throw new Error("کلید API گوگل Gemini در تنظیمات وارد نشده است.");
  const model = config.geminiModel || "gemini-2.5-flash";
  const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent?key=${encodeURIComponent(config.geminiApiKey)}`;

  const parts = [
    {
      text:
        `صنف فروشگاه: ${config.industryContext || "عمومی"}\n` +
        (previousItemHint ? `آخرین کالای ثبت‌شده در دسته قبلی (برای تشخیص عبارات مثل «۵ بسته دیگه»): ${previousItemHint}\n` : "") +
        (strictHint ? "توجه: پاسخ قبلی خطای JSON داشت. این بار فقط JSON کاملاً استاندارد، فشرده و بدون خطای نگارشی برگردانید.\n" : "") +
        "فایل‌های صوتی زیر را به ترتیب گوش دهید و JSON استاندارد برگردانید:",
    },
  ];

  for (let i = 0; i < batchFiles.length; i += 1) {
    const f = batchFiles[i];
    const prepared = await prepareAudioPayload(f.buffer, f.name, { convertToMp3: false });
    parts.push({ text: `[${i + 1}] نام فایل: ${f.name}${f.recordedTime ? ` (زمان: ${f.recordedTime})` : ""}` });
    parts.push({
      inlineData: {
        mimeType: prepared.mimeType,
        data: prepared.buffer.toString("base64"),
      },
    });
  }

  const resp = await httpRequest(url, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      systemInstruction: { parts: [{ text: SINGLE_STEP_SYSTEM_PROMPT }] },
      contents: [{ role: "user", parts }],
      generationConfig: {
        temperature: 0,
        maxOutputTokens: 6000,
        responseMimeType: "application/json",
      },
    }),
    timeoutMs,
    fetchImpl,
  });
  if (!resp.ok) {
    const err = new Error(`خطای Gemini API (${resp.status}): ${resp.text.slice(0, 260)}`);
    err.httpStatus = resp.status;
    throw err;
  }
  const data = JSON.parse(resp.text);
  return data?.candidates?.[0]?.content?.parts?.map((p) => p.text || "").join("\n") || "";
}

async function callDongiMultimodalBatchRaw(config, batchFiles, previousItemHint, { fetchImpl = null, strictHint = false } = {}) {
  const userContent = [
    {
      type: "text",
      text:
        `صنف فروشگاه: ${config.industryContext || "عمومی"}\n` +
        (previousItemHint ? `آخرین کالای ثبت‌شده در دسته قبلی (برای تشخیص ادامه مثل «۵ بسته دیگه»): ${previousItemHint}\n` : "") +
        (strictHint ? "توجه: پاسخ قبلی خطای نگارشی JSON داشت. لطفاً این بار فقط JSON کاملاً استاندارد و بدون خطای کاما/براکت برگردانید.\n" : "") +
        "لطفاً وویس‌های زیر را به ترتیب گوش دهید، متن هر کدام را بنویسید و لیست تجمیع‌شده و دقیق اقلام انبار را در قالب JSON برگردانید:",
    },
  ];

  for (let i = 0; i < batchFiles.length; i += 1) {
    const f = batchFiles[i];
    const prepared = await prepareAudioPayload(f.buffer, f.name, {
      convertToMp3: Boolean(config.convertAudioWithFfmpeg),
    });
    userContent.push({
      type: "text",
      text: `[${i + 1}] فایل: ${f.name}${f.recordedTime ? ` (ساعت ${f.recordedTime})` : ""}`,
    });
    userContent.push({
      type: "input_audio",
      input_audio: {
        data: prepared.buffer.toString("base64"),
        format: prepared.format,
      },
    });
  }

  return callDongiChat(
    config,
    [
      { role: "system", content: SINGLE_STEP_SYSTEM_PROMPT },
      { role: "user", content: userContent },
    ],
    { maxTokens: 6000, timeoutMs: 120000, fetchImpl },
  );
}

/**
 * Attempts a fast text-only LLM repair for malformed non-truncated JSON on DongiGPT.
 */
async function tryLlmJsonRepair(config, brokenReply, { fetchImpl = null } = {}) {
  if (config.provider === "gemini_direct" || !config.dongiToken) return null;
  try {
    const fixed = await callDongiChat(
      config,
      [
        { role: "system", content: JSON_REPAIR_SYSTEM_PROMPT },
        { role: "user", content: String(brokenReply || "").slice(0, 14000) },
      ],
      { maxTokens: 6000, timeoutMs: 45000, fetchImpl },
    );
    return parseLlmJsonReply(fixed).data;
  } catch {
    return null;
  }
}

export async function testProviderConnection(config, { fetchImpl = null } = {}) {
  if (config.provider === "gemini_direct") {
    if (!config.geminiApiKey) return { ok: false, message: "کلید Gemini API وارد نشده است." };
    const model = config.geminiModel || "gemini-2.5-flash";
    const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent?key=${encodeURIComponent(config.geminiApiKey)}`;
    const resp = await httpRequest(url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        contents: [{ role: "user", parts: [{ text: "فقط کلمه OK را برگردان." }] }],
        generationConfig: { maxOutputTokens: 16, temperature: 0 },
      }),
      timeoutMs: 20000,
      fetchImpl,
    });
    if (!resp.ok) {
      return { ok: false, message: `خطای اتصال به Gemini (${resp.status}): ${resp.text.slice(0, 180)}` };
    }
    return { ok: true, message: `اتصال مستقیم به مدل ${model} با موفقیت برقرار شد.` };
  }

  try {
    const reply = await callDongiChat(
      config,
      [{ role: "user", content: "فقط کلمه OK را برگردان." }],
      { maxTokens: 16, timeoutMs: 20000, fetchImpl },
    );
    return {
      ok: true,
      message: `اتصال به DongiGPT (${config.dongiModel}) برقرار شد. پاسخ: ${reply.slice(0, 40)}`,
    };
  } catch (err) {
    return { ok: false, message: err instanceof Error ? err.message : "خطا در برقراری ارتباط با DongiGPT" };
  }
}

/**
 * Executes a single multimodal batch with:
 * 1. Deterministic JSON syntax repair & structural validation
 * 2. Automatic retry on syntax/validation/transient errors
 * 3. Recursive binary halving when a multi-file batch fails or truncates
 * 4. Fault isolation on single-file failures so no other items are ever lost
 */
async function executeAdaptiveAudioSlice(
  slice,
  config,
  state,
  { provider, onProgress, fetchImpl = null, retryDelayMs = 400 },
) {
  const maxAttempts = slice.length === 1 ? 3 : 2;
  let lastError = null;
  let lastRawReply = "";

  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
    if (attempt > 1) {
      state.stats.retries += 1;
      onProgress?.({
        completed: state.processedCount,
        total: state.totalCount,
        message: `تلاش مجدد (${attempt} از ${maxAttempts}) برای ${slice.length} فایل صوتی...`,
      });
      if (retryDelayMs > 0) await sleep(retryDelayMs * attempt);
    }

    try {
      const rawReply =
        provider === "gemini_direct"
          ? await callGeminiDirectAudioBatch(config, slice, state.previousItemHint, {
              fetchImpl,
              strictHint: attempt > 1,
            })
          : await callDongiMultimodalBatchRaw(config, slice, state.previousItemHint, {
              fetchImpl,
              strictHint: attempt > 1,
            });
      lastRawReply = rawReply;

      const { data: parsed, repaired } = parseLlmJsonReply(rawReply);
      const validation = validateLlmBatchPayload(parsed, {
        expectedFiles: slice.map((f) => f.name),
        requireTranscripts: true,
      });

      if (!validation.valid) {
        const err = new Error(`پاسخ ساختار معتبر نداشت: ${validation.issues.join("؛ ")}`);
        err.code = "SCHEMA_INVALID";
        throw err;
      }

      if (repaired) state.stats.repairedJsonCount += 1;
      ingestBatchResult(parsed, slice, state);
      return;
    } catch (err) {
      lastError = err;
      // Auth/config errors should fail fast without splitting
      if (err?.httpStatus === 401 || err?.httpStatus === 403) {
        throw err;
      }
      // If output was truncated on a multi-file batch, splitting immediately is smarter than retrying the same oversized batch
      if (err?.code === "TRUNCATED_JSON" && slice.length > 1) {
        break;
      }
    }
  }

  // Before splitting a small/single batch, if it was non-truncated malformed JSON, try one LLM syntax repair pass
  if (lastRawReply && lastError?.code === "INVALID_JSON" && slice.length <= 3) {
    const llmFixed = await tryLlmJsonRepair(config, lastRawReply, { fetchImpl });
    if (llmFixed) {
      const validation = validateLlmBatchPayload(llmFixed, {
        expectedFiles: slice.map((f) => f.name),
        requireTranscripts: false,
      });
      if (validation.valid) {
        state.stats.repairedJsonCount += 1;
        ingestBatchResult(llmFixed, slice, state);
        return;
      }
    }
  }

  // Adaptive recursive split: halve the failed batch so no items are lost
  if (slice.length > 1) {
    state.stats.splits += 1;
    const mid = Math.ceil(slice.length / 2);
    const left = slice.slice(0, mid);
    const right = slice.slice(mid);
    onProgress?.({
      completed: state.processedCount,
      total: state.totalCount,
      message: `پاسخ دسته ${slice.length}تایی ناقص بود؛ تقسیم خودکار به ۲ دسته (${left.length} و ${right.length} فایل)...`,
    });
    await executeAdaptiveAudioSlice(left, config, state, { provider, onProgress, fetchImpl, retryDelayMs });
    await executeAdaptiveAudioSlice(right, config, state, { provider, onProgress, fetchImpl, retryDelayMs });
    return;
  }

  // Single-file failure: isolate without aborting the remaining voices
  const failedFile = slice[0];
  state.processedCount += 1;
  state.failedFiles.push({
    id: failedFile.id,
    name: failedFile.name,
    error: lastError instanceof Error ? lastError.message : "خطا در پردازش این فایل صوتی",
  });
}

function ingestBatchResult(parsed, slice, state) {
  for (const tr of parsed.transcripts || []) {
    if (tr?.file) state.transcriptsByFile.set(String(tr.file), normalizePersianText(tr.text || ""));
  }
  const batchItems = Array.isArray(parsed.items) ? parsed.items : [];
  for (const item of batchItems) {
    const srcs = Array.isArray(item.sources) && item.sources.length
      ? item.sources.map(String)
      : slice.length === 1
        ? [slice[0].name]
        : [];
    state.rawItems.push({
      ...item,
      sources: srcs,
      transcripts: srcs.map((s) => state.transcriptsByFile.get(s)).filter(Boolean),
    });
  }
  if (batchItems.length) {
    const last = batchItems[batchItems.length - 1];
    state.previousItemHint = `${last.name || ""} (${last.quantity || ""} ${last.unit || ""})`.trim();
  }
  state.processedCount += slice.length;
}

async function consolidateTranscriptsAdaptive(orderedTranscripts, config, state, { onProgress, fetchImpl = null, retryDelayMs = 400 }) {
  const maxAttempts = orderedTranscripts.length === 1 ? 3 : 2;
  let lastError = null;
  let lastRawReply = "";

  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
    if (attempt > 1) {
      state.stats.retries += 1;
      if (retryDelayMs > 0) await sleep(retryDelayMs * attempt);
    }
    try {
      const userText =
        `صنف فروشگاه: ${config.industryContext || "عمومی"}\n` +
        (state.previousItemHint ? `آخرین کالای ثبت‌شده دسته قبلی: ${state.previousItemHint}\n` : "") +
        (attempt > 1 ? "پاسخ قبلی خطای JSON داشت؛ فقط JSON استاندارد برگردانید.\n\n" : "\n") +
        orderedTranscripts
          .map((t) => `[${t.index}] فایل: ${t.file}${t.time ? ` (${t.time})` : ""}\nمتن: ${t.text}`)
          .join("\n\n");

      const rawReply = await callDongiChat(
        config,
        [
          { role: "system", content: CONSOLIDATE_TEXT_PROMPT },
          { role: "user", content: userText },
        ],
        { maxTokens: 6000, timeoutMs: 120000, fetchImpl },
      );
      lastRawReply = rawReply;

      const { data: parsed, repaired } = parseLlmJsonReply(rawReply);
      const validation = validateLlmBatchPayload(parsed, { requireTranscripts: false });
      if (!validation.valid) {
        const err = new Error(`پاسخ ساختار معتبر نداشت: ${validation.issues.join("؛ ")}`);
        err.code = "SCHEMA_INVALID";
        throw err;
      }

      if (repaired) state.stats.repairedJsonCount += 1;
      for (const item of parsed.items || []) {
        const srcs = Array.isArray(item.sources) ? item.sources : [];
        state.rawItems.push({
          ...item,
          transcripts: srcs.map((s) => state.transcriptsByFile.get(s)).filter(Boolean),
        });
      }
      if ((parsed.items || []).length) {
        const last = parsed.items[parsed.items.length - 1];
        state.previousItemHint = `${last.name || ""} (${last.quantity || ""} ${last.unit || ""})`.trim();
      }
      return;
    } catch (err) {
      lastError = err;
      if (err?.httpStatus === 401 || err?.httpStatus === 403) throw err;
      if (err?.code === "TRUNCATED_JSON" && orderedTranscripts.length > 1) break;
    }
  }

  if (lastRawReply && lastError?.code === "INVALID_JSON" && orderedTranscripts.length <= 4) {
    const fixed = await tryLlmJsonRepair(config, lastRawReply, { fetchImpl });
    if (fixed && validateLlmBatchPayload(fixed, { requireTranscripts: false }).valid) {
      state.stats.repairedJsonCount += 1;
      for (const item of fixed.items || []) {
        const srcs = Array.isArray(item.sources) ? item.sources : [];
        state.rawItems.push({
          ...item,
          transcripts: srcs.map((s) => state.transcriptsByFile.get(s)).filter(Boolean),
        });
      }
      return;
    }
  }

  if (orderedTranscripts.length > 1) {
    state.stats.splits += 1;
    const mid = Math.ceil(orderedTranscripts.length / 2);
    onProgress?.({
      completed: state.totalCount - 1,
      total: state.totalCount,
      message: `تقسیم خودکار متن‌ها به ۲ دسته (${mid} و ${orderedTranscripts.length - mid}) برای جلوگیری از خطای JSON...`,
    });
    await consolidateTranscriptsAdaptive(orderedTranscripts.slice(0, mid), config, state, { onProgress, fetchImpl, retryDelayMs });
    await consolidateTranscriptsAdaptive(orderedTranscripts.slice(mid), config, state, { onProgress, fetchImpl, retryDelayMs });
    return;
  }

  const single = orderedTranscripts[0];
  state.failedFiles.push({
    id: single.id,
    name: single.file,
    error: lastError instanceof Error ? lastError.message : "خطا در ساختاردهی متن وویس",
  });
}

export async function processVoiceBatch(voiceFiles, config, { onProgress, fetchImpl = null, retryDelayMs = 400 } = {}) {
  if (!voiceFiles.length) throw new Error("هیچ فایل صوتی برای پردازش انتخاب نشده است.");

  const provider = config.provider || "dongi_multimodal";
  const batchSize = Math.max(1, Math.min(12, Number(config.batchSize) || 4));
  const state = {
    transcriptsByFile: new Map(),
    rawItems: [],
    failedFiles: [],
    previousItemHint: "",
    processedCount: 0,
    totalCount: provider === "dongi_stt_chat" ? voiceFiles.length + 1 : voiceFiles.length,
    stats: { retries: 0, splits: 0, repairedJsonCount: 0 },
  };

  if (provider === "dongi_stt_chat") {
    const orderedTranscripts = [];
    for (let i = 0; i < voiceFiles.length; i += 1) {
      const fileObj = voiceFiles[i];
      onProgress?.({
        completed: i,
        total: state.totalCount,
        message: `تبدیل صدا به متن (${i + 1} از ${voiceFiles.length}): ${fileObj.name}`,
      });
      let text = null;
      let sttErr = null;
      for (let attempt = 1; attempt <= 2; attempt += 1) {
        try {
          text = await callDongiStt(config, fileObj, { fetchImpl });
          break;
        } catch (err) {
          sttErr = err;
          if (err?.httpStatus === 401 || err?.httpStatus === 403) throw err;
          if (attempt < 2 && retryDelayMs > 0) await sleep(retryDelayMs);
        }
      }
      if (text === null) {
        state.failedFiles.push({
          id: fileObj.id,
          name: fileObj.name,
          error: sttErr instanceof Error ? sttErr.message : "خطا در تبدیل صوت به متن",
        });
        continue;
      }
      state.transcriptsByFile.set(fileObj.name, text);
      orderedTranscripts.push({
        id: fileObj.id,
        index: i + 1,
        file: fileObj.name,
        time: fileObj.recordedTime || "",
        text,
      });
    }

    if (orderedTranscripts.length) {
      onProgress?.({
        completed: voiceFiles.length,
        total: state.totalCount,
        message: "تحلیل، تجمیع و ساختاردهی لیست کالاها با DongiGPT...",
      });
      await consolidateTranscriptsAdaptive(orderedTranscripts, config, state, { onProgress, fetchImpl, retryDelayMs });
    }
  } else {
    const totalBatches = Math.ceil(voiceFiles.length / batchSize);
    for (let b = 0; b < totalBatches; b += 1) {
      const slice = voiceFiles.slice(b * batchSize, (b + 1) * batchSize);
      onProgress?.({
        completed: state.processedCount,
        total: state.totalCount,
        message: `پردازش صوتی دسته ${b + 1} از ${totalBatches} (${slice.length} فایل)...`,
      });

      await executeAdaptiveAudioSlice(slice, config, state, {
        provider,
        onProgress,
        fetchImpl,
        retryDelayMs,
      });
    }
  }

  onProgress?.({
    completed: state.totalCount,
    total: state.totalCount,
    message: "اعتبارسنجی نهایی و ادغام ردیف‌های هم‌نام...",
  });

  if (state.rawItems.length === 0 && state.failedFiles.length === voiceFiles.length) {
    throw new Error(`پردازش همه فایل‌ها ناموفق بود. اولین خطا: ${state.failedFiles[0]?.error || "خطای نامشخص"}`);
  }

  const items = normalizeAndMergeItems(state.rawItems, {
    unitPlacement: config.unitPlacement || "description",
  });

  const failedById = new Map(state.failedFiles.map((f) => [f.id, f.error]));
  const transcripts = voiceFiles.map((f) => ({
    id: f.id,
    name: f.name,
    text: state.transcriptsByFile.get(f.name) || "",
    error: failedById.get(f.id) || null,
  }));

  return {
    items,
    transcripts,
    failedFiles: state.failedFiles,
    stats: {
      totalVoices: voiceFiles.length,
      succeededVoices: voiceFiles.length - state.failedFiles.length,
      failedVoices: state.failedFiles.length,
      ...state.stats,
    },
  };
}
