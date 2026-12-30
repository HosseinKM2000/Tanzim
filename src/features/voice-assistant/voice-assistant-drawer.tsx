import { useEffect, useRef, useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Badge, Box, Button, Callout, Card, Dialog, Flex, IconButton, Text, TextField } from "@radix-ui/themes";
import { CheckIcon, Cross2Icon, PaperPlaneIcon, SpeakerLoudIcon, StopIcon, TrashIcon } from "@radix-ui/react-icons";
import { Mic, Sparkles } from "lucide-react";
import { notifyToast } from "@/shared/lib/notifications/toast";
import { useOnline } from "@/shared/lib/infrastructure/sync/use-sync-status";
import { syncService } from "@/shared/lib/infrastructure/sync/sync-service";
import {
  executeVoiceAction,
  fetchVoiceSpeechBlob,
  sendVoiceCommand,
  transcribeVoiceAudio,
  type VoiceCommandResponse,
  type VoiceMatchedProduct,
  type VoicePreviewAction,
} from "./voice.api";

const QUICK_PROMPTS = [
  { label: "📊 گزارش کلی انبار", command: "گزارش کلی انبار" },
  { label: "⚠️ کالاهای کم‌موجود", command: "کالاهای کم‌موجود رو بگو" },
  { label: "🧾 آمار فروش امروز", command: "فروش امروز چقدر بوده؟" },
  { label: "❓ راهنمای فرمان‌ها", command: "راهنما" },
];

type BrowserSpeechRecognition = {
  lang: string;
  interimResults: boolean;
  maxAlternatives: number;
  start: () => void;
  stop: () => void;
  onresult: ((ev: { results: ArrayLike<ArrayLike<{ transcript: string }>> }) => void) | null;
  onerror: (() => void) | null;
  onend: (() => void) | null;
};

function getSpeechRecognitionCtor(): (new () => BrowserSpeechRecognition) | null {
  if (typeof window === "undefined") return null;
  const w = window as unknown as {
    SpeechRecognition?: new () => BrowserSpeechRecognition;
    webkitSpeechRecognition?: new () => BrowserSpeechRecognition;
  };
  return w.SpeechRecognition ?? w.webkitSpeechRecognition ?? null;
}

function formatAmount(toman: number | null | undefined, unit: "TOMAN" | "RIAL" = "TOMAN"): string {
  if (toman == null) return "—";
  const mult = unit === "RIAL" ? 10 : 1;
  const label = unit === "RIAL" ? "ریال" : "تومان";
  return `${(toman * mult).toLocaleString("fa-IR")} ${label}`;
}

function formatTimer(seconds: number): string {
  const m = Math.floor(seconds / 60);
  const s = seconds % 60;
  return `${m.toLocaleString("fa-IR")}:${String(s).padStart(2, "0").replace(/\d/g, (d) => "۰۱۲۳۴۵۶۷۸۹"[Number(d)] ?? d)}`;
}

