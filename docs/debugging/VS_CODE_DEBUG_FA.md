# راهنمای دیباگ خط‌به‌خط Tanzim در VS Code

## نتیجه بررسی کاتالوگ خودرو

در تاریخ ۳۰ نوامبر ۲۰۲۶، Backend متصل به Frontend یعنی `http://127.0.0.1:8021/api` با حساب `qa-gate7-tax-auto-owner` به‌صورت مستقیم بررسی شد:

| مورد | نتیجه واقعی |
|---|---|
| شناسه Store فعال | `1` |
| شناسه حوزه حساب | `25` |
| محصولات کاتالوگی حوزه ۲۵ | `0` |
| محصولات کاتالوگی حوزه ۲ | `0` |
| `CATALOG_ON_DEMAND_ADOPTION_ENABLED` | خاموش |
| `CATALOG_CURSOR_READ_V2_ENABLED` | خاموش |
| `CATALOG_REFERENCE_MEDIA_V1_ENABLED` | خاموش |
| `CATALOG_OFFLINE_FAMILIES_V1_ENABLED` | خاموش |

فایل `docs/catalog/automotive-connectors/BATCH_01_DRY_RUN.json` واقعاً ۲۰ رکورد دارد و کالای موردنظر با شناسه مرجع `TZ-CAT-CON-0019` در آن ثبت شده است. اما این فایل فقط مدرک Dry Run است و Seed دیتابیس جاری نیست. گزارش Batch نیز می‌گوید Stage اولیه در دیتابیس disposable انجام شده و انتشار بعدی برای Industry شماره ۲ روی یک سرور دیگر بوده است. حساب محلی فعلی Industry شماره ۲۵ دارد. بنابراین API محلی درست و مطابق دیتابیس، آرایه خالی برمی‌گرداند؛ مشکل از مخفی‌شدن کارت‌ها در React نیست.

Bundle اصلی ZIP و Ledger انتشار در Workspace حاضر نیست؛ در نتیجه ساختن ۲۰ محصول از روی گزارش یا تغییر Industry حساب، قابل اتکا و مجاز نیست. برای نمایش محلی باید Bundle تأییدشده روی همین دیتابیس برای Industry `25` Stage، Media آن تأیید، Release منتشر و Feature Flagها در محیط QA فعال شوند.

## پیش‌نیازها

1. افزونه‌های رسمی **Python** و **Python Debugger** مایکروسافت را در VS Code نصب کنید.
2. محیط Python پروژه باید در مسیر زیر موجود باشد:

   ```text
   .venv\Scripts\python.exe
   ```

3. پکیج‌های Backend و `debugpy` را در همان محیط نصب کنید.
4. PostgreSQL QA روی `127.0.0.1:55432` و دیتابیس `tanzim_qa_taxonomy_v2` در دسترس باشد.
5. فایل محلی و gitignored زیر موجود باشد:

   ```text
   .env.qa-taxonomy-backend.local
   ```

6. قبل از شروع Debug، Backend عادی پورت `8021` و Vite پورت `5173` را متوقف کنید تا خطای اشغال پورت رخ ندهد.

## شروع Full-Stack Debug

1. پنل **Run and Debug** را با `Ctrl+Shift+D` باز کنید.
2. از فهرست بالا گزینه زیر را انتخاب کنید:

   ```text
   Full Stack QA 8021: Chrome + FastAPI
   ```

3. کلید `F5` را بزنید. VS Code این موارد را اجرا می‌کند:
   - Vite روی `http://localhost:5173`
   - FastAPI تحت `debugpy` روی `http://127.0.0.1:8021`
   - Chrome همراه Source Map و DevTools
4. با حساب خودرو وارد شوید و صفحه کاتالوگ را باز کنید.

برای دیباگ فقط Backend، گزینه `Backend QA: FastAPI 8021 (debugpy)` را اجرا کنید. برای Frontend نیز می‌توانید `Frontend: Chrome (Vite)` را جداگانه اجرا کنید.

## Breakpointهای پیشنهادی برای مشکل کاتالوگ

### Backend

به‌ترتیب روی این نقاط Breakpoint بگذارید:

1. `backend/app/deps.py` در `get_current_user` — بررسی User و Store احراز‌شده.
2. `backend/app/services/store_service.py` در `active_store_context` — بررسی Membership و Store فعال.
3. `backend/app/routers/catalog_products.py` در `list_catalog_products` و `list_catalog_products_page` — مشاهده `industry_id` ورودی.
4. `backend/app/services/catalog_product_service.py` در `list_catalog_products` — مشاهده Query نهایی.
5. `backend/app/services/catalog_reference_service.py` در `current_release` — بررسی Release Pointer حوزه.

در پنل Variables این مقادیر را کنترل کنید:

```text
current_user.store_id
current_user.industry_id
industry_id
settings.CATALOG_ON_DEMAND_ADOPTION_ENABLED
settings.CATALOG_CURSOR_READ_V2_ENABLED
settings.CATALOG_REFERENCE_MEDIA_V1_ENABLED
```

### Frontend

Breakpointهای مناسب:

1. `src/features/setting/components/catalog-adoption-v2.tsx` خطوط ساخت `params` و اجرای Hook.
2. `src/features/setting/mutations/use-catalog.ts` در Query کاتالوگ.
3. `src/features/setting/api/catalogs.api.ts` پیش از `apiFetch`.
4. `src/shared/api/client.ts` پیش از `fetch` و پس از دریافت Response.

در Watch این عبارت‌ها مفیدند:

```text
user?.industry_id
params
catalogs.data
status.data
```

## اجرای خط‌به‌خط

- `F5`: ادامه اجرا تا Breakpoint بعدی
- `F10`: اجرای خط جاری بدون ورود به تابع
- `F11`: ورود به تابع
- `Shift+F11`: خروج از تابع جاری
- `Shift+F5`: توقف Debug
- بخش **CALL STACK**: مسیر رسیدن به خط جاری
- بخش **WATCH**: مشاهده عبارت‌های دلخواه در هر توقف
- **Debug Console**: ارزیابی Read-only متغیرها؛ از اجرای دستور تغییردهنده دیتابیس خودداری کنید.

## تفسیر نتیجه

- اگر `user.industry_id` برابر ۲۵ و Query نیز ۲۵ است ولی پاسخ خالی است، داده در همان حوزه وجود ندارد؛ Frontend مقصر نیست.
- اگر API داده دارد ولی `catalogs.data` خالی است، Query Key، صفحه‌بندی و تبدیل Response در Frontend را بررسی کنید.
- اگر `current_release` تهی است، دانلود خانواده و Media منتشرشده قابل نمایش نیست.
- اگر Flagها خاموش‌اند، فعال‌کردن آن‌ها فقط در فایل QA و پس از وجود Release معتبر معنی دارد؛ Flag به‌تنهایی داده ایجاد نمی‌کند.

## نکته امنیتی

فایل‌های `.env.qa-*.local` و فایل حساب‌های QA حاوی اطلاعات محرمانه‌اند. محتوای آن‌ها را در Commit، Screenshot، Debug Console اشتراکی یا گزارش عمومی قرار ندهید. Debugger نیز نباید Token، Password یا Authorization Header را Log کند.
