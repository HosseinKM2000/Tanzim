import { accessState } from "@/shared/access/access-state";

export const intervals = [5, 15, 30, 60, 120, 240, 480, 720] as const;
export type Delivery = "manual" | "instant" | typeof intervals[number];
export type Preference = { mode: Delivery; next: number };

export function preferenceKey() {
  const user = accessState.user();
  if (!user?.id || !user.store_id || user.store_operating_mode === "team") return null;
  return `tanzim:sync-delivery:v1:${user.id}:${user.store_id}`;
}

export function readPreference(key: string | null): Preference {
  try {
    const raw = key && localStorage.getItem(key);
    if (raw == null) return { mode: "instant", next: 0 };
    const value = JSON.parse(raw);
    if (value.mode === "instant" || value.mode === "manual") return { mode: value.mode, next: 0 };
    if (intervals.some(minutes => minutes === value.mode) && Number.isSafeInteger(value.next)) return value;
  } catch {
    // When storage is unavailable or corrupt, never assume consent to auto-send.
  }
  return { mode: "manual", next: 0 };
}

export function savePreference(key: string, mode: Delivery) {
  if (preferenceKey() !== key) throw new Error("SYNC_ACCOUNT_CHANGED");
  const next = typeof mode === "number" ? Date.now() + mode * 60_000 : 0;
  localStorage.setItem(key, JSON.stringify({ mode, next }));
}

export function isDue({ mode, next }: Preference) {
  return mode === "instant" || (typeof mode === "number" &&
    (Date.now() >= next || next - Date.now() > mode * 60_000));
}
