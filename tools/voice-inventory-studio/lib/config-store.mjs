import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const APP_DIR_NAME = "TanzimVoiceStudio";

export function getConfigDir() {
  const base = process.env.APPDATA || path.join(os.homedir(), ".config");
  return path.join(base, APP_DIR_NAME);
}

export function getConfigPath() {
  return path.join(getConfigDir(), "config.json");
}

function getPortableConfigPath() {
  try {
    const exeDir = path.dirname(process.execPath);
    const candidate = path.join(exeDir, "config.local.json");
    return fs.existsSync(candidate) ? candidate : null;
  } catch {
    return null;
  }
}

function readJsonSafe(filePath) {
  if (!filePath || !fs.existsSync(filePath)) return null;
  try {
    const raw = fs.readFileSync(filePath, "utf8").replace(/^\uFEFF/, "");
    return JSON.parse(raw);
  } catch {
    return null;
  }
}

function readEnvFile(filePath) {
  const result = {};
  if (!filePath || !fs.existsSync(filePath)) return result;
  const content = fs.readFileSync(filePath, "utf8").replace(/^\uFEFF/, "");
  for (const rawLine of content.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith("#") || !line.includes("=")) continue;
    const eqIdx = line.indexOf("=");
    const key = line.slice(0, eqIdx).trim();
    const val = line.slice(eqIdx + 1).trim().replace(/^["']|["']$/g, "");
    if (key) result[key] = val;
  }
  return result;
}

export function loadDefaultConfig(repoRoot) {
  const rootEnv = repoRoot ? readEnvFile(path.join(repoRoot, ".env")) : {};
  const backendEnv = repoRoot ? readEnvFile(path.join(repoRoot, "backend", ".env")) : {};
  const mergedEnv = { ...backendEnv, ...rootEnv };
  const templateCfg = repoRoot
    ? readJsonSafe(path.join(repoRoot, "tools", "voice-inventory-studio", "config.default.json")) || {}
    : {};

  return {
    provider: templateCfg.provider || "dongi_multimodal",
    dongiChatUrl:
      process.env.DONGI_CHAT_PUBLIC_URL ||
      mergedEnv.DONGI_CHAT_PUBLIC_URL ||
      templateCfg.dongiChatUrl ||
      "https://api.chat.dongigpt.ir/api/v1/public/chat",
    dongiLocalChatUrl:
      process.env.DONGI_CHAT_URL ||
      mergedEnv.DONGI_CHAT_URL ||
      templateCfg.dongiLocalChatUrl ||
      "http://127.0.0.1:8031/api/v1/public/chat",
    useLocalFallback: Boolean(templateCfg.useLocalFallback),
    dongiSttUrl:
      process.env.DONGI_STT_URL ||
      mergedEnv.DONGI_STT_URL ||
      templateCfg.dongiSttUrl ||
      "https://api.chat.dongigpt.ir/api/v1/public/transcribe",
    dongiToken: process.env.DONGI_OCR_TOKEN || mergedEnv.DONGI_OCR_TOKEN || "",
    dongiModel:
      process.env.AI_AUDIO_MODEL ||
      process.env.AI_VISION_MODEL ||
      mergedEnv.AI_VISION_MODEL ||
      templateCfg.dongiModel ||
      "netarz-gemini-3.1-flash-lite",
    geminiApiKey: process.env.GEMINI_API_KEY || mergedEnv.GEMINI_API_KEY || "",
    geminiModel: process.env.GEMINI_AUDIO_MODEL || templateCfg.geminiModel || "gemini-2.5-flash",
    industryContext:
      templateCfg.industryContext ||
      "لوازم یدکی خودرو (پژو، سمند، پراید، ۲۰۶، XU7P و قطعات مصرفی)",
    unitPlacement: templateCfg.unitPlacement || "description",
    batchSize: Number(templateCfg.batchSize) || 6,
    convertAudioWithFfmpeg: templateCfg.convertAudioWithFfmpeg !== false,
    lastFolder:
      repoRoot && fs.existsSync(path.join(repoRoot, "voices"))
        ? path.join(repoRoot, "voices")
        : "",
  };
}

export function loadConfig(repoRoot, customConfigPath) {
  const defaults = loadDefaultConfig(repoRoot);
  const portable = customConfigPath ? null : readJsonSafe(getPortableConfigPath());
  const cfgPath = customConfigPath || getConfigPath();
  const saved = readJsonSafe(cfgPath);
  return { ...defaults, ...(portable || {}), ...(saved || {}) };
}

export function saveConfig(nextConfig, repoRoot, customConfigPath) {
  const current = loadConfig(repoRoot, customConfigPath);
  const merged = { ...current, ...nextConfig };
  if (nextConfig.dongiToken === "__KEEP__") merged.dongiToken = current.dongiToken;
  if (nextConfig.geminiApiKey === "__KEEP__") merged.geminiApiKey = current.geminiApiKey;

  const cfgPath = customConfigPath || getConfigPath();
  fs.mkdirSync(path.dirname(cfgPath), { recursive: true });
  fs.writeFileSync(cfgPath, JSON.stringify(merged, null, 2), "utf8");
  return merged;
}

export function redactConfigForClient(cfg) {
  return {
    ...cfg,
    hasDongiToken: Boolean(cfg.dongiToken),
    hasGeminiApiKey: Boolean(cfg.geminiApiKey),
    dongiToken: cfg.dongiToken ? "__KEEP__" : "",
    geminiApiKey: cfg.geminiApiKey ? "__KEEP__" : "",
  };
}
