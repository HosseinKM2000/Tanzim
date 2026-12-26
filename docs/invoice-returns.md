# مدل مرجوعی و لغو فاکتور

این سند مدل دامنه، وضعیت‌ها و قواعد ایمنی مرجوعی/لغو فاکتور را مشخص می‌کند.

## تفکیک مفاهیم

- **آرشیوشده (archived)**: فاکتوری که به‌صورت محلی بایگانی شده و روی موجودی اثری ندارد. آرشیو با اعمال موجودی یکسان نیست.
- **اعمال موجودی (`inventory_effect`)**: وضعیت مستقل و صریح اثر فاکتور روی موجودی:
  - `not_applied`: فاکتور (پیش‌نویس، پیش‌فاکتور، بایگانی محلی) هرگز روی موجودی اعمال نشده است. ویرایش مستقیم و لغو محلی مجاز است و لغو موجودی را تغییر نمی‌دهد.
  - `applied`: فاکتور اعمال‌شده و بدون مرجوعی.
  - `partially_reversed`: بخشی از اقلام/تعداد فاکتور با اسناد مرجوعی برگشت داده شده است.
  - `fully_reversed`: تمام مقادیر باقی‌مانده همه اقلام مرجوع شده‌اند (حالت پایانی).
- **مرجوعی (`return`)**: سند مستقل و تغییرناپذیر `InvoiceReturn` با خطوط `InvoiceReturnLine` که اقلام، تعداد پایه، دلیل، یادداشت، actor، membership، زمان کلاینت/سرور و اثر موجودی قبل/بعد را ثبت می‌کند.
- **لغو کامل (`cancel/void`)**: مرجوعی تمام مقادیر باقی‌مانده همه اقلام در قالب یک سند `kind=full`. لغو فاکتور اعمال‌نشده محلی سند `void` با اثر صفر می‌سازد و در صف همگام‌سازی قرار نمی‌گیرد.
- **حذف (`delete`)**: فقط پیش‌نویس محلی. سند ثبت‌شده/همگام‌شده هرگز حذف سخت نمی‌شود.

## State machine فاکتور اعمال‌شده

```
applied --(partial return)--> partially_reversed
applied --(full cancel / full return)--> fully_reversed
partially_reversed --(partial return)--> partially_reversed
partially_reversed --(full cancel / full return)--> fully_reversed
fully_reversed --(retry same operation_id)--> fully_reversed (replay بدون سند جدید)
fully_reversed --(cancel با operation_id جدید)--> fully_reversed (no-op بدون سند جدید)
fully_reversed --(return جدید)--> conflict: INVOICE_RETURN_QUANTITY_EXCEEDED
```

- فاکتور با `inventory_effect=not_applied` فقط محلی است: `cancel` محلی آن را بدون صف و بدون تغییر موجودی به `cancelled` با effect `not_applied` می‌برد و سند `void` محلی ثبت می‌کند.
- فاکتور اعمال‌شده هرگز ویرایش مستقیم نمی‌شود. برای اصلاح، ابتدا مرجوعی/بازگردانی اقلام لازم به‌صورت سند ثبت می‌شود و سپس فاکتور جدید از روی قبلی ساخته می‌شود.

## قواعد سمت سرور (`backend/app/services/invoice_service.py: create_return`)

