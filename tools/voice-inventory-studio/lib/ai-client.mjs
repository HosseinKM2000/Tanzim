import { prepareAudioPayload } from "./audio-utils.mjs";
import { normalizeAndMergeItems, normalizePersianText } from "./processor.mjs";

const SINGLE_STEP_SYSTEM_PROMPT = `شما متخصص انبارداری و ثبت موجودی فروشگاه‌های ایرانی (به‌ویژه لوازم یدکی، ابزار، پوشاک و پخش عمده) برای سامانه «تنظیم» هستید.
وظیفه شما شنیدن دقیق فایل‌های صوتی فارسی انبارگردانی و تبدیل آن‌ها به یک JSON ساختاریافته و تمیز است.

قوانین الزامی:
1. هر فایل صوتی به ترتیب زمانی شماره‌گذاری شده است (مثلاً [1] VOICE_...). ابتدا متن دقیق هر فایل را در فیلد transcripts برگردانید.
2. اصطلاحات تخصصی بازار ایران را دقیق بنویسید (مثلاً «خار رودری ۲۰۶ فوم‌دار»، «دیاق رادیات ۲۰۶ با لاستیک»، «بخار روغن XU7P»، «اورینگ ترموستات پژو»، «میکروسوئیچ سیم‌دار»).
3. اگر گوینده در یک وویس خودش را اصلاح کرد (مثل «۲۰ بسته... معذرت ۱۰ بسته»)، فقط عدد اصلاح‌شده نهایی (10) را ثبت کنید و در review_reasons توضیح کوتاه بنویسید.
4. اگر در وویس بعدی گفت «۵ بسته دیگه» یا «۵۰۰ عدد دیگه، جمعاً ۱۵۰۰ عدد» که ادامهٔ وویس قبلی است، آن را به عنوان ردیف جدید تکرار نکنید؛ مقدار را تجمیع کنید و نام هر دو فایل را در sources قرار دهید.
5. اگر در یک وویس دو سایز/مدل جدا گفته شد (مثل «بخار روغن ایکس‌یو‌پی ۵ عدد بزرگ، ۵ عدد کوچک»)، آن‌ها را به دو ردیف جداگانه تفکیک کنید.
6. واحد شمارش (بسته، عدد، کارتن، جعبه، دست، جفت، متر، کیلوگرم) را دقیق تشخیص دهید.
7. اگر قیمتی گفته نشد، sale_price و purchase_price را null بگذارید. هرگز قیمت یا کالای خیالی نسازید.
8. اگر ابتدای صدا بریده بود یا نام قطعه کمی مبهم بود، بهترین نام واقعی را بنویسید، needs_review را true بگذارید و دلیل را در review_reasons بنویسید.
9. فقط و فقط یک JSON معتبر با ساختار زیر برگردانید (بدون markdown اضافی):
{
  "transcripts": [
    { "file": "نام فایل", "text": "متن دقیق فارسی شنیده‌شده" }
  ],
  "items": [
    {
      "name": "نام دقیق کالا به فارسی استاندارد",
      "quantity": 10,
      "unit": "بسته",
      "sale_price": null,
      "purchase_price": null,
      "sources": ["نام فایل ۱"],
      "needs_review": false,
      "review_reasons": []
    }
  ]
}`;

