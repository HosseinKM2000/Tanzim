import { useAuth } from "@/shared/auth/use-auth";
import { Button } from "@/shared/ui/button/button";
import { SwitchInput } from "@/shared/ui/button/toggle-button";
import { FormField } from "@/shared/ui/form/field/form-field";
import { SelectInput } from "@/shared/ui/form/input/select-input";
import { TextInput } from "@/shared/ui/form/input/text-input";
import { PageGuide } from "@/features/app/layout/page-guide";
import { ApiError } from "@/shared/api/api-error";
import { userErrorMessage } from "@/shared/lib/presentation/user-error";
import { TokensIcon } from "@radix-ui/react-icons";
import { Box, Callout, Card, Flex, Grid, Spinner, Text } from "@radix-ui/themes";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { toast } from "sonner";
import {
  getIdentificationSettings,
  updateIdentificationSettings,
  type BarcodeMode,
  type IdentificationSettings,
  type SkuMode,
} from "./identification-settings.api";

const queryKey = ["store-identification-settings"] as const;

export function IdentificationSettingsPage() {
  const { user, loading: authLoading } = useAuth();
  const canManage = Boolean(user?.is_store_owner || user?.is_system_admin);
  const queryClient = useQueryClient();
  const query = useQuery({ queryKey, queryFn: getIdentificationSettings, enabled: canManage });
  const [draftOverride, setDraftOverride] = useState<IdentificationSettings | null>(null);
  const draft = draftOverride ?? query.data ?? null;
  const mutation = useMutation({
    mutationFn: updateIdentificationSettings,
    onSuccess: (value) => {
      queryClient.setQueryData(queryKey, value);
      setDraftOverride(null);
      toast.success("تنظیمات شناسه محصول ذخیره شد");
    },
    onError: (error) => {
      if (error instanceof ApiError && error.status === 409 && error.message === "IDENTIFICATION_SETTINGS_VERSION_CONFLICT") {
        setDraftOverride(null);
        void query.refetch();
      }
      toast.error(userErrorMessage(error, "ذخیره تنظیمات انجام نشد."));
    },
  });

  if (authLoading) return <Flex justify="center" py="9"><Spinner size="3" /></Flex>;
  if (!canManage) {
    return <Callout.Root color="red" dir="rtl"><Callout.Text>تنها مالک مجموعه می‌تواند سیاست شناسه محصولات را تغییر دهد.</Callout.Text></Callout.Root>;
  }
  if (query.isError) return <Callout.Root color="red" dir="rtl"><Callout.Text>{userErrorMessage(query.error, "دریافت تنظیمات انجام نشد.")}</Callout.Text></Callout.Root>;
  if (query.isLoading || !draft) return <Flex justify="center" py="9"><Spinner size="3" /></Flex>;

  const automatic = draft.sku_mode === "automatic" || draft.sku_mode === "hybrid";
  const save = () => mutation.mutate({
    expected_version: draft.version,
    sku_mode: draft.sku_mode,
    barcode_mode: draft.barcode_mode,
    sku_prefix: draft.sku_prefix?.trim() || null,
    sku_suffix: draft.sku_suffix?.trim() || null,
    sku_separator: draft.sku_separator,
    sequence_width: draft.sequence_width,
    sku_template: draft.sku_template?.trim() || null,
    allow_manual_override: draft.allow_manual_override,
    default_internal_symbology: draft.default_internal_symbology,
  });

  return <Box className="space-y-5" dir="rtl">
    <PageGuide section="تنظیمات" sectionTo="/setting" title="شناسه محصول" description="روش SKU و بارکد مجموعه را بدون تغییر شناسه‌های فعلی تعیین کنید." icon={TokensIcon} helpTopic="products" />
    {draft.version === 0 || (draft.sku_mode === "legacy" && draft.barcode_mode === "legacy") ? <Callout.Root color="amber"><Callout.Text>حالت سازگاری فعال است. محصولات و بارکدهای فعلی بدون تغییر باقی می‌مانند تا سیاست جدید را صریحاً ذخیره کنید.</Callout.Text></Callout.Root> : null}
    <Card size="3">
      <Flex direction="column" gap="5">
        <Box><Text as="div" size="5" weight="bold">سیاست شناسایی کالا</Text><Text as="div" size="2" color="gray" mt="1">تغییر قالب، SKUهای قبلی را بازنویسی نمی‌کند.</Text></Box>
        <Grid columns={{ initial: "1", md: "2" }} gap="4">
          <FormField id="sku_mode" label="روش SKU"><SelectInput value={draft.sku_mode} onValueChange={(value) => setDraftOverride({ ...draft, sku_mode: value as SkuMode })} options={[
            { value: "legacy", label: "سازگاری با وضعیت فعلی" }, { value: "manual", label: "ورود دستی" }, { value: "automatic", label: "تولید خودکار" }, { value: "imported", label: "مدیریت از طریق ورود فایل" }, { value: "external", label: "مدیریت توسط سیستم خارجی" }, { value: "hybrid", label: "ترکیبی" },
          ]} /></FormField>
          <FormField id="barcode_mode" label="روش بارکد"><SelectInput value={draft.barcode_mode} onValueChange={(value) => setDraftOverride({ ...draft, barcode_mode: value as BarcodeMode })} options={[
            { value: "legacy", label: "سازگاری با وضعیت فعلی" }, { value: "existing", label: "بارکد موجود سازنده" }, { value: "internal", label: "بارکد داخلی تنظیم" }, { value: "hybrid", label: "ترکیبی" }, { value: "external", label: "سیستم خارجی" },
          ]} /></FormField>
        </Grid>
        {automatic ? <Grid columns={{ initial: "1", sm: "2", md: "4" }} gap="4">
          <FormField id="sku_prefix" label="پیشوند"><TextInput value={draft.sku_prefix ?? ""} onChange={(event) => setDraftOverride({ ...draft, sku_prefix: event.target.value })} placeholder="PRD" /></FormField>
          <FormField id="sku_separator" label="جداکننده"><TextInput value={draft.sku_separator} onChange={(event) => setDraftOverride({ ...draft, sku_separator: event.target.value })} maxLength={4} /></FormField>
          <FormField id="sequence_width" label="طول شماره"><TextInput type="number" min={1} max={18} value={draft.sequence_width} onChange={(event) => setDraftOverride({ ...draft, sequence_width: Math.max(1, Math.min(18, Number(event.target.value) || 1)) })} /></FormField>
          <FormField id="sku_suffix" label="پسوند"><TextInput value={draft.sku_suffix ?? ""} onChange={(event) => setDraftOverride({ ...draft, sku_suffix: event.target.value })} /></FormField>
        </Grid> : null}
        {automatic && draft.next_sku_preview ? <Callout.Root color="green"><Callout.Text>پیش‌نمایش کد بعدی: <Text dir="ltr" weight="bold">{draft.next_sku_preview}</Text></Callout.Text></Callout.Root> : null}
        {draft.sku_mode === "automatic" ? <Flex align="center" gap="3"><SwitchInput id="allow_manual_override" checked={draft.allow_manual_override} onCheckedChange={(checked) => setDraftOverride({ ...draft, allow_manual_override: checked })} /><Text as="label" htmlFor="allow_manual_override" size="2">اجازه ورود دستی به مالک</Text></Flex> : null}
        <Callout.Root color="blue"><Callout.Text>SKU ترتیبی در حالت آفلاین تنها پس از فعال‌شدن تخصیص امن بلوک شماره استفاده خواهد شد. این صفحه هیچ شماره‌ای را روی دستگاه به‌صورت مستقل تولید نمی‌کند.</Callout.Text></Callout.Root>
        <Flex justify="end"><Button loading={mutation.isPending} disabled={mutation.isPending} onClick={save}>ذخیره سیاست شناسه</Button></Flex>
      </Flex>
    </Card>
  </Box>;
}
