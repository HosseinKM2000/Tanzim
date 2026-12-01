import { useEffect, useMemo, useRef, useState } from "react";
import { CameraIcon, CheckCircledIcon, ImageIcon, ReloadIcon } from "@radix-ui/react-icons";
import { Badge, Box, Callout, Card, Flex, Select, Table, Text, TextField } from "@radix-ui/themes";
import { Button } from "@/shared/ui/button/button";
import { inventoryService } from "@/features/app/inventory/services/inventory-service";
import { createProductInitialValues } from "@/features/app/inventory/form/product-form.initial";
import { syncService } from "@/shared/lib/infrastructure/sync/sync-service";
import { buildReviewRows, extractMockRows, summarizeReview, type MockOcrScenario, type ReviewRow, type StockDirection } from "./mock-ocr-domain";
import { isMockOcrCommitEnabled } from "./mock-ocr-flags";
import { isMockOcrVisible } from "./mock-ocr-flags";
import { extractProductRowsFromImage } from "./product-ocr.service";

const scenarioLabels: Record<MockOcrScenario, string> = {
  valid: "رسید معتبر", missing: "فیلد ناقص", "persian-digits": "ارقام فارسی", ambiguous: "تطبیق مبهم",
  duplicates: "ردیف تکراری", multiple: "چند ردیف", "invalid-price": "قیمت نامعتبر", failure: "شکست استخراج",
};

