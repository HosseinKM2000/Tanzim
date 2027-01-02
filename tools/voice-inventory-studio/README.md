# استودیو وویس انبار تنظیم (نسخه دسکتاپ ویندوز — EXE)

ابزار مستقل ویندوزی برای تبدیل دسته‌ای وویس‌های فارسی انبارگردانی (`.ogg`، `.m4a`، `.mp3`، `.wav`، `.webm` یا ضبط مستقیم میکروفون) به فایل اکسل آماده ورود به سامانه **تنظیم** (`.xlsx`)، متصل به **DongiGPT** (`netarz-gemini-3.1-flash-lite`).

## اجرای مستقیم فایل EXE آماده
فایل اجرایی مستقل (بدون نیاز به نصب Node.js و بدون پنجره سیاه CMD) در مسیر زیر ساخته می‌شود:

`tools/voice-inventory-studio/dist/TanzimVoiceStudio.exe`

- کافی است روی `TanzimVoiceStudio.exe` دوبار کلیک کنید تا پنجره اختصاصی برنامه باز شود.
- با دکمه «انتخاب پوشه ویس» پوشه حاوی وویس‌ها را انتخاب کنید؛ زیرپوشه‌ها هم به‌صورت خودکار جستجو می‌شوند. کشیدن و رها کردن پوشه یا فایل‌های صوتی روی «صف وویس‌ها» هم پشتیبانی می‌شود.
- تنظیمات اتصال به DongiGPT از فایل `config.local.json` کنار `.exe` یا `%APPDATA%\TanzimVoiceStudio\config.json` خوانده می‌شود و وارد Git نمی‌شود.

## ساخت مجدد فایل EXE (در صورت تغییر کد)
```powershell
cd tools/voice-inventory-studio
npm run build:exe
```

## روش‌های اجرای جایگزین (حالت توسعه)
- **بدون پنجره CMD:** دوبار کلیک روی `run-voice-studio.vbs`
- **با کنسول:** دوبار کلیک روی `run-voice-studio.bat`

## اجرای تست‌های خودکار
```powershell
cd tools/voice-inventory-studio
npm test
```
