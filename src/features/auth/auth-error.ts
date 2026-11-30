import { ApiError } from "@/shared/api/api-error";

const messages: Record<string, string> = {
  "Invalid credentials": "نام کاربری یا رمز عبور صحیح نیست.",
  "Username already exists":
    "این نام کاربری قبلاً ثبت شده است. اگر ثبت‌نام قبلی کامل شده، وارد حساب شوید.",
  "Device limit reached for your plan.": "تعداد دستگاه‌های فعال حساب شما به سقف طرح رسیده است.",
  ACCOUNT_DISABLED: "این حساب کاربری غیرفعال شده است.",
  OTP_COOLDOWN_ACTIVE: "کد تایید به تازگی ارسال شده است. لطفاً تا پایان زمان‌سنج صبر کنید.",
  OTP_HOURLY_LIMIT_EXCEEDED: "تعداد درخواست‌های کد برای این شماره به سقف ساعتی رسیده است. لطفاً بعداً تلاش کنید.",
  OTP_IP_RATE_LIMITED: "تعداد درخواست‌های کد از این شبکه بیش از حد مجاز است. لطفاً چند دقیقه دیگر تلاش کنید.",
  OTP_EXPIRED: "کد تایید منقضی شده است. لطفاً مجدداً کد دریافت کنید.",
  OTP_NOT_FOUND_OR_EXPIRED: "کد تایید یافت نشد یا منقضی شده است. لطفاً دوباره درخواست دهید.",
  OTP_MAX_ATTEMPTS_EXCEEDED: "تعداد دفعات اشتباه به سقف رسید. لطفاً کد جدید بگیرید.",
  "شماره موبایل معتبر نیست.": "شماره موبایل معتبر نیست (مثلاً ۰۹۱۲۳۴۵۶۷۸۹).",
  CURRENT_PASSWORD_INCORRECT: "رمز عبور فعلی صحیح نیست.",
  NEW_PASSWORD_MUST_DIFFER: "رمز عبور جدید باید با رمز فعلی متفاوت باشد.",
  PASSWORD_TOO_LONG: "رمز عبور از حداکثر طول امن پشتیبانی‌شده بیشتر است.",
};

export function authErrorMessage(error: unknown, fallback: string): string {
  if (error instanceof ApiError) {
    if (error.message.startsWith("OTP_INVALID_CODE")) {
      const parts = error.message.split(":");
      const remaining = parts[1];
      return remaining && remaining !== "0"
        ? `کد تایید اشتباه است. (${remaining} فرصت تلاش دیگر)`
        : "کد تایید اشتباه است و باطل شد. لطفاً کد جدید دریافت کنید.";
    }
    return messages[error.message] ?? fallback;
  }
  return fallback;
}
