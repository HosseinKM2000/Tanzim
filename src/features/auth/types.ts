export type User = {
  id: number;
  first_name: string | null;
  last_name: string | null;
  username: string;
  email: string | null;
  phone: string | null;
  industry_id: number | null;
  plan: string;
  is_active: boolean;
  is_admin: boolean;
  role: "USER" | "ADMIN";
  is_system_admin: boolean;
  subscription_started_at: string | null;
  subscription_expires_at: string | null;
  created_at: string;
  store_id?: number | null;
  store_name?: string | null;
  invoice_address?: string | null;
  invoice_account?: string | null;
  membership_id?: number | null;
  store_role_id?: number | null;
  store_role_name?: string | null;
  store_permissions?: string[];
  is_store_owner?: boolean;
  temporary_password_required?: boolean;
  credentials_notice_viewed?: boolean;
  membership_authorization_checked_at?: string | null;
  store_operating_mode?: "solo" | "team" | null;
  store_currency_unit?: "toman" | "rial" | null;
  store_policy_version?: number | null;
  store_policy_changed_at?: string | null;
  price_display_unit?: "TOMAN" | "RIAL";
};

export type AdminUser = User & {
  subscription_status: "active" | "expired";
  last_activity_at: string | null;
  remaining_days: number | null;
  device_limit_mode: "inherit" | "unlimited" | "limited";
  device_limit_override: number | null;
  effective_device_limit: number | null;
  device_limit_source: "plan" | "user";
  active_session_count: number;
};

export type AuthResponse = {
  access_token: string;
  token_type: string;
  user: User;
};

export type LoginPayload = {
  username: string;
  password: string;
  remember?: boolean;
};

export type RegisterPayload = {
  consent_version: string;
  username: string;
  phone: string;
  password: string;
  industry_id?: number | null;
};

export type OtpRequestPayload = {
  channel?: "bale" | "sms";
  phone: string;
};

export type OtpRequestResponse = {
  bot_url?: string | null;
  success: boolean;
  cooldown: number;
  expires_in: number;
  is_new_user?: boolean;
  message: string;
};

export type OtpVerifyPayload = {
  consent_version?: string;
  phone: string;
  code: string;
  full_name?: string;
  store_name?: string;
  remember?: boolean;
};

export type UpdateProfilePayload = {
  invoice_address?: string | null;
  invoice_account?: string | null;
  first_name?: string;
  last_name?: string;
  username?: string;
  email?: string | null;
  phone?: string | null;
  store_name?: string;
};
