import { useCallback, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { Badge, Box, Card, Flex, Grid, Text } from "@radix-ui/themes";
import { Select } from "@/shared/ui/select";
import { LockClosedIcon } from "@radix-ui/react-icons";
import { Button } from "@/shared/ui/button/button";
import { SwitchInput } from "@/shared/ui/button/toggle-button";
import { TextInput } from "@/shared/ui/form/input/text-input";
import { notifyToast } from "@/shared/lib/notifications/toast";
import { useAuth } from "./use-auth";

const keyFor = (id: number) => `tanzim:device-lock:${id}`;
const hiddenAtKeyFor = (id: number) => `tanzim:device-lock-hidden:${id}`;

export type AppLockTimeoutMs = 0 | 30_000 | 60_000 | 300_000 | 900_000;

export const APP_LOCK_TIMEOUT_OPTIONS: Array<{ value: AppLockTimeoutMs; label: string }> = [
  { value: 0, label: "بلافاصله پس از خروج از برنامه" },
  { value: 30_000, label: "پس از ۳۰ ثانیه" },
  { value: 60_000, label: "پس از ۱ دقیقه" },
  { value: 300_000, label: "پس از ۵ دقیقه" },
  { value: 900_000, label: "پس از ۱۵ دقیقه" },
];

type StoredLockEntry = {
  salt: string;
  hash: string;
  timeoutMs?: AppLockTimeoutMs;
  failures?: number;
  retryAfter?: number;
};

const hex = (value: ArrayBuffer) =>
  Array.from(new Uint8Array(value), (b) => b.toString(16).padStart(2, "0")).join("");

async function verifier(pin: string, salt: string) {
  const encoder = new TextEncoder();
  const key = await crypto.subtle.importKey(
    "raw",
    encoder.encode(pin),
    "PBKDF2",
    false,
    ["deriveBits"],
  );
  return hex(
    await crypto.subtle.deriveBits(
      { name: "PBKDF2", hash: "SHA-256", salt: encoder.encode(salt), iterations: 310000 },
      key,
      256,
    ),
  );
}

const digits = (s: string) =>
  s
    .replace(/[۰-۹]/g, (c) => String("۰۱۲۳۴۵۶۷۸۹".indexOf(c)))
    .replace(/[٠-٩]/g, (c) => String("٠١٢٣٤٥٦٧٨٩".indexOf(c)))
    .replace(/\D/g, "")
    .slice(0, 6);

function readLockEntry(key: string): StoredLockEntry | null {
  try {
    const raw = localStorage.getItem(key);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as StoredLockEntry;
    if (!parsed || typeof parsed.salt !== "string" || typeof parsed.hash !== "string") return null;
    return parsed;
  } catch {
    return null;
  }
}

export function shouldLockAfterBackground(
  hiddenAt: number | null,
  now: number,
  timeoutMs: AppLockTimeoutMs,
): boolean {
  if (timeoutMs === 0) return true;
  if (hiddenAt == null || !Number.isFinite(hiddenAt)) return true;
  return now - hiddenAt >= timeoutMs;
}

export function DeviceLockSettings() {
  const { user } = useAuth();
  const [, setVersion] = useState(0);
  const [setupMode, setSetupMode] = useState(false);
  const [actionMode, setActionMode] = useState<"none" | "change" | "disable">("none");
  const [currentPin, setCurrentPin] = useState("");
  const [pin, setPin] = useState("");
  const [repeat, setRepeat] = useState("");
  const [busy, setBusy] = useState(false);

  if (!user) return null;
  const key = keyFor(user.id);
  const entry = readLockEntry(key);
  const enabled = entry !== null;
  const timeoutMs: AppLockTimeoutMs = entry?.timeoutMs ?? 0;

  const resetInputs = () => {
    setCurrentPin("");
    setPin("");
    setRepeat("");
  };

  const handleToggle = (checked: boolean) => {
    resetInputs();
    if (checked) {
      setSetupMode(true);
      setActionMode("none");
    } else if (enabled) {
      setSetupMode(false);
      setActionMode("disable");
    } else {
      setSetupMode(false);
      setActionMode("none");
    }
  };

  const handleEnable = async (event: React.FormEvent) => {
    event.preventDefault();
    if (pin.length !== 6) {
      notifyToast.error("رمز قفل باید دقیقاً ۶ رقم باشد");
      return;
    }
    if (pin !== repeat) {
      notifyToast.error("رمز و تکرار آن یکسان نیستند");
      return;
    }
    setBusy(true);
    try {
      const salt = crypto.randomUUID();
      const next: StoredLockEntry = {
        salt,
        hash: await verifier(pin, salt),
        timeoutMs: 0,
      };
      localStorage.setItem(key, JSON.stringify(next));
      resetInputs();
      setSetupMode(false);
      setVersion((v) => v + 1);
      notifyToast.success("قفل برنامه فعال شد");
      window.dispatchEvent(new Event("device-lock-change"));
    } catch {
      notifyToast.error("ذخیره قفل برنامه روی این دستگاه ممکن نشد");
    } finally {
      setBusy(false);
    }
  };

  const handleChangeOrDisable = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!entry) return;
    if (currentPin.length !== 6) {
      notifyToast.error("رمز فعلی ۶ رقمی را وارد کنید");
      return;
    }
    setBusy(true);
    try {
      const ok = (await verifier(currentPin, entry.salt)) === entry.hash;
      if (!ok) {
        notifyToast.error("رمز فعلی صحیح نیست");
        return;
      }
      if (actionMode === "disable") {
        localStorage.removeItem(key);
        localStorage.removeItem(hiddenAtKeyFor(user.id));
        resetInputs();
        setActionMode("none");
        setVersion((v) => v + 1);
        notifyToast.success("قفل برنامه غیرفعال شد");
        window.dispatchEvent(new Event("device-lock-change"));
        return;
      }
      if (pin.length !== 6) {
        notifyToast.error("رمز جدید باید دقیقاً ۶ رقم باشد");
        return;
      }
      if (pin !== repeat) {
        notifyToast.error("رمز جدید و تکرار آن یکسان نیستند");
        return;
      }
      const salt = crypto.randomUUID();
      const next: StoredLockEntry = {
        salt,
        hash: await verifier(pin, salt),
        timeoutMs: entry.timeoutMs ?? 0,
      };
      localStorage.setItem(key, JSON.stringify(next));
      resetInputs();
      setActionMode("none");
      setVersion((v) => v + 1);
      notifyToast.success("رمز قفل برنامه تغییر یافت");
      window.dispatchEvent(new Event("device-lock-change"));
    } catch {
      notifyToast.error("عملیات قفل برنامه ناموفق بود");
    } finally {
      setBusy(false);
    }
  };

  const handleTimeoutChange = (value: string) => {
    if (!entry) return;
    const nextTimeout = Number(value) as AppLockTimeoutMs;
    localStorage.setItem(key, JSON.stringify({ ...entry, timeoutMs: nextTimeout }));
    setVersion((v) => v + 1);
    notifyToast.success("زمان قفل خودکار ذخیره شد");
  };

  return (
    <Card my="3" size="3">
      <Flex direction="column" gap="4" dir="rtl">
        <Flex justify="between" align="center" gap="3" wrap="wrap">
          <Flex align="center" gap="3">
            <Box className="card-title-icon" aria-hidden="true">
              <LockClosedIcon width="20" height="20" />
            </Box>
            <Box>
              <Flex align="center" gap="2">
                <Text weight="bold" size="4">قفل برنامه</Text>
                <Badge color={enabled ? "green" : "gray"} variant="soft">
                  {enabled ? "فعال" : "غیرفعال"}
                </Badge>
              </Flex>
              <Text as="p" size="2" color="gray" mt="1">
                از دسترسی دیگران به اطلاعات کسب‌وکارتان جلوگیری کنید.
              </Text>
            </Box>
          </Flex>
          <SwitchInput
            checked={enabled || setupMode}
            onCheckedChange={handleToggle}
            aria-label="فعال‌سازی قفل برنامه"
          />
        </Flex>

        {setupMode && !enabled ? (
          <form onSubmit={(e) => void handleEnable(e)}>
            <Flex direction="column" gap="3">
              <Text size="2" weight="medium">تنظیم رمز ۶ رقمی جدید</Text>
              <TextInput
                type="password"
                inputMode="numeric"
                autoComplete="new-password"
                placeholder="رمز ۶ رقمی"
                value={pin}
                maxLength={6}
                onChange={(e) => setPin(digits(e.target.value))}
              />
              <TextInput
                type="password"
                inputMode="numeric"
                autoComplete="new-password"
                placeholder="تکرار رمز ۶ رقمی"
                value={repeat}
                maxLength={6}
                onChange={(e) => setRepeat(digits(e.target.value))}
              />
              <Flex gap="2" wrap="wrap">
                <Button type="submit" loading={busy}>فعال‌سازی قفل</Button>
                <Button
                  type="button"
                  variant="soft"
                  color="gray"
                  onClick={() => {
                    resetInputs();
                    setSetupMode(false);
                  }}
                >
                  انصراف
                </Button>
              </Flex>
            </Flex>
          </form>
        ) : null}

        {enabled ? (
          <Flex direction="column" gap="3">
            <Flex align="center" justify="between" gap="3" wrap="wrap">
              <Text size="2" weight="medium">زمان قفل شدن خودکار</Text>
              <Select.Root value={String(timeoutMs)} onValueChange={handleTimeoutChange}>
                <Select.Trigger aria-label="زمان قفل خودکار" />
                <Select.Content>
                  {APP_LOCK_TIMEOUT_OPTIONS.map((option) => (
                    <Select.Item key={option.value} value={String(option.value)}>
                      {option.label}
                    </Select.Item>
                  ))}
                </Select.Content>
              </Select.Root>
            </Flex>

            <Flex gap="2" wrap="wrap">
              <Button
                type="button"
                variant="soft"
                onClick={() => {
                  resetInputs();
                  setActionMode(actionMode === "change" ? "none" : "change");
                }}
              >
                تغییر رمز قفل
              </Button>
              <Button
                type="button"
                variant="soft"
                color="amber"
                onClick={() => window.dispatchEvent(new Event("device-lock-now"))}
              >
                قفل کردن فوری برنامه
              </Button>
            </Flex>

            {actionMode !== "none" ? (
              <form onSubmit={(e) => void handleChangeOrDisable(e)}>
                <Flex direction="column" gap="3" pt="2">
                  <Text size="2" weight="medium">
                    {actionMode === "disable"
                      ? "برای غیرفعال کردن قفل، رمز فعلی را وارد کنید"
                      : "تغییر رمز قفل برنامه"}
                  </Text>
                  <TextInput
                    type="password"
                    inputMode="numeric"
                    autoComplete="current-password"
                    placeholder="رمز فعلی ۶ رقمی"
                    value={currentPin}
                    maxLength={6}
                    onChange={(e) => setCurrentPin(digits(e.target.value))}
                  />
                  {actionMode === "change" ? (
                    <>
                      <TextInput
                        type="password"
                        inputMode="numeric"
                        autoComplete="new-password"
                        placeholder="رمز جدید ۶ رقمی"
                        value={pin}
                        maxLength={6}
                        onChange={(e) => setPin(digits(e.target.value))}
                      />
                      <TextInput
                        type="password"
                        inputMode="numeric"
                        autoComplete="new-password"
                        placeholder="تکرار رمز جدید ۶ رقمی"
                        value={repeat}
                        maxLength={6}
                        onChange={(e) => setRepeat(digits(e.target.value))}
                      />
                    </>
                  ) : null}
                  <Flex gap="2" wrap="wrap">
                    <Button
                      type="submit"
                      color={actionMode === "disable" ? "red" : undefined}
                      loading={busy}
                    >
                      {actionMode === "disable" ? "تأیید و غیرفعال‌سازی" : "ثبت رمز جدید"}
                    </Button>
                    <Button
                      type="button"
                      variant="soft"
                      color="gray"
                      onClick={() => {
                        resetInputs();
                        setActionMode("none");
                      }}
                    >
                      انصراف
                    </Button>
                  </Flex>
                </Flex>
              </form>
            ) : null}
          </Flex>
        ) : null}
      </Flex>
    </Card>
  );
}

