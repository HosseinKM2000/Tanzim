import { useRef, useState } from "react";
import { DownloadIcon, FileIcon, UploadIcon } from "@radix-ui/react-icons";
import { Box, Callout, Card, Flex, Table, Text } from "@radix-ui/themes";
import { Button } from "@/shared/ui/button/button";
import { downloadImportTemplate, fingerprintImportFile, importProductRows, lastImportedFingerprint, parseProductWorkbook, rememberImportedFingerprint, type ImportCommitResult, type ImportProgress, type ImportRow } from "../services/excel-import.service";
import { syncService } from "@/shared/lib/infrastructure/sync/sync-service";
import { PageGuide } from "@/features/app/layout/page-guide";
import { ImportCommitProgress, type ImportCommitPhase } from "@/features/import-workflow/import-commit-progress";
import { canonicalToDisplay, priceDisplayUnit, priceUnitLabel } from "@/shared/lib/money/money";

export function ExcelImport({ embedded = false }: { embedded?: boolean }) {
  const input = useRef<HTMLInputElement>(null);
  const importing = useRef(false);
  const progressRef = useRef<ImportProgress | null>(null);
  const [rows, setRows] = useState<ImportRow[]>([]);
  const [fileName, setFileName] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [progress, setProgress] = useState<ImportProgress | null>(null);
  const [commitPhase, setCommitPhase] = useState<ImportCommitPhase>("idle");
  const [complete, setComplete] = useState(false);
  const [summary, setSummary] = useState<ImportCommitResult | null>(null);
  const [sameFileWarning, setSameFileWarning] = useState(false);
  const [fingerprint, setFingerprint] = useState<string | null>(null);
  const invalid = rows.filter((row) => row.errors.length > 0).length;
  const priceUnit = priceDisplayUnit();
  const displayRowPrice = (row: ImportRow) => {
    if (row.salePrice == null) return row.priceDisplay == null ? "—" : row.priceDisplay.toLocaleString("fa-IR");
    try {
      return canonicalToDisplay(row.price, priceUnit).toLocaleString("fa-IR");
    } catch {
      return "—";
    }
  };

  const choose = async (file?: File) => {
    if (!file) return;
    setBusy(true); setError(null); setRows([]); setProgress(null); progressRef.current = null; setCommitPhase("idle"); setComplete(false); setSummary(null); setFileName(file.name); setSameFileWarning(false);
    try {
      const digest = await fingerprintImportFile(file);
      setFingerprint(digest);
      setSameFileWarning(digest === lastImportedFingerprint());
      setRows(await parseProductWorkbook(file));
    }
    catch (cause) { setError(cause instanceof Error ? cause.message : "خواندن فایل انجام نشد"); }
    finally { setBusy(false); }
  };

  const commit = async () => {
    if (!rows.length || invalid || importing.current) return;
    importing.current = true;
    const initialProgress = { done: 0, total: rows.length, batch: 0, batches: 0 };
    progressRef.current = initialProgress;
    setProgress(initialProgress);
    setCommitPhase("running");
    setBusy(true); setError(null);
    try {
      const result = await importProductRows(rows, (next) => {
        progressRef.current = next;
        setProgress(next);
      });
      setSummary(result);
      setComplete(true);
      setCommitPhase("complete");
      if (fingerprint) rememberImportedFingerprint(fingerprint);
      if (result.created > 0) syncService.schedule();
    } catch (cause) {
      const saved = progressRef.current?.done ?? 0;
      setCommitPhase("error");
      setError(`${saved.toLocaleString("fa-IR")} ردیف پردازش شد. ${cause instanceof Error ? cause.message : "ورود متوقف شد"}`);
    }
    finally { importing.current = false; setBusy(false); }
  };

  const reset = () => { setRows([]); setFileName(""); setProgress(null); progressRef.current = null; setCommitPhase("idle"); setComplete(false); setSummary(null); setError(null); setSameFileWarning(false); setFingerprint(null); if (input.current) input.current.value = ""; };

  return (
    <Box dir="rtl" className="space-y-6">
      {!embedded && <PageGuide section="ابزارها" sectionTo="/tools" title="ورود از اکسل" description="الگوی Tanzim را بگیرید، فایل را پیش‌نمایش کنید و خطاهای هر ردیف را پیش از ورود گروهی برطرف کنید." icon={UploadIcon} helpTopic="files" />}
      <Flex gap="3" wrap="wrap">
        {["۱. دریافت الگو و انتخاب فایل", "۲. بررسی ردیف‌ها", "۳. ذخیره محلی و همگام‌سازی"].map((step, index) => <Card key={step} className="grow"><Text color={(rows.length ? 1 : 0) >= index ? "violet" : "gray"} weight="medium">{step}</Text></Card>)}
      </Flex>
      <Card size="3" data-spotlight-id="import-source">
        <Flex direction="column" align="center" gap="4" py="5">
          <Box className="card-empty-icon"><FileIcon width="26" height="26" /></Box>
          <Text align="center">ابتدا الگوی خالی را دریافت کنید و فقط ستون‌های مشخص‌شده را تکمیل کنید.</Text>
          <Flex gap="3" wrap="wrap" justify="center">
            <Button variant="soft" onClick={() => void downloadImportTemplate()}><DownloadIcon /> دریافت الگوی اکسل</Button>
            <Button loading={busy && !rows.length} onClick={() => input.current?.click()}><UploadIcon /> جایگذاری فایل</Button>
          </Flex>
          <input ref={input} hidden type="file" aria-label="فایل اکسل محصولات" accept=".xlsx,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" onChange={(event) => void choose(event.target.files?.[0])} />
          {fileName && <Text size="2" color="gray">{fileName}</Text>}
        </Flex>
      </Card>
      {sameFileWarning && <Callout.Root color="amber"><Callout.Text>این همان فایلی است که قبلاً وارد کرده‌اید. کالاهای هم‌نام دوباره ساخته نمی‌شوند و در پایان به‌عنوان تکراری شمرده می‌شوند.</Callout.Text></Callout.Root>}
      {error && commitPhase === "idle" ? <Callout.Root color="red"><Callout.Text>{error}</Callout.Text></Callout.Root> : null}
      {rows.length > 0 && <Card size="3">
        <Flex justify="between" align="center" gap="3" wrap="wrap"><Box><Text weight="bold">پیش‌نمایش {rows.length.toLocaleString("fa-IR")} ردیف</Text><Text as="div" size="2" color={invalid ? "red" : "green"}>{invalid ? `${invalid.toLocaleString("fa-IR")} ردیف نیاز به اصلاح دارد` : complete ? "ورود این فایل کامل شده است" : "همه ردیف‌ها معتبرند"}</Text></Box><Flex gap="2"><Button variant="soft" disabled={busy} onClick={reset}>فایل دیگر</Button>{!complete ? <Button data-spotlight-id="import-submit" disabled={invalid > 0} loading={busy} onClick={() => void commit()}>ورود محصولات</Button> : null}</Flex></Flex>
        <ImportCommitProgress
          phase={commitPhase}
          done={progress?.done ?? 0}
          total={progress?.total ?? rows.length}
          message={commitPhase === "error" ? error ?? undefined : summary ? `${summary.created.toLocaleString("fa-IR")} کالا ثبت شد و ${summary.duplicate.toLocaleString("fa-IR")} ردیف تکراری کنار گذاشته شد.` : undefined}
        />
        <Box mt="4" className="max-h-96 overflow-auto"><Table.Root><Table.Header><Table.Row><Table.ColumnHeaderCell>ردیف</Table.ColumnHeaderCell><Table.ColumnHeaderCell>نام</Table.ColumnHeaderCell><Table.ColumnHeaderCell>SKU</Table.ColumnHeaderCell><Table.ColumnHeaderCell>تعداد</Table.ColumnHeaderCell><Table.ColumnHeaderCell>قیمت فروش ({priceUnitLabel(priceUnit)})</Table.ColumnHeaderCell><Table.ColumnHeaderCell>وضعیت</Table.ColumnHeaderCell></Table.Row></Table.Header><Table.Body>{rows.map((row) => <Table.Row key={row.row}><Table.Cell>{row.row}</Table.Cell><Table.Cell>{row.name || "—"}</Table.Cell><Table.Cell dir="ltr">{row.sku || "—"}</Table.Cell><Table.Cell>{row.quantity}</Table.Cell><Table.Cell>{displayRowPrice(row)}</Table.Cell><Table.Cell><Text color={row.errors.length ? "red" : "green"}>{row.errors.join("؛ ") || "آماده"}</Text></Table.Cell></Table.Row>)}</Table.Body></Table.Root></Box>
      </Card>}
    </Box>
  );
}
