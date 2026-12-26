import { Box, Flex, RadioCards, Text } from "@radix-ui/themes";
import { useQueryClient } from "@tanstack/react-query";
import { useState, useSyncExternalStore } from "react";
import { toast } from "sonner";
import { authKeys } from "@/features/auth/query/query-keys";
import { accessState } from "@/shared/access/access-state";
import { useOnline } from "@/shared/lib/infrastructure/sync/use-sync-status";
import { ConfirmDialog } from "@/shared/ui/dialog/confirm-dialog";
import { updatePriceDisplayUnit } from "../../api/profiles.api";
import type { PriceDisplayUnit } from "@/shared/lib/money/money";

export function PriceUnitSettings() {
  useSyncExternalStore(accessState.subscribe, accessState.revision, accessState.revision);
  const queryClient = useQueryClient();
  const user = accessState.user();
  const online = useOnline();
  const current = user?.price_display_unit === "RIAL" || user?.store_currency_unit === "rial" ? "RIAL" : "TOMAN";
  const [pending, setPending] = useState<PriceDisplayUnit | null>(null);
  const [saving, setSaving] = useState(false);
  if (!user?.is_store_owner && !user?.is_system_admin) return null;

  const save = async () => {
    if (!pending || pending === current || !online) return;
    setSaving(true);
    try {
      const updated = await updatePriceDisplayUnit(pending);
      accessState.saveUser(updated);
      queryClient.setQueryData(authKeys.me, updated);
      setPending(null);
      toast.success(`واحد قیمت فروشگاه به ${pending === "RIAL" ? "ریال" : "تومان"} تغییر کرد.`);
    } catch {
      toast.error("تغییر واحد قیمت انجام نشد. دوباره تلاش کنید.");
    } finally {
      setSaving(false);
    }
  };

  return (
    <section className="settings-choice-panel" aria-labelledby="price-unit-title">
      <Box className="settings-panel-heading">
        <Text id="price-unit-title" size="4" weight="bold">واحد ورود و نمایش قیمت</Text>
        <Text size="2" color="gray">همه قیمت‌ها با این واحد نشان داده و وارد می‌شوند. تغییر واحد، مبلغ‌های ذخیره‌شده را تغییر نمی‌دهد.</Text>
      </Box>
      <RadioCards.Root mt="4" value={current} disabled={!online || saving} onValueChange={(value) => {
        const next = value as PriceDisplayUnit;
        if (next !== current) setPending(next);
      }}>
        <RadioCards.Item value="TOMAN"><Flex direction="column"><Text weight="bold">تومان</Text><Text size="1" color="gray">مثال: ۱۲٬۵۰۰ تومان</Text></Flex></RadioCards.Item>
        <RadioCards.Item value="RIAL"><Flex direction="column"><Text weight="bold">ریال</Text><Text size="1" color="gray">مثال همان مبلغ: ۱۲۵٬۰۰۰ ریال</Text></Flex></RadioCards.Item>
      </RadioCards.Root>
      {!online ? <Text as="div" mt="3" size="2" color="amber">تغییر واحد قیمت فقط هنگام اتصال به اینترنت ممکن است.</Text> : null}
      <ConfirmDialog
        open={pending !== null}
        onOpenChange={(open) => { if (!open) setPending(null); }}
        title="تغییر واحد قیمت فروشگاه؟"
        description={`از این پس همه قیمت‌ها به ${pending === "RIAL" ? "ریال" : "تومان"} وارد و نمایش داده می‌شوند. داده‌های قبلی تبدیل نمایشی می‌شوند و مبلغ واقعی آن‌ها عوض نمی‌شود.`}
        details={<Text size="2">این تنظیم برای تمام اعضای همین فروشگاه اعمال می‌شود.</Text>}
        confirmLabel="تغییر واحد"
        loading={saving}
        disabled={!online}
        onConfirm={() => void save()}
      />
    </section>
  );
}
