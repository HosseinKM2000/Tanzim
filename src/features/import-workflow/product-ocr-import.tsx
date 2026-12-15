import { useEffect, useMemo, useRef, useState } from "react";
import { CameraIcon, CheckCircledIcon, ImageIcon, UploadIcon } from "@radix-ui/react-icons";
import { Badge, Box, Callout, Card, Flex, Text, TextField } from "@radix-ui/themes";
import { Select } from "@/shared/ui/select";

import { inventoryService } from "@/features/app/inventory/services/inventory-service";
import type { Product } from "@/features/app/inventory/types";
import { Button } from "@/shared/ui/button/button";
import { ConfirmDialog } from "@/shared/ui/dialog/confirm-dialog";
import { userErrorMessage } from "@/shared/lib/presentation/user-error";
import { networkService } from "@/shared/lib/infrastructure/network/network-service";
import { assertSyncAccountCurrent, captureSyncAccountContext } from "@/shared/lib/infrastructure/sync/sync-account-context";
import { isTeamMode } from "@/shared/lib/infrastructure/sync/team-command.service";
import { syncService } from "@/shared/lib/infrastructure/sync/sync-service";
import { useOnline } from "@/shared/lib/infrastructure/sync/use-sync-status";
import { buildReviewRows, extractMockRows, summarizeReview, type ExtractedRow, type MockOcrScenario, type StockDirection } from "./mock-ocr-domain";
import { isMockOcrCommitEnabled, isMockOcrVisible } from "./mock-ocr-flags";
import { apiFetch } from "@/shared/api/client";
import { OCR_MAX_IMAGE_BYTES, OCR_MAX_PAGES, ocrTotalsMismatch, type OcrInvoiceResult } from "@/features/invoices/invoice-ocr.service";
import { extractProductRowsFromImage } from "./product-ocr.service";
import { applyProductOcrStock, validateProductOcrStock } from "./product-ocr-stock";
import { ImportCommitProgress, type ImportCommitPhase } from "./import-commit-progress";

const scenarioLabels: Record<MockOcrScenario, string> = {
  valid: "تصویر خوانا", missing: "فیلد ناقص", "persian-digits": "ارقام فارسی", ambiguous: "تطبیق مبهم",
  duplicates: "ردیف تکراری", multiple: "چند ردیف", "invalid-price": "قیمت نامعتبر", failure: "شکست استخراج",
};

const rowFields = [
  ["name", "نام کالا"], ["quantity", "تعداد"], ["purchasePrice", "قیمت خرید"], ["salePrice", "قیمت فروش"],
] as const;
const stateLabels = { MATCHED: "کالای موجود", AMBIGUOUS: "نیازمند تطبیق", NEW: "کالای جدید", INVALID: "نیازمند اصلاح", EXCLUDED: "کنارگذاشته‌شده" } as const;

