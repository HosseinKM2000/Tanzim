import { useEffect, useMemo, useRef, useState } from "react";
import { Badge, Box, Callout, Dialog, Flex, Grid, Text, TextField } from "@radix-ui/themes";
import { Select } from "@/shared/ui/select";
import { Bell, Check, Coins, Layers3, TriangleAlert, X } from "lucide-react";
import { Button } from "@/shared/ui/button/button";
import { useCategories } from "@/features/setting/mutations/use-categories";
import { useBulkUpdateProducts } from "../mutations/use-products";
import {
  buildBulkProductIntent,
  calculatePercentagePrice,
  hasBulkProductChanges,
  normalizeOptionalPercentage,
  normalizePercentageInput,
  type BulkAlertChoice,
  type BulkCategoryChoice,
} from "../services/bulk-edit-intent";
import type { BulkProductIntent } from "../services/inventory-service";
import { inventoryRepository } from "../services/inventory.repository";
import type { Product } from "../types";
import { normalizeOptionalInteger } from "../services/localized-integer";
import { notifyToast } from "@/shared/lib/notifications/toast";
import { usePersistentDraft } from "@/shared/lib/drafts/use-persistent-draft";
import { LowStockThresholdField } from "./low-stock-threshold-field";
import { ConfirmDialog } from "@/shared/ui/dialog/confirm-dialog";
import { confirmRecategorization, previewRecategorization, type RecategorizationPreview } from "@/features/setting/api/taxonomy.api";
import { syncMetadataStorage } from "@/shared/lib/infrastructure/storage/sync-metadata-storage";
import { syncService } from "@/shared/lib/infrastructure/sync/sync-service";
import {
  assertSyncAccountCurrent,
  captureSyncAccountContext,
} from "@/shared/lib/infrastructure/sync/sync-account-context";
import { useCurrencyLabel } from "@/shared/lib/currency";
import { canonicalToDisplay } from "@/shared/lib/money/money";

type Props = {
  open: boolean;
  selectedIds: number[];
  onOpenChange(open: boolean): void;
  onComplete(updatedIds: number[]): void;
};