export function MockOcrImport() {
  const input = useRef<HTMLInputElement>(null);
  const committing = useRef(false);
  const objectUrl = useRef<string | null>(null);
  const [preview, setPreview] = useState<string | null>(null);
  const [selectedFile, setSelectedFile] = useState<File | null>(null);
  const [scenario, setScenario] = useState<MockOcrScenario>("multiple");
  const [rows, setRows] = useState<ReviewRow[]>([]);
  const [direction, setDirection] = useState<StockDirection>("increase");
  const [updatePrices, setUpdatePrices] = useState(false);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const summary = useMemo(() => summarizeReview(rows), [rows]);
  const blocked = summary.INVALID + summary.AMBIGUOUS;
  const commitEnabled = isMockOcrCommitEnabled();

  useEffect(() => () => { if (objectUrl.current) URL.revokeObjectURL(objectUrl.current); }, []);

  const chooseImage = (file?: File) => {
    if (!file) return;
    if (!file.type.startsWith("image/") || file.size > 8 * 1024 * 1024) {
      setMessage("فقط تصویر تا حجم ۸ مگابایت قابل انتخاب است"); return;
    }
    if (objectUrl.current) URL.revokeObjectURL(objectUrl.current);
    objectUrl.current = URL.createObjectURL(file); setPreview(objectUrl.current); setSelectedFile(file); setRows([]); setMessage(null);
  };

  const extractReal = async () => {
    if (!selectedFile) { setMessage("ابتدا تصویر را انتخاب کنید"); return; }
    setBusy(true); setMessage(null);
    try { setRows(buildReviewRows(await extractProductRowsFromImage(selectedFile), await inventoryService.getAll({ include_hidden: false }))); }
    catch (error) { setRows([]); setMessage(error instanceof Error ? error.message : "ارتباط با سرویس OCR ناموفق بود"); }
    finally { setBusy(false); }
  };

  const extractMock = async () => {
    setBusy(true); setMessage(null);
    try { setRows(buildReviewRows(await extractMockRows(scenario), await inventoryService.getAll({ include_hidden: false }))); }
    catch (error) { setRows([]); setMessage(error instanceof Error ? error.message : "استخراج آزمایشی ناموفق بود"); }
    finally { setBusy(false); }
  };

  const edit = (sourceId: string, field: "name" | "quantity" | "salePrice" | "purchasePrice", value: string) => {
    setRows((current) => {
      const raw = current.map((row) => ({ sourceId: row.sourceId, name: field === "name" && row.sourceId === sourceId ? value : row.name, quantity: field === "quantity" && row.sourceId === sourceId ? value : row.quantity, salePrice: field === "salePrice" && row.sourceId === sourceId ? value : row.salePrice, purchasePrice: field === "purchasePrice" && row.sourceId === sourceId ? value : row.purchasePrice, productId: row.matchedProductId ?? undefined }));
      return buildReviewRows(raw, current.flatMap((row) => row.matchedProductId ? [{ ...createProductInitialValues(), id: row.matchedProductId, custom_label: row.name }] : []));
    });
  };

  const commit = async () => {
    if (!commitEnabled || blocked || committing.current) return;
    committing.current = true; setBusy(true); setMessage(null);
    let completed = 0;
    try {
      for (const row of rows.filter((item) => !item.excluded)) {
        const delta = (row.quantityValue ?? 0) * (direction === "increase" ? 1 : -1);
        if (row.state === "MATCHED" && row.matchedProductId != null) {
          if (delta) await inventoryService.adjustQuantity(row.matchedProductId, delta);
          if (updatePrices) await inventoryService.update(row.matchedProductId, { sale_price: row.salePriceValue, purchase_price: row.purchasePriceValue });
        } else if (row.state === "NEW") {
          if (direction === "decrease") throw new Error("ایجاد محصول تازه با کاهش موجودی مجاز نیست");
          const product = createProductInitialValues();
          await inventoryService.create({ ...product, custom_label: row.name, quantity: row.quantityValue ?? 0, price: row.salePriceValue ?? 0, sale_price: row.salePriceValue, purchase_price: row.purchasePriceValue, price_missing: row.salePriceValue == null, catalog_product: { ...product.catalog_product, name: row.name } });
        }
        completed += 1;
      }
      syncService.schedule(); setMessage(`${completed.toLocaleString("fa-IR")} ردیف با سرویس رسمی موجودی ثبت شد.`);
    } catch (error) { setMessage(`${completed.toLocaleString("fa-IR")} ردیف ثبت شد؛ ادامه متوقف شد. ${error instanceof Error ? error.message : "خطای نامشخص"}`); }
    finally { committing.current = false; setBusy(false); }
  };

  return <Box className="mock-ocr-flow" dir="rtl">
    <Callout.Root color="violet"><CameraIcon /><Callout.Text><strong>پردازش امن OCR</strong><br />تصویر از طریق Backend تنظیم به DongiGPT ارسال می‌شود؛ کلید سرویس هرگز در مرورگر قرار نمی‌گیرد.</Callout.Text></Callout.Root>
    <div className="mock-ocr-grid">
      <Card size="3">
        <Flex direction="column" gap="3">
          <Text weight="bold">۱. تصویر ورودی</Text>
          <button className="mock-ocr-preview" type="button" onClick={() => input.current?.click()}>
            {preview ? <img src={preview} alt="پیش‌نمایش تصویر انتخاب‌شده" /> : <><ImageIcon width="32" height="32" /><span>انتخاب یا ثبت تصویر رسید</span></>}
          </button>
          <input ref={input} hidden type="file" accept="image/*" capture="environment" onChange={(event) => chooseImage(event.target.files?.[0])} />
          <Button variant="soft" onClick={() => input.current?.click()}><ReloadIcon />{preview ? "جایگزینی تصویر" : "انتخاب تصویر"}</Button>
        </Flex>
      </Card>
      <Card size="3">
        <Flex direction="column" gap="3">
          <Text weight="bold">۲. استخراج اطلاعات</Text>
          <Button loading={busy} disabled={!selectedFile} onClick={() => void extractReal()}><CameraIcon />خواندن تصویر با DongiGPT</Button>
          <Text size="1" color="gray">نوع ارز از پاسخ بررسی می‌شود و تبدیل مبهم به‌صورت خودکار انجام نمی‌شود.</Text>
          {isMockOcrVisible() && <Box className="mock-ocr-test-panel"><Text as="p" size="1" weight="bold">حالت آزمایشی — اطلاعات نمونه</Text><Select.Root value={scenario} onValueChange={(value) => setScenario(value as MockOcrScenario)}><Select.Trigger aria-label="سناریوی آزمایشی" /><Select.Content>{Object.entries(scenarioLabels).map(([value, label]) => <Select.Item key={value} value={value}>{label}</Select.Item>)}</Select.Content></Select.Root><Button variant="soft" loading={busy} onClick={() => void extractMock()}>تولید داده Mock</Button></Box>}
        </Flex>
      </Card>
    </div>
    {message && <Callout.Root color={message.includes("ثبت شد") ? "green" : "red"}><Callout.Text>{message}</Callout.Text></Callout.Root>}
    {rows.length > 0 && <Card size="3">
      <Flex justify="between" align="center" gap="3" wrap="wrap"><Box><Text weight="bold">۳. بازبینی و پیش‌نمایش تغییرات</Text><Text as="div" size="2" color="gray">تطبیق قطعی: {summary.MATCHED.toLocaleString("fa-IR")} · جدید: {summary.NEW.toLocaleString("fa-IR")} · مسدود: {blocked.toLocaleString("fa-IR")}</Text></Box><Flex gap="2" align="center"><Badge color={blocked ? "red" : "green"}>{blocked ? "نیازمند اصلاح" : "آماده تأیید"}</Badge></Flex></Flex>
      <Box mt="4" className="mock-ocr-table"><Table.Root><Table.Header><Table.Row><Table.ColumnHeaderCell>وضعیت</Table.ColumnHeaderCell><Table.ColumnHeaderCell>نام</Table.ColumnHeaderCell><Table.ColumnHeaderCell>تعداد</Table.ColumnHeaderCell><Table.ColumnHeaderCell>فروش</Table.ColumnHeaderCell><Table.ColumnHeaderCell>خرید</Table.ColumnHeaderCell><Table.ColumnHeaderCell>ورود</Table.ColumnHeaderCell></Table.Row></Table.Header><Table.Body>{rows.map((row) => <Table.Row key={row.sourceId}><Table.Cell><Badge color={row.state === "INVALID" || row.state === "AMBIGUOUS" ? "red" : row.state === "MATCHED" ? "violet" : "amber"}>{row.state}</Badge></Table.Cell><Table.Cell><TextField.Root value={row.name} onChange={(event) => edit(row.sourceId, "name", event.target.value)} /></Table.Cell><Table.Cell><TextField.Root value={row.quantity} inputMode="numeric" onChange={(event) => edit(row.sourceId, "quantity", event.target.value)} /></Table.Cell><Table.Cell><TextField.Root value={row.salePrice} inputMode="numeric" onChange={(event) => edit(row.sourceId, "salePrice", event.target.value)} /></Table.Cell><Table.Cell><TextField.Root value={row.purchasePrice} inputMode="numeric" onChange={(event) => edit(row.sourceId, "purchasePrice", event.target.value)} /></Table.Cell><Table.Cell><input type="checkbox" checked={!row.excluded} aria-label={`ورود ${row.name}`} onChange={() => setRows((current) => current.map((item) => item.sourceId === row.sourceId ? { ...item, excluded: !item.excluded } : item))} /></Table.Cell></Table.Row>)}</Table.Body></Table.Root></Box>
      <Flex mt="4" gap="4" wrap="wrap" align="center"><label><Text size="2">اثر موجودی </Text><select value={direction} onChange={(event) => setDirection(event.target.value as StockDirection)}><option value="increase">افزایش (دلتا)</option><option value="decrease">کاهش (دلتا)</option></select></label><label><input type="checkbox" checked={updatePrices} onChange={(event) => setUpdatePrices(event.target.checked)} /> <Text size="2">به‌روزرسانی صریح قیمت‌ها</Text></label><Button disabled={!commitEnabled || blocked > 0} loading={busy} onClick={() => void commit()}><CheckCircledIcon />تأیید و ثبت</Button></Flex>
      {!commitEnabled && <Text as="p" mt="3" size="1" color="amber">ثبت فقط با VITE_RUNTIME_ENVIRONMENT=qa و VITE_MOCK_OCR_COMMIT_ENABLED=true فعال می‌شود؛ در سایر محیط‌ها فقط پیش‌نمایش است.</Text>}
    </Card>}
  </Box>;
}