1. اعتبارسنجی دلیل (الزامی، حداکثر ۵۰۰ نویسه)، یادداشت (اختیاری، حداکثر ۱۰۰۰ نویسه) و اقلام (`product_id`, `base_quantity` صحیح مثبت و بدون تکرار).
2. idempotency: `operation_id` باید رشته غیرخالی، بدون فاصله ابتدا/انتها و حداکثر ۶۴ نویسه باشد. پیش از هر تغییر، سند `invoice_returns` بر اساس `(store_id, operation_id)` جست‌وجو می‌شود؛ فقط اگر `invoice_id`، `actor_user_id`، `actor_membership_id` و fingerprint درخواست (ترکیب `mode`، `invoice_id`، دلیل و یادداشت نرمال‌شده و اقلام مرتب‌شده) یکسان باشند همان نتیجه بازگردانده می‌شود؛ در غیر این صورت `INVOICE_RETURN_OPERATION_CONFLICT` (conflict) بدون تغییر موجودی یا سند جدید. لایه sync نیز `SyncOperation` و fingerprint را کنترل می‌کند. قفل مشورتی PostgreSQL با کلید `invoice-return:{store_id}:{operation_id}` (علاوه بر `_serialize_operation_submission` و قفل ردیف فاکتور) رقابت دو actor یا دو دستگاه با یک operation_id را سریال می‌کند.
3. قفل تراکنشی روی ردیف فاکتور (`SELECT ... FOR UPDATE`) و سپس محصولات به ترتیب صعودی id؛ بنابراین دو درخواست هم‌زمان برای یک فاکتور سریال می‌شوند و over-return ممکن نیست.
4. سقف مرجوعی هر قلم: `base_quantity - returned_base_quantity`؛ تجاوز ⇒ `INVOICE_RETURN_QUANTITY_EXCEEDED` (conflict).
5. مرجوعی فروش موجودی را افزایش و مرجوعی خرید موجودی را کاهش می‌دهد؛ کمبود موجودی خرید ⇒ `INSUFFICIENT_REVERSAL_STOCK` (conflict) بدون هیچ تغییری.
6. `kind` سمت سرور محاسبه می‌شود: اگر تمام باقی‌مانده همه اقلام برگردد `full`، در غیر این صورت `partial`.
7. درج اتمیک `invoice_returns` + `invoice_return_lines` + `inventory_movements` + `inventory_transactions` + `sync_changes` و به‌روزرسانی `invoice_lines.returned_base_quantity` (cache قابل بازرسی با check constraint) و `invoices.inventory_effect`/`status`.
8. constraintهای دیتابیس: `returned_base_quantity BETWEEN 0 AND base_quantity`, `inventory_effect` enum، FK ترکیبی `(invoice_id, store_id)` با `RESTRICT`، یکتایی `(store_id, operation_id)` و `(store_id, document_code)`، checkهای خط مرجوعی.
9. مجوزها: `invoices.return` برای مرجوعی جزئی و `invoices.cancel` برای لغو کامل، هر دو وابسته به `invoices.view` و `products.quantity.change`. مجوزها همیشه از membership فعال کاربر در سرور محاسبه می‌شوند و `store_id`/actor ارسالی کلاینت معتبر نیست.
10. فاکتور با `inventory_effect=not_applied` (از جمله فاکتور بایگانی‌شده بدون اعمال موجودی) سمت سرور برای هر مرجوعی یا لغو با `INVOICE_NOT_APPLIED` (conflict) رد می‌شود؛ نه موجودی تغییر می‌کند و نه سندی ساخته می‌شود. لغو چنین فاکتوری فقط محلی و بدون قفل/صف است.

## projection کلاینت

- کلاینت هنگام ثبت مرجوعی سند pending با اثر قبل/بعد را به `invoice.returns` اضافه می‌کند و فقط در حالت غیر team (`stock_applied: true`) موجودی محلی را تغییر می‌دهد؛ در حالت team موجودی فقط پس از تأیید سرور اعمال می‌شود.
- پاسخ سرور authoritative است: در `applied` سند سرور جایگزین pending می‌شود و محصولات و فاکتور همگام می‌شوند؛ marker `stock_applied` سند محلی روی سند تأییدشده حفظ می‌شود تا پاسخ کهنه/تکراری بعدی هنوز بتواند delta اعمال‌شده محلی را روی snapshot قدیمی محصولات overlay کند.
- ادغام پاسخ سرور همه اسناد محلی بدون پاسخ سرور (pending، applied تأییدشده قبلی، rejected و void) را حفظ می‌کند و فقط delta اسناد pending یا applied محلیِ موجود در snapshot ولی غایب از پاسخ سرور را (به‌همراه delta مرجوعی‌های pending سایر فاکتورها برای همان محصولات) روی عدد محصولات پاسخ سرور overlay می‌کند؛ در حالت team هیچ overlay موجودی انجام نمی‌شود.
- در rejection/conflict سند به `rejected` با خطا تغییر می‌کند، delta علامت‌دار همان سند مستقل از ترتیب رد شدن سایر مرجوعی‌های pending از موجودی کم می‌شود، `returned_base_quantity` کاهش می‌یابد و `inventory_effect` از روی شمارنده‌های باقی‌مانده بازمحاسبه می‌شود تا snapshot قبلیِ یک مرجوعیِ ردشده دوباره زنده نشود.
- اگر لغو کامل روی سرور به‌صورت no-op روی فاکتور از قبل کامل برگشته اعمال شود و سند جدیدی برنگردد، سند pending لغو محلی از projection حذف می‌شود و سند کامل و `cancel_operation_id` سرور جایگزین می‌شود؛ موجودی روی مقدار سرور می‌ماند.
- refresh تاریخچه از `/api/invoices` همین قواعد ادغام را دارد؛ در دیالوگ ثبت، دلیل الزامی است و پیش از فعال شدن دکمه تأیید، پیش‌نمایش قبل → بعد موجودی برای فاکتورهای اعمال‌شده لازم است (برای `not_applied` نیازی به موجودی نیست).
