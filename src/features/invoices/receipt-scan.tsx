import { useRef, useState } from "react";
import { Button, Dialog, Flex, Text } from "@radix-ui/themes";
import { Camera, ScanLine, Upload } from "lucide-react";
import { apiFetch } from "@/shared/api/client";
import { userErrorMessage } from "@/shared/lib/presentation/user-error";
import { assertSyncAccountCurrent, captureSyncAccountContext } from "@/shared/lib/infrastructure/sync/sync-account-context";
import { compressImageForOcr, OCR_CLIENT_TIMEOUT_MS, OCR_MAX_IMAGE_BYTES, OCR_MAX_PAGES, OCR_TIMEOUT_MESSAGE, lineNeedsReview, ocrTotalsMismatch } from "./invoice-ocr.service";
import { formatMoney } from "@/shared/lib/money/money";

export type ReceiptLine = {
  name_raw: string;
  matched_product_id: number | null;
  match_score?: number;
  quantity: number;
  unit_price: number | null;
  unit?: string;
  suggested_category_id?: number;
  confidence?: number;
  needs_review?: boolean;
  verified?: boolean;
  review_reasons?: string[];
};
type Scan = {
  lines: ReceiptLine[];
  supplier_name?: string;
  buyer_name?: string;
  invoice_no?: string;
  printed_total?: number | null;
  calculated_total?: number;
  quality?: { warnings?: string[] };
};

