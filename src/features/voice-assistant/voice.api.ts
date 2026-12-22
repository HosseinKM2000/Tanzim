import { apiFetch } from "@/shared/api/client";
import { getToken } from "@/shared/api/token-store";

export interface VoiceStatusResponse {
  enabled: boolean;
  server_stt_available: boolean;
  server_ai_available: boolean;
  store_id: number;
  store_name: string;
}

export interface VoiceTranscribeResponse {
  ok: boolean;
  text: string;
  ms?: number;
  provider?: string;
  error?: string;
}

export interface VoiceMatchedProduct {
  item_id: number;
  name: string;
  quantity: number;
  sale_price: number;
  purchase_price: number;
  low_stock_threshold: number;
}

export interface VoicePreviewAction {
  action: "stock_in" | "stock_out" | "update_price";
  item_id: number;
  product_name: string;
  current_quantity: number;
  quantity: number | null;
  current_sale_price: number;
  sale_price: number | null;
  current_purchase_price: number;
  purchase_price: number | null;
}

export interface VoiceCommandResponse {
  transcript: string;
  intent: string;
  source: "dongigpt" | "fallback";
  reply: string;
  store_id: number;
  store_name: string;
  requires_confirmation: boolean;
  preview: VoicePreviewAction | null;
  matched_products: VoiceMatchedProduct[];
  data: {
    low_stock_items?: Array<{
      item_id: number;
      name: string;
      quantity: number;
      low_stock_threshold: number;
    }>;
    branch_count?: number;
  };
}

export interface VoiceExecuteResponse {
  ok: boolean;
  reply: string;
  item_id: number;
  product_name: string;
  quantity: number;
  sale_price: number;
  purchase_price: number;
}

export function getVoiceStatus(): Promise<VoiceStatusResponse> {
  return apiFetch<VoiceStatusResponse>("/voice/status");
}

export function transcribeVoiceAudio(blob: Blob, filename = "voice.webm"): Promise<VoiceTranscribeResponse> {
  const form = new FormData();
  form.append("file", blob, filename);
  form.append("language", "fa");
  return apiFetch<VoiceTranscribeResponse>("/voice/transcribe", {
    method: "POST",
    formData: form,
  });
}

export function sendVoiceCommand(text: string): Promise<VoiceCommandResponse> {
  return apiFetch<VoiceCommandResponse>("/voice/command", {
    method: "POST",
    json: { text },
  });
}

export function executeVoiceAction(payload: {
  action: "stock_in" | "stock_out" | "update_price";
  item_id: number;
  quantity?: number | null;
  sale_price?: number | null;
  purchase_price?: number | null;
}): Promise<VoiceExecuteResponse> {
  return apiFetch<VoiceExecuteResponse>("/voice/execute", {
    method: "POST",
    json: payload,
  });
}

export async function fetchVoiceSpeechBlob(text: string): Promise<Blob> {
  const token = getToken();
  const base = (import.meta.env.VITE_API_URL && !import.meta.env.VITE_API_URL.includes("localhost"))
    ? import.meta.env.VITE_API_URL
    : "/api";
  const res = await fetch(`${base}/voice/speech`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    },
    body: JSON.stringify({ text, voice: "alloy" }),
  });
  if (!res.ok) throw new Error("VOICE_TTS_FAILED");
  return res.blob();
}