const CONSOLIDATE_TEXT_PROMPT = `شما متخصص انبارداری فارسی برای سامانه «تنظیم» هستید.
فهرست زیر متن پیاده‌شدهٔ چند وویس انبارگردانی به ترتیب زمانی است.
آن‌ها را با رعایت دقیق قواعد زیر به یک JSON ساختاریافته تبدیل کنید:
1. اصلاحات شفاهی داخل یک وویس (مثل «۲۰ بسته، معذرت ۱۰ بسته») را اعمال کنید و فقط مقدار نهایی را ثبت کنید.
2. وویس‌های تکمیلی (مثل «۵ بسته دیگه» یا «۵۰۰ عدد دیگه جمعاً ۱۵۰۰») را با ردیف هم‌نام قبلی تجمیع کنید و همه فایل‌های منبع را در sources بیاورید.
3. وویس‌هایی که بیش از یک کالا/سایز دارند (مثل «۵ عدد بزرگ، ۵ عدد کوچک») را به ردیف‌های مجزا تفکیک کنید.
4. نام قطعات تخصصی را با نگارش استاندارد فارسی بنویسید، اعداد را انگلیسی و صحیح برگردانید، و هرگز قیمت یا کالایی که در متن نیست اختراع نکنید.
5. فقط یک JSON معتبر با ساختار زیر خروجی دهید:
{
  "items": [
    {
      "name": "نام کالا",
      "quantity": 10,
      "unit": "بسته",
      "sale_price": null,
      "purchase_price": null,
      "sources": ["VOICE_..."],
      "needs_review": false,
      "review_reasons": []
    }
  ]
}`;

export function extractJsonFromLlmReply(rawText) {
  const text = String(rawText || "").trim();
  if (!text) throw new Error("پاسخ مدل خالی بود.");
  const fenced = text.match(/```(?:json)?\s*([\s\S]*?)```/i);
  const candidate = fenced ? fenced[1].trim() : text;
  try {
    return JSON.parse(candidate);
  } catch {
    const start = candidate.indexOf("{");
    const end = candidate.lastIndexOf("}");
    if (start !== -1 && end > start) {
      return JSON.parse(candidate.slice(start, end + 1));
    }
    throw new Error("پاسخ مدل در قالب JSON معتبر نبود.");
  }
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
  if (!config.useLocalFallback && config.dongiLocalChatUrl) urls.push(config.dongiLocalChatUrl);
  return Array.from(new Set(urls.filter(Boolean)));
}

async function callDongiChat(config, messages, { maxTokens = 2800, timeoutMs = 90000, fetchImpl = fetch } = {}) {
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
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const resp = await fetchImpl(url, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${config.dongiToken}`,
          "Content-Type": "application/json",
        },
        body,
        signal: controller.signal,
      });
      const text = await resp.text();
      if (!resp.ok) {
        throw new Error(`خطای سرور DongiGPT (${resp.status}): ${text.slice(0, 260)}`);
      }
      const data = JSON.parse(text);
      const reply = extractChatReply(data);
      if (!reply) throw new Error("پاسخ متنی از DongiGPT دریافت نشد.");
      return String(reply);
    } catch (err) {
      lastError = err;
    } finally {
      clearTimeout(timer);
    }
  }
  throw lastError || new Error("اتصال به DongiGPT برقرار نشد.");
}

async function callDongiStt(config, fileObj, { timeoutMs = 60000, fetchImpl = fetch } = {}) {
  if (!config.dongiToken) throw new Error("توکن DongiGPT در تنظیمات وارد نشده است.");
  if (!config.dongiSttUrl) throw new Error("آدرس اندپوینت تبدیل صوت به متن (STT) تنظیم نشده است.");

  const prepared = await prepareAudioPayload(fileObj.buffer, fileObj.name, {
    convertToMp3: Boolean(config.convertAudioWithFfmpeg),
  });
  const form = new FormData();
  const outName = prepared.converted ? `${fileObj.name}.mp3` : fileObj.name;
  form.append("file", new Blob([prepared.buffer], { type: prepared.mimeType }), outName);
  form.append("language", "fa");
  if (config.dongiModel) form.append("model", config.dongiModel);

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const resp = await fetchImpl(config.dongiSttUrl, {
      method: "POST",
      headers: { Authorization: `Bearer ${config.dongiToken}` },
      body: form,
      signal: controller.signal,
    });
    const text = await resp.text();
    if (!resp.ok) {
      throw new Error(`خطای سرویس STT (${resp.status}): ${text.slice(0, 240)}`);
    }
    try {
      const parsed = JSON.parse(text);
      return normalizePersianText(parsed.text || parsed.transcript || parsed.result || parsed.markdown || "");
    } catch {
      return normalizePersianText(text);
    }
  } finally {
    clearTimeout(timer);
  }
}

async function callGeminiDirectAudioBatch(config, batchFiles, previousItemHint, { timeoutMs = 120000, fetchImpl = fetch } = {}) {
  if (!config.geminiApiKey) throw new Error("کلید API گوگل Gemini در تنظیمات وارد نشده است.");
  const model = config.geminiModel || "gemini-2.5-flash";
  const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent?key=${encodeURIComponent(config.geminiApiKey)}`;

  const parts = [
    {
      text:
        `صنف فروشگاه: ${config.industryContext || "عمومی"}\n` +
        (previousItemHint ? `آخرین کالای ثبت‌شده در دسته قبلی (برای تشخیص عبارات مثل «۵ بسته دیگه»): ${previousItemHint}\n` : "") +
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

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const resp = await fetchImpl(url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        systemInstruction: { parts: [{ text: SINGLE_STEP_SYSTEM_PROMPT }] },
        contents: [{ role: "user", parts }],
        generationConfig: {
          temperature: 0,
          responseMimeType: "application/json",
        },
      }),
      signal: controller.signal,
    });
    const text = await resp.text();
    if (!resp.ok) {
      throw new Error(`خطای Gemini API (${resp.status}): ${text.slice(0, 260)}`);
    }
    const data = JSON.parse(text);
    const reply = data?.candidates?.[0]?.content?.parts?.map((p) => p.text || "").join("\n") || "";
    return extractJsonFromLlmReply(reply);
  } finally {
    clearTimeout(timer);
  }
}

