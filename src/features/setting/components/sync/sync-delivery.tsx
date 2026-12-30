import { Box, Card, Flex, Select, Switch, Text } from "@radix-ui/themes";
import { useEffect, useState } from "react";
import { intervals, preferenceKey, readPreference, savePreference, type Delivery } from "@/shared/lib/infrastructure/sync/sync-preference";
import { syncService } from "@/shared/lib/infrastructure/sync/sync-service";

export function SyncDelivery() {
  const key = preferenceKey();
  if (!key) return <Text as="p" mt="4" size="2">در حالت تیمی، ثبت تغییرات به تأیید آنلاین سرور نیاز دارد.</Text>;
  return <DeliverySettings key={key} storageKey={key} />;
}

function DeliverySettings({ storageKey }: { storageKey: string }) {
  const [mode, setMode] = useState(() => readPreference(storageKey).mode);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    const refresh = (event: StorageEvent) => {
      if (!event.key || event.key === storageKey) setMode(readPreference(storageKey).mode);
    };
    window.addEventListener("storage", refresh);
    return () => window.removeEventListener("storage", refresh);
  }, [storageKey]);

  function change(value: Delivery) {
    try {
      savePreference(storageKey, value);
      setMode(value);
      setFailed(false);
      if (value === "instant") void syncService.sync();
    } catch { setFailed(true); }
  }

  return (
    <Card mt="4" size="2">
      <Flex align="center" justify="between" gap="3" wrap="wrap">
        <Flex asChild align="center" gap="3">
          <label>
            <Switch checked={mode !== "manual"} onCheckedChange={enabled => change(enabled ? "instant" : "manual")} />
            <Text weight="bold">ارسال خودکار صف تغییرات</Text>
          </label>
        </Flex>
        <Select.Root value={String(mode)} onValueChange={value => change(value === "manual" ? "manual" : intervals.find(n => String(n) === value) ?? "instant")}>
            <Select.Trigger aria-label="فاصله ارسال تغییرات" />
            <Select.Content>
              <Select.Item value="manual">فقط دستی</Select.Item>
              <Select.Item value="instant">بعد از هر تغییر</Select.Item>
              {intervals.map(minutes => (
                <Select.Item key={minutes} value={String(minutes)}>
                  هر {(minutes < 60 ? minutes : minutes / 60).toLocaleString("fa-IR")} {minutes < 60 ? "دقیقه" : "ساعت"}
                </Select.Item>
              ))}
            </Select.Content>
        </Select.Root>
      </Flex>
      <Box mt="2">
        <Text as="p" size="2" color="gray" aria-live="polite">
          {mode === "manual" ? "تغییرات روی این دستگاه می‌مانند. برای ارسال، «همگام‌سازی اکنون» را بزنید. روشن کردن کلید، صف را فوراً ارسال می‌کند."
            : mode === "instant" ? "تغییرات این فروشگاه در این دستگاه به محض اتصال ارسال می‌شوند."
            : "زمان‌بندی برای همین فروشگاه و دستگاه است. اگر برنامه بسته یا آفلاین باشد، ارسال پس از بازگشت و اتصال انجام می‌شود."}
        </Text>
        {failed && <Text color="red" role="alert">تنظیم ذخیره نشد. دسترسی به حافظه دستگاه را بررسی کنید.</Text>}
      </Box>
    </Card>
  );
}
