import { useEffect, useRef } from "react";

const PERSIAN_ARABIC_DIGITS: Record<string, string> = {
  "۰": "0",
  "۱": "1",
  "۲": "2",
  "۳": "3",
  "۴": "4",
  "۵": "5",
  "۶": "6",
  "۷": "7",
  "۸": "8",
  "۹": "9",
  "٠": "0",
  "١": "1",
  "٢": "2",
  "٣": "3",
  "٤": "4",
  "٥": "5",
  "٦": "6",
  "٧": "7",
  "٨": "8",
  "٩": "9",
};

export function normalizeDigits(value: string): string {
  return value
    .replace(/[۰-۹٠-٩]/g, (ch) => PERSIAN_ARABIC_DIGITS[ch] ?? ch)
    .replace(/\D/g, "");
}

/**
 * Extracts an OTP code of `codeLength` digits from raw input or a full pasted SMS body
 * (e.g. "کد تایید تنظیم: ۱۲۳۴۵\n@app.tanzimapp.ir #12345").
 */
export function extractOtpCode(raw: string, codeLength = 5): string {
  const normalized = raw.replace(/[۰-۹٠-٩]/g, (ch) => PERSIAN_ARABIC_DIGITS[ch] ?? ch);

  const hashMatch = normalized.match(new RegExp(`#(\\d{${codeLength}})\\b`));
  if (hashMatch?.[1]) {
    return hashMatch[1];
  }

  // Avoid regex lookbehind (`(?<!...)`) which throws SyntaxError on iOS Safari < 16.4
  const standaloneMatch = normalized.match(new RegExp(`(?:^|\\D)(\\d{${codeLength}})(?!\\d)`));
  if (standaloneMatch?.[1]) {
    return standaloneMatch[1];
  }

  return normalized.replace(/\D/g, "").slice(0, codeLength);
}

type WebOtpCredential = {
  code?: string;
} | null;

type OtpCredentialRequestOptions = CredentialRequestOptions & {
  otp?: {
    transport: string[];
  };
};

export type UseSmsOtpAutofillOptions = {
  active: boolean;
  codeLength?: number;
  onCode: (code: string) => void;
};

/**
 * Listens for incoming SMS OTP via the WebOTP API (Android Chrome, TWA, Edge, Samsung Internet).
 * Safe no-op on browsers without WebOTP support (iOS Safari uses `autoComplete="one-time-code"`).
 */
export function useSmsOtpAutofill({
  active,
  codeLength = 5,
  onCode,
}: UseSmsOtpAutofillOptions): void {
  const onCodeRef = useRef(onCode);

  useEffect(() => {
    onCodeRef.current = onCode;
  }, [onCode]);

  useEffect(() => {
    if (!active) return;
    if (typeof window === "undefined") return;
    if (!("OTPCredential" in window)) return;
    if (!navigator.credentials || typeof navigator.credentials.get !== "function") return;

    const controller = new AbortController();
    let cancelled = false;

    const options: OtpCredentialRequestOptions = {
      otp: { transport: ["sms"] },
      signal: controller.signal,
    };

    navigator.credentials
      .get(options)
      .then((credential) => {
        if (cancelled) return;
        const otpCred = credential as WebOtpCredential;
        const rawCode = otpCred?.code;
        if (!rawCode) return;
        const extracted = extractOtpCode(rawCode, codeLength);
        if (extracted.length === codeLength) {
          onCodeRef.current(extracted);
        }
      })
      .catch(() => {
        // Ignore AbortError, user dismissal, or browser timeout.
      });

    return () => {
      cancelled = true;
      controller.abort();
    };
  }, [active, codeLength]);
}
