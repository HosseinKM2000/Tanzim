import { apiFetch } from "@/shared/api/client";
import type { User } from "@/features/auth/types";

export interface ProfileItem {
  store_id: number;
  name: string;
  industry_id: number | null;
  industry_name: string | null;
  plan: string;
  is_owner: boolean;
  is_active: boolean;
  item_count: number;
  created_at: string;
}

export interface ProfilesListResponse {
  max_profiles: number;
  owned_count: number;
  extra_profiles_unlocked: number;
  can_create_more: boolean;
  requires_subscription: boolean;
  active_store_id: number | null;
  profiles: ProfileItem[];
}

export interface ProfileMutationResponse {
  profile: ProfileItem;
  user: User;
}

export function listProfiles(): Promise<ProfilesListResponse> {
  return apiFetch<ProfilesListResponse>("/profiles");
}

export function createProfile(payload: {
  name: string;
  industry_id?: number | null;
}): Promise<ProfileMutationResponse> {
  return apiFetch<ProfileMutationResponse>("/profiles", {
    method: "POST",
    json: payload,
  });
}

export function switchProfile(storeId: number): Promise<ProfileMutationResponse> {
  return apiFetch<ProfileMutationResponse>(`/profiles/${storeId}/switch`, {
    method: "POST",
  });
}

export function updatePriceDisplayUnit(price_display_unit: "TOMAN" | "RIAL"): Promise<User> {
  return apiFetch<User>("/profiles/active/price-display-unit", {
    method: "PATCH",
    json: { price_display_unit },
  });
}
