import { useRef, useState } from "react";
import { Button, Dialog, Flex, Text } from "@radix-ui/themes";
import { ScanLine } from "lucide-react";
import { apiFetch } from "@/shared/api/client";
import { userErrorMessage } from "@/shared/lib/presentation/user-error";
import { assertSyncAccountCurrent, captureSyncAccountContext } from "@/shared/lib/infrastructure/sync/sync-account-context";

export type ReceiptLine = { name_raw: string; matched_product_id: number | null; quantity: number; unit_price: number | null; unit?: string; suggested_category_id?: number };
type Scan = { lines: ReceiptLine[]; supplier_name?: string; invoice_no?: string };
export function ReceiptScan({ type, onRead }: { type: "purchase" | "sale"; onRead: (scan: Scan) => void }) {
  const [open, setOpen] = useState(false);
  const [file, setFile] = useState<File>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [currency, setCurrency] = useState("auto");
  const [preview, setPreview] = useState<Scan | null>(null);
  const [excluded, setExcluded] = useState<number[]>([]);
  const pending = useRef(false);
  async function scan() {
    if (!file || pending.current) return;
    if (file.size > 6 * 1024 * 1024) { setError("حداکثر اندازهٔ تصویر ۶ مگابایت است."); return; }
    pending.current = true; setBusy(true); setError("");
    try {
      const scope = captureSyncAccountContext();
      const image = await new Promise<string>((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(String(reader.result)); reader.onerror = () => reject(reader.error);
        reader.readAsDataURL(file);
      });
      assertSyncAccountCurrent(scope);
      const result = await apiFetch<Scan>("/invoices/ocr", { method: "POST", json: { image_base64: image, invoice_type: type, currency_preference: currency } });
      assertSyncAccountCurrent(scope);
      if (!result.lines.length) throw new Error("ردیفی خوانده نشد. عکس واضح‌تری انتخاب کنید.");
      setPreview(result);
      setExcluded([]);
    } catch (cause) { setError(userErrorMessage(cause, "خواندن تصویر انجام نشد.")); }
    finally { pending.current = false; setBusy(false); }
  }
  return <Dialog.Root open={open} onOpenChange={value => {
    if (busy) return;
    setOpen(value);
    setError("");
    if (!value) { setPreview(null); setFile(undefined); }
  }}>
    <Dialog.Trigger><Button type="button" variant="soft"><ScanLine /> اسکن فاکتور یا رسید</Button></Dialog.Trigger>
    <Dialog.Content dir="rtl" maxWidth="460px"><Dialog.Title>اسکن فاکتور یا رسید</Dialog.Title>
      <Dialog.Description>با انتخاب «ارسال و خواندن»، عکس به سرویس تشخیص متن ارسال می‌شود. ردیف‌ها را پیش از ثبت بررسی کنید.</Dialog.Description>
      <Flex direction="column" gap="3" mt="4">
        <input aria-label="عکس فاکتور" type="file" accept="image/jpeg,image/png,image/webp" disabled={busy} onChange={e => { setFile(e.target.files?.[0]); setPreview(null); }} />
        <label>واحد پول سند <select value={currency} disabled={busy} onChange={e => { setCurrency(e.target.value); setPreview(null); }}><option value="auto">تشخیص خودکار</option><option value="rial">ریال</option><option value="toman">تومان</option></select></label>
        {error && <Text color="red" role="alert">{error}</Text>}
        <Button type="button" loading={busy} disabled={!file || busy} onClick={() => void scan()}>ارسال و خواندن</Button>
        {preview && <Flex direction="column" gap="2">
          <Text weight="bold">ردیف‌های خوانده‌شده</Text>
          {preview.lines.map((line, index) => <label key={index} className="flex items-start gap-2">
            <input type="checkbox" checked={!excluded.includes(index)} onChange={e => {
              const checked = e.target.checked;
              setExcluded(current => checked ? current.filter(value => value !== index) : [...current, index]);
            }} />
            <span className="min-w-0 wrap-anywhere">{line.name_raw} · {line.quantity} · {line.unit_price ?? "قیمت نامشخص"}</span>
          </label>)}
          <Button type="button" disabled={busy || excluded.length === preview.lines.length} onClick={() => {
            onRead({ ...preview, lines: preview.lines.filter((_, index) => !excluded.includes(index)) });
            setOpen(false);
            setPreview(null);
            setFile(undefined);
          }}>افزودن ردیف‌های انتخاب‌شده</Button>
        </Flex>}
        <Dialog.Close><Button type="button" variant="soft" disabled={busy}>بستن</Button></Dialog.Close>
      </Flex></Dialog.Content></Dialog.Root>;
}
