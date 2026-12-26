# راهنمای کامل استقرار (Deployment Guide)

این سند مراحل استاندارد، کنترل‌شده و قابل بازگشت (Rollback) برای دپلوی بک‌اند، فرانت‌اند وب، اپلیکیشن اندروید و سرویس‌های جانبی تنظیم روی سرور پروداکشن (`103.75.199.135`) را شرح می‌دهد.

---

## ۰. قوانین و پیش‌نیازهای الزامی پیش از هر دپلوی

1. **بکاپ کامل پیش از تغییر:** هیچ تغییر دیتابیس، کد یا نسخه جدیدی را بدون بکاپ‌گیری مستقر نکنید.
   - بکاپ ساعتی کامل همه دیتابیس‌های سرور (ارسال به تاپیک بکاپ `#4616` در تلگرام):
     ```bash
     /usr/local/sbin/parsin-db-backup.sh
     ```
   - بکاپ اختصاصی تنظیم:
     ```bash
     /usr/local/bin/tanzim-hourly-backup
     ```
2. **اتصال SSH استاندارد (ویندوز PowerShell 5.1):**
   ```powershell
   ssh -F NUL -4 -i "$env:USERPROFILE\.ssh\parsin-admin-key" -o ProxyCommand=none -o BatchMode=yes root@103.75.199.135 "..."
   ```
   > از ارسال دستورهای طولانی چندخطی با نقل‌قول تو در تو خودداری کنید؛ کدهای bash/python را با Base64 (`base64 -d | bash` یا `python3`) بفرستید.
3. **پاس کردن تست‌های مرتبط پیش از استقرار:**
   - فرانت‌اند: `npm run test` و `npm run build`
   - بک‌اند: `backend\.venv\Scripts\python.exe -m pytest -c backend\pytest.ini backend\tests\test_ocr.py backend\tests\test_sync.py ...`

---

## ۱. دپلوی بک‌اند تنظیم (`stock-inventory.service`)

- **مسیر روی سرور:** `/soft/st.parsindade.com/backend`
- **پورت داخلی:** `127.0.0.1:8012` (پروکسی‌شده توسط Apache روی `https://app.tanzimapp.ir/api`)
- **دیتابیس:** کانتینر Docker Postgres به نام `tanzim-db` (کاربر `tanzim_app`، دیتابیس `tanzim`)

### مراحل:
1. از فایل‌های هدف روی سرور نسخه پشتیبان بگیرید (مثلاً `cp file.py file.py.bak_YYYYMMDD`).
2. فایل‌های تغییریافته را با `scp` منتقل کنید:
   ```powershell
   scp -F NUL -4 -i "$env:USERPROFILE\.ssh\parsin-admin-key" -o ProxyCommand=none -o BatchMode=yes `
     backend\app\routers\sync.py root@103.75.199.135:/soft/st.parsindade.com/backend/app/routers/sync.py
   ```
3. **اگر Migration جدید Alembic دارید (اختیاری):**
   ```bash
   cd /soft/st.parsindade.com/backend
   .venv/bin/alembic upgrade head
   ```
4. سرویس را ری‌استارت و سلامت آن را بررسی کنید:
   ```bash
   systemctl restart stock-inventory.service
   sleep 2
   systemctl is-active stock-inventory.service
   curl -fsS http://127.0.0.1:8012/api/health
   ```
   خروجی سالم: `{"status":"ok","database":"connected",...}`

---

### انتشار نسخه وب

شماره نسخه در `package.json` است. متن تغییرات فارسی در `public/app-release.json` می‌ماند و هنگام `npm run build` پلاگین Vite فایل `dist/app-release.json` را با همان `version` و `build_id` برابر `VITE_BUILD_ID` می‌نویسد. مقایسه بروزرسانی داخل برنامه بر اساس `build_id` است، نه فقط شماره نسخه.

```powershell
npm run release:web -- 0.13.0
# یا: npm run release:web -- patch
```

پس از ویرایش changelog، بیلد بگیرید. ترتیب امن انتشار: ابتدا فایل‌های هش‌شده (`assets/` و `index.html` و بقیه) و در پایان `sw.js`، تا کلاینت‌ها به فایل‌هایی که هنوز آپلود نشده‌اند ارجاع نگیرند.

## ۲. دپلوی فرانت‌اند وب تنظیم (`https://app.tanzimapp.ir`)

- **مسیر Apache DocumentRoot روی سرور:** `/soft/tanzimapp.ir/app`
- **تنظیم وب‌سرور:** `/etc/apache2/sites-enabled/tanzimapp.ir.conf`

### مراحل:
1. تست تایپ‌اسکریپت و بیلد تولیدی در لوکال:
   ```powershell
   npm run build
   ```
2. فشرده‌سازی خروجی `dist/` و انتقال به سرور:
   ```powershell
   tar -czf "$env:TEMP\tanzim_dist.tar.gz" -C dist .
   scp -F NUL -4 -i "$env:USERPROFILE\.ssh\parsin-admin-key" -o ProxyCommand=none -o BatchMode=yes `
     "$env:TEMP\tanzim_dist.tar.gz" root@103.75.199.135:/tmp/tanzim_dist.tar.gz
   ```
3. استخراج روی سرور (بدون پاک کردن پوشه‌های غیرمرتبط):
   ```bash
   tar -xzf /tmp/tanzim_dist.tar.gz -C /soft/tanzimapp.ir/app
   rm -f /tmp/tanzim_dist.tar.gz
   ```
4. بررسی دسترسی صفحه اصلی:
   ```bash
   curl -fsS -o /dev/null -w "%{http_code}\n" https://app.tanzimapp.ir/
   ```

---

## ۳. دپلوی اپلیکیشن اندروید با ساختار A/B (`https://tanzimapp.ir/android/`)

