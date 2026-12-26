import { apiFetch } from "@/shared/api/client";

export type PlatformConfig = {
  otp_enabled: boolean;
  registration_enabled: boolean;
  telewhat_alerts_enabled: boolean;
  telewhat_target: string;
  telewhat_relay_url: string;
  maintenance_mode: boolean;
};

export type PlatformConfigPatch = Partial<PlatformConfig>;

export type AdminStats = {
  total_users: number;
  active_users: number;
  users_by_plan: Record<string, number>;
  total_stores: number;
  total_items: number;
  total_quantity: number;
  total_inventory_value: number;
  total_logs_today: number;
  error_logs_today: number;
  config: PlatformConfig;
};

export type AdminStore = {
  id: number;
  name: string;
  owner_user_id: number;
  owner_username: string | null;
  owner_name: string | null;
  owner_phone: string | null;
  plan: string;
  industry_id: number | null;
  industry_name: string | null;
  operating_mode: string;
  item_count: number;
  total_units: number;
  total_inventory_value: number;
  created_at: string;
};

export type AdminLogItem = {
  id: number;
  created_at: string;
  level: string;
  source: string;
  event: string;
  user_id: number | null;
  store_id: number | null;
  request_id: string | null;
  path: string | null;
  status_code: number | null;
  message: string;
  details: Record<string, unknown> | null;
  ip_address: string | null;
};

export type AdminLogsResponse = {
  total: number;
  items: AdminLogItem[];
};

export type AdminLogsFilter = {
  level?: string;
  source?: string;
  query?: string;
  limit?: number;
  offset?: number;
};

export const getPlatformConfig = () =>
  apiFetch<PlatformConfig>("/admin/config");

export const updatePlatformConfig = (patch: PlatformConfigPatch) =>
  apiFetch<PlatformConfig>("/admin/config", {
    method: "PATCH",
    json: patch,
  });

export const getPlatformStats = () =>
  apiFetch<AdminStats>("/admin/stats");

export const listAdminStores = () =>
  apiFetch<AdminStore[]>("/admin/stores");

export const listAdminLogs = (filter: AdminLogsFilter = {}) => {
  const params = new URLSearchParams();
  if (filter.level) params.set("level", filter.level);
  if (filter.source) params.set("source", filter.source);
  if (filter.query) params.set("query", filter.query);
  if (filter.limit != null) params.set("limit", String(filter.limit));
  if (filter.offset != null) params.set("offset", String(filter.offset));
  const qs = params.toString();
  return apiFetch<AdminLogsResponse>(`/admin/logs${qs ? `?${qs}` : ""}`);
};

export const sendTestTelegramAlert = () =>
  apiFetch<{ ok: boolean; message: string }>("/admin/logs/test-telegram", {
    method: "POST",
  });

export type AiUsageModelBreakdown = {
  model: string;
  count: number;
  success_count: number;
  failed_count: number;
  estimated_cost_usd: number;
  estimated_cost_toman: number;
};

export type AiUsageStoreBreakdown = {
  store_id: number | null;
  store_name: string;
  count: number;
  success_count: number;
  failed_count: number;
  last_used_at: string | null;
};

export type AdminAiUsage = {
  active_ocr_url: string;
  active_chat_url: string;
  active_vision_model: string;
  dongigpt_live: {
    key?: { name?: string; prefix?: string; scopes?: string[] };
    usage_24h?: { requests?: number; pages?: number };
    limits?: { pages_per_day?: number; requests_per_minute?: number; max_file_mb?: number };
  } | null;
  available_vision_models: Array<{
    id: string;
    label?: string;
    engine?: string;
    provider_id?: string;
    vision?: boolean;
  }>;
  today_requests: number;
  week_requests: number;
  month_requests: number;
  total_requests: number;
  success_count: number;
  failed_count: number;
  total_estimated_cost_usd: number;
  total_estimated_cost_toman: number;
  by_model: AiUsageModelBreakdown[];
  by_store: AiUsageStoreBreakdown[];
  recent_logs: AdminLogItem[];
};

export const getAdminAiUsage = () =>
  apiFetch<AdminAiUsage>("/admin/ai-usage");
