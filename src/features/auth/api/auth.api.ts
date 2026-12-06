import { apiFetch } from "@/shared/api/client";
import { getDeviceFingerprint } from "@/shared/lib/device/fingerprint";

import type {
  User,
  AuthResponse,
  LoginPayload,
  RegisterPayload,
  OtpRequestPayload,
  OtpRequestResponse,
  OtpVerifyPayload,
  UpdateProfilePayload,
} from "../types";
import { normalizeUser } from "../normalize-user";

export async function requestOtp(payload: OtpRequestPayload): Promise<OtpRequestResponse> {
  return apiFetch<OtpRequestResponse>("/auth/otp/request", {
    method: "POST",
    json: payload,
  });
}

export async function verifyOtp(payload: OtpVerifyPayload): Promise<AuthResponse> {
  const response = await apiFetch<AuthResponse>("/auth/otp/verify", {
    method: "POST",
    json: {
      phone: payload.phone,
      code: payload.code,
      consent_version: payload.consent_version,
      full_name: payload.full_name,
      store_name: payload.store_name,
      device_fingerprint: getDeviceFingerprint(),
    },
  });
  return { ...response, user: normalizeUser(response.user) };
}

export async function login(payload: LoginPayload): Promise<AuthResponse> {
  const credentials = {
    username: payload.username,
    password: payload.password,
  };
  const response = await apiFetch<AuthResponse>("/auth/login", {
    method: "POST",
    json: {
      ...credentials,
      device_fingerprint: getDeviceFingerprint(),
    },
  });
  return { ...response, user: normalizeUser(response.user) };
}

export async function register(payload: RegisterPayload): Promise<AuthResponse> {
  const response = await apiFetch<AuthResponse>("/auth/signup", {
    method: "POST",
    json: {
      ...payload,
      device_fingerprint: getDeviceFingerprint(),
    },
  });
  return { ...response, user: normalizeUser(response.user) };
}

export async function getMe(): Promise<User> {
  return normalizeUser(await apiFetch<User>("/auth/me"));
}

export async function updateProfile(payload: UpdateProfilePayload): Promise<User> {
  return normalizeUser(await apiFetch<User>("/auth/me", {
    method: "PATCH",
    json: payload,
  }));
}

export type PasswordChangePayload = {
  current_password: string;
  new_password: string;
};

export function updatePassword(payload: PasswordChangePayload): Promise<void> {
  return apiFetch<void>("/auth/me/password", {
    method: "PATCH",
    json: payload,
  });
}

export type PasswordRecoveryResponse = {
  message: "PASSWORD_RECOVERY_REQUEST_ACCEPTED";
  delivery_available: false;
};

export function requestPasswordRecovery(identifier: string): Promise<PasswordRecoveryResponse> {
  return apiFetch<PasswordRecoveryResponse>("/auth/recovery/request", {
    method: "POST",
    json: { identifier },
  });
}

export function logout(): Promise<void> {
  return apiFetch<void>("/auth/logout", {
    method: "POST",
    headers: {
      "X-Device-Fingerprint": getDeviceFingerprint(),
    },
  });
}

export type AuthConfig = {
  bale_enabled?: boolean;
  otp_enabled: boolean;
  registration_enabled: boolean;
};

export async function getAuthConfig(): Promise<AuthConfig> {
  return apiFetch<AuthConfig>("/auth/config", { method: "GET" }).catch(() => ({
    otp_enabled: false,
    registration_enabled: true,
  }));
}

export function requestPhoneChangeOtp(
  new_phone: string,
  channel: "sms" | "bale" = "sms",
): Promise<{ cooldown: number; expires_in: number }> {
  return apiFetch<{ cooldown: number; expires_in: number }>("/auth/me/phone/request", {
    method: "POST",
    json: { new_phone, channel },
  });
}

export function confirmPhoneChangeOtp(
  new_phone: string,
  code: string,
): Promise<User> {
  return apiFetch<User>("/auth/me/phone/confirm", {
    method: "POST",
    json: { new_phone, code },
  });
}

export type IndustryOption = {
  id: number;
  name: string;
  slug: string;
  icon?: string | null;
  description?: string | null;
  is_active: boolean;
};

export async function getIndustries(): Promise<IndustryOption[]> {
  return apiFetch<IndustryOption[]>("/industries", { method: "GET" }).catch(() => []);
}