export function BulkEditDialog({ open, selectedIds, onOpenChange, onComplete }: Props) {
  const currencyLabel = useCurrencyLabel();
  const { data: categories = [] } = useCategories();
  const mutation = useBulkUpdateProducts();
  const submitting = useRef(false);
  const [category, setCategory] = useState<BulkCategoryChoice>("unchanged");
  const [price, setPrice] = useState("");
  const [alert, setAlert] = useState<BulkAlertChoice>("unchanged");
  const [threshold, setThreshold] = useState("");
  const [selectedProducts, setSelectedProducts] = useState<Product[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [pendingRecategorization, setPendingRecategorization] = useState<{
    preview: RecategorizationPreview;
    remaining: BulkProductIntent;
  } | null>(null);
  const [recategorizationBusy, setRecategorizationBusy] = useState(false);

  const values = { category, priceIncreasePercent: price, alert, threshold };
  const intent = buildBulkProductIntent(values);
  const effective = hasBulkProductChanges(intent);
  const percentValue = normalizeOptionalPercentage(price);
  const thresholdValue = normalizeOptionalInteger(threshold);

  const draft = usePersistentDraft<{
    category: BulkCategoryChoice;
    price: string;
    alert: BulkAlertChoice;
    threshold: string;
  }>({
    formType: "bulk_edit",
    recordId: "active",
    schemaVersion: 1,
    enabled: open,
    isMeaningful: (p) => Boolean(p.category !== "unchanged" || p.price || p.alert !== "unchanged" || p.threshold),
    onRestore: (p) => {
      setCategory(p.category);
      setPrice(p.price);
      setAlert(p.alert);
      setThreshold(p.threshold);
    },
  });

  useEffect(() => {
    if (!open) return;
    let active = true;
    void Promise.all(selectedIds.map((id) => inventoryRepository.get(id))).then((items) => {
      if (active) setSelectedProducts(items.filter((item): item is Product => Boolean(item)));
    });
    return () => { active = false; };
  }, [open, selectedIds]);

  useEffect(() => {
    if (!open) return;
    draft.scheduleSave({ category, price, alert, threshold });
  }, [open, category, price, alert, threshold, draft.scheduleSave]);

  const pricePreview = useMemo(() => {
    if (percentValue === undefined || !Number.isFinite(percentValue) || percentValue <= 0) return null;
    const samples: Array<{ id: number; name: string; current: number; next: number }> = [];
    let affected = 0;
    let skipped = 0;
    for (const item of selectedProducts) {
      const current = item.sale_price ?? item.price;
      const next = calculatePercentagePrice(current, percentValue, item.price_missing);
      if (next == null) {
        skipped += 1;
      } else {
        affected += 1;
        if (samples.length < 3) {
          samples.push({
            id: item.id,
            name: item.custom_label?.trim() || item.catalog_product?.name?.trim() || "محصول",
            current,
            next,
          });
        }
      }
    }
    return { affected, skipped, samples };
  }, [percentValue, selectedProducts]);

  const reset = () => {
    setCategory("unchanged");
    setPrice("");
    setAlert("unchanged");
    setThreshold("");
    setError(null);
  };

  const changeOpen = (next: boolean) => {
    if (mutation.isPending) return;
    if (!next) reset();
    onOpenChange(next);
  };

  const submit = async () => {
    if (submitting.current || !effective) return;
    if ((percentValue !== undefined && (!Number.isFinite(percentValue) || percentValue <= 0 || percentValue > 10000)) ||
        (thresholdValue !== undefined && !Number.isSafeInteger(thresholdValue))) {
      const msg = "درصد افزایش باید عددی معتبر و بزرگ‌تر از صفر و حد هشدار عدد صحیح نامنفی باشد";
      setError(msg);
      notifyToast.error(msg);
      return;
    }
    submitting.current = true; setError(null);
    const account = captureSyncAccountContext();
    try {
      const taxonomyVersion = await syncMetadataStorage.getString("taxonomy-version");
      assertSyncAccountCurrent(account);
      if (taxonomyVersion && intent.categoryId !== undefined) {
        if (intent.categoryId == null) throw new Error("پس از پذیرش دسته‌بندی جدید، حذف دسته از محصولات مجاز نیست.");
        const preview = await previewRecategorization(selectedIds, intent.categoryId);
        assertSyncAccountCurrent(account);
        const remaining = { ...intent };
        delete remaining.categoryId;
        setPendingRecategorization({ preview, remaining });
        return;
      }
      const updated = await mutation.mutateAsync({ ids: selectedIds, intent });
      assertSyncAccountCurrent(account);
      await draft.clearDraft();
      notifyToast.success(`${updated.length.toLocaleString("fa-IR")} محصول به‌صورت محلی و پایدار ویرایش شد`);
      onComplete(updated.map((product) => product.id));
      reset();
      onOpenChange(false);
    } catch (cause) {
      const msg = cause instanceof Error ? cause.message : "ویرایش گروهی انجام نشد";
      setError(msg);
      notifyToast.error(msg);
    } finally { submitting.current = false; }
  };

  return <><Dialog.Root open={open} onOpenChange={changeOpen}>
    <Dialog.Content dir="rtl" maxWidth="700px" className="bulk-edit-dialog">
      <header className="bulk-edit-dialog__header">
        <div className="bulk-edit-dialog__heading">
          <Dialog.Title className="bulk-edit-dialog__title">ویرایش گروهی محصولات</Dialog.Title>
          <Badge color="violet" size="2" className="bulk-edit-dialog__count">{selectedIds.length.toLocaleString("fa-IR")} محصول</Badge>
        </div>
        <Dialog.Close>
          <button type="button" className="bulk-edit-dialog__close" aria-label="بستن ویرایش گروهی" disabled={mutation.isPending}>
            <X size={22} aria-hidden="true" />
          </button>
        </Dialog.Close>
      </header>
      <Dialog.Description className="sr-only">فقط فیلدهایی که مقدار می‌گیرند تغییر می‌کنند.</Dialog.Description>
      <div className="bulk-edit-dialog__body">
        <Grid columns={{ initial: "1", sm: "2" }} gap="4" align="start" className="bulk-edit-dialog__grid">
          <Flex direction="column" gap="2" className="bulk-edit-dialog__field">
            <Text as="label" htmlFor="bulk-category" size="2" weight="bold" className="bulk-edit-dialog__label"><Layers3 aria-hidden="true" />دسته‌بندی</Text>
            <Select.Root value={category} onValueChange={(value) => setCategory(value as BulkCategoryChoice)}>
              <Select.Trigger id="bulk-category" aria-label="دسته‌بندی جدید" className="bulk-edit-dialog__control" />
              <Select.Content>
                <Select.Item value="unchanged">بدون تغییر</Select.Item>
                <Select.Item value="remove">حذف دسته‌بندی</Select.Item>
                {categories.map((item) => <Select.Item key={item.id} value={String(item.id)}>{item.name}</Select.Item>)}
              </Select.Content>
            </Select.Root>
          </Flex>
          <Flex direction="column" gap="2" className="bulk-edit-dialog__field">
            <Text as="label" htmlFor="bulk-price" size="2" weight="bold" className="bulk-edit-dialog__label"><Coins aria-hidden="true" />درصد افزایش قیمت</Text>
            <TextField.Root
              id="bulk-price"
              value={price}
              inputMode="decimal"
              dir="ltr"
              placeholder="مثلاً ۱۰ یا ۲.۵"
              className="bulk-edit-dialog__control"
              onChange={(event) => setPrice(normalizePercentageInput(event.target.value))}
            >
              <TextField.Slot side="right">٪</TextField.Slot>
            </TextField.Root>
            <Text size="1" color="gray">
              درصد واردشده بر اساس قیمت فعلی هر محصول محاسبه می‌شود (محصولات بدون قیمت تغییر نمی‌کنند).
            </Text>
            {pricePreview ? (
              <Box className="rounded-xl border border-violet-200/80 bg-violet-50/50 p-2.5 dark:border-violet-800/60 dark:bg-violet-950/20">
                <Text as="div" size="1" weight="bold" color="violet">
                  پیش‌نمایش: {pricePreview.affected.toLocaleString("fa-IR")} محصول مشمول تغییر
                  {pricePreview.skipped > 0 ? ` (${pricePreview.skipped.toLocaleString("fa-IR")} مورد بدون قیمت بدون تغییر)` : ""}
                </Text>
                {pricePreview.samples.map((s) => (
                  <Text as="div" size="1" color="gray" key={s.id} mt="1">
                    {s.name}: {canonicalToDisplay(s.current).toLocaleString("fa-IR")} ←{" "}
                    <strong className="text-emerald-700 dark:text-emerald-400">{canonicalToDisplay(s.next).toLocaleString("fa-IR")} {currencyLabel}</strong>
                  </Text>
                ))}
              </Box>
            ) : null}
          </Flex>
          <Flex direction="column" gap="2" className="bulk-edit-dialog__field">
            <Text size="2" weight="bold" className="bulk-edit-dialog__label"><TriangleAlert aria-hidden="true" />وضعیت هشدار موجودی</Text>
            <Select.Root value={alert} onValueChange={(value) => setAlert(value as BulkAlertChoice)}>
              <Select.Trigger aria-label="وضعیت هشدار موجودی" className="bulk-edit-dialog__control" />
              <Select.Content>
                <Select.Item value="unchanged">بدون تغییر</Select.Item>
                <Select.Item value="enable">فعال</Select.Item>
                <Select.Item value="disable">غیرفعال</Select.Item>
              </Select.Content>
            </Select.Root>
          </Flex>
          <div className="bulk-edit-dialog__field bulk-edit-dialog__threshold">
            <Bell className="bulk-edit-dialog__threshold-icon" aria-hidden="true" />
            <LowStockThresholdField id="bulk-low-stock-threshold" value={threshold} optional onValueChange={setThreshold} />
          </div>
        </Grid>
        {error && <Callout.Root color="red" role="alert"><Callout.Text>{error}</Callout.Text></Callout.Root>}
      </div>
      <footer className="bulk-edit-dialog__actions">
        <Button intent="positive" className="bulk-edit-dialog__submit" rightIcon={<Check size={20} aria-hidden="true" />} disabled={!effective} loading={mutation.isPending} onClick={() => void submit()}>اعمال تغییرات</Button>
        <Dialog.Close><Button variant="soft" color="gray" className="bulk-edit-dialog__cancel" disabled={mutation.isPending}>انصراف</Button></Dialog.Close>
      </footer>
    </Dialog.Content>
  </Dialog.Root>
  <ConfirmDialog
    open={pendingRecategorization !== null}
    onOpenChange={(next) => { if (!next) setPendingRecategorization(null); }}
    title="تغییر دسته گروهی و جایگزینی بارکدها؟"
    description="این تأیید فقط برای محصولات و نسخه‌های همین پیش‌نمایش معتبر است. بارکدهای خارجی حفظ و بارکدهای داخلی فعال بازنشسته می‌شوند."
    details={pendingRecategorization ? (
      <Flex direction="column" gap="1">
        <Text size="2">محصول متاثر: {pendingRecategorization.preview.targets.length.toLocaleString("fa-IR")}</Text>
        <Text size="2">لیبل نیازمند چاپ مجدد: {pendingRecategorization.preview.targets.reduce((sum, target) => sum + target.internal_labels_to_replace, 0).toLocaleString("fa-IR")}</Text>
      </Flex>
    ) : null}
    confirmLabel="تأیید تغییر گروهی"
    cancelLabel="لغو"
    loading={recategorizationBusy}
    onConfirm={() => {
      if (!pendingRecategorization) return;
      const account = captureSyncAccountContext();
      setRecategorizationBusy(true);
      void (async () => {
        try {
          await confirmRecategorization(pendingRecategorization.preview);
          assertSyncAccountCurrent(account);
          if (hasBulkProductChanges(pendingRecategorization.remaining)) {
            await mutation.mutateAsync({ ids: selectedIds, intent: pendingRecategorization.remaining });
            assertSyncAccountCurrent(account);
          }
          await syncService.sync();
          assertSyncAccountCurrent(account);
          notifyToast.success(`${selectedIds.length.toLocaleString("fa-IR")} محصول با ثبت سابقه تغییر دسته یافت`);
          await draft.clearDraft();
          onComplete(selectedIds);
          setPendingRecategorization(null);
          reset();
          onOpenChange(false);
        } catch (cause) {
          setError(cause instanceof Error ? cause.message : "تغییر دسته گروهی انجام نشد");
        } finally {
          setRecategorizationBusy(false);
        }
      })();
    }}
  />
  </>;
}
