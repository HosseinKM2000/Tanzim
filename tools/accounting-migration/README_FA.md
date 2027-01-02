# ابزار مستقل انتقال داده از سپیدار و هلو به تنظیم (Operator CLI)

این ابزار به‌صورت **کاملاً مستقل و خارج از کد اپلیکیشن تنظیم** (`src/` و `backend/app/`) طراحی شده است تا اپراتور فنی بتواند بکاپ‌های **سپیدار (`.bak`)** و **هلو (`.bak` / `.xlsx` / `.csv`)** را **بدون نیاز به داکر یا نصب SQL Server** بازیابی، راستی‌آزمایی و به‌صورت ایمن به یک فروشگاه (پروفایل) در تنظیم وارد کند.

## قابلیت‌ها
- **خوانش مستقیم `.bak` غیرفشردهٔ SQL Server با پایتون خالص (Zero-Dependency):**
  - استخراج صفحات 8KB و رمزگشایی مستقیم جداول سیستمی SQL Server (`sysallocunits` / `sysrowsets` / `sysschobjs` / `syscolpars` / `sysrscols`).
  - حذف خودکار رکوردهای `ghost` / حذف‌شده و بازسازی دقیق اعداد `DECIMAL` / `MONEY`، تاریخ‌ها و متون فارسی (`nvarchar` / `cp1256`).
- **پشتیبانی از سپیدار همکاران سیستم (`.bak`):**
  - کالاها (`Item`)، کد کالا به عنوان `SKU`، بارکد، قیمت فروش (`ItemSalePrice`)، موجودی نهایی دوره فعال (`ItemStockSummary`)، قیمت خرید (آخرین فاکتور خرید / `ItemOpening`)، طرف‌حساب‌ها (`Party`) و فاکتورهای خرید/فروش.
  - کنترل ریاضی خودکار: `اول دوره + خریدهای ثبت‌شده − فروش‌های ثبت‌شده == موجودی نهایی`.
- **پشتیبانی از هلو (`.bak` + `.xlsx` + `.csv`):**
  - جداول SQL Server هلو (`ARTICLE` / `M_Group` / `S_Group` / `CUSTOMER` / `FB1`-`AB1` / `FAC1`-`FAC2`) و خروجی‌های اکسل/CSV فارسی.
- **ایمنی و سازگاری با قوانین تنظیم (`AGENTS.md`):**
  - پیش‌فرض همیشه **`Dry-Run`** است (بدون `--apply` هیچ چیزی Commit نمی‌شود).
  - جلوگیری خودکار از ورود تکراری به فروشگاه غیرخالی (مگر با `--allow-non-empty`).
  - تبدیل استاندارد ریال به **تومان کانونیکال تنظیم**، ثبت `ProductSku` (`source='imported'`)، ثبت `SyncChange` برای همگام‌سازی آفلاین، ثبت فاکتورهای تاریخی با `inventory_effect='not_applied'` (بدون دوباره‌شماری موجودی) و اعتبارسنجی `InventoryOut` / `ProductSkuOut` / `SyncChangeOut` پیش از Commit.

---

## مراحل کار اپراتور (گام‌به‌گام)

### گام ۱ — بررسی فقط‌خواندنی فایل مشتری (لوکال، بدون اتصال به دیتابیس)
```powershell
# سپیدار (.bak)
python tools\accounting-migration\cli.py inspect --input "C:\path\to\Backup_Sepidar.bak"

# هلو (.bak یا .xlsx یا .csv)
python tools\accounting-migration\cli.py inspect --input "C:\path\to\HolooBackup.bak" --source holoo
```

### گام ۲ — ساخت فایل JSON استاندارد و CSV بازبینی انسانی
```powershell
# نمونه برای فروشگاه لوازم یدکی (با دسته‌بندی خودکار ۲۶ دسته خودرو):
python tools\accounting-migration\cli.py export `
  --input "C:\path\to\Backup_Sepidar.bak" `
  --auto-classify-auto-parts `
  --output "deploy-ready\store_XX_payload.json" `
  --review-csv "deploy-ready\store_XX_preview.csv"

# نمونه برای هلو (با حفظ دسته‌بندی‌های هلو):
python tools\accounting-migration\cli.py export `
  --input "C:\path\to\HolooExport.xlsx" `
  --source holoo `
  --currency rial `
  --output "deploy-ready\store_XX_payload.json" `
  --review-csv "deploy-ready\store_XX_preview.csv"
```
> فایل `store_XX_preview.csv` را می‌توانید در اکسل باز کنید و پیش از ایمپورت، قیمت‌ها و موجودی‌ها را با مشتری چک کنید.

### گام ۳ — بکاپ اجباری دیتابیس پروداکشن و Dry-Run روی سرور
1. انتقال فایل JSON و کد ابزار روی سرور (در `/tmp/`):
   ```powershell
   scp -F NUL -4 -i "$env:USERPROFILE\.ssh\parsin-admin-key" -o ProxyCommand=none -o BatchMode=yes `
     deploy-ready\store_XX_payload.json root@103.75.199.135:/tmp/store_XX_payload.json
   ```
2. **گرفتن بکاپ کامل پیش از ورود:**
   ```bash
   TS=$(date -u +%Y%m%dT%H%M%SZ)
   docker exec tanzim-db pg_dump -U tanzim_app -d tanzim | gzip > "/soft/st.parsindade.com/db/pre_import_${TS}.sql.gz"
   ```
3. **اجرای Dry-Run (آزمایش کامل بدون Commit):**
   ```bash
   LIVE_BE=$(readlink -f /soft/st.parsindade.com/backend)
   sudo -u www-data env $(grep -v '^#' "$LIVE_BE/.env" | xargs) \
     "$LIVE_BE/.venv/bin/python" /path/to/tools/accounting-migration/cli.py import-store \
     --payload /tmp/store_XX_payload.json \
     --store-id 59 \
     --backend-dir "$LIVE_BE"
   ```
4. **اجرای واقعی (Apply) پس از اطمینان از نتیجهٔ Dry-Run:**
   ```bash
   sudo -u www-data env $(grep -v '^#' "$LIVE_BE/.env" | xargs) \
     "$LIVE_BE/.venv/bin/python" /path/to/tools/accounting-migration/cli.py import-store \
     --payload /tmp/store_XX_payload.json \
     --store-id 59 \
     --backend-dir "$LIVE_BE" \
     --apply
   ```
   *(برای هلو در صورتی که بخواهید دسته‌بندی‌های هلو خودکار در فروشگاه ساخته شوند، کلید `--create-missing-categories` را اضافه کنید.)*

---

## نکات مهم
- اگر فایل `.bak` مشتری با فشرده‌سازی SQL Server (`WITH COMPRESSION`) یا رمزنگاری گرفته شده باشد، ابزار پیام خطای واضح می‌دهد؛ در این حالت یا یک‌بار بکاپ غیرفشرده بگیرید یا خروجی Excel/CSV از سپیدار/هلو دریافت و مستقیم به دستور `export` بدهید.
- پس از ایمپورت، اگر تعداد کالاهای مشتری بیشتر از سقف `200` قلم پلن رایگان است، مشاهده/ویرایش/فروش همه کالاها کار می‌کند اما برای ثبت کالای جدید لازم است پلن فروشگاه متناسب با تعداد کالاها ارتقا یابد.