export function VoiceAssistantFab() {
  const queryClient = useQueryClient();
  const online = useOnline();
  const [open, setOpen] = useState(false);
  const [inputText, setInputText] = useState("");
  const [recording, setRecording] = useState(false);
  const [recordSeconds, setRecordSeconds] = useState(0);
  const [transcribing, setTranscribing] = useState(false);
  const [history, setHistory] = useState<VoiceCommandResponse[]>([]);
  const [activePreview, setActivePreview] = useState<VoicePreviewAction | null>(null);
  const [speaking, setSpeaking] = useState(false);
  const mediaRecorderRef = useRef<MediaRecorder | null>(null);
  const chunksRef = useRef<Blob[]>([]);
  const speechRecRef = useRef<BrowserSpeechRecognition | null>(null);

  const latestResult = history[0] ?? null;

  useEffect(() => {
    if (!recording) return;
    const id = window.setInterval(() => {
      setRecordSeconds((s) => s + 1);
    }, 1000);
    return () => window.clearInterval(id);
  }, [recording]);

  useEffect(() => {
    return () => {
      try {
        mediaRecorderRef.current?.stop();
      } catch {
        // ignore
      }
      try {
        speechRecRef.current?.stop();
      } catch {
        // ignore
      }
    };
  }, []);

  const commandMutation = useMutation({
    mutationFn: (text: string) => sendVoiceCommand(text),
    onSuccess: (data) => {
      setHistory((prev) => [data, ...prev].slice(0, 6));
      setActivePreview(data.requires_confirmation && data.preview ? { ...data.preview } : null);
    },
    onError: (err: unknown) => {
      notifyToast.error(err instanceof Error ? err.message : "خطا در پردازش دستور صوتی");
    },
  });

  const executeMutation = useMutation({
    mutationFn: (preview: VoicePreviewAction) =>
      executeVoiceAction({
        action: preview.action,
        item_id: preview.item_id,
        product_name: preview.action === "create_product" ? preview.product_name : undefined,
        quantity: preview.quantity,
        sale_price: preview.sale_price,
        purchase_price: preview.purchase_price,
      }),
    onSuccess: async (data) => {
      notifyToast.success(data.reply);
      setActivePreview(null);
      setHistory((prev) =>
        prev.map((item, idx) =>
          idx === 0
            ? { ...item, requires_confirmation: false, preview: null, reply: data.reply }
            : item,
        ),
      );
      try {
        await syncService.sync();
      } catch {
        // Background sync will reconcile if network drops mid-pull
      }
      await queryClient.invalidateQueries();
    },
    onError: (err: unknown) => {
      notifyToast.error(err instanceof Error ? err.message : "خطا در اجرای دستور");
    },
  });

  const startRecording = async () => {
    if (!online) {
      notifyToast.warning("دستیار صوتی برای تبدیل صدا و پردازش به اینترنت نیاز دارد.");
      return;
    }

    // Prefer server-side DongiGPT Whisper recording when MediaRecorder is available
    if (
      typeof navigator !== "undefined" &&
      navigator.mediaDevices?.getUserMedia &&
      typeof MediaRecorder !== "undefined"
    ) {
      try {
        const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
        const mimeType = MediaRecorder.isTypeSupported("audio/webm;codecs=opus")
          ? "audio/webm;codecs=opus"
          : MediaRecorder.isTypeSupported("audio/mp4")
            ? "audio/mp4"
            : "";
        const recorder = mimeType ? new MediaRecorder(stream, { mimeType }) : new MediaRecorder(stream);
        chunksRef.current = [];
        recorder.ondataavailable = (ev) => {
          if (ev.data.size > 0) chunksRef.current.push(ev.data);
        };
        recorder.onstop = async () => {
          stream.getTracks().forEach((t) => t.stop());
          const blob = new Blob(chunksRef.current, { type: recorder.mimeType || "audio/webm" });
          if (blob.size < 200) return;
          setTranscribing(true);
          try {
            const tr = await transcribeVoiceAudio(blob, blob.type.includes("mp4") ? "voice.m4a" : "voice.webm");
            if (tr.text?.trim()) {
              setInputText(tr.text.trim());
              commandMutation.mutate(tr.text.trim());
            } else {
              notifyToast.warning("صدایی تشخیص داده نشد؛ نزدیک‌تر به میکروفون صحبت کنید.");
            }
          } catch {
            notifyToast.warning("سرویس تبدیل صوت موقتاً در دسترس نیست؛ می‌توانید دستور را تایپ کنید.");
          } finally {
            setTranscribing(false);
          }
        };
        mediaRecorderRef.current = recorder;
        setRecordSeconds(0);
        recorder.start();
        setRecording(true);
        return;
      } catch {
        // Fallback to browser SpeechRecognition below
      }
    }

    const Ctor = getSpeechRecognitionCtor();
    if (!Ctor) {
      notifyToast.warning("دسترسی میکروفون فعال نیست. لطفاً اجازه میکروفون را بدهید یا دستور را تایپ کنید.");
      return;
    }
    const rec = new Ctor();
    rec.lang = "fa-IR";
    rec.interimResults = false;
    rec.maxAlternatives = 1;
    rec.onresult = (ev) => {
      const txt = ev.results?.[0]?.[0]?.transcript?.trim();
      if (txt) {
        setInputText(txt);
        commandMutation.mutate(txt);
      }
    };
    rec.onerror = () => setRecording(false);
    rec.onend = () => setRecording(false);
    speechRecRef.current = rec;
    setRecordSeconds(0);
    rec.start();
    setRecording(true);
  };

  const stopRecording = () => {
    setRecording(false);
    setRecordSeconds(0);
    try {
      mediaRecorderRef.current?.stop();
    } catch {
      // ignore
    }
    try {
      speechRecRef.current?.stop();
    } catch {
      // ignore
    }
  };

  const submitText = () => {
    const clean = inputText.trim();
    if (!clean) return;
    if (!online) {
      notifyToast.warning("دستیار صوتی به اتصال اینترنت نیاز دارد.");
      return;
    }
    commandMutation.mutate(clean);
  };

  const speakReply = async (text: string) => {
    if (!text || speaking) return;
    setSpeaking(true);
    try {
      const blob = await fetchVoiceSpeechBlob(text);
      const url = URL.createObjectURL(blob);
      const audio = new Audio(url);
      audio.onended = () => {
        URL.revokeObjectURL(url);
        setSpeaking(false);
      };
      audio.onerror = () => {
        URL.revokeObjectURL(url);
        setSpeaking(false);
      };
      await audio.play();
    } catch {
      setSpeaking(false);
      if (typeof window !== "undefined" && "speechSynthesis" in window) {
        const u = new SpeechSynthesisUtterance(text);
        u.lang = "fa-IR";
        window.speechSynthesis.speak(u);
      }
    }
  };

  const selectAlternativeProduct = (prod: VoiceMatchedProduct) => {
    setActivePreview((prev) =>
      prev
        ? {
            ...prev,
            item_id: prod.item_id,
            product_name: prod.name,
            current_quantity: prod.quantity,
            current_sale_price: prod.sale_price,
            current_purchase_price: prod.purchase_price,
          }
        : null,
    );
  };

  const priceUnit: "TOMAN" | "RIAL" = latestResult?.price_display_unit ?? "TOMAN";

  return (
    <>
      <button
        type="button"
        onClick={() => setOpen(true)}
        aria-label="دستیار صوتی تنظیم"
        title="دستیار صوتی هوشمند تنظیم"
        style={{
          background: "linear-gradient(135deg, #6d28d9 0%, #4f46e5 100%)",
          boxShadow: "0 10px 26px rgba(109, 40, 217, 0.38)",
        }}
        className="fixed bottom-20 left-4 z-40 flex h-12 items-center gap-1.5 rounded-full px-3.5 text-white transition hover:scale-105 active:scale-95 md:bottom-6 md:left-6"
      >
        <Mic size={20} />
        <span className="hidden text-xs font-bold sm:inline">دستیار صوتی</span>
      </button>

      <Dialog.Root open={open} onOpenChange={setOpen}>
        <Dialog.Content dir="rtl" maxWidth="540px" style={{ maxHeight: "88dvh", overflowY: "auto" }}>
          <Flex justify="between" align="center" mb="2">
            <Flex align="center" gap="2">
              <Mic size={18} className="text-violet-600" />
              <Dialog.Title mb="0">دستیار صوتی تنظیم</Dialog.Title>
              <Badge color="violet" variant="soft">
                <Sparkles size={12} /> هوشمند فارسی
              </Badge>
            </Flex>
            <Flex align="center" gap="1">
              {history.length > 0 && (
                <IconButton
                  variant="ghost"
                  color="gray"
                  size="1"
                  title="پاک‌سازی گفتگو"
                  onClick={() => {
                    setHistory([]);
                    setActivePreview(null);
                    setInputText("");
                  }}
                >
                  <TrashIcon />
                </IconButton>
              )}
              <Dialog.Close>
                <IconButton variant="ghost" color="gray" aria-label="بستن">
                  <Cross2Icon />
                </IconButton>
              </Dialog.Close>
            </Flex>
          </Flex>
          <Dialog.Description size="2" color="gray" mb="3">
            با صدا یا متن استعلام بگیرید، گزارش انبار و فروش امروز را بخواهید یا موجودی و قیمت را تغییر دهید؛ هر تغییر ابتدا با پیش‌نمایش به تأیید شما می‌رسد.
          </Dialog.Description>

          {!online && (
            <Callout.Root color="amber" mb="3" size="1">
              <Callout.Text>
                اتصال اینترنت برقرار نیست. دستیار صوتی برای تبدیل صدا و تحلیل هوشمند به اینترنت نیاز دارد.
              </Callout.Text>
            </Callout.Root>
          )}

          <Flex direction="column" gap="3">
            <Flex justify="center" align="center" direction="column" gap="1" py="1">
              <Button
                size="3"
                color={recording ? "crimson" : "violet"}
                variant={recording ? "solid" : "soft"}
                loading={transcribing}
                disabled={!online && !recording}
                onClick={recording ? stopRecording : startRecording}
                style={{ minWidth: "220px" }}
              >
                {recording ? <StopIcon /> : <Mic size={18} />}
                {recording
                  ? `توقف و ارسال صدا (${formatTimer(recordSeconds)})`
                  : transcribing
                    ? "در حال تبدیل صدا به متن..."
                    : "شروع ضبط فرمان صوتی"}
              </Button>
              {recording && (
                <Text size="1" color="crimson" weight="medium">
                  ● در حال شنیدن صدای شما... پس از پایان جمله روی توقف بزنید
                </Text>
              )}
            </Flex>

            <Flex gap="2" align="center">
              <Box flexGrow="1">
                <TextField.Root
                  placeholder="یا بنویسید (مثلاً: ۵ تا به لنت اضافه کن / فروش امروز چقدر بود؟)"
                  value={inputText}
                  onChange={(e) => setInputText(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter") submitText();
                  }}
                />
              </Box>
              <Button
                color="violet"
                onClick={submitText}
                loading={commandMutation.isPending}
                disabled={!inputText.trim() || !online}
                aria-label="ارسال دستور"
              >
                <PaperPlaneIcon />
              </Button>
            </Flex>

            <Flex wrap="wrap" gap="1">
              {QUICK_PROMPTS.map((q) => (
                <Button
                  key={q.command}
                  size="1"
                  variant="surface"
                  color="gray"
                  disabled={!online || commandMutation.isPending}
                  onClick={() => {
                    setInputText(q.command);
                    commandMutation.mutate(q.command);
                  }}
                >
                  {q.label}
                </Button>
              ))}
            </Flex>

            {latestResult && (
              <Card variant="surface">
                <Flex justify="between" align="center" mb="2" wrap="wrap" gap="2">
                  <Flex align="center" gap="2">
                    <Badge color={latestResult.source === "dongigpt" ? "violet" : "gray"} variant="soft">
                      {latestResult.source === "dongigpt" ? "هوش مصنوعی تنظیم" : "پردازش سریع"}
                    </Badge>
                    <Text size="1" color="gray">{latestResult.store_name}</Text>
                  </Flex>
                  <IconButton
                    size="1"
                    variant="ghost"
                    color="gray"
                    title="پخش صوتی پاسخ"
                    disabled={speaking}
                    onClick={() => speakReply(latestResult.reply)}
                  >
                    <SpeakerLoudIcon />
                  </IconButton>
                </Flex>

                <Text size="1" color="gray" as="div" mb="1">
                  شما: «{latestResult.transcript}»
                </Text>
                <Text size="2" weight="medium" as="div" style={{ whiteSpace: "pre-line" }}>
                  {latestResult.reply}
                </Text>

                {latestResult.data?.summary && (
                  <Box
                    mt="3"
                    style={{
                      display: "grid",
                      gridTemplateColumns: "repeat(2, minmax(0, 1fr))",
                      gap: "8px",
                    }}
                  >
                    <Box className="rounded-lg bg-black/5 p-2.5 text-xs">
                      <Text color="gray" as="div" size="1">تعداد کالاها</Text>
                      <Text weight="bold" size="3">{latestResult.data.summary.total_items.toLocaleString("fa-IR")} قلم</Text>
                    </Box>
                    <Box className="rounded-lg bg-black/5 p-2.5 text-xs">
                      <Text color="gray" as="div" size="1">مجموع موجودی</Text>
                      <Text weight="bold" size="3">{latestResult.data.summary.total_units.toLocaleString("fa-IR")} عدد</Text>
                    </Box>
                    <Box className="rounded-lg bg-black/5 p-2.5 text-xs">
                      <Text color="gray" as="div" size="1">کم‌موجود / ناموجود</Text>
                      <Text weight="bold" size="2" color={latestResult.data.summary.out_of_stock_count > 0 ? "crimson" : "amber"}>
                        {latestResult.data.summary.low_stock_count.toLocaleString("fa-IR")} / {latestResult.data.summary.out_of_stock_count.toLocaleString("fa-IR")}
                      </Text>
                    </Box>
                    <Box className="rounded-lg bg-black/5 p-2.5 text-xs">
                      <Text color="gray" as="div" size="1">ارزش فروش کل انبار</Text>
                      <Text weight="bold" size="2">{formatAmount(latestResult.data.summary.total_sale_value_toman, priceUnit)}</Text>
                    </Box>
                  </Box>
                )}

                {latestResult.data?.sales_summary && (
                  <Box
                    mt="3"
                    style={{
                      display: "grid",
                      gridTemplateColumns: "repeat(2, minmax(0, 1fr))",
                      gap: "8px",
                    }}
                  >
                    <Box className="rounded-lg bg-emerald-500/10 p-2.5 text-xs">
                      <Text color="gray" as="div" size="1">فروش امروز ({latestResult.data.sales_summary.sale_count.toLocaleString("fa-IR")} فاکتور)</Text>
                      <Text weight="bold" size="2" color="green">
                        {formatAmount(latestResult.data.sales_summary.sale_total_toman, priceUnit)}
                      </Text>
                    </Box>
                    <Box className="rounded-lg bg-blue-500/10 p-2.5 text-xs">
                      <Text color="gray" as="div" size="1">خرید امروز ({latestResult.data.sales_summary.purchase_count.toLocaleString("fa-IR")} فاکتور)</Text>
                      <Text weight="bold" size="2" color="blue">
                        {latestResult.data.sales_summary.purchase_total_toman != null
                          ? formatAmount(latestResult.data.sales_summary.purchase_total_toman, priceUnit)
                          : `${latestResult.data.sales_summary.purchase_count.toLocaleString("fa-IR")} فاکتور`}
                      </Text>
                    </Box>
                  </Box>
                )}

                {latestResult.matched_products.length > 0 && !activePreview && (
                  <Flex direction="column" gap="1" mt="3">
                    {latestResult.matched_products.slice(0, 5).map((p) => (
                      <Flex
                        key={p.item_id}
                        justify="between"
                        align="center"
                        gap="2"
                        className="rounded-md bg-black/5 px-2.5 py-1.5 text-xs"
                      >
                        <Box className="min-w-0">
                          <Text weight="medium" as="div" className="truncate">{p.name}</Text>
                          {p.sku && <Text size="1" color="gray">کد: {p.sku}</Text>}
                        </Box>
                        <Flex align="center" gap="2" className="shrink-0">
                          {p.sale_price > 0 && (
                            <Text size="1" color="gray">{formatAmount(p.sale_price, priceUnit)}</Text>
                          )}
                          <Badge color={p.quantity === 0 ? "crimson" : "violet"} variant="soft">
                            {p.quantity.toLocaleString("fa-IR")} عدد
                          </Badge>
                        </Flex>
                      </Flex>
                    ))}
                  </Flex>
                )}

                {latestResult.data?.low_stock_items && latestResult.data.low_stock_items.length > 0 && (
                  <Flex direction="column" gap="1" mt="3">
                    {latestResult.data.low_stock_items.slice(0, 8).map((p) => (
                      <Flex
                        key={p.item_id}
                        justify="between"
                        align="center"
                        className="rounded-md bg-amber-500/10 px-2.5 py-1.5 text-xs"
                      >
                        <span className="truncate">{p.name}</span>
                        <Badge color={p.quantity === 0 ? "crimson" : "amber"} variant="soft">
                          {p.quantity === 0 ? "ناموجود" : `${p.quantity.toLocaleString("fa-IR")} عدد`}
                        </Badge>
                      </Flex>
                    ))}
                  </Flex>
                )}

                {activePreview && (
                  <Box mt="3" className="rounded-lg border border-violet-500/35 bg-violet-500/5 p-3">
                    <Text size="2" weight="bold" as="div" mb="2">
                      پیش‌نمایش تغییر (قبل از ثبت، قابل ویرایش است)
                    </Text>

                    {activePreview.action !== "create_product" && latestResult.matched_products.length > 1 && (
                      <Box mb="2">
                        <Text size="1" color="gray" as="div" mb="1">انتخاب کالای دقیق از نتایج مشابه:</Text>
                        <Flex wrap="wrap" gap="1">
                          {latestResult.matched_products.slice(0, 4).map((prod) => (
                            <Button
                              key={prod.item_id}
                              size="1"
                              variant={activePreview.item_id === prod.item_id ? "solid" : "soft"}
                              color="violet"
                              onClick={() => selectAlternativeProduct(prod)}
                            >
                              {prod.name} ({prod.quantity.toLocaleString("fa-IR")})
                            </Button>
                          ))}
                        </Flex>
                      </Box>
                    )}

                    <Flex direction="column" gap="2" mb="3">
                      {activePreview.action === "create_product" ? (
                        <Box>
                          <Text size="1" color="gray" as="div" mb="1">نام کالای جدید</Text>
                          <TextField.Root
                            size="2"
                            value={activePreview.product_name}
                            onChange={(e) =>
                              setActivePreview((prev) => (prev ? { ...prev, product_name: e.target.value } : null))
                            }
                          />
                        </Box>
                      ) : (
                        <Text size="2">
                          کالا: <strong>{activePreview.product_name}</strong>{" "}
                          <Text size="1" color="gray">
                            (موجودی فعلی: {activePreview.current_quantity.toLocaleString("fa-IR")} عدد)
                          </Text>
                        </Text>
                      )}

                      {(activePreview.action === "stock_in" ||
                        activePreview.action === "stock_out" ||
                        activePreview.action === "create_product") && (
                        <Box>
                          <Text size="1" color="gray" as="div" mb="1">
                            {activePreview.action === "create_product"
                              ? "موجودی اولیه (عدد)"
                              : activePreview.action === "stock_in"
                                ? "تعداد افزایش (عدد)"
                                : "تعداد کاهش (عدد)"}
                          </Text>
                          <TextField.Root
                            size="2"
                            type="number"
                            min={activePreview.action === "create_product" ? 0 : 1}
                            value={activePreview.quantity ?? ""}
                            onChange={(e) => {
                              const n = Number.parseInt(e.target.value, 10);
                              setActivePreview((prev) =>
                                prev ? { ...prev, quantity: Number.isFinite(n) ? n : 0 } : null,
                              );
                            }}
                          />
                        </Box>
                      )}

                      {(activePreview.action === "update_price" || activePreview.action === "create_product") && (
                        <Flex gap="2" wrap="wrap">
                          {(activePreview.sale_price != null || activePreview.action === "create_product") && (
                            <Box flexGrow="1">
                              <Text size="1" color="gray" as="div" mb="1">قیمت فروش (تومان)</Text>
                              <TextField.Root
                                size="2"
                                type="number"
                                min={0}
                                value={activePreview.sale_price ?? ""}
                                onChange={(e) => {
                                  const raw = e.target.value.trim();
                                  const n = raw === "" ? null : Number.parseInt(raw, 10);
                                  setActivePreview((prev) =>
                                    prev ? { ...prev, sale_price: n != null && Number.isFinite(n) ? n : null } : null,
                                  );
                                }}
                              />
                            </Box>
                          )}
                          {(activePreview.purchase_price != null || activePreview.action === "create_product") && (
                            <Box flexGrow="1">
                              <Text size="1" color="gray" as="div" mb="1">قیمت خرید (تومان - اختیاری)</Text>
                              <TextField.Root
                                size="2"
                                type="number"
                                min={0}
                                value={activePreview.purchase_price ?? ""}
                                onChange={(e) => {
                                  const raw = e.target.value.trim();
                                  const n = raw === "" ? null : Number.parseInt(raw, 10);
                                  setActivePreview((prev) =>
                                    prev ? { ...prev, purchase_price: n != null && Number.isFinite(n) ? n : null } : null,
                                  );
                                }}
                              />
                            </Box>
                          )}
                        </Flex>
                      )}
                    </Flex>

                    <Flex gap="2" justify="end">
                      <Button
                        size="2"
                        variant="soft"
                        color="gray"
                        onClick={() => setActivePreview(null)}
                      >
                        انصراف
                      </Button>
                      <Button
                        size="2"
                        color="green"
                        loading={executeMutation.isPending}
                        onClick={() => executeMutation.mutate(activePreview)}
                      >
                        <CheckIcon />{" "}
                        {activePreview.action === "create_product" ? "تأیید و ثبت کالای جدید" : "تأیید و ثبت در انبار"}
                      </Button>
                    </Flex>
                  </Box>
                )}
              </Card>
            )}

            {history.length > 1 && (
              <Box>
                <Text size="1" color="gray" weight="medium" as="div" mb="1">فرمان‌های قبلی این نشست:</Text>
                <Flex direction="column" gap="1">
                  {history.slice(1, 4).map((h, idx) => (
                    <Box key={`${h.transcript}-${idx}`} className="rounded-md bg-black/5 px-2.5 py-1.5 text-xs">
                      <Text color="gray" as="span">«{h.transcript}» → </Text>
                      <Text as="span">{h.reply.split("\n")[0]}</Text>
                    </Box>
                  ))}
                </Flex>
              </Box>
            )}
          </Flex>
        </Dialog.Content>
      </Dialog.Root>
    </>
  );
}
