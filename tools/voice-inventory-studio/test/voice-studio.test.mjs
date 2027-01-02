import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { processVoiceBatch } from "../lib/ai-client.mjs";
import { extractVoiceTimestampSortKey, scanAudioFolder } from "../lib/audio-utils.mjs";
import { parseLlmJsonReply, validateLlmBatchPayload } from "../lib/json-repair.mjs";
import { IMPORT_HEADERS, normalizeAndMergeItems } from "../lib/processor.mjs";
import { buildTanzimCsvString, exportTanzimXlsxBytes, parseTanzimXlsxBuffer } from "../lib/xlsx-exporter.mjs";
import { createVoiceStudioServer } from "../server.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, "..", "..", "..");

test("extractVoiceTimestampSortKey sorts WhatsApp/Telegram voice names chronologically", () => {
  const a = extractVoiceTimestampSortKey("VOICE_20261203_162406_309.ogg", 999);
  const b = extractVoiceTimestampSortKey("VOICE_20261203_162413_122.ogg", 100);
  assert.ok(a < b);
});

test("scanAudioFolder finds supported audio files recursively and ignores other files", () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "tanzim-vs-scan-"));
  try {
    fs.mkdirSync(path.join(tmpDir, "export", "voice_messages"), { recursive: true });
    fs.writeFileSync(path.join(tmpDir, "VOICE_20261203_162132_631.ogg"), Buffer.from("a"));
    fs.writeFileSync(path.join(tmpDir, "export", "note.mp3"), Buffer.from("b"));
    fs.writeFileSync(path.join(tmpDir, "export", "voice_messages", "PTT-20261203-WA0001.opus"), Buffer.from("c"));
    fs.writeFileSync(path.join(tmpDir, "export", "readme.txt"), "ignore me");
    fs.writeFileSync(path.join(tmpDir, ".hidden.ogg"), Buffer.from("d"));

    const files = scanAudioFolder(tmpDir);
    assert.deepEqual(
      files.map((f) => f.name).sort(),
      ["PTT-20261203-WA0001.opus", "VOICE_20261203_162132_631.ogg", "note.mp3"],
    );
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test("normalizeAndMergeItems merges duplicate Persian names and normalizes Arabic glyphs", () => {
  const merged = normalizeAndMergeItems([
    { name: "اورينگ ترموستات پژو", quantity: "۵", unit: "بسته", sources: ["v1.ogg"] },
    { name: "اورینگ ترموستات پژو", quantity: 5, unit: "بسته", sources: ["v2.ogg"] },
    { name: "بخار روغن XU7P بزرگ", quantity: 5, unit: "عدد", sources: ["v3.ogg"] },
  ]);

  assert.equal(merged.length, 2);
  assert.equal(merged[0].name, "اورینگ ترموستات پژو");
  assert.equal(merged[0].quantity, 10);
  assert.deepEqual(merged[0].sources, ["v1.ogg", "v2.ogg"]);
  assert.equal(merged[0].description, "واحد: بسته");
  assert.equal(merged[0].needsReview, true);
  assert.equal(merged[1].quantity, 5);
  assert.equal(merged[1].description, "واحد: عدد");
});

test("exportTanzimXlsxBytes round-trips with exact Tanzim headers and CSV output", async () => {
  const items = normalizeAndMergeItems([
    { name: "خار رودری ۲۰۶ کرم", quantity: 10, unit: "بسته", salePrice: 120000 },
    { name: "هواگیری ترموستات پلاستیکی", quantity: 2000, unit: "عدد" },
  ]);

  const xlsxBuf = await exportTanzimXlsxBytes(items, repoRoot);
  assert.ok(xlsxBuf.length > 500);

  const parsed = await parseTanzimXlsxBuffer(xlsxBuf, repoRoot);
  assert.equal(parsed.length, 2);
  assert.equal(parsed[0].name, "خار رودری ۲۰۶ کرم");
  assert.equal(parsed[0].quantity, 10);
  assert.equal(parsed[0].salePrice, 120000);
  assert.equal(parsed[0].description, "واحد: بسته");
  assert.equal(parsed[1].quantity, 2000);

  const csv = buildTanzimCsvString(items);
  assert.ok(csv.startsWith("\uFEFF" + IMPORT_HEADERS.join(",")));
});

test("processVoiceBatch works with DongiGPT multimodal chat gateway", async () => {
  const calls = [];
  const mockFetch = async (url, init) => {
    calls.push({ url, headers: init.headers, body: JSON.parse(init.body) });
    return new Response(
      JSON.stringify({
        reply: JSON.stringify({
          transcripts: [
            { file: "VOICE_20261203_162447_303.ogg", text: "خار رودری ۲۰۶ فوم‌دار ۲۰ بسته معذرت ۱۰ بسته" },
          ],
          items: [
            {
              name: "خار رودری ۲۰۶ فوم‌دار",
              quantity: 10,
              unit: "بسته",
              sale_price: null,
              purchase_price: null,
              sources: ["VOICE_20261203_162447_303.ogg"],
              needs_review: true,
              review_reasons: ["اصلاح شفاهی از ۲۰ به ۱۰ بسته"],
            },
          ],
        }),
      }),
      { status: 200, headers: { "Content-Type": "application/json" } },
    );
  };

  const result = await processVoiceBatch(
    [{ id: "v1", name: "VOICE_20261203_162447_303.ogg", recordedTime: "16:24:47", buffer: Buffer.from("fake-ogg") }],
    {
      provider: "dongi_multimodal",
      dongiChatUrl: "https://api.chat.dongigpt.ir/api/v1/public/chat",
      dongiToken: "test-token",
      dongiModel: "netarz-gemini-3.1-flash-lite",
      convertAudioWithFfmpeg: false,
      unitPlacement: "description",
    },
    { fetchImpl: mockFetch },
  );

  assert.equal(calls.length, 1);
  assert.equal(calls[0].headers.Authorization, "Bearer test-token");
  assert.equal(calls[0].body.model, "netarz-gemini-3.1-flash-lite");
  assert.equal(result.items.length, 1);
  assert.equal(result.items[0].name, "خار رودری ۲۰۶ فوم‌دار");
  assert.equal(result.items[0].quantity, 10);
  assert.equal(result.transcripts[0].text, "خار رودری ۲۰۶ فوم‌دار ۲۰ بسته معذرت ۱۰ بسته");
});

test("Voice Studio HTTP server supports config, upload, processing, and xlsx export", async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "tanzim-vs-test-"));
  const cfgPath = path.join(tmpDir, "config.json");
  const sampleAudioDir = path.join(tmpDir, "sample-voices");
  fs.mkdirSync(sampleAudioDir, { recursive: true });
  fs.writeFileSync(path.join(sampleAudioDir, "VOICE_20261203_162132_631.ogg"), Buffer.from("OggS-sample"));

  const scanned = scanAudioFolder(sampleAudioDir);
  assert.equal(scanned.length, 1);

  const mockFetch = async () =>
    new Response(
      JSON.stringify({
        reply: JSON.stringify({
          transcripts: [{ file: "VOICE_20261203_162132_631.ogg", text: "خار لب شیشه سمند ۵ بسته" }],
          items: [
            {
              name: "خار لب شیشه سمند",
              quantity: 5,
              unit: "بسته",
              sources: ["VOICE_20261203_162132_631.ogg"],
              needs_review: false,
              review_reasons: [],
            },
          ],
        }),
      }),
      { status: 200, headers: { "Content-Type": "application/json" } },
    );

  const server = createVoiceStudioServer({ repoRoot, configPath: cfgPath, fetchImpl: mockFetch });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address();
  const base = `http://127.0.0.1:${port}`;

  try {
    // Save config and verify token redaction
    const saveRes = await fetch(`${base}/api/config`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        provider: "dongi_multimodal",
        dongiToken: "secret-dongi-token",
        convertAudioWithFfmpeg: false,
      }),
    });
    const saveJson = await saveRes.json();
    assert.equal(saveJson.config.hasDongiToken, true);
    assert.equal(saveJson.config.dongiToken, "__KEEP__");

    // Load folder
    const loadRes = await fetch(`${base}/api/voices/load-folder`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ folderPath: sampleAudioDir }),
    });
    const loadJson = await loadRes.json();
    assert.equal(loadJson.voices.length, 1);

    // Stream audio back
    const audioRes = await fetch(`${base}/api/audio/${encodeURIComponent(loadJson.voices[0].id)}`);
    assert.equal(audioRes.status, 200);
    assert.equal(audioRes.headers.get("content-type"), "audio/ogg");

    // Trigger job & wait for completion
    const procRes = await fetch(`${base}/api/process`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({}),
    });
    const { jobId } = await procRes.json();

    let job;
    for (let i = 0; i < 30; i += 1) {
      await new Promise((r) => setTimeout(r, 30));
      const jr = await fetch(`${base}/api/jobs/${jobId}`);
      job = await jr.json();
      if (job.status !== "running") break;
    }
    assert.equal(job.status, "done");
    assert.equal(job.result.items.length, 1);
    assert.equal(job.result.items[0].name, "خار لب شیشه سمند");

    // Export Excel directly to disk
    const outXlsx = path.join(tmpDir, "out.xlsx");
    const expRes = await fetch(`${base}/api/export/xlsx`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        items: job.result.items,
        savePath: outXlsx,
        includeAuditAndCsv: true,
      }),
    });
    const expJson = await expRes.json();
    assert.equal(expJson.ok, true);
    assert.ok(fs.existsSync(outXlsx));
    assert.ok(fs.existsSync(path.join(tmpDir, "out.csv")));
    assert.ok(fs.existsSync(path.join(tmpDir, "out-audit.md")));
  } finally {
    await new Promise((resolve) => server.close(resolve));
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test("parseLlmJsonReply repairs missing commas, trailing commas, and raw newlines", () => {
  const broken = `\`\`\`json
{
  "transcripts": [
    { "file": "v1.ogg", "text": "خار رودری
پژو ۱۰ بسته" }
    { "file": "v2.ogg", "text": "بوش هلالی ۵ بسته" },
  ],
  "items": [
    {
      "name": "خار رودری پژو"
      "quantity": 10
      "unit": "بسته",
      "sources": ["v1.ogg"],
      "needs_review": false,
      "review_reasons": [],
    }
    {
      "name": "بوش هلالی",
      "quantity": 5,
      "unit": "بسته",
      "sources": ["v2.ogg"],
      "needs_review": false,
      "review_reasons": []
    }
  ]
}
\`\`\``;
  const { data, repaired } = parseLlmJsonReply(broken);
  assert.equal(repaired, true);
  assert.equal(data.items.length, 2);
  assert.equal(data.items[0].name, "خار رودری پژو");
  assert.equal(data.items[0].quantity, 10);
  assert.equal(validateLlmBatchPayload(data, { expectedFiles: ["v1.ogg", "v2.ogg"], requireTranscripts: true }).valid, true);
});

test("parseLlmJsonReply detects truncated JSON so callers split instead of losing items", () => {
  const truncated = `{"transcripts":[{"file":"v1.ogg","text":"تست"}],"items":[{"name":"کالای ۱","quantity":5`;
  assert.throws(() => parseLlmJsonReply(truncated), (err) => err.code === "TRUNCATED_JSON");
});

test("processVoiceBatch splits truncated 4-voice batch recursively and recovers all items", async () => {
  const batchSizesSeen = [];
  const mockFetch = async (_url, init) => {
    const body = JSON.parse(init.body);
    const audioParts = body.messages[1].content.filter((c) => c.type === "input_audio");
    const fileNames = body.messages[1].content
      .filter((c) => c.type === "text" && c.text.startsWith("["))
      .map((c) => c.text.match(/فایل:\s*(\S+)/)[1]);
    batchSizesSeen.push(audioParts.length);

    // Simulate oversized batch (>2 files) returning truncated JSON
    if (audioParts.length > 2) {
      return new Response(
        JSON.stringify({ reply: `{"transcripts":[{"file":"${fileNames[0]}","text":"ناقص"}],"items":[{"name":"کالا"` }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );
    }

    return new Response(
      JSON.stringify({
        reply: JSON.stringify({
          transcripts: fileNames.map((fn) => ({ file: fn, text: `کالای ${fn} ۳ بسته` })),
          items: fileNames.map((fn) => ({
            name: `کالای ${fn}`,
            quantity: 3,
            unit: "بسته",
            sources: [fn],
            needs_review: false,
            review_reasons: [],
          })),
        }),
      }),
      { status: 200, headers: { "Content-Type": "application/json" } },
    );
  };

  const files = ["v1.ogg", "v2.ogg", "v3.ogg", "v4.ogg"].map((name, idx) => ({
    id: `id_${idx}`,
    name,
    recordedTime: `10:00:0${idx}`,
    buffer: Buffer.from("fake-ogg"),
  }));

  const result = await processVoiceBatch(
    files,
    {
      provider: "dongi_multimodal",
      dongiChatUrl: "https://api.chat.dongigpt.ir/api/v1/public/chat",
      dongiToken: "tok",
      dongiModel: "netarz-gemini-3.1-flash-lite",
      batchSize: 4,
      convertAudioWithFfmpeg: false,
    },
    { fetchImpl: mockFetch, retryDelayMs: 0 },
  );

  assert.deepEqual(batchSizesSeen, [4, 2, 2]);
  assert.equal(result.items.length, 4);
  assert.equal(result.failedFiles.length, 0);
  assert.equal(result.stats.splits, 1);
});

test("processVoiceBatch isolates a persistently failing voice without losing other items", async () => {
  const mockFetch = async (_url, init) => {
    const body = JSON.parse(init.body);
    const content = body.messages[1].content;
    if (!Array.isArray(content)) {
      // LLM repair call returns unparseable text too
      return new Response(JSON.stringify({ reply: "not json" }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    }
    const fileNames = content
      .filter((c) => c.type === "text" && c.text.startsWith("["))
      .map((c) => c.text.match(/فایل:\s*(\S+)/)[1]);

    if (fileNames.includes("bad.ogg")) {
      return new Response(JSON.stringify({ reply: "totally broken {{{ response" }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    }

    return new Response(
      JSON.stringify({
        reply: JSON.stringify({
          transcripts: fileNames.map((fn) => ({ file: fn, text: `محصول ${fn} ۵ بسته` })),
          items: fileNames.map((fn) => ({
            name: `محصول ${fn}`,
            quantity: 5,
            unit: "بسته",
            sources: [fn],
            needs_review: false,
            review_reasons: [],
          })),
        }),
      }),
      { status: 200, headers: { "Content-Type": "application/json" } },
    );
  };

  const files = ["ok1.ogg", "bad.ogg", "ok2.ogg"].map((name, idx) => ({
    id: `id_${idx}`,
    name,
    recordedTime: `10:00:0${idx}`,
    buffer: Buffer.from("fake-ogg"),
  }));

  const result = await processVoiceBatch(
    files,
    {
      provider: "dongi_multimodal",
      dongiChatUrl: "https://api.chat.dongigpt.ir/api/v1/public/chat",
      dongiToken: "tok",
      dongiModel: "netarz-gemini-3.1-flash-lite",
      batchSize: 3,
      convertAudioWithFfmpeg: false,
    },
    { fetchImpl: mockFetch, retryDelayMs: 0 },
  );

  assert.equal(result.items.length, 2);
  assert.deepEqual(
    result.items.map((x) => x.name),
    ["محصول ok1.ogg", "محصول ok2.ogg"],
  );
  assert.equal(result.failedFiles.length, 1);
  assert.equal(result.failedFiles[0].name, "bad.ogg");
});
