import {planCommand, ActionCard, type Proposal} from "./assistant-actions";
import {captureSyncAccountContext} from "@/shared/lib/infrastructure/sync/sync-account-context";
import { useEffect, useRef, useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Dialog } from "@radix-ui/themes";
import {
  AudioLines,
  ChevronLeft,
  CircleHelp,
  LoaderCircle,
  MessageSquareText,
  Mic,
  ReceiptText,
  Send,
  ShieldCheck,
  Sparkles,
  Square,
  Trash2,
  TriangleAlert,
  Warehouse,
  WifiOff,
  X,
  type LucideIcon,
} from "lucide-react";
import { notifyToast } from "@/shared/lib/notifications/toast";
import { useOnline } from "@/shared/lib/infrastructure/sync/use-sync-status";
import { syncService } from "@/shared/lib/infrastructure/sync/sync-service";
import {
  getVoiceStatus,
  executeVoiceAction,
  fetchVoiceSpeechBlob,
  sendVoiceCommand,
  transcribeVoiceAudio,
  type VoiceCommandResponse,
  type VoiceMatchedProduct,
  type VoicePreviewAction,
} from "./voice.api";
import {
  VoiceErrorCard,
  VoiceHistoryList,
  VoiceResultCard,
  VoiceThinkingCard,
  previewValidationError,
  type PriceUnit,
} from "./voice-assistant-result";
import "./voice-assistant.css";

type QuickPromptTone = "violet" | "amber" | "green" | "blue";

type QuickPrompt = {
  id: string;
  label: string;
  description: string;
  command: string;
  icon: LucideIcon;
  tone: QuickPromptTone;
};

const QUICK_PROMPTS: readonly QuickPrompt[] = [
  {
    id: "inventory",
    label: "گزارش کلی انبار",
    description: "موجودی، ارزش و وضعیت کالاها",
    command: "گزارش کلی انبار",
    icon: Warehouse,
    tone: "violet",
  },
  {
    id: "low-stock",
    label: "کالاهای کم‌موجود",
    description: "فهرست کالاهای نیازمند تأمین",
    command: "کالاهای کم‌موجود رو بگو",
    icon: TriangleAlert,
    tone: "amber",
  },
  {
    id: "sales",
    label: "آمار فروش امروز",
    description: "تعداد و مبلغ فاکتورهای امروز",
    command: "فروش امروز چقدر بوده؟",
    icon: ReceiptText,
    tone: "green",
  },
  {id:"backup",label:"نسخه پشتیبان",description:"دانلود روی دستگاه",command:"پشتیبان بگیر",icon:ShieldCheck,tone:"violet"},
  {id:"label",label:"ساخت برچسب",description:"نام را پیش از ثبت بررسی کنید",command:"برچسب کارت بساز",icon:ReceiptText,tone:"violet"},
  {
    id: "help",
    label: "راهنمای فرمان‌ها",
    description: "نمونه دستورهای قابل اجرا",
    command: "راهنما",
    icon: CircleHelp,
    tone: "blue",
  },
];