function Gate({ account, children }: { account: number; children: ReactNode }) {
  const { logout } = useAuth();
  const key = keyFor(account);
  const hiddenKey = hiddenAtKeyFor(account);
  const [locked, setLocked] = useState(() => Boolean(readLockEntry(key)));
  const [pin, setPin] = useState("");
  const [error, setError] = useState("");
  const [forgotOpen, setForgotOpen] = useState(false);

  const lockNow = useCallback(() => {
    if (!readLockEntry(key)) {
      setLocked(false);
      return;
    }
    setPin("");
    setError("");
    setLocked(true);
  }, [key]);

  useEffect(() => {
    const onVisibility = () => {
      const entry = readLockEntry(key);
      if (!entry) {
        setLocked(false);
        return;
      }
      if (document.hidden) {
        localStorage.setItem(hiddenKey, String(Date.now()));
        if ((entry.timeoutMs ?? 0) === 0) lockNow();
      } else {
        const rawHidden = localStorage.getItem(hiddenKey);
        const hiddenAt = rawHidden ? Number(rawHidden) : null;
        localStorage.removeItem(hiddenKey);
        if (shouldLockAfterBackground(hiddenAt, Date.now(), entry.timeoutMs ?? 0)) {
          lockNow();
        }
      }
    };
    const onPageHide = () => {
      const entry = readLockEntry(key);
      if (!entry) return;
      localStorage.setItem(hiddenKey, String(Date.now()));
      if ((entry.timeoutMs ?? 0) === 0) lockNow();
    };
    const onStorage = (e: StorageEvent) => {
      if (e.key === key || !e.key) {
        setLocked(Boolean(readLockEntry(key)));
      }
    };
    const onLockChange = () => {
      if (!readLockEntry(key)) {
        setLocked(false);
      }
    };
    document.addEventListener("visibilitychange", onVisibility);
    window.addEventListener("pagehide", onPageHide);
    window.addEventListener("storage", onStorage);
    window.addEventListener("device-lock-change", onLockChange);
    window.addEventListener("device-lock-now", lockNow);
    return () => {
      document.removeEventListener("visibilitychange", onVisibility);
      window.removeEventListener("pagehide", onPageHide);
      window.removeEventListener("storage", onStorage);
      window.removeEventListener("device-lock-change", onLockChange);
      window.removeEventListener("device-lock-now", lockNow);
    };
  }, [hiddenKey, key, lockNow]);

  const modal = useRef<HTMLDialogElement>(null);
  useLayoutEffect(() => {
    if (locked && modal.current && !modal.current.open) modal.current.showModal();
  }, [locked]);

  const submitPin = useCallback(
    async (candidate: string) => {
      if (candidate.length !== 6) return;
      try {
        const entry = readLockEntry(key);
        if (!entry) {
          setLocked(false);
          return;
        }
        if (Number(entry.retryAfter) > Date.now()) {
          const seconds = Math.max(1, Math.ceil((Number(entry.retryAfter) - Date.now()) / 1000));
          setError(`کمی صبر کنید (${seconds.toLocaleString("fa-IR")} ثانیه) و دوباره تلاش کنید.`);
          setPin("");
          return;
        }
        const rawBefore = localStorage.getItem(key);
        if ((await verifier(candidate, entry.salt)) === entry.hash && localStorage.getItem(key) === rawBefore) {
          localStorage.setItem(
            key,
            JSON.stringify({ salt: entry.salt, hash: entry.hash, timeoutMs: entry.timeoutMs ?? 0 }),
          );
          setError("");
          setLocked(false);
          setPin("");
        } else {
          const failures = (entry.failures ?? 0) + 1;
          const retryAfter = Date.now() + Math.min(60000, 500 * 2 ** Math.min(failures, 7));
          localStorage.setItem(
            key,
            JSON.stringify({ ...entry, failures, retryAfter }),
          );
          setError("رمز برنامه صحیح نیست.");
          setPin("");
        }
      } catch {
        setError("باز کردن قفل ممکن نشد.");
        setPin("");
      }
    },
    [key],
  );

  const appendDigit = (digit: string) => {
    if (pin.length >= 6) return;
    const next = `${pin}${digit}`;
    setPin(next);
    setError("");
    if (next.length === 6) void submitPin(next);
  };

  return (
    <>
      <div hidden={locked} inert={locked}>
        {children}
      </div>
      {locked && (
        <dialog
          className="device-lock-modal"
          ref={modal}
          onCancel={(event) => event.preventDefault()}
        >
          <Flex align="center" justify="center" minHeight="100dvh" p="4" dir="rtl">
            <Card size="4" style={{ width: "min(380px, 100%)" }}>
              <form
                onSubmit={(e) => {
                  e.preventDefault();
                  void submitPin(pin);
                }}
              >
                <Flex direction="column" align="center" gap="4">
                  <Box className="card-title-icon" aria-hidden="true">
                    <LockClosedIcon width="24" height="24" />
                  </Box>
                  <Box style={{ textAlign: "center" }}>
                    <Text as="div" size="5" weight="bold">قفل برنامه تنظیم</Text>
                    <Text as="p" size="2" color="gray" mt="1">
                      برای ادامه کار رمز ۶ رقمی خود را وارد کنید.
                    </Text>
                  </Box>

                  <Flex gap="3" aria-label="وضعیت ارقام واردشده" dir="ltr">
                    {Array.from({ length: 6 }, (_, index) => (
                      <span
                        key={index}
                        style={{
                          width: 14,
                          height: 14,
                          borderRadius: "9999px",
                          border: "2px solid var(--accent-9)",
                          background: index < pin.length ? "var(--accent-9)" : "transparent",
                          transition: "background-color 120ms ease",
                        }}
                      />
                    ))}
                  </Flex>

                  <input
                    aria-label="رمز قفل برنامه"
                    type="password"
                    inputMode="numeric"
                    maxLength={6}
                    value={pin}
                    onChange={(e) => {
                      const next = digits(e.target.value);
                      setPin(next);
                      setError("");
                      if (next.length === 6) void submitPin(next);
                    }}
                    style={{ position: "absolute", opacity: 0, pointerEvents: "none", width: 1, height: 1 }}
                  />

                  <Grid columns="3" gap="2" width="100%" dir="ltr">
                    {["1", "2", "3", "4", "5", "6", "7", "8", "9"].map((digit) => (
                      <Button
                        key={digit}
                        type="button"
                        size="3"
                        variant="surface"
                        onClick={() => appendDigit(digit)}
                      >
                        {Number(digit).toLocaleString("fa-IR")}
                      </Button>
                    ))}
                    <Button
                      type="button"
                      size="3"
                      variant="soft"
                      color="gray"
                      onClick={() => {
                        setPin("");
                        setError("");
                      }}
                    >
                      پاک
                    </Button>
                    <Button
                      key="0"
                      type="button"
                      size="3"
                      variant="surface"
                      onClick={() => appendDigit("0")}
                    >
                      ۰
                    </Button>
                    <Button
                      type="button"
                      size="3"
                      variant="soft"
                      color="gray"
                      aria-label="حذف آخرین رقم"
                      onClick={() => setPin((current) => current.slice(0, -1))}
                    >
                      ⌫
                    </Button>
                  </Grid>

                  <Button type="submit" size="3" style={{ width: "100%" }} disabled={pin.length !== 6}>
                    ورود به برنامه
                  </Button>

                  {error ? (
                    <Text role="alert" size="2" color="red" style={{ textAlign: "center" }}>
                      {error}
                    </Text>
                  ) : null}

                  <Button
                    type="button"
                    variant="ghost"
                    color="gray"
                    size="2"
                    onClick={() => setForgotOpen((open) => !open)}
                  >
                    فراموشی رمز قفل؟
                  </Button>

                  {forgotOpen ? (
                    <Flex direction="column" gap="2" width="100%">
                      <Text size="1" color="gray" style={{ textAlign: "center" }}>
                        در صورت فراموشی رمز قفل، می‌توانید از حساب خارج شده و دوباره با شماره/نام کاربری وارد شوید. اطلاعات کسب‌وکار و پیش‌نویس‌های شما حذف نمی‌شوند.
                      </Text>
                      <Button
                        type="button"
                        variant="soft"
                        color="red"
                        size="2"
                        onClick={() => {
                          localStorage.removeItem(key);
                          localStorage.removeItem(hiddenKey);
                          void logout();
                        }}
                      >
                        خروج و ورود مجدد
                      </Button>
                    </Flex>
                  ) : null}
                </Flex>
              </form>
            </Card>
          </Flex>
        </dialog>
      )}
    </>
  );
}

export function DeviceLock({ children }: { children: ReactNode }) {
  const { user } = useAuth();
  return user ? (
    <Gate account={user.id} key={user.id}>
      {children}
    </Gate>
  ) : (
    children
  );
}