export function ProductOcrImport() {
  const camera = useRef<HTMLInputElement>(null);
  const upload = useRef<HTMLInputElement>(null);
  const working = useRef(false);
  const imageUrl = useRef<string | null>(null);
  const online = useOnline();
  const [preview, setPreview] = useState<string | null>(null);
  const [files, setFiles] = useState<File[]>([]);
  const [scenario, setScenario] = useState<MockOcrScenario>("multiple");
  const [source, setSource] = useState<"image" | "mock" | null>(null);
  const [extracted, setExtracted] = useState<ExtractedRow[]>([]);
  const [products, setProducts] = useState<Product[]>([]);
  const [excluded, setExcluded] = useState(new Set<string>());
  const [completed, setCompleted] = useState(new Set<string>());
  const [uncertain, setUncertain] = useState(new Set<string>());
  const [direction, setDirection] = useState<StockDirection>("increase");
  const [updatePrices, setUpdatePrices] = useState(false);
  const [confirm, setConfirm] = useState(false);
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState<{ text: string; success?: boolean } | null>(null);
  const [ocrResult, setOcrResult] = useState<OcrInvoiceResult | null>(null);
  const [commitProgress, setCommitProgress] = useState<{ phase: ImportCommitPhase; done: number; total: number; message?: string }>({ phase: "idle", done: 0, total: 0 });

  const rows = useMemo(() => buildReviewRows(extracted, products, new Set([...excluded, ...completed, ...uncertain])), [extracted, products, excluded, completed, uncertain]);
  const summary = summarizeReview(rows);
  const pending = rows.filter(row => !row.excluded);
  const blocked = summary.INVALID + summary.AMBIGUOUS;
  const commitEnabled = source === "image" || (source === "mock" && isMockOcrCommitEnabled());
  const canCommit = commitEnabled && !busy && pending.length > 0 && blocked === 0;
  const locked = completed.size > 0 || uncertain.size > 0;

  useEffect(() => () => { if (imageUrl.current) URL.revokeObjectURL(imageUrl.current); }, []);

  useEffect(() => {
    const draftId = new URLSearchParams(window.location.search).get("ocrDraft")?.trim();
    if (!draftId || !/^[A-Za-z0-9_-]{4,64}$/.test(draftId) || networkService.isOffline()) return;
    let cancelled = false;
    setBusy(true);
    void (async () => {
      try {
        const res = await apiFetch<{ invoice_type?: "purchase" | "sale"; parsed?: OcrInvoiceResult }>(
          `/imports/ocr/draft/${encodeURIComponent(draftId)}`,
        );
        if (cancelled || !res?.parsed?.lines?.length) return;
        const invType = res.invoice_type === "sale" ? "sale" : "purchase";
        const mapped: ExtractedRow[] = res.parsed.lines.map((line, index) => ({
          sourceId: `draft-${index + 1}`,
          name: line.name_raw,
          quantity: String(line.quantity),
          salePrice: invType === "sale" && line.unit_price != null ? String(line.unit_price) : "",
          purchasePrice: invType === "purchase" && line.unit_price != null ? String(line.unit_price) : "",
          productId: line.matched_product_id ?? undefined,
        }));
        const inventory = await inventoryService.getAll({ include_hidden: false });
        if (cancelled) return;
        setDirection(invType === "sale" ? "decrease" : "increase");
        setExtracted(mapped);
        setProducts(inventory);
        setSource("image");
        setStatus({
          text: `پیش‌نویس اصلاح‌شده فاکتور آماده بازبینی است (${mapped.length.toLocaleString("fa-IR")} قلم). در صورت تایید می‌توانید ثبت کنید.`,
          success: true,
        });
      } catch {
        // Ignore missing/expired draft silently
      } finally {
        if (!cancelled) setBusy(false);
      }
    })();
    return () => { cancelled = true; };
  }, []);

  const resetReview = () => {
    setExtracted([]);
    setSource(null);
    setExcluded(new Set());
    setCompleted(new Set());
    setUncertain(new Set());
    setStatus(null);
    setCommitProgress({ phase: "idle", done: 0, total: 0 });
  };

  const chooseImage = (image?: File) => {
    if (!image || working.current) return;
    if (!image.type.startsWith("image/") || image.size > OCR_MAX_IMAGE_BYTES) {
      setStatus({ text: "یک فایل تصویر تا ۸ مگابایت انتخاب کنید." });
      return;
    }
    if (files.length >= OCR_MAX_PAGES) {
      setStatus({ text: "حداکثر ۵ صفحه برای هر فاکتور قابل خواندن است." });
      return;
    }
    if (imageUrl.current) URL.revokeObjectURL(imageUrl.current);
    imageUrl.current = URL.createObjectURL(image);
    setPreview(imageUrl.current);
    setFiles((current) => [...current, image].slice(0, OCR_MAX_PAGES));
    resetReview();
  };

  const extract = async (method: "image" | "mock") => {
    if (working.current || (method === "image" && (files.length === 0 || networkService.isOffline()))) return;
    working.current = true;
    setBusy(true);
    resetReview();
    try {
      const account = captureSyncAccountContext();
      const raw = method === "mock"
        ? await extractMockRows(scenario)
        : await extractProductRowsFromImage(files, "auto", direction === "decrease" ? "sale" : "purchase");
      assertSyncAccountCurrent(account);
      const inventory = await inventoryService.getAll({ include_hidden: false });
      assertSyncAccountCurrent(account);
      setProducts(inventory.filter(product => !product.deleted_at));
      if (method === "image" && raw && typeof raw === "object" && "rows" in raw) {
        setExtracted(raw.rows);
        setOcrResult(raw.result);
      } else {
        setExtracted(raw as ExtractedRow[]);
        setOcrResult(null);
      }
      setSource(method);
    } catch (error) {
      setStatus({ text: userErrorMessage(error, "خواندن تصویر انجام نشد.") });
    } finally {
      working.current = false;
      setBusy(false);
    }
  };

  const commit = async () => {
    if (!canCommit || working.current) return;
    working.current = true;
    setConfirm(false);
    setBusy(true);
    setStatus(null);
    setCommitProgress({ phase: "running", done: 0, total: pending.length });
    const team = isTeamMode();
    let saved = 0;
    let attemptedId: string | null = null;
    const savedIds = new Set<string>();
    try {
      const scope = captureSyncAccountContext();
      const options = { direction, updatePrices };
      await validateProductOcrStock(pending, options, scope);
      for (const row of pending) {
        attemptedId = row.sourceId;
        await applyProductOcrStock(row, options, scope);
        savedIds.add(row.sourceId);
        attemptedId = null;
        saved += 1;
        setCommitProgress({ phase: "running", done: saved, total: pending.length });
      }
      setCompleted(current => new Set([...current, ...savedIds]));
      setCommitProgress({ phase: "complete", done: saved, total: pending.length, message: `${saved.toLocaleString("fa-IR")} ردیف در موجودی ثبت شد.` });
    } catch (error) {
      if (savedIds.size) setCompleted(current => new Set([...current, ...savedIds]));
      if (team && attemptedId) {
        const rowId = attemptedId;
        setUncertain(current => new Set([...current, rowId]));
      }
      const reason = userErrorMessage(error, "ثبت موجودی کامل نشد.");
      const warning = team && attemptedId ? " پیش از اعمال دوبارهٔ ردیف نامطمئن، نتیجه را در موجودی و همگام‌سازی بررسی کنید." : "";
      setCommitProgress({
        phase: "error",
        done: saved,
        total: pending.length,
        message: `${reason}${saved ? ` ${saved.toLocaleString("fa-IR")} ردیف ثبت شد و دوباره اعمال نمی‌شود.` : ""}${warning}`,
      });
    } finally {
      if (saved) syncService.schedule();
      working.current = false;
      setBusy(false);
    }
  };

  return <section className="mock-ocr-flow" aria-label="ورود کالا با OCR">
    <Callout.Root color="violet">
      <CameraIcon aria-hidden="true" />
      <Callout.Text>از فهرست کالا عکس بگیرید یا تصویر را بارگذاری کنید. پس از بازبینی می‌توانید موجودی را کم یا زیاد کنید. این عملیات فاکتور ایجاد نمی‌کند.</Callout.Text>
    </Callout.Root>
    <div className="mock-ocr-grid">
      <Card size="3">
        <Flex direction="column" gap="3">
          <Text weight="bold">تصویر کالاها</Text>
          <div className="mock-ocr-preview">
            {preview ? <img src={preview} alt="پیش‌نمایش تصویر انتخاب‌شده" /> : <><ImageIcon width="32" height="32" aria-hidden="true" /><Text size="2">هنوز تصویری انتخاب نشده است</Text></>}
          </div>
          <input ref={camera} hidden type="file" accept="image/*" capture="environment" aria-label="تصویر دوربین" onChange={event => { chooseImage(event.currentTarget.files?.[0]); event.currentTarget.value = ""; }} />
          <input ref={upload} hidden type="file" accept="image/*" multiple aria-label="فایل تصویر" onChange={event => { Array.from(event.currentTarget.files ?? []).forEach(chooseImage); event.currentTarget.value = ""; }} />
          <Flex gap="2" wrap="wrap">
            <Button type="button" variant="soft" disabled={busy} onClick={() => camera.current?.click()}><CameraIcon /> گرفتن عکس</Button>
            <Button type="button" variant="soft" disabled={busy} onClick={() => upload.current?.click()}><UploadIcon /> بارگذاری تصویر</Button>
          </Flex>
        </Flex>
      </Card>
      <Card size="3">
        <Flex direction="column" gap="3">
          <Text weight="bold">استخراج نام، تعداد و قیمت</Text>
          <Text size="2" color="gray">{online ? "قیمت خوانده‌شده در ستون خرید قرار می‌گیرد و قابل اصلاح است." : "خواندن تصویر به اینترنت نیاز دارد."}</Text>
          <Text size="2" color="gray">{files.length ? `${files.length.toLocaleString("fa-IR")} صفحه انتخاب شده (حداکثر ۵)` : "هنوز صفحه‌ای انتخاب نشده است"}</Text>
          <Button type="button" loading={busy} disabled={files.length === 0 || !online || locked} onClick={() => void extract("image")}><CameraIcon /> خواندن تصویر</Button>
          {isMockOcrVisible() && <Box className="mock-ocr-test-panel">
            <Text as="p" size="1" weight="bold">حالت آزمایشی — اطلاعات نمونه</Text>
            <Select.Root value={scenario} onValueChange={(value) => setScenario(value as MockOcrScenario)}>
              <Select.Trigger aria-label="سناریوی آزمایشی" />
              <Select.Content>{Object.entries(scenarioLabels).map(([value, label]) => <Select.Item key={value} value={value}>{label}</Select.Item>)}</Select.Content>
            </Select.Root>
            <Button type="button" variant="soft" disabled={busy || locked} onClick={() => void extract("mock")}>تولید داده آزمایشی</Button>
          </Box>}
        </Flex>
      </Card>
    </div>

    {status && <Callout.Root role="status" color={status.success ? "green" : "red"}><Callout.Text>{status.text}</Callout.Text></Callout.Root>}
    {ocrResult && ocrTotalsMismatch(ocrResult) && <Callout.Root color="amber"><Callout.Text>{`جمع ردیف‌ها (${ocrResult.calculated_total.toLocaleString("fa-IR")}) با جمع کل فاکتور (${(ocrResult.printed_total ?? 0).toLocaleString("fa-IR")}) یکی نیست. قیمت‌ها را بررسی کنید.`}</Callout.Text></Callout.Root>}
    {ocrResult?.quality.warnings?.length ? <Callout.Root color="amber"><Callout.Text>{ocrResult.quality.warnings.join(" · ")}</Callout.Text></Callout.Root> : null}
    {rows.length > 0 && <Card size="3">
      <Flex justify="between" align="center" gap="2" wrap="wrap">
        <Text weight="bold">بازبینی تغییرات موجودی</Text>
        <Badge color={blocked ? "red" : "green"}>{pending.length.toLocaleString("fa-IR")} ردیف برای ثبت</Badge>
      </Flex>
      <Text as="p" size="2" color="gray" mt="2">فقط نام کالا الزامی است؛ تعداد خالی صفر و قیمت خالی «ثبت‌نشده» در نظر گرفته می‌شود.</Text>
      <div className="ocr-review-rows">
        {rows.map((row, index) => {
          const done = completed.has(row.sourceId);
          const unknown = uncertain.has(row.sourceId);
          const readOnly = busy || done || unknown;
          return <div key={row.sourceId} className="ocr-review-row">
            <Flex justify="between" align="center" gap="2" wrap="wrap">
              {row.needsReview ? <Badge color="amber">نیازمند بررسی{row.reviewReasons?.length ? ` — ${row.reviewReasons[0]}` : ""}</Badge> : null}
              {typeof row.confidence === "number" ? <Badge color="gray">{`اطمینان ${Math.round(row.confidence * 100).toLocaleString("fa-IR")}٪`}</Badge> : null}
              <Badge color={unknown || (!row.excluded && (row.state === "INVALID" || row.state === "AMBIGUOUS")) ? "red" : "violet"}>
                {done ? "ثبت شد" : unknown ? "نیازمند بررسی نتیجه" : row.excluded ? stateLabels.EXCLUDED : stateLabels[row.state]}
              </Badge>
              {!done && !unknown && <label><input type="checkbox" checked={!row.excluded} disabled={busy} onChange={(event) => {
                const include = event.currentTarget.checked;
                setExcluded(current => {
                  const next = new Set(current);
                  if (include) next.delete(row.sourceId); else next.add(row.sourceId);
                  return next;
                });
              }} /> ورود ردیف {(index + 1).toLocaleString("fa-IR")}</label>}
            </Flex>
            <div className="ocr-review-fields">
              {rowFields.map(([field, label]) => <label key={field}>
                <span>{label}</span>
                <TextField.Root aria-label={`${label} ردیف ${index + 1}`} value={field === "name" ? (extracted[index]?.name ?? "") : row[field]}
                  placeholder={field === "name" ? "نام کالا" : "اختیاری"}
                  inputMode={field === "name" ? undefined : "numeric"} disabled={readOnly || row.excluded}
                  onChange={event => {
                    const value = event.currentTarget.value;
                    setExtracted(current => current.map(item => item.sourceId === row.sourceId
                      ? { ...item, [field]: value, ...(field === "name" ? { productId: undefined } : {}) } : item));
                  }} />
              </label>)}
            </div>
            {row.state === "AMBIGUOUS" && !row.excluded && <label className="ocr-match-field">
              محصول موجود
              <select aria-label={`انتخاب محصول ردیف ${index + 1}`} value="" disabled={readOnly} onChange={(event) => {
                const productId = Number(event.currentTarget.value);
                setExtracted(current => current.map(item => item.sourceId === row.sourceId ? { ...item, productId } : item));
              }}>
                <option value="">انتخاب کالا</option>
                {products.filter(product => row.candidateIds.includes(product.id)).map(product =>
                  <option value={product.id} key={product.id}>{product.custom_label || product.catalog_product?.name} · {product.id}</option>)}
              </select>
            </label>}
            {!row.excluded && row.errors.length > 0 && <Text as="p" size="1" color="red">{row.errors.join(" · ")}</Text>}
          </div>;
        })}
      </div>
      <Flex mt="4" gap="3" wrap="wrap" align="center">
        <label><Text size="2">تغییر موجودی </Text><select value={direction} disabled={busy || locked} onChange={(event) => setDirection(event.currentTarget.value as StockDirection)}>
          <option value="increase">افزایش موجودی</option><option value="decrease">کاهش موجودی</option>
        </select></label>
        <label><input type="checkbox" checked={updatePrices} disabled={busy || locked} onChange={(event) => setUpdatePrices(event.currentTarget.checked)} /> <Text size="2">به‌روزرسانی قیمت کالاهای موجود</Text></label>
        <Button type="button" disabled={!canCommit} onClick={() => setConfirm(true)}><CheckCircledIcon /> بررسی و اعمال در موجودی</Button>
      </Flex>
      <ImportCommitProgress phase={commitProgress.phase} done={commitProgress.done} total={commitProgress.total || pending.length} message={commitProgress.message} />
      {source === "mock" && !commitEnabled && <Text as="p" mt="3" size="1" color="amber">دادهٔ آزمایشی فقط برای پیش‌نمایش است.</Text>}
    </Card>}
    <ConfirmDialog open={confirm} onOpenChange={setConfirm} title="تغییر موجودی اعمال شود؟"
      description={`${pending.length.toLocaleString("fa-IR")} ردیف با گزینهٔ ${direction === "increase" ? "افزایش" : "کاهش"} موجودی بررسی و اعمال می‌شود.`}
      confirmLabel="اعمال موجودی" loading={busy} disabled={!canCommit} restoreFocusOnClose={false} onConfirm={() => void commit()} />
  </section>;
}
