import { useState, useEffect } from "react";
import { MobileIcon, ReloadIcon, ArrowRightIcon, LockClosedIcon } from "@radix-ui/react-icons";
import { Callout } from "@radix-ui/themes";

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

export function OtpLogin() {
  const [step, setStep] = useState<"phone" | "code">("phone");
  const [phone, setPhone] = useState("");
  const [code, setCode] = useState("");
  const [remember, setRemember] = useState(true);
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
    if (!phone || phone.length < 11) return;

    requestOtpMutation.mutate(
      { phone },
      {
        onSuccess: (data) => {
          setStep("code");
          setCountdown(data.cooldown || 60);
          setCode("");
        },
      }
    );
  };

  const handleVerifyOtp = (e: React.FormEvent) => {
    e.preventDefault();
    if (!code || code.length < 4) return;

    verifyOtpMutation.mutate({
      phone,
      code,
      remember,
    });
  };

  const handleResend = () => {
    if (countdown > 0) return;
    requestOtpMutation.mutate(
      { phone },
      {
        onSuccess: (data) => {
          setCountdown(data.cooldown || 60);
          setCode("");
        },
      }
    );
  };

  const activeError =
    requestOtpMutation.error || verifyOtpMutation.error
      ? authErrorMessage(
          requestOtpMutation.error || verifyOtpMutation.error,
          "خطایی در ارسال یا تایید کد رخ داد. لطفاً دوباره تلاش کنید."
        )
      : null;

  const isPending = requestOtpMutation.isPending || verifyOtpMutation.isPending;

  return (
    <div className="auth-otp-container" dir="rtl">
      {activeError ? (
        <Callout.Root color="red" dir="rtl" className="auth-server-error" role="alert" style={{ marginBottom: "1rem" }}>
          <Callout.Text>{activeError}</Callout.Text>
        </Callout.Root>
      ) : null}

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
              کد تایید پیامکی ۵ رقمی به این شماره ارسال خواهد شد.
            </p>
          </div>

          <Button
            type="submit"
            className="auth-submit"
            loading={requestOtpMutation.isPending}
            disabled={phone.length < 11 || isPending}
          >
            دریافت کد تایید
          </Button>
        </form>
      ) : (
        <form onSubmit={handleVerifyOtp} className="auth-form" noValidate>
          <div className="auth-otp-phone-header">
            <span className="auth-otp-phone-display">
              کد ارسال شده به: <strong>{phone}</strong>
            </span>
            <button
              type="button"
              className="auth-otp-edit-btn"
              onClick={() => {
                setStep("phone");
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
              maxLength={6}
              value={code}
              autoFocus
              onChange={(e) => {
                const nextCode = cleanDigits(e.target.value);
                setCode(nextCode);
                if (nextCode.length === 5) {
                  // Auto-submit when 5 digits reached
                  verifyOtpMutation.mutate({
                    phone,
                    code: nextCode,
                    remember,
                  });
                }
              }}
            />
          </div>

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
            disabled={code.length < 4 || isPending}
          >
            ورود به حساب
          </Button>
        </form>
      )}
    </div>
  );
}
