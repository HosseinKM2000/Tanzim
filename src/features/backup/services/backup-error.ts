const messages: Record<string, string> = {
  BACKUP_PICKER_UNAVAILABLE: "انتخاب مقصد در این محیط در دسترس نیست. تنظیم را در یک زبانهٔ مستقیم و امن باز کنید یا فایل را مستقیم دانلود کنید.",
  BACKUP_ACCOUNT_REQUIRED: "برای ذخیره فایل پشتیبان باید وارد حساب شوید.",
  BACKUP_DESTINATION_MISSING: "مقصد قبلی در دسترس نیست؛ آن را دوباره متصل کنید.",
  BACKUP_PREPARE_VERIFICATION_FAILED: "فایل آماده‌شده کامل نبود؛ فضای ذخیره‌سازی و مقصد را بررسی کنید.",
  BACKUP_INVALID_JSON: "فایل انتخاب‌شده یک فایل پشتیبان معتبر نیست.",
  BACKUP_FORMAT_INVALID: "قالب فایل پشتیبان شناخته نشد.",
  BACKUP_SCHEMA_UNSUPPORTED: "نسخه این فایل پشتیبان با برنامه سازگار نیست.",
  BACKUP_OWNER_MISMATCH: "این فایل پشتیبان متعلق به حساب فعلی نیست.",
  BACKUP_STORE_MISMATCH: "این فایل پشتیبان متعلق به فروشگاه فعال نیست.",
  BACKUP_STORE_OWNER_REQUIRED: "بازیابی فایل پشتیبان فقط برای مالک فروشگاه در دسترس است.",
  BACKUP_STRUCTURE_INVALID: "ساختار فایل پشتیبان ناقص یا نامعتبر است.",
  BACKUP_COUNTS_INVALID: "تعداد رکوردهای فایل پشتیبان با محتوای آن هم‌خوانی ندارد.",
  BACKUP_INTEGRITY_FAILED: "سلامت فایل پشتیبان تأیید نشد.",
  BACKUP_REVISION_INVALID: "نسخه ثبت‌شده فایل پشتیبان معتبر نیست.",
  BACKUP_RESTORE_BUSY: "یک عملیات پشتیبان یا بازیابی دیگر در حال اجرا است.",
  BACKUP_RESTORE_LOCK_UNSUPPORTED: "این مرورگر قفل امن لازم برای بازیابی را پشتیبانی نمی‌کند؛ فایل فعلی بدون تغییر باقی ماند.",
  BACKUP_RECONCILIATION_REQUIRES_ONLINE: "برای تطبیق امن داده‌های بازیابی‌شده، ابتدا به اینترنت متصل شوید.",
  BACKUP_RECONCILIATION_FAILED: "تطبیق با سرور کامل نشد؛ همگام‌سازی همچنان متوقف است.",
  BACKUP_ACCOUNT_CHANGED: "حساب یا فروشگاه فعال هنگام بازیابی تغییر کرده است. برای ادامه دوباره وارد همان حساب شوید.",
  BACKUP_RESTORE_MAINTENANCE: "بازیابی در حال ثبت مرز امن است. چند لحظه بعد دوباره تلاش کنید.",
  BACKUP_RESTORE_QUOTA_INSUFFICIENT: "فضای مرورگر برای نقطهٔ بازیابی و فایل انتخاب‌شده کافی نیست.",
  BACKUP_REVIEW_ALREADY_ACTIVE: "یک بازیابی ناتمام وجود دارد. ابتدا همان بررسی را ادامه دهید.",
  BACKUP_REVIEW_INCOMPLETE: "برای ادامهٔ همگام‌سازی، دربارهٔ همهٔ موارد بازیابی تصمیم بگیرید.",
  BACKUP_REVIEW_ITEM_UNRESOLVED: "این مورد نتیجهٔ نامشخص یا ردشده دارد و نباید خودکار دوباره اجرا شود؛ آن را صادر یا کنار بگذارید.",
  BACKUP_DISCARD_ALREADY_ATTEMPTED: "این درخواست ممکن است به سرور رسیده باشد؛ کنارگذاشتن آن اثر سرور را لغو نمی‌کند.",
  BACKUP_AUTHORITY_FIELDS_FORBIDDEN: "فایل شامل اطلاعات هویتی یا مجوزی غیرمجاز است و قابل بازیابی نیست.",
  BACKUP_RELATIONSHIP_INVALID: "ارتباط رکوردهای فایل پشتیبان معتبر نیست.",
  BACKUP_PRODUCT_IDS_INVALID: "شناسه‌های محصولات فایل پشتیبان معتبر نیست.",
  BACKUP_CATEGORY_IDS_INVALID: "شناسه‌های دسته‌ها در فایل پشتیبان معتبر نیست.",
  BACKUP_LABEL_IDS_INVALID: "شناسه‌های برچسب‌ها در فایل پشتیبان معتبر نیست.",
  BACKUP_BARCODE_IDS_INVALID: "شناسه‌های بارکدها در فایل پشتیبان معتبر نیست.",
  BACKUP_MOVEMENT_IDS_INVALID: "شناسه‌های گردش موجودی در فایل پشتیبان معتبر نیست.",
  BACKUP_PRODUCT_INVALID: "اطلاعات یکی از محصولات فایل پشتیبان معتبر نیست.",
  BACKUP_RECORD_INVALID: "اطلاعات یکی از رکوردهای فایل پشتیبان معتبر نیست.",
  BACKUP_OPERATION_INVALID: "یکی از کارهای ذخیره‌شده در فایل پشتیبان قابل شناسایی نیست.",
  BACKUP_PREFERENCES_INVALID: "تنظیمات داخل فایل پشتیبان معتبر نیست.",
  BACKUP_IMAGE_PATH_INVALID: "مسیر یکی از تصاویر فایل پشتیبان معتبر نیست.",
  BACKUP_IMAGE_CORRUPT: "یکی از تصویرهای فایل پشتیبان خراب است.",
  BACKUP_IMAGE_STAGE_FAILED: "آماده‌سازی امن تصاویر بازیابی کامل نشد؛ اطلاعات فعلی تغییر نکرد.",
  BACKUP_IMAGE_RESTORE_FAILED: "بازیابی تصویر کامل نشد؛ بررسی بازیابی برای ادامه نگه داشته شد.",
};

export function backupErrorMessage(error: unknown, fallback = "عملیات فایل پشتیبان ناموفق بود") {
  if (error instanceof DOMException && error.name === "SecurityError") {
    return "مرورگر اجازهٔ باز کردن پنجرهٔ انتخاب مقصد را نداد. در یک زبانهٔ مستقیم دوباره روی دکمه بزنید یا دانلود مستقیم را انتخاب کنید.";
  }
  if (error instanceof DOMException && error.name === "NotAllowedError") {
    return "مرورگر مجوز دسترسی به مقصد را نداد. پوشه یا فایل دیگری را امتحان کنید یا مستقیم دانلود کنید.";
  }
  const value = error instanceof Error ? error.message : String(error || "");
  return messages[value] ?? (value && !value.startsWith("BACKUP_") ? value : fallback);
}