async function callDongiMultimodalBatch(config, batchFiles, previousItemHint, { fetchImpl = fetch } = {}) {
  const userContent = [
    {
      type: "text",
      text:
        `صنف فروشگاه: ${config.industryContext || "عمومی"}\n` +
        (previousItemHint ? `آخرین کالای ثبت‌شده در دسته قبلی (برای تشخیص ادامه مثل «۵ بسته دیگه»): ${previousItemHint}\n` : "") +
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

  const reply = await callDongiChat(
    config,
    [
      { role: "system", content: SINGLE_STEP_SYSTEM_PROMPT },
      { role: "user", content: userContent },
    ],
    { maxTokens: 3200, timeoutMs: 120000, fetchImpl },
  );
  return extractJsonFromLlmReply(reply);
}

export async function testProviderConnection(config, { fetchImpl = fetch } = {}) {
  if (config.provider === "gemini_direct") {
    if (!config.geminiApiKey) return { ok: false, message: "کلید Gemini API وارد نشده است." };
    const model = config.geminiModel || "gemini-2.5-flash";
    const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent?key=${encodeURIComponent(config.geminiApiKey)}`;
    const resp = await fetchImpl(url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        contents: [{ role: "user", parts: [{ text: "فقط کلمه OK را برگردان." }] }],
        generationConfig: { maxOutputTokens: 16, temperature: 0 },
      }),
    });
    if (!resp.ok) {
      const txt = await resp.text();
      return { ok: false, message: `خطای اتصال به Gemini (${resp.status}): ${txt.slice(0, 180)}` };
    }
    return { ok: true, message: `اتصال مستقیم به مدل ${model} با موفقیت برقرار شد.` };
  }

  try {
    const reply = await callDongiChat(
      config,
      [{ role: "user", content: "فقط کلمه OK را برگردان." }],
      { maxTokens: 16, timeoutMs: 15000, fetchImpl },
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
 * Orchestrates batch processing of voice files via DongiGPT (multimodal or STT+Chat) or direct Gemini.
 * Reports step progress via onProgress({ completed, total, message }).
 */
export async function processVoiceBatch(voiceFiles, config, { onProgress, fetchImpl = fetch } = {}) {
  if (!voiceFiles.length) throw new Error("هیچ فایل صوتی برای پردازش انتخاب نشده است.");

  const transcriptsByFile = new Map();
  const rawItems = [];
  const provider = config.provider || "dongi_multimodal";
  const batchSize = Math.max(1, Math.min(20, Number(config.batchSize) || 8));

  if (provider === "dongi_stt_chat") {
    const orderedTranscripts = [];
    for (let i = 0; i < voiceFiles.length; i += 1) {
      const fileObj = voiceFiles[i];
      onProgress?.({
        completed: i,
        total: voiceFiles.length + 1,
        message: `تبدیل صدا به متن (${i + 1} از ${voiceFiles.length}): ${fileObj.name}`,
      });
      const text = await callDongiStt(config, fileObj, { fetchImpl });
      transcriptsByFile.set(fileObj.name, text);
      orderedTranscripts.push({
        index: i + 1,
        file: fileObj.name,
        time: fileObj.recordedTime || "",
        text,
      });
    }

    onProgress?.({
      completed: voiceFiles.length,
      total: voiceFiles.length + 1,
      message: "تحلیل، تجمیع و ساختاردهی لیست کالاها با DongiGPT...",
    });

    const userText =
      `صنف فروشگاه: ${config.industryContext || "عمومی"}\n\n` +
      orderedTranscripts
        .map((t) => `[${t.index}] فایل: ${t.file}${t.time ? ` (${t.time})` : ""}\nمتن: ${t.text}`)
        .join("\n\n");

    const reply = await callDongiChat(
      config,
      [
        { role: "system", content: CONSOLIDATE_TEXT_PROMPT },
        { role: "user", content: userText },
      ],
      { maxTokens: 3200, timeoutMs: 90000, fetchImpl },
    );
    const parsed = extractJsonFromLlmReply(reply);
    for (const item of parsed.items || []) {
      const srcs = Array.isArray(item.sources) ? item.sources : [];
      rawItems.push({
        ...item,
        transcripts: srcs.map((s) => transcriptsByFile.get(s)).filter(Boolean),
      });
    }
  } else {
    let previousItemHint = "";
    const totalBatches = Math.ceil(voiceFiles.length / batchSize);
    for (let b = 0; b < totalBatches; b += 1) {
      const slice = voiceFiles.slice(b * batchSize, (b + 1) * batchSize);
      onProgress?.({
        completed: b * batchSize,
        total: voiceFiles.length,
        message: `پردازش صوتی دسته ${b + 1} از ${totalBatches} (${slice.length} فایل)...`,
      });

      const parsed =
        provider === "gemini_direct"
          ? await callGeminiDirectAudioBatch(config, slice, previousItemHint, { fetchImpl })
          : await callDongiMultimodalBatch(config, slice, previousItemHint, { fetchImpl });

      for (const tr of parsed.transcripts || []) {
        if (tr?.file) transcriptsByFile.set(String(tr.file), normalizePersianText(tr.text || ""));
      }
      const batchItems = Array.isArray(parsed.items) ? parsed.items : [];
      for (const item of batchItems) {
        const srcs = Array.isArray(item.sources) ? item.sources.map(String) : [];
        rawItems.push({
          ...item,
          sources: srcs,
          transcripts: srcs.map((s) => transcriptsByFile.get(s)).filter(Boolean),
        });
      }
      if (batchItems.length) {
        const last = batchItems[batchItems.length - 1];
        previousItemHint = `${last.name || ""} (${last.quantity || ""} ${last.unit || ""})`.trim();
      }
    }
  }

  onProgress?.({
    completed: voiceFiles.length,
    total: voiceFiles.length,
    message: "اعتبارسنجی نهایی و ادغام ردیف‌های هم‌نام...",
  });

  const items = normalizeAndMergeItems(rawItems, {
    unitPlacement: config.unitPlacement || "description",
  });

  const transcripts = voiceFiles.map((f) => ({
    id: f.id,
    name: f.name,
    text: transcriptsByFile.get(f.name) || "",
  }));

  return { items, transcripts };
}