type BrowserSpeechRecognition = {
  lang: string;
  interimResults: boolean;
  maxAlternatives: number;
  start: () => void;
  stop: () => void;
  abort?: () => void;
  onresult: ((ev: { results: ArrayLike<ArrayLike<{ transcript: string }>> }) => void) | null;
  onerror: ((ev: { error?: string }) => void) | null;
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

function formatTimer(seconds: number): string {
  const minutes = Math.floor(seconds / 60);
  const remainder = seconds % 60;
  const twoDigits = String(remainder).padStart(2, "0").replace(/\d/g, (digit) => "۰۱۲۳۴۵۶۷۸۹"[Number(digit)] ?? digit);
  return `${minutes.toLocaleString("fa-IR")}:${twoDigits}`;
}

const VOICE_ERROR_MESSAGES: Record<string, string> = {
  VOICE_ACTION_FORBIDDEN: "شما اجازه انجام این تغییر را ندارید.",
  VOICE_ACTION_INVALID: "این عملیات پشتیبانی نمی‌شود.",
  VOICE_TEXT_EMPTY: "متنی برای پردازش دریافت نشد.",
  INSUFFICIENT_STOCK: "موجودی کافی نیست؛ تعداد کاهش را کمتر وارد کنید.",
  INVENTORY_LIMIT_REACHED: "ظرفیت کالاهای پلن شما تکمیل شده است.",
  PRODUCT_QUANTITY_LIMIT_ERROR: "تعداد واردشده بیشتر از حد مجاز است.",
  QUANTITY_INVALID: "تعداد واردشده معتبر نیست.",
  PRICE_INVALID: "مبلغ واردشده معتبر نیست.",
  PRODUCT_NAME_REQUIRED: "نام کالا را وارد کنید.",
  PRODUCT_NOT_FOUND: "کالای انتخاب‌شده پیدا نشد.",
  ITEM_ID_REQUIRED: "کالای مقصد مشخص نیست.",
  ENTITLEMENT_EXPIRED: "اشتراک فعلی شما اجازه این عملیات را نمی‌دهد.",
};

function voiceErrorMessage(error: unknown, fallback: string): string {
  const raw = error instanceof Error ? error.message.trim() : "";
  if (!raw) return fallback;
  if (/failed to fetch|networkerror|load failed|network request failed/i.test(raw)) {
    return "ارتباط با سرور برقرار نشد. اتصال اینترنت خود را بررسی کنید.";
  }
  if (VOICE_ERROR_MESSAGES[raw]) return VOICE_ERROR_MESSAGES[raw];
  if (raw.startsWith("CAPABILITY_REQUIRED")) return "اشتراک فعلی شما اجازه این عملیات را نمی‌دهد.";
  if (/^[A-Z][A-Z0-9_.:-]+$/.test(raw)) return fallback;
  return raw;
}

type VoiceState = "idle" | "recording" | "transcribing" | "busy" | "offline";

export function VoiceAssistantFab() {
  const queryClient = useQueryClient();
  const online = useOnline();
  const [open, setOpen] = useState(false);
  const [inputText, setInputText] = useState("");
  const [serverSpeech,setServerSpeech]=useState<boolean|null>(null);
  const [browserSpeech,setBrowserSpeech]=useState(false);
  useEffect(()=>{
    if(!open||!online)return;
    let current=true;
    getVoiceStatus().then(status=>{if(current)setServerSpeech(status.server_stt_available)}).catch(()=>{if(current)setServerSpeech(null)});
    return ()=>{current=false};
  },[open,online]);
  const [recording, setRecording] = useState(false);
  const [requestingMic, setRequestingMic] = useState(false);
  const [recordSeconds, setRecordSeconds] = useState(0);
  const [transcribing, setTranscribing] = useState(false);
  const [history, setHistory] = useState<VoiceCommandResponse[]>([]);
  const [activePreview, setActivePreview] = useState<VoicePreviewAction | null>(null);
  const [speaking, setSpeaking] = useState(false);
  const [commandError, setCommandError] = useState<string | null>(null);
  const [lastAttempt, setLastAttempt] = useState("");
  const [executeError, setExecuteError] = useState<string | null>(null);

  const openRef = useRef(false);
  const mediaRecorderRef = useRef<MediaRecorder | null>(null);
  const chunksRef = useRef<Blob[]>([]);
  const speechRecRef = useRef<BrowserSpeechRecognition | null>(null);
  const cancelledRecordingRef = useRef(false);
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const audioUrlRef = useRef<string | null>(null);
  const bodyRef = useRef<HTMLDivElement | null>(null);


  const latestResult = history[0] ?? null;

  useEffect(() => {
    openRef.current = open;
  }, [open]);

  useEffect(() => {
    if (!recording) return;
    const id = window.setInterval(() => {
      setRecordSeconds((seconds) => seconds + 1);
    }, 1000);
    return () => window.clearInterval(id);
  }, [recording]);

  useEffect(() => {
    return () => {
      cancelledRecordingRef.current = true;
      try {
        mediaRecorderRef.current?.stop();
      } catch {
        // ignore
      }
      try {
        speechRecRef.current?.abort?.();
        speechRecRef.current?.stop();
      } catch {
        // ignore
      }
      const audio = audioRef.current;
      if (audio) {
        audio.onended = null;
        audio.onerror = null;
        audio.pause();
        audioRef.current = null;
      }
      if (audioUrlRef.current) {
        URL.revokeObjectURL(audioUrlRef.current);
        audioUrlRef.current = null;
      }
      if (typeof window !== "undefined" && "speechSynthesis" in window) {
        window.speechSynthesis.cancel();
      }
    };
  }, []);

  const commandMutation = useMutation({
    mutationFn: (text: string) => sendVoiceCommand(text),
    onMutate: () => {
      setCommandError(null);
      setExecuteError(null);
    },
    onSuccess: (data) => {
      setHistory((previous) => [data, ...previous].slice(0, 6));
      setActivePreview(data.requires_confirmation && data.preview ? { ...data.preview } : null);
      setExecuteError(null);
      setCommandError(null);
      setInputText("");
    },
    onError: (error: unknown) => {
      const message = voiceErrorMessage(error, "خطا در پردازش دستور صوتی. لطفاً دوباره تلاش کنید.");
      setCommandError(message);
      notifyToast.error(message);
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
      setExecuteError(null);
      setHistory((previous) =>
        previous.map((item, index) =>
          index === 0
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
    onError: (error: unknown) => {
      const message = voiceErrorMessage(error, "خطا در اجرای دستور. لطفاً دوباره تلاش کنید.");
      setExecuteError(message);
      notifyToast.error(message);
    },
  });

  const [proposal,propose]=useState<Proposal|null>(null);
  const [working,setWorking]=useState(false);
  const stage=requestingMic?"در انتظار اجازه میکروفون":transcribing?"تبدیل صدا به متن":commandMutation.isPending?"بررسی متن و آماده‌سازی پیشنهاد":executeMutation.isPending||working?"انجام درخواست تأییدشده":"";
  const busy = working || requestingMic || commandMutation.isPending || executeMutation.isPending;

  useEffect(() => {
    if (!open) return;
    const body = bodyRef.current;
    if (!body || typeof body.scrollTo !== "function") return;
    const reduceMotion =
      typeof window !== "undefined" &&
      typeof window.matchMedia === "function" &&
      window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    body.scrollTo({ top: 0, behavior: reduceMotion ? "auto" : "smooth" });
  }, [open, latestResult, stage, proposal]);

  const runCommand = (text: string) => {
    const clean = text.trim();
    if (!clean || busy) return;
    if (!online) {
      notifyToast.warning("دستیار صوتی به اتصال اینترنت نیاز دارد.");
      return;
    }
    setLastAttempt(clean);
    stopSpeaking();
    setCommandError(null);
    setExecuteError(null);
    setActivePreview(null);
    const plan=planCommand(clean)??{kind:"analyze" as const,title:"این متن برای بررسی ارسال شود؟ ثبت تغییرات به تأیید جداگانه نیاز دارد."};
    propose({plan,text:clean,account:captureSyncAccountContext()});
    setInputText("");
  };

  const runQuickPrompt = (prompt: QuickPrompt) => {
    if (!online || busy || recording || transcribing) return;
    setInputText(prompt.command);
    runCommand(prompt.command);
  };

  const startRecording = async () => {
    if (!online) {
      notifyToast.warning("دستیار صوتی برای تبدیل صدا و پردازش به اینترنت نیاز دارد.");
      return;
    }
    if (recording || transcribing || busy) return;

    cancelledRecordingRef.current = false;
    setCommandError(null);
    setExecuteError(null);

    // Prefer server-side DongiGPT Whisper recording when MediaRecorder is available
    if (
      !browserSpeech && serverSpeech !== false &&
      typeof navigator !== "undefined" &&
      navigator.mediaDevices?.getUserMedia &&
      typeof MediaRecorder !== "undefined"
    ) {
      let acquired: MediaStream | undefined;
      setRequestingMic(true);
      try {
        const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
        acquired = stream;
        if (!openRef.current || cancelledRecordingRef.current) {
          stream.getTracks().forEach(track => track.stop());
          return;
        }
        const mimeType = MediaRecorder.isTypeSupported("audio/webm;codecs=opus")
          ? "audio/webm;codecs=opus"
          : MediaRecorder.isTypeSupported("audio/mp4")
            ? "audio/mp4"
            : "";
        const recorder = mimeType ? new MediaRecorder(stream, { mimeType }) : new MediaRecorder(stream);
        chunksRef.current = [];
        recorder.ondataavailable = (event) => {
          if (event.data.size > 0) chunksRef.current.push(event.data);
        };
        recorder.onerror = () => {
          stream.getTracks().forEach((track) => track.stop());
          setRecording(false);
          setRecordSeconds(0);
          if (openRef.current && !cancelledRecordingRef.current) {
            notifyToast.error("ضبط صدا با مشکل مواجه شد؛ دوباره تلاش کنید یا دستور را تایپ کنید.");
          }
        };
        recorder.onstop = async () => {
          stream.getTracks().forEach((track) => track.stop());
          if (cancelledRecordingRef.current || !openRef.current) return;
          const blob = new Blob(chunksRef.current, { type: recorder.mimeType || "audio/webm" });
          if (blob.size < 200) {
            notifyToast.warning("صدای کافی ضبط نشد؛ دوباره تلاش کنید.");
            return;
          }
          setTranscribing(true);
          try {
            const transcription = await transcribeVoiceAudio(
              blob,
              blob.type.includes("mp4") ? "voice.m4a" : "voice.webm",
            );
            if (cancelledRecordingRef.current || !openRef.current) return;
            const text = transcription.text?.trim();
            if (text) {
              setInputText(text);
              runCommand(text);
            } else {
              notifyToast.warning("صدایی تشخیص داده نشد؛ نزدیک‌تر به میکروفون صحبت کنید.");
            }
          } catch {
            if (openRef.current && !cancelledRecordingRef.current) {
              notifyToast.warning("سرویس تبدیل صوت موقتاً در دسترس نیست؛ می‌توانید دستور را تایپ کنید.");
            }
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
        acquired?.getTracks().forEach(track => track.stop());
        if (!openRef.current || cancelledRecordingRef.current) return;
      } finally {
        setRequestingMic(false);
      }
    }

    const Ctor = getSpeechRecognitionCtor();
    if (!Ctor) {
      notifyToast.warning("دسترسی میکروفون فعال نیست. لطفاً اجازه میکروفون را بدهید یا دستور را تایپ کنید.");
      return;
    }
    const recognition = new Ctor();
    recognition.lang = "fa-IR";
    recognition.interimResults = false;
    recognition.maxAlternatives = 1;
    recognition.onresult = (event) => {
      if (cancelledRecordingRef.current || !openRef.current) return;
      const text = event.results?.[0]?.[0]?.transcript?.trim();
      if (text) {
        setInputText(text);
        runCommand(text);
      }
    };
    recognition.onerror = (event) => {
      setRecording(false);
      setRecordSeconds(0);
      if (!openRef.current || cancelledRecordingRef.current) return;
      if (event?.error === "not-allowed" || event?.error === "service-not-allowed") {
        notifyToast.warning("دسترسی میکروفون داده نشد. از تنظیمات مرورگر اجازه دهید یا دستور را تایپ کنید.");
      } else if (event?.error === "no-speech") {
        notifyToast.warning("صدایی شنیده نشد؛ دوباره تلاش کنید.");
      } else if (event?.error !== "aborted") {
        notifyToast.warning("شناسایی صدا در مرورگر ممکن نشد؛ می‌توانید دستور را تایپ کنید.");
      }
    };
    recognition.onend = () => {
      if (!cancelledRecordingRef.current) {
        setRecording(false);
        setRecordSeconds(0);
      }
    };
    speechRecRef.current = recognition;
    setRecordSeconds(0);
    try {
      recognition.start();
      setRecording(true);
    } catch {
      notifyToast.warning("شروع ضبط صدا ممکن نشد؛ دوباره تلاش کنید یا دستور را تایپ کنید.");
    }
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

  const cancelActiveCapture = () => {
    cancelledRecordingRef.current = true;
    setRecording(false);
    setRecordSeconds(0);
    try {
      mediaRecorderRef.current?.stop();
    } catch {
      // ignore
    }
    try {
      if (speechRecRef.current?.abort) speechRecRef.current.abort();
      else speechRecRef.current?.stop();
    } catch {
      // ignore
    }
  };

  const submitText = () => {
    const clean = inputText.trim();
    if (!clean) return;
    runCommand(clean);
  };

  const stopSpeaking = () => {
    const audio = audioRef.current;
    if (audio) {
      audio.onended = null;
      audio.onerror = null;
      audio.pause();
      audioRef.current = null;
    }
    if (audioUrlRef.current) {
      URL.revokeObjectURL(audioUrlRef.current);
      audioUrlRef.current = null;
    }
    if (typeof window !== "undefined" && "speechSynthesis" in window) {
      window.speechSynthesis.cancel();
    }
    setSpeaking(false);
  };

  const speakReply = async (text: string) => {
    if (!text) return;
    if (speaking) {
      stopSpeaking();
      return;
    }
    setSpeaking(true);
    const fallbackToBrowserSpeech = () => {
      if (typeof window !== "undefined" && "speechSynthesis" in window) {
        const utterance = new SpeechSynthesisUtterance(text);
        utterance.lang = "fa-IR";
        utterance.onend = () => setSpeaking(false);
        utterance.onerror = () => setSpeaking(false);
        window.speechSynthesis.cancel();
        window.speechSynthesis.speak(utterance);
      } else {
        setSpeaking(false);
      }
    };
    try {
      const blob = await fetchVoiceSpeechBlob(text);
      if (!openRef.current) {
        setSpeaking(false);
        return;
      }
      const url = URL.createObjectURL(blob);
      audioUrlRef.current = url;
      const audio = new Audio(url);
      audioRef.current = audio;
      const finish = () => {
        if (audioRef.current === audio) audioRef.current = null;
        if (audioUrlRef.current === url) {
          URL.revokeObjectURL(url);
          audioUrlRef.current = null;
        }
        setSpeaking(false);
      };
      audio.onended = finish;
      audio.onerror = finish;
      await audio.play();
    } catch {
      const audio = audioRef.current;
      if (audio) {
        audio.onended = null;
        audio.onerror = null;
        audio.pause();
        audioRef.current = null;
      }
      if (audioUrlRef.current) {
        URL.revokeObjectURL(audioUrlRef.current);
        audioUrlRef.current = null;
      }
      if (!openRef.current) {
        setSpeaking(false);
        return;
      }
      fallbackToBrowserSpeech();
    }
  };

  const selectAlternativeProduct = (product: VoiceMatchedProduct) => {
    setExecuteError(null);
    setActivePreview((previous) =>
      previous
        ? {
            ...previous,
            item_id: product.item_id,
            product_name: product.name,
            current_quantity: product.quantity,
            current_sale_price: product.sale_price,
            current_purchase_price: product.purchase_price,
          }
        : null,
    );
  };

  const updatePreview = (updater: (previous: VoicePreviewAction) => VoicePreviewAction) => {
    setExecuteError(null);
    setActivePreview((previous) => (previous ? updater(previous) : previous));
  };

  const cancelPreview = () => {
    setExecuteError(null);
    setActivePreview(null);
    setHistory((previous) =>
      previous.map((item, index) =>
        index === 0
          ? {
              ...item,
              requires_confirmation: false,
              preview: null,
              reply: "باشه، تغییری ثبت نشد. هر وقت خواستید دوباره بگویید.",
            }
          : item,
      ),
    );
  };

  const confirmPreview = () => {
    if (!online || busy || recording || transcribing || !activePreview || previewValidationError(activePreview)) return;
    setExecuteError(null);
    executeMutation.mutate(activePreview);
  };

  const clearConversation = () => {
    if (recording) cancelActiveCapture();
    stopSpeaking();
    propose(null);
    setHistory([]);
    setActivePreview(null);
    setInputText("");
    setCommandError(null);
    setLastAttempt("");
    setExecuteError(null);
  };

  const handleOpenChange = (nextOpen: boolean) => {
    openRef.current = nextOpen;
    if (!nextOpen) {
      setBrowserSpeech(false);
      setActivePreview(null);
      propose(null);
      cancelActiveCapture();
      stopSpeaking();
    }
    setOpen(nextOpen);
  };

  const voiceState: VoiceState = recording
    ? "recording"
    : transcribing
      ? "transcribing"
      : !online
        ? "offline"
        : busy
          ? "busy"
          : "idle";

  const voiceCopy = (() => {
    if (requestingMic) return { title: "در انتظار دسترسی به میکروفون", hint: "اجازهٔ استفاده از میکروفون را در مرورگر تأیید کنید." };
    switch (voiceState) {
      case "recording":
        return {
          title: `در حال شنیدن صدای شما… ${formatTimer(recordSeconds)}`,
          hint: "پس از پایان جمله، برای ارسال روی دکمه توقف بزنید.",
        };
      case "transcribing":
        return {
          title: "در حال تبدیل صدا به متن…",
          hint: "چند لحظه صبر کنید تا دستور شما آماده شود.",
        };
      case "offline":
        return {
          title: "اتصال اینترنت برقرار نیست",
          hint: "برای استفاده از دستیار صوتی، اتصال خود را بررسی کنید.",
        };
      case "busy":
        return {
          title: "دستیار در حال پردازش درخواست قبلی است",
          hint: "پس از پایان پردازش می‌توانید فرمان تازه‌ای بگویید.",
        };
      default:
        return {
          title: serverSpeech===false&&!browserSpeech?"تبدیل صدا روی سرور فعال نیست":"برای شروع روی میکروفون بزنید",
          hint: serverSpeech===false&&!browserSpeech?"می‌توانید دستور را تایپ کنید.":"مثلاً بگویید «۵ تا به موجودی لنت اضافه کن».",
        };
    }
  })();

  const micDisabled = !recording && (!online || transcribing || busy || (serverSpeech===false&&!browserSpeech));
  const micLabel = recording
    ? "توقف ضبط و ارسال صدا"
    : transcribing
      ? "در حال تبدیل صدا به متن"
      : !online
        ? "ضبط صدا در حالت آفلاین ممکن نیست"
        : busy
          ? "دستیار در حال پردازش است"
          : "شروع ضبط فرمان صوتی";
  const sendDisabled = !inputText.trim() || !online || recording || transcribing || busy;
  const priceUnit: PriceUnit = latestResult?.price_display_unit ?? "TOMAN";
  const promptsDisabled = !online || busy || recording || transcribing;

  return (
    <>
      <button
        type="button"
        onClick={() => handleOpenChange(true)}
        aria-label="دستیار صوتی تنظیم"
        title="دستیار صوتی تنظیم"
        className="voice-launcher voice-launcher-button"
      >
        <Mic aria-hidden="true" />
        <span className="voice-launcher-label">دستیار صوتی</span>
      </button>

      <Dialog.Root open={open} onOpenChange={handleOpenChange}>
        <Dialog.Content
          dir="rtl"
          className="voice-assistant-dialog"
          aria-describedby="voice-assistant-description"
        >
          <div className="voice-assistant-shell">
            <header className="voice-assistant-header">
              <div className="voice-assistant-brand">
                <span className="voice-assistant-brand-icon" aria-hidden="true">
                  <AudioLines />
                </span>
                <div className="voice-assistant-brand-copy">
                  <div className="voice-assistant-title-row">
                    <Dialog.Title className="voice-assistant-title">دستیار صوتی تنظیم</Dialog.Title>
                    <span className="voice-ai-pill">
                      <Sparkles aria-hidden="true" />
                      فارسی
                    </span>
                  </div>
                  <Dialog.Description id="voice-assistant-description" className="sr-only">
                    با صدا یا متن بپرسید، گزارش بگیرید یا موجودی و قیمت را تغییر دهید؛ هر تغییر پیش از ثبت به تأیید شما می‌رسد.
                  </Dialog.Description>
                </div>
              </div>

              <div className="voice-assistant-header-actions">
                {history.length > 0 && (
                  <button
                    type="button"
                    className="voice-new-chat-button"
                    disabled={busy || transcribing || recording}
                    onClick={clearConversation}
                    aria-label="شروع گفتگوی جدید"
                    title="شروع گفتگوی جدید"
                  >
                    <Trash2 aria-hidden="true" />
                    <span>گفتگوی جدید</span>
                  </button>
                )}
                <Dialog.Close>
                  <button type="button" className="voice-icon-button" aria-label="بستن دستیار صوتی" title="بستن">
                    <X aria-hidden="true" />
                  </button>
                </Dialog.Close>
              </div>
            </header>

            {!online && (
              <div className="voice-assistant-offline" role="status">
                <WifiOff aria-hidden="true" />
                <span>اتصال اینترنت برقرار نیست. برای تبدیل صدا و بررسی دستور، اتصال خود را بررسی کنید.</span>
              </div>
            )}

            <div className="voice-assistant-body" ref={bodyRef}>
              {stage && <VoiceThinkingCard key={stage} stage={stage} />}
              {commandError && !commandMutation.isPending && (
                <VoiceErrorCard
                  message={commandError}
                  canRetry={online && Boolean(lastAttempt)}
                  onRetry={() => runCommand(lastAttempt)}
                />
              )}

              {proposal ? <ActionCard key={proposal.text} proposal={proposal} analyze={()=>{propose(null);commandMutation.mutate(proposal.text)}} working={working} setWorking={setWorking} close={()=>propose(null)} done={()=>handleOpenChange(false)} /> : stage ? null : latestResult ? (
                <>
                  <VoiceResultCard
                    result={latestResult}
                    activePreview={activePreview}
                    priceUnit={priceUnit}
                    speaking={speaking}
                    confirming={executeMutation.isPending}
                    executeError={executeError}
                    onSpeak={() => void speakReply(latestResult.reply)}
                    onSelectAlternative={selectAlternativeProduct}
                    onPreviewChange={updatePreview}
                    onCancelPreview={cancelPreview}
                    onConfirm={confirmPreview}
                  />
                  <VoiceHistoryList items={history.slice(1, 4)} />
                </>
              ) : !commandMutation.isPending && !commandError ? (
                <WelcomePanel disabled={promptsDisabled} onSelectPrompt={runQuickPrompt} />
              ) : null}
              {latestResult && !stage && !proposal && !activePreview && !commandError && (
                <div className="voice-composer__chips" role="group" aria-label="دستورهای سریع">
                  <strong>دستورهای پیشنهادی</strong>
                  {QUICK_PROMPTS.map((prompt) => {
                    const PromptIcon = prompt.icon;
                    return (
                      <button
                        key={prompt.id}
                        type="button"
                        className="voice-chip"
                        data-tone={prompt.tone}
                        disabled={promptsDisabled}
                        onClick={() => runQuickPrompt(prompt)}
                      >
                        <PromptIcon aria-hidden="true" />
                        {prompt.label}
                      </button>
                    );
                  })}
                </div>
              )}
            </div>

            <footer className="voice-composer">
              {serverSpeech===false && !recording && !stage && <div className="voice-speech-choice">
                {getSpeechRecognitionCtor()?<label>
                  <input type="checkbox" checked={browserSpeech} onChange={e=>setBrowserSpeech(e.target.checked)}/>
                  استفاده از تشخیص گفتار مرورگر (ممکن است صدا به سرویس مرورگر ارسال شود)
                </label>: "تبدیل صدا در دسترس نیست. دستور را تایپ کنید."}
              </div>}
              <div className="voice-composer__voice" data-state={voiceState}>
                <button
                  type="button"
                  className="voice-mic-button"
                  data-state={voiceState}
                  disabled={micDisabled}
                  onClick={recording ? stopRecording : () => void startRecording()}
                  aria-label={micLabel}
                  title={micLabel}
                >
                  {transcribing ? (
                    <LoaderCircle className="voice-spin" aria-hidden="true" />
                  ) : recording ? (
                    <Square aria-hidden="true" />
                  ) : (
                    <Mic aria-hidden="true" />
                  )}
                </button>
                <div className="voice-composer__voice-copy" aria-live="polite">
                  <strong>{voiceCopy.title}</strong>
                  <span>{voiceCopy.hint}</span>
                </div>
                {recording && (
                  <span className="voice-wave" aria-hidden="true">
                    <i />
                    <i />
                    <i />
                    <i />
                    <i />
                  </span>
                )}
              </div>

              <form
                className="voice-composer__text"
                onSubmit={(event) => {
                  event.preventDefault();
                  submitText();
                }}
              >
                <MessageSquareText className="voice-composer__input-icon" aria-hidden="true" />
                <textarea
                  rows={1}
                  onKeyDown={event=>{
                    if(event.key==="Enter"&&!event.shiftKey&&!event.nativeEvent.isComposing){
                      event.preventDefault();
                      if(!sendDisabled)submitText();
                    }
                  }}
                  value={inputText}
                  onChange={(event) => setInputText(event.target.value)}
                  placeholder="یا دستور را اینجا بنویسید…"
                  aria-label="متن دستور برای دستیار صوتی"
                  autoComplete="off"
                  enterKeyHint="send"
                  dir="auto"
                  disabled={recording || transcribing || busy}
                />
                <button
                  type="submit"
                  className="voice-send-button"
                  disabled={sendDisabled}
                  aria-label="ارسال دستور"
                  title="ارسال دستور"
                >
                  {commandMutation.isPending ? (
                    <LoaderCircle className="voice-spin" aria-hidden="true" />
                  ) : (
                    <Send aria-hidden="true" />
                  )}
                </button>
              </form>

              {!history.length && (
                <p className="voice-composer__hint">
                  <ShieldCheck aria-hidden="true" />
                  هر تغییر فقط پس از تأیید شما در انبار ثبت می‌شود.
                </p>
              )}
            </footer>
          </div>
        </Dialog.Content>
      </Dialog.Root>
    </>
  );
}

function WelcomePanel({
  disabled,
  onSelectPrompt,
}: {
  disabled: boolean;
  onSelectPrompt: (prompt: QuickPrompt) => void;
}) {
  return (
    <section className="voice-welcome" aria-label="شروع گفتگو با دستیار صوتی">
      <div className="voice-welcome__orb" aria-hidden="true">
        <AudioLines />
        <Sparkles className="voice-welcome__sparkle" />
      </div>
      <h2>چه کمکی از من برمیاد؟</h2>
      <p>موجودی و قیمت را بررسی کنید یا از فروش امروز گزارش بگیرید.</p>

      <div className="voice-suggestions">
        <div className="voice-section-heading">
          <h3>پیشنهاد برای شروع</h3>
          <span>روی هر مورد بزنید</span>
        </div>
        <div className="voice-suggestion-grid">
          {QUICK_PROMPTS.map((prompt) => {
            const PromptIcon = prompt.icon;
            return (
              <button
                key={prompt.id}
                type="button"
                className="voice-suggestion-card"
                data-tone={prompt.tone}
                disabled={disabled}
                onClick={() => onSelectPrompt(prompt)}
              >
                <span className="voice-suggestion-icon" aria-hidden="true">
                  <PromptIcon />
                </span>
                <span className="voice-suggestion-copy">
                  <strong>{prompt.label}</strong>
                  <small>{prompt.description}</small>
                </span>
                <ChevronLeft className="voice-suggestion-arrow" aria-hidden="true" />
              </button>
            );
          })}
        </div>
      </div>
    </section>
  );
}
