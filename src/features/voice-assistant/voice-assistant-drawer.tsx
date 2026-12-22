import { useEffect, useRef, useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Badge, Box, Button, Card, Dialog, Flex, IconButton, Text, TextField } from "@radix-ui/themes";
import { CheckIcon, Cross2Icon, PaperPlaneIcon, SpeakerLoudIcon, StopIcon } from "@radix-ui/react-icons";
import { Mic } from "lucide-react";
import { notifyToast } from "@/shared/lib/notifications/toast";
import {
  executeVoiceAction,
  fetchVoiceSpeechBlob,
  sendVoiceCommand,
  transcribeVoiceAudio,
  type VoiceCommandResponse,
} from "./voice.api";

const SUGGESTIONS = [
  "موجودی کالای نمونه ۱ چقدره؟",
  "کالاهای کم‌موجود رو بگو",
  "وضعیت شعبه‌ها",
  "۵ تا به کالای نمونه ۱ اضافه کن",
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

export function VoiceAssistantFab() {
  const queryClient = useQueryClient();
  const [open, setOpen] = useState(false);
  const [inputText, setInputText] = useState("");
  const [recording, setRecording] = useState(false);
  const [transcribing, setTranscribing] = useState(false);
  const [result, setResult] = useState<VoiceCommandResponse | null>(null);
  const [speaking, setSpeaking] = useState(false);
  const mediaRecorderRef = useRef<MediaRecorder | null>(null);
  const chunksRef = useRef<Blob[]>([]);
  const speechRecRef = useRef<BrowserSpeechRecognition | null>(null);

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
      setResult(data);
    },
    onError: (err: unknown) => {
      notifyToast.error(err instanceof Error ? err.message : "خطا در پردازش دستور صوتی");
    },
  });

  const executeMutation = useMutation({
    mutationFn: (res: VoiceCommandResponse) => {
      const p = res.preview!;
      return executeVoiceAction({
        action: p.action,
        item_id: p.item_id,
        quantity: p.quantity,
        sale_price: p.sale_price,
        purchase_price: p.purchase_price,
      });
    },
    onSuccess: async (data) => {
      notifyToast.success(data.reply);
      setResult((prev) =>
        prev
          ? {
              ...prev,
              requires_confirmation: false,
              preview: null,
              reply: data.reply,
            }
          : null,
      );
      await queryClient.invalidateQueries();
    },
    onError: (err: unknown) => {
      notifyToast.error(err instanceof Error ? err.message : "خطا در اجرای دستور");
    },
  });

  const startRecording = async () => {
    // Prefer server-side DongiGPT Whisper recording when MediaRecorder is available
    if (typeof navigator !== "undefined" && navigator.mediaDevices?.getUserMedia && typeof MediaRecorder !== "undefined") {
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
              notifyToast.warning("صدایی تشخیص داده نشد؛ دوباره تلاش کنید.");
            }
          } catch {
            notifyToast.warning("سرویس تبدیل صوت در دسترس نیست؛ می‌توانید متن را تایپ کنید.");
          } finally {
            setTranscribing(false);
          }
        };
        mediaRecorderRef.current = recorder;
        recorder.start();
        setRecording(true);
        return;
      } catch {
        // Fallback to browser SpeechRecognition below
      }
    }

    const Ctor = getSpeechRecognitionCtor();
    if (!Ctor) {
      notifyToast.warning("دسترسی میکروفون فعال نیست. لطفاً دستور را در کادر متن بنویسید.");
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
    rec.start();
    setRecording(true);
  };

  const stopRecording = () => {
    setRecording(false);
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

  return (
    <>
      <button
        type="button"
        onClick={() => setOpen(true)}
        aria-label="دستیار صوتی تنظیم"
        title="دستیار صوتی تنظیم (DongiGPT)"
        className="fixed bottom-20 left-4 z-40 flex h-12 w-12 items-center justify-center rounded-full bg-blue-600 text-white shadow-lg transition hover:scale-105 hover:bg-blue-700 md:bottom-6 md:left-6"
      >
        <Mic size={22} />
      </button>

      <Dialog.Root open={open} onOpenChange={setOpen}>
        <Dialog.Content dir="rtl" maxWidth="500px">
          <Flex justify="between" align="center" mb="2">
            <Flex align="center" gap="2">
              <Mic size={18} className="text-blue-600" />
              <Dialog.Title mb="0">دستیار صوتی تنظیم</Dialog.Title>
              <Badge color="blue" variant="soft">DongiGPT</Badge>
            </Flex>
            <Dialog.Close>
              <IconButton variant="ghost" color="gray" aria-label="بستن">
                <Cross2Icon />
              </IconButton>
            </Dialog.Close>
          </Flex>
          <Dialog.Description size="2" color="gray" mb="3">
            با صدا یا متن بپرسید؛ برای تغییرات موجودی یا قیمت، ابتدا پیش‌نمایش نمایش داده می‌شود و فقط پس از تأیید شما ثبت می‌گردد.
          </Dialog.Description>

          <Flex direction="column" gap="3">
            <Flex justify="center" py="2">
              <Button
                size="3"
                color={recording ? "red" : "blue"}
                variant={recording ? "solid" : "soft"}
                loading={transcribing}
                onClick={recording ? stopRecording : startRecording}
              >
                {recording ? <StopIcon /> : <Mic size={18} />}
                {recording ? "توقف و ارسال صدا" : transcribing ? "در حال تبدیل صدا..." : "شروع ضبط فرمان صوتی"}
              </Button>
            </Flex>

            <Flex gap="2" align="center">
              <Box flexGrow="1">
                <TextField.Root
                  placeholder="یا دستور خود را بنویسید (مثلاً: موجودی لنت چقدره؟)"
                  value={inputText}
                  onChange={(e) => setInputText(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter") submitText();
                  }}
                />
              </Box>
              <Button
                onClick={submitText}
                loading={commandMutation.isPending}
                disabled={!inputText.trim()}
              >
                <PaperPlaneIcon />
              </Button>
            </Flex>

            <Flex wrap="wrap" gap="1">
              {SUGGESTIONS.map((s) => (
                <Button
                  key={s}
                  size="1"
                  variant="surface"
                  color="gray"
                  onClick={() => {
                    setInputText(s);
                    commandMutation.mutate(s);
                  }}
                >
                  {s}
                </Button>
              ))}
            </Flex>

            {result && (
              <Card variant="surface">
                <Flex justify="between" align="center" mb="2">
                  <Flex align="center" gap="2">
                    <Badge color={result.source === "dongigpt" ? "blue" : "gray"} variant="soft">
                      {result.source === "dongigpt" ? "هوش مصنوعی DongiGPT" : "پردازش سریع"}
                    </Badge>
                    <Text size="1" color="gray">شعبه: {result.store_name}</Text>
                  </Flex>
                  <IconButton
                    size="1"
                    variant="ghost"
                    color="gray"
                    title="پخش صوتی پاسخ"
                    disabled={speaking}
                    onClick={() => speakReply(result.reply)}
                  >
                    <SpeakerLoudIcon />
                  </IconButton>
                </Flex>

                <Text size="2" weight="medium" as="div">{result.reply}</Text>

                {result.matched_products.length > 0 && !result.requires_confirmation && (
                  <Flex direction="column" gap="1" mt="2">
                    {result.matched_products.slice(0, 4).map((p) => (
                      <Flex key={p.item_id} justify="between" className="rounded-md bg-black/5 px-2.5 py-1.5 text-xs">
                        <span>{p.name}</span>
                        <span>موجودی: <strong>{p.quantity.toLocaleString("fa-IR")}</strong></span>
                      </Flex>
                    ))}
                  </Flex>
                )}

                {result.data?.low_stock_items && result.data.low_stock_items.length > 0 && (
                  <Flex direction="column" gap="1" mt="2">
                    {result.data.low_stock_items.slice(0, 6).map((p) => (
                      <Flex key={p.item_id} justify="between" className="rounded-md bg-amber-500/10 px-2.5 py-1.5 text-xs">
                        <span>{p.name}</span>
                        <span>موجودی: <strong>{p.quantity.toLocaleString("fa-IR")}</strong></span>
                      </Flex>
                    ))}
                  </Flex>
                )}

                {result.requires_confirmation && result.preview && (
                  <Box mt="3" className="rounded-lg border border-blue-500/30 bg-blue-500/5 p-3">
                    <Text size="2" weight="bold" as="div" mb="1">
                      پیش‌نمایش تغییر (نیازمند تأیید شما)
                    </Text>
                    <Text size="2" as="div" mb="2">
                      کالا: <strong>{result.preview.product_name}</strong>
                      {result.preview.quantity != null && ` • تعداد: ${result.preview.quantity.toLocaleString("fa-IR")}`}
                      {result.preview.sale_price != null && ` • قیمت فروش جدید: ${result.preview.sale_price.toLocaleString("fa-IR")} تومان`}
                      {result.preview.purchase_price != null && ` • قیمت خرید جدید: ${result.preview.purchase_price.toLocaleString("fa-IR")} تومان`}
                    </Text>
                    <Flex gap="2" justify="end">
                      <Button
                        size="2"
                        variant="soft"
                        color="gray"
                        onClick={() => setResult((prev) => (prev ? { ...prev, requires_confirmation: false, preview: null } : null))}
                      >
                        انصراف
                      </Button>
                      <Button
                        size="2"
                        color="green"
                        loading={executeMutation.isPending}
                        onClick={() => executeMutation.mutate(result)}
                      >
                        <CheckIcon /> تأیید و ثبت در انبار
                      </Button>
                    </Flex>
                  </Box>
                )}
              </Card>
            )}
          </Flex>
        </Dialog.Content>
      </Dialog.Root>
    </>
  );
}
