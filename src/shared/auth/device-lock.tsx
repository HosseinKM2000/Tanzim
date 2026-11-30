import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { Button, Card, Flex, Text } from "@radix-ui/themes";
import { useAuth } from "./use-auth";

const keyFor = (id: number) => "tanzim:device-lock:" + id;
const hex = (value: ArrayBuffer) => Array.from(new Uint8Array(value), b => b.toString(16).padStart(2, "0")).join("");
async function verifier(pin: string, salt: string) {
  const encoder = new TextEncoder();
  const key = await crypto.subtle.importKey("raw", encoder.encode(pin), "PBKDF2", false, ["deriveBits"]);
  return hex(await crypto.subtle.deriveBits({ name: "PBKDF2", hash: "SHA-256", salt: encoder.encode(salt), iterations: 310000 }, key, 256));
}
const digits = (s: string) => s.replace(/[۰-۹٠-٩]/g, c => String(c.charCodeAt(0) % 16));

export function DeviceLockSettings() {
  const { user } = useAuth();
  const [pin, setPin] = useState("");
  const [repeat, setRepeat] = useState("");
  const [message, setMessage] = useState("");
  if (!user) return null;
  const key = keyFor(user.id);
  return <Card my="3"><form onSubmit={async e => {
    e.preventDefault();
    if (pin !== repeat) { setMessage("دو رمز یکسان نیستند."); return; }
    try {
      const salt = crypto.randomUUID();
      localStorage.setItem(key, JSON.stringify({ salt, hash: await verifier(pin, salt) }));
      setPin(""); setRepeat(""); setMessage("قفل این دستگاه فعال شد.");
      window.dispatchEvent(new Event("device-lock-change"));
    } catch { setMessage("ذخیرهٔ قفل روی دستگاه ممکن نشد."); }
  }}><Flex direction="column" gap="2"><strong>قفل برنامه روی این دستگاه</strong>
    <Text size="2">با باز کردن دوبارهٔ برنامه یا بازگشت از پس‌زمینه، رمز شش‌رقمی خواسته می‌شود.</Text>
    <label>رمز شش‌رقمی <input type="password" inputMode="numeric" autoComplete="new-password" value={pin} required pattern="[0-9]{6}" maxLength={6} onChange={e => setPin(digits(e.target.value))} /></label>
    <label>تکرار رمز <input type="password" inputMode="numeric" autoComplete="new-password" required value={repeat} maxLength={6} onChange={e => setRepeat(digits(e.target.value))} /></label>
    <Button type="submit">ذخیرهٔ رمز دستگاه</Button>
    {localStorage.getItem(key) && <Button type="button" variant="soft" onClick={() => { localStorage.removeItem(key); setMessage("قفل دستگاه غیرفعال شد."); window.dispatchEvent(new Event("device-lock-change")); }}>غیرفعال کردن قفل</Button>}
    <Text role="status">{message}</Text></Flex></form></Card>;
}

function Gate({ account, children }: { account: number; children: ReactNode }) {
  const key = keyFor(account);
  const [locked, setLocked] = useState(() => Boolean(localStorage.getItem(key)));
  const [pin, setPin] = useState("");
  const [error, setError] = useState("");
  useEffect(() => {
    const lock = () => { setPin(""); setLocked(Boolean(localStorage.getItem(key))); };
    const visibility = () => { if (document.hidden) lock(); };
    const storage = (e: StorageEvent) => { if (e.key === key || !e.key) lock(); };
    document.addEventListener("visibilitychange", visibility);
    window.addEventListener("pagehide", lock);
    window.addEventListener("storage", storage);
    window.addEventListener("device-lock-change", lock);
    return () => {
      document.removeEventListener("visibilitychange", visibility);
      window.removeEventListener("pagehide", lock);
      window.removeEventListener("storage", storage);
      window.removeEventListener("device-lock-change", lock);
    };
  }, [key]);
  const modal = useRef<HTMLDialogElement>(null);
  useLayoutEffect(() => {
    if (locked && modal.current && !modal.current.open) modal.current.showModal();
  }, [locked]);
  // Keep the mounted editor and its unsaved rows across camera and app switches.
  return <><div hidden={locked} inert={locked}>{children}</div>{locked && <dialog className="device-lock-modal" ref={modal} onCancel={event => event.preventDefault()}><Flex align="center" justify="center" minHeight="100dvh" dir="rtl"><Card><form onSubmit={async e => {
    e.preventDefault();
    try {
      const raw = localStorage.getItem(key);
      const entry = JSON.parse(raw ?? "{}");
      if (Number(entry.retryAfter) > Date.now()) { setError("کمی صبر کنید و دوباره تلاش کنید."); return; }
      if (await verifier(pin, entry.salt) === entry.hash && localStorage.getItem(key) === raw) {
        localStorage.setItem(key, JSON.stringify({ salt: entry.salt, hash: entry.hash }));
        setError(""); setLocked(false);
      } else {
        entry.failures = (entry.failures ?? 0) + 1;
        entry.retryAfter = Date.now() + Math.min(60000, 500 * 2 ** Math.min(entry.failures, 7));
        localStorage.setItem(key, JSON.stringify(entry)); setError("رمز دستگاه صحیح نیست.");
      }
    } catch { setError("باز کردن قفل ممکن نشد."); }
    setPin("");
  }}><Flex direction="column" gap="3"><strong>قفل برنامه</strong><label>رمز دستگاه <input autoFocus type="password" maxLength={6} required inputMode="numeric" value={pin} onChange={e => setPin(digits(e.target.value))} /></label><Button type="submit">ورود به برنامه</Button><Text role="alert">{error}</Text></Flex></form></Card></Flex></dialog>}</>;
}

export function DeviceLock({ children }: { children: ReactNode }) {
  const { user } = useAuth();
  return user ? <Gate account={user.id} key={user.id}>{children}</Gate> : children;
}