اپلیکیشن اندروید برای دانلود درون‌برنامه‌ای بدون قطعی از دو اسلات `a` و `b` و یک Symlink فعال استفاده می‌کند:
- **اسلات‌ها:** `/soft/tanzimapp.ir/android/slots/a/tanzim.apk` و `.../slots/b/tanzim.apk`
- **فایل اسلات فعال:** `/soft/tanzimapp.ir/android/active_slot`
- **لینک عمومی دانلود:** `/soft/tanzimapp.ir/android/tanzim.apk` (Symlink به اسلات فعال)
- **مانیفست نسخه:** `/soft/tanzimapp.ir/android/version.json`

### مراحل:
1. بیلد Release APK در ویندوز:
   ```powershell
   cd android
   .\gradlew.bat assembleRelease
   cd ..
   ```
   *(مطمئن شوید `versionCode` و `versionName` در `android/build.gradle` یا کانفیگ اپ مطابق نسخه جدید باشد.)*
2. اجرای اسکریپت استقرار A/B (`scripts/deploy-android-ab.ps1`):
   ```powershell
   .\scripts\deploy-android-ab.ps1 `
     -VersionCode 8 `
     -VersionName "2.4.1" `
     -ReleaseNotes "توضیحات فارسی نسخه جدید"
   ```
   این اسکریپت اسلات غیرفعال را پیدا می‌کند، APK را در آن آپلود می‌کند، `version.json` را به‌صورت اتمیک جایگزین و Symlink `tanzim.apk` را سوئیچ می‌کند، سپس HTTP 200 را برای هر دو URL بررسی می‌کند.
3. **Rollback فوری اندروید (در صورت بروز خطا):**
   کافی است Symlink `tanzim.apk` و فایل `active_slot` و `version.json` را به اسلات قبلی برگردانید (فایل APK قبلی در اسلات دیگر دست‌نخورده باقی مانده است).

---

## ۴. سرویس‌های جانبی تنظیم و اکوسیستم روی سرور

| سرویس | نام Systemd / Container | مسیر کد روی سرور | نقش و نکته مهم |
| :--- | :--- | :--- | :--- |
| **ربات دوطرفه تیکت‌ها** | `tanzim-ticket-bot.service` | `/soft/st.parsindade.com/backend/app/services/ticket_telegram_bot.py` | تنها Poller روی `getUpdates` ربات `@PolMsg_bot`؛ پاسخ تاپیک‌های `ticket-tanzim` (`4700`), `ticket-shagerd` (`4703`), `ticket-biabeshka` (`4704`) را مسیریابی می‌کند. |
| **لاگر بازدید زنده تنظیم** | `tanzim-visit-logger.service` | `/opt/tanzim-visit-logger/visit_logger.py` | لاگ بازدیدهای Apache `tanzimapp.ir` و `app.tanzimapp.ir` را به `parsin-notify-hub` (`app=tanzim` / تاپیک `4622`) می‌فرستد. |
| **هاب متمرکز پیام‌ها** | `parsin-notify-hub.service` | `/opt/parsin-notify-hub/server.py` | صف ماندگار SQLite روی پورت `127.0.0.1:8110` و داشبورد `https://tanzimapp.ir/notify-hub/`. فایل تنظیمات: `/etc/parsin-notify-hub.env`. |
| **دانگی‌جی‌پی‌تی / دانگی‌پی** | `dongigpt-api.service` | `/soft/chat.dongigpt.ir/backend` | سرویس OCR (`ocr.py`, `ocr_image.py`) و درگاه `pdongi.ir`. دیتابیس: `/soft/chat.dongigpt.ir/backend-data/dongigpt.db`. |
| **شاگرد** | `shagerd.service` | `/soft/app.shagerdapp.ir/app/server/build/server.mjs` | اجرای Node روی پورت `127.0.0.1:4010`؛ پیش از ری‌استارت با `node --check` بررسی شود. |
| **بیاباشکا (Movyar)** | `movyar-app-1` (Docker) | `/opt/movyar` | پورت `127.0.0.1:8058`. تغییر کد بک‌اند نیاز به `cd /opt/movyar && docker compose up -d --build app` دارد. |

---

## ۵. چک‌لیست سریع پس از دپلوی

1. `systemctl is-active stock-inventory.service tanzim-ticket-bot.service tanzim-visit-logger.service parsin-notify-hub.service dongigpt-api.service` → همگی `active` باشند.
2. `curl -fsS http://127.0.0.1:8012/api/health` → `status: ok` و `database: connected`.
3. `journalctl -u stock-inventory.service -n 30 --no-pager` → بدون Traceback یا خطای 500.
4. بررسی تاپیک **📦 تنظیم (`#4622`)** و داشبورد `https://tanzimapp.ir/notify-hub/` برای اطمینان از رسیدن نرمال رویدادها.
