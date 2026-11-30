import { ApiError } from "@/shared/api/api-error";

const messages: Record<string, string> = {
  "Invalid credentials": "نام کاربری یا رمز عبور صحیح نیست.",
  "Username already exists": "این نام کاربری قبلاً ثبت شده است. اگر ثبت‌نام قبلی کامل شده، وارد حساب شوید.",
  "Device limit reached for your plan.": "تعداد دستگاه‌های فعال حساب شما به سقف طرح رسیده است.",
  ACCOUNT_DISABLED: "این حساب کاربری غیرفعال شده است.",
  OTP_COOLDOWN_ACTIVE: "کد تأیید به‌تازگی ارسال شده است. تا پایان زمان‌سنج صبر کنید.",
  OTP_HOURLY_LIMIT_EXCEEDED: "تعداد درخواست‌های کد برای این شماره به سقف ساعتی رسیده است.",
  OTP_IP_RATE_LIMITED: "تعداد درخواست‌ها از این شبکه بیش از حد مجاز است. کمی بعد تلاش کنید.",
  OTP_EXPIRED: "کد تأیید منقضی شده است. کد جدید دریافت کنید.",
  OTP_NOT_FOUND_OR_EXPIRED: "کد تأیید یافت نشد یا منقضی شده است. دوباره درخواست دهید.",
  OTP_MAX_ATTEMPTS_EXCEEDED: "تعداد تلاش‌های اشتباه به سقف رسید. کد جدید دریافت کنید.",
  "شماره موبایل معتبر نیست.": "شماره موبایل معتبر نیست (مثلاً ۰۹۱۲۳۴۵۶۷۸۹).",
  CURRENT_PASSWORD_INCORRECT: "رمز عبور فعلی صحیح نیست.",
  NEW_PASSWORD_MUST_DIFFER: "رمز عبور جدید باید با رمز فعلی متفاوت باشد.",
  PASSWORD_TOO_LONG: "رمز عبور از حداکثر طول امن پشتیبانی‌شده بیشتر است.",
  PASSWORD_UPPERCASE_REQUIRED: "رمز عبور باید حداقل یک حرف بزرگ انگلیسی داشته باشد.",
  PASSWORD_LOWERCASE_REQUIRED: "رمز عبور باید حداقل یک حرف کوچک انگلیسی داشته باشد.",
  PASSWORD_NUMBER_REQUIRED: "رمز عبور باید حداقل یک عدد داشته باشد.",
  USERNAME_INVALID: "نام کاربری واردشده معتبر نیست.",
  STORE_NAME_REQUIRED: "نام فروشگاه الزامی است.",
};

function requestReference(error: ApiError): string {
  return error.requestId ? ` شناسه پیگیری: ${error.requestId}` : "";
}

function apiErrorMessage(error: ApiError): string {
  if (error.message.startsWith("OTP_INVALID_CODE")) {
    const remaining = error.message.split(":")[1];
    return remaining && remaining !== "0"
      ? `کد تأیید اشتباه است. (${remaining} فرصت تلاش دیگر)`
      : "کد تأیید اشتباه است و باطل شد. کد جدید دریافت کنید.";
  }

  const knownMessage = messages[error.message];
  if (knownMessage) return knownMessage;

  const reference = requestReference(error);
  switch (error.status) {
    case 400:
      return `درخواست ورود یا ثبت‌نام معتبر نیست. اطلاعات را بررسی کنید.${reference}`;
    case 401:
      return "نام کاربری یا رمز عبور صحیح نیست.";
    case 403:
      return `اجازه انجام این عملیات برای حساب شما وجود ندارد.${reference}`;
    case 404:
      return `مسیر احراز هویت روی سرور پیدا نشد. نسخه Frontend و Backend را بررسی کنید.${reference}`;
    case 408:
    case 504:
      return `زمان پاسخ سرور به پایان رسید. دوباره تلاش کنید.${reference}`;
    case 409:
      return `اطلاعات واردشده با یک حساب موجود تداخل دارد. نام کاربری و شماره موبایل را بررسی کنید.${reference}`;
    case 422:
      return `اطلاعات واردشده اعتبارسنجی نشد. خطاهای فیلدها و قالب مقادیر را بررسی کنید.${reference}`;
    case 423:
      return `حساب قفل یا غیرفعال است؛ با مدیر سامانه تماس بگیرید.${reference}`;
    case 429:
      return `به‌دلیل تلاش‌های متعدد، درخواست موقتاً محدود شده است. کمی بعد دوباره تلاش کنید.${reference}`;
    case 502:
    case 503:
      return `سرویس احراز هویت در سرور موقتاً در دسترس نیست. کمی بعد تلاش کنید.${reference}`;
    default:
      if (error.status >= 500) {
        return `خطای داخلی سرور رخ داد؛ اطلاعات شما ارسال شد اما پردازش کامل نشد.${reference}`;
      }
      return `سرور درخواست را با خطای HTTP ${error.status} رد کرد.${reference}`;
  }
}

function browserIsOffline(): boolean {
  return typeof navigator !== "undefined" && navigator.onLine === false;
}

export function authErrorMessage(
  error: unknown,
  fallback = "خطای پیش‌بینی‌نشده‌ای رخ داد. دوباره تلاش کنید.",
): string {
  if (error instanceof ApiError) return apiErrorMessage(error);

  if (error instanceof DOMException && error.name === "AbortError") {
    return "زمان پاسخ سرور به پایان رسید یا درخواست لغو شد. دوباره تلاش کنید.";
  }

  if (browserIsOffline()) {
    return "اتصال اینترنت دستگاه قطع است. پس از اتصال دوباره تلاش کنید.";
  }

  if (error instanceof SyntaxError) {
    return "پاسخ سرور قابل خواندن نیست. احتمال ناسازگاری نسخه Frontend و Backend وجود دارد.";
  }

  if (
    error instanceof TypeError ||
    (error instanceof Error && /network|fetch|failed to fetch|load failed/i.test(error.message))
  ) {
    return "مرورگر آنلاین است، اما سرور در دسترس نیست. آدرس API، اجرای Backend، CORS و TLS را بررسی کنید.";
  }

  if (error instanceof Error && /timeout|timed out/i.test(error.message)) {
    return "زمان پاسخ سرور به پایان رسید. دوباره تلاش کنید.";
  }

  return fallback;
}