export function ReceiptScan({ type, onRead }: { type: "purchase" | "sale"; onRead: (scan: Scan) => void }) {
  const [open, setOpen] = useState(false);
  const [files, setFiles] = useState<File[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [currency, setCurrency] = useState("auto");
  const [preview, setPreview] = useState<Scan | null>(null);
  const [excluded, setExcluded] = useState<number[]>([]);
  const pending = useRef(false);
  const cameraRef = useRef<HTMLInputElement>(null);
  const galleryRef = useRef<HTMLInputElement>(null);

  const label = type === "sale" ? "اسکن عکس فاکتور فروش" : "اسکن عکس فاکتور خرید";

  async function scan() {
    if (!files.length || pending.current) return;
    if (files.some((item) => item.size > OCR_MAX_IMAGE_BYTES)) { setError("حداکثر اندازهٔ هر تصویر ۱۲ مگابایت است."); return; }
    pending.current = true; setBusy(true); setError("");
    const controller = new AbortController();
    const timer = window.setTimeout(() => controller.abort(), OCR_CLIENT_TIMEOUT_MS);
    try {
      const scope = captureSyncAccountContext();
      const images = await Promise.all(files.slice(0, OCR_MAX_PAGES).map((item) => compressImageForOcr(item)));
      assertSyncAccountCurrent(scope);
      const result = await apiFetch<Scan>("/invoices/ocr", {
        method: "POST",
        signal: controller.signal,
        json: { image_base64: images[0], images_base64: images.length > 1 ? images : undefined, invoice_type: type, currency_preference: currency },
      });
      assertSyncAccountCurrent(scope);
      if (!result.lines.length) throw new Error("ردیفی خوانده نشد. عکس واضح‌تری انتخاب کنید.");
      setPreview(result);
      setExcluded([]);
    } catch (cause) { setError(controller.signal.aborted ? OCR_TIMEOUT_MESSAGE : userErrorMessage(cause, "خواندن تصویر انجام نشد.")); }
    finally { window.clearTimeout(timer); pending.current = false; setBusy(false); }
  }
  return <Dialog.Root open={open} onOpenChange={value => {
    if (busy) return;
    setOpen(value);
    setError("");
    if (!value) { setPreview(null); setFiles([]); }
  }}>
    <Dialog.Trigger><Button type="button" variant="soft"><ScanLine size={16} /> {label}</Button></Dialog.Trigger>
    <Dialog.Content dir="rtl" maxWidth="460px"><Dialog.Title>{label}</Dialog.Title>
      <Dialog.Description>
        عکس فاکتور {type === "sale" ? "فروش" : "خرید"} را با دوربین بگیرید یا از گالری انتخاب کنید تا هوش مصنوعی تنظیم اقلام، تعداد و قیمت‌ها را استخراج کند.
      </Dialog.Description>
      <Flex direction="column" gap="3" mt="4">
        <input ref={cameraRef} aria-label="گرفتن عکس فاکتور" type="file" accept="image/*" capture="environment" hidden disabled={busy} onChange={e => { const next = e.target.files?.[0]; if (next) setFiles((current) => [...current, next].slice(0, OCR_MAX_PAGES)); setPreview(null); }} />
        <input ref={galleryRef} aria-label="انتخاب فایل فاکتور" type="file" accept="image/jpeg,image/png,image/webp" multiple hidden disabled={busy} onChange={e => { setFiles(Array.from(e.target.files ?? []).slice(0, OCR_MAX_PAGES)); setPreview(null); }} />
        <Flex gap="2" wrap="wrap">
          <Button type="button" variant="soft" disabled={busy} onClick={() => cameraRef.current?.click()}><Camera size={16} /> عکس با دوربین</Button>
          <Button type="button" variant="outline" disabled={busy} onClick={() => galleryRef.current?.click()}><Upload size={16} /> انتخاب از گالری</Button>
        </Flex>
        {files.length > 0 && <Text size="2" color="gray">{files.length.toLocaleString("fa-IR")} صفحه: {files.map((item) => item.name).join("، ")}</Text>}
        <label>واحد پول سند <select value={currency} disabled={busy} onChange={e => { setCurrency(e.target.value); setPreview(null); }}><option value="auto">تشخیص خودکار</option><option value="rial">ریال</option><option value="toman">تومان</option></select></label>
        {error && <Text color="red" role="alert">{error}</Text>}
        <Button type="button" loading={busy} disabled={!files.length || busy} onClick={() => void scan()}>ارسال و خواندن با هوش مصنوعی</Button>
        {preview && <Flex direction="column" gap="2">
          {type === "sale" && preview.buyer_name ? <Text size="2">خریدار: {preview.buyer_name}</Text> : null}
          {ocrTotalsMismatch({ printed_total: preview.printed_total ?? null, calculated_total: preview.calculated_total ?? 0 }) ? <Text color="amber" size="2">جمع ردیف‌ها با جمع کل فاکتور یکی نیست.</Text> : null}
          {preview.quality?.warnings?.map((warning) => <Text key={warning} color="amber" size="2">{warning}</Text>)}
          <Text weight="bold">ردیف‌های خوانده‌شده ({preview.lines.length} قلم)</Text>
          {preview.lines.map((line, index) => <label key={index} className="flex items-start gap-2">
            <input type="checkbox" checked={!excluded.includes(index)} onChange={e => {
              const checked = e.target.checked;
              setExcluded(current => checked ? current.filter(value => value !== index) : [...current, index]);
            }} />
            <span className="min-w-0 wrap-anywhere">{line.name_raw} · {line.quantity} · {line.unit_price == null ? "قیمت نامشخص" : formatMoney(line.unit_price)}{lineNeedsReview(line) ? ` · نیازمند بررسی${line.review_reasons?.[0] ? ` (${line.review_reasons[0]})` : ""}` : ""}{typeof line.confidence === "number" ? ` · اطمینان ${Math.round(line.confidence * 100)}٪` : ""}</span>
          </label>)}
          <Button type="button" disabled={busy || excluded.length === preview.lines.length} onClick={() => {
            onRead({ ...preview, lines: preview.lines.filter((_, index) => !excluded.includes(index)) });
            setOpen(false);
            setPreview(null);
            setFiles([]);
          }}>افزودن ردیف‌های انتخاب‌شده به فاکتور {type === "sale" ? "فروش" : "خرید"}</Button>
        </Flex>}
        <Dialog.Close><Button type="button" variant="soft" disabled={busy}>بستن</Button></Dialog.Close>
      </Flex></Dialog.Content></Dialog.Root>;
}
