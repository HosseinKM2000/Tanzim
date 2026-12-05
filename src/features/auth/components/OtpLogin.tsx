import { ConsentField, POLICY_VERSION } from "./consent-field";
import { useState, useEffect } from "react";
import { MobileIcon, ReloadIcon, ArrowRightIcon, LockClosedIcon } from "@radix-ui/react-icons";
import { notifyToast } from "@/shared/lib/notifications/toast";

import { Button } from "@/shared/ui/button/button";
import { TextInput } from "@/shared/ui/form/input/text-input";
import { authErrorMessage } from "../auth-error";
import { useRequestOtp, useVerifyOtp } from "../mutations/use-register";

const PERSIAN_TO_LATIN = strMap("۰۱۲۳۴۵۶۷۸۹٠١٢٣٤٥٦٧٨٩", "01234567890123456789");

function strMap(fromChars: string, toChars: string): Record<string, string> {
  const map: Record<string, string> = {};
  for (let i = 0; i < fromChars.length; i++) {
    map[fromChars[i]] = toChars[i];
  }
  return map;
}

function cleanDigits(val: string): string {
  return val.replace(/[۰-۹٠-٩]/g, (ch) => PERSIAN_TO_LATIN[ch] ?? ch).replace(/\D/g, "");
}

export function OtpLogin({ baleEnabled = false }: { baleEnabled?: boolean }) {
  const [channel, setChannel] = useState<"sms" | "bale">("sms");
  const [accepted, setAccepted] = useState(false);
  const [step, setStep] = useState<"phone" | "code">("phone");
  const [phone, setPhone] = useState("");
  const [code, setCode] = useState("");
  const [isNewUser, setIsNewUser] = useState(false);
  const [fullName, setFullName] = useState("");
  const [storeName, setStoreName] = useState("");
  const [remember, setRemember] = useState(true);
  const [botUrl, setBotUrl] = useState<string | null>(null);
  const [countdown, setCountdown] = useState(0);

  const requestOtpMutation = useRequestOtp();
  const verifyOtpMutation = useVerifyOtp();

  useEffect(() => {
    if (countdown <= 0) return;
    const timer = setInterval(() => {
      setCountdown((prev) => (prev > 0 ? prev - 1 : 0));
    }, 1000);
    return () => clearInterval(timer);
  }, [countdown]);

  const handlePhoneChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const raw = e.target.value;
    const digits = cleanDigits(raw);
    if (digits.length <= 11) {
      setPhone(digits);
    }
  };

  const handleSendOtp = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!accepted || !phone || phone.length < 11) return;

    setChannel("sms");
    requestOtpMutation.mutate(
      { phone, channel: "sms" },
      {
        onSuccess: (data) => {
          setStep("code");
          setIsNewUser(Boolean(data.is_new_user));
          setBotUrl(data.bot_url ?? null);
          setCountdown(data.cooldown || 60);
          setCode("");
        },
      }
    );
  };

  const handleVerifyOtp = (e: React.FormEvent) => {
    e.preventDefault();
    if (!code || code.length !== 5) return;
    if (isNewUser && (fullName.trim().length < 2 || storeName.trim().length < 2)) return;

    verifyOtpMutation.mutate({
      phone,
      code,
      consent_version: accepted ? POLICY_VERSION : undefined,
      full_name: isNewUser ? fullName.trim() : undefined,
      store_name: isNewUser ? storeName.trim() : undefined,
      remember,
    });
  };

  const handleResend = () => {
    if (countdown > 0) return;
    requestOtpMutation.mutate(
      { phone, channel },
      {
        onSuccess: (data) => {
          setBotUrl(data.bot_url ?? null);
          setCountdown(data.cooldown || 60);
          setCode("");
        },
      }
    );
  };

  const handleChannelFallback = (nextChannel: "sms" | "bale") => {
    if (requestOtpMutation.isPending) return;
    requestOtpMutation.mutate(
      { phone, channel: nextChannel },
      {
        onSuccess: (data) => {
          setChannel(nextChannel);
          setBotUrl(data.bot_url ?? null);
          setCountdown(data.cooldown || 60);
          setCode("");
          notifyToast.success(
            nextChannel === "bale"
              ? "درخواست دریافت کد از طریق بله ثبت شد"
              : "کد تایید از طریق پیامک ارسال شد",
          );
        },
      },
    );
  };

  const activeError =
    requestOtpMutation.error || verifyOtpMutation.error
      ? authErrorMessage(
          requestOtpMutation.error || verifyOtpMutation.error,
          "خطایی در ارسال یا تایید کد رخ داد. لطفاً دوباره تلاش کنید."
        )
      : null;

  useEffect(() => {
    if (activeError) notifyToast.error(activeError);
  }, [activeError]);

  const isPending = requestOtpMutation.isPending || verifyOtpMutation.isPending;

  return (
    <div className="auth-otp-container" dir="rtl">
      {step === "phone" ? (
        <form onSubmit={handleSendOtp} className="auth-form" noValidate>
          <div className="auth-field">
            <label className="auth-field-label" htmlFor="otp-phone">
              <MobileIcon /> شماره موبایل
            </label>
            <TextInput
              id="otp-phone"
              className="auth-input"
              name="phone"
              size="3"
              type="tel"
              inputMode="numeric"
              dir="ltr"
              placeholder="۰۹۱۲۳۴۵۶۷۸۹"
              value={phone}
              onChange={handlePhoneChange}
              autoFocus
            />
            <p className="auth-field-description">
              کد تایید ۵ رقمی از طریق پیامک برای شما ارسال می‌شود.
            </p>
          </div>

          <ConsentField accepted={accepted} onChange={setAccepted} />
          <Button
            type="submit"
            className="auth-submit"
            loading={requestOtpMutation.isPending}
            disabled={!accepted || phone.length < 11 || isPending}
          >
            دریافت کد تایید
          </Button>
        </form>
      ) : (
        <form onSubmit={handleVerifyOtp} className="auth-form" noValidate>
          {botUrl && <p>در بازو روی «شروع» و سپس «ارسال شمارهٔ من» بزنید. <a href={botUrl} target="_blank" rel="noreferrer">دریافت کد از بازوی تنظیم</a></p>}
          <div className="auth-otp-phone-header">
            <span className="auth-otp-phone-display">
              کد ارسال شده به: <strong>{phone}</strong>
            </span>
            <button
              type="button"
              className="auth-otp-edit-btn"
              onClick={() => {
                setStep("phone");
                setChannel("sms");
                setBotUrl(null);
                setCode("");
              }}
            >
              <ArrowRightIcon /> تغییر شماره
            </button>
          </div>

          <div className="auth-field">
            <label className="auth-field-label" htmlFor="otp-code">
              <LockClosedIcon /> کد تایید ۵ رقمی
            </label>
            <TextInput
              id="otp-code"
              className="auth-input auth-otp-input"
              name="code"
              size="3"
              type="text"
              inputMode="numeric"
              dir="ltr"
              placeholder="— — — — —"
              maxLength={5}
              value={code}
              autoFocus
              onChange={(e) => {
                setCode(cleanDigits(e.target.value));
              }}
            />
          </div>

          {isNewUser ? (
            <>
              <div className="auth-field">
                <label className="auth-field-label" htmlFor="otp-full-name">
                  نام و نام خانوادگی
                </label>
                <TextInput
                  id="otp-full-name"
                  className="auth-input"
                  name="full_name"
                  size="3"
                  placeholder="مثلاً علی محمدی"
                  value={fullName}
                  onChange={(e) => setFullName(e.target.value)}
                />
              </div>
              <div className="auth-field">
                <label className="auth-field-label" htmlFor="otp-store-name">
                  نام فروشگاه / کسب‌وکار
                </label>
                <TextInput
                  id="otp-store-name"
                  className="auth-input"
                  name="store_name"
                  size="3"
                  placeholder="مثلاً فروشگاه قطعات یدکی محمدی"
                  value={storeName}
                  onChange={(e) => setStoreName(e.target.value)}
                />
              </div>
            </>
          ) : null}

          <div className="auth-otp-actions">
            {countdown > 0 ? (
              <span className="auth-otp-timer">
                ارسال مجدد تا {countdown} ثانیه دیگر
              </span>
            ) : (
              <button
                type="button"
                className="auth-otp-resend-btn"
                onClick={handleResend}
                disabled={requestOtpMutation.isPending}
              >
                <ReloadIcon /> ارسال مجدد کد
              </button>
            )}
            {baleEnabled && channel === "sms" ? (
              <button
                type="button"
                className="auth-otp-edit-btn"
                disabled={requestOtpMutation.isPending}
                onClick={() => handleChannelFallback("bale")}
              >
                کد پیامک نرسید؟ دریافت از طریق بله
              </button>
            ) : channel === "bale" && countdown === 0 ? (
              <button
                type="button"
                className="auth-otp-edit-btn"
                disabled={requestOtpMutation.isPending}
                onClick={() => handleChannelFallback("sms")}
              >
                ارسال مجدد از طریق پیامک
              </button>
            ) : null}
          </div>

          <div className="auth-login-options">
            <label className="auth-remember">
              <input
                type="checkbox"
                name="remember"
                checked={remember}
                onChange={(e) => setRemember(e.target.checked)}
              />{" "}
              مرا به خاطر بسپار
            </label>
          </div>

          <Button
            type="submit"
            className="auth-submit"
            loading={verifyOtpMutation.isPending}
            disabled={
              code.length !== 5 ||
              isPending ||
              (isNewUser && (fullName.trim().length < 2 || storeName.trim().length < 2))
            }
          >
            {isNewUser ? "ساخت حساب و ورود" : "ورود به حساب"}
          </Button>
        </form>
      )}
    </div>
  );
}
