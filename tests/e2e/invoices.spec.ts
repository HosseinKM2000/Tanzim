import { expect, test, type Page, type Route } from "@playwright/test";

const now = new Date().toISOString();
const owner = {
  id: 8601, first_name: "مالک", last_name: "آزمایشی", username: "invoice-owner",
  email: null, phone: "09120008601", industry_id: 1, plan: "free", is_active: true,
  is_admin: false, role: "USER", is_system_admin: false, is_store_owner: true,
  store_id: 9601, membership_id: 10601, store_operating_mode: "solo", store_policy_version: 1,
  subscription_started_at: null, subscription_expires_at: null, created_at: now,
};

async function json(route: Route, body: unknown, status = 200) { await route.fulfill({ status, contentType: "application/json", body: JSON.stringify(body) }); }

async function storedInvoiceCount(page: Page) {
  return page.evaluate(async () => {
    const request = indexedDB.open("tanzim-db-v2");
    const database = await new Promise<IDBDatabase>((resolve, reject) => {
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
    if (!database.objectStoreNames.contains("invoices")) { database.close(); return -1; }
    const count = await new Promise<number>((resolve, reject) => {
      const countRequest = database.transaction("invoices", "readonly").objectStore("invoices").count();
      countRequest.onsuccess = () => resolve(countRequest.result);
      countRequest.onerror = () => reject(countRequest.error);
    });
    database.close();
    return count;
  });
}

async function seed(page: Page, serverInvoices: unknown[] = [], paid = true, productLabel = "کالای تست", withSecondProduct = false, firstPackSize: number | null = null) {
  await page.addInitScript(({ user, captured, hasInvoiceAccess }) => {
    localStorage.setItem("access_token", JSON.stringify("invoice-layout-token"));
    localStorage.setItem("inventory-last-user", JSON.stringify(user));
    localStorage.setItem(`inventory-entitlement-v2:${user.id}:${user.store_id}`, JSON.stringify({
      user_id: user.id, store_id: user.store_id, plan: "free", label: "Synthetic invoices",
      status: "active", account_status: "active", started_at: null, expires_at: null,
      server_time: captured, synced_at: captured, verified_at: captured,
      captured_at_ms: Date.now(), last_observed_at_ms: Date.now(),
      capabilities: { "inventory.read": true, "inventory.write": true, "barcode.lookup": true, "sync": true, "invoices.purchase": hasInvoiceAccess, "invoices.sale": hasInvoiceAccess },
      limits: { inventory_items: null },
    }));
  }, { user: owner, captured: now, hasInvoiceAccess: paid });
  await page.route(url => url.pathname.startsWith("/api/"), async (route) => {
    const path = new URL(route.request().url()).pathname;
    if (path === "/api/health") return json(route, { status: "ok", database: "connected" });
    if (path === "/api/auth/me") return json(route, owner);
    if (path === "/api/plans/current") return json(route, {
      user_id: owner.id, store_id: owner.store_id, plan: "free", label: "Synthetic invoices",
      status: "active", account_status: "active", started_at: null, expires_at: null,
      server_time: now, synced_at: now,
      capabilities: { "inventory.read": true, "inventory.write": true, "barcode.lookup": true, "sync": true, "invoices.purchase": paid, "invoices.sale": paid }, limits: { inventory_items: null },
    });
    if (path === "/api/sync/changes") return json(route, { cursor: 0, changes: [] });
    if (path === "/api/invoices") return json(route, serverInvoices);
    if (path === "/api/counterparties") return json(route, [{ id: 41, kind: "person", name: "مشتری مصنوعی", phone: "09120000041", address: null, created_at: now, updated_at: now }]);
    if (path === "/api/sync/barcodes") return json(route, { items: [{
      id: 801, store_id: owner.store_id, product_id: 501, value: "6260000501", source: "manufacturer",
      symbology: "unknown", meaning: "unit", scan_quantity: 1, is_active: true, is_default: true,
      created_at: now, updated_at: now,
    }] });
    if (path === "/api/sync/batch") {
      const data = await route.request().postDataBuffer();
      const body = data?.toString() ?? "";
      const operationId = /"operation_id":"([^"]+)/.exec(body)?.[1] ?? "mock-operation";
      return json(route, { results: [{ operation_id: operationId, status: "applied", entity_id: 1, record: null, error: null }], cursor: 0 });
    }
    return json(route, { detail: "Not Found" }, 404);
  });
  const invoicesLoaded = page.waitForResponse((response) =>
    new URL(response.url()).pathname === "/api/invoices" && response.status() === 200,
  );
  await page.goto("/tools/invoices");
  await (await invoicesLoaded).finished();
  await expect.poll(() => storedInvoiceCount(page)).toBe(serverInvoices.length);
  await page.evaluate(async ({ user, captured, productLabel, withSecondProduct, firstPackSize }) => {
    const request = indexedDB.open("tanzim-db-v2");
    const database = await new Promise<IDBDatabase>((resolve, reject) => { request.onsuccess = () => resolve(request.result); request.onerror = () => reject(request.error); });
    await new Promise<void>((resolve, reject) => {
      const transaction = database.transaction(["inventoryItems", "barcodes", "syncMetadata"], "readwrite");
      transaction.objectStore("inventoryItems").put({
        local_key: `${user.id}:${user.store_id}:501`, local_user_id: user.id, local_store_id: user.store_id,
        id: 501, catalog_product_id: 701, is_catalog_backed: false, category_id: null, label_ids: [], version: 1,
        quantity: 5, price: 900, sale_price: 900, purchase_price: 600, price_missing: false,
        custom_label: productLabel, note: null, low_stock_threshold: 1, low_stock_alert: true,
        is_hidden: false, image_url: null, deleted_at: null, status: "in_stock", created_at: captured, updated_at: captured,
        catalog_product: { id: 701, industry_id: 1, name: productLabel, description: null, brand: null, image_url: null, is_packaged: firstPackSize != null, pack_size: firstPackSize, created_at: captured },
      });
      if (withSecondProduct) {
        transaction.objectStore("inventoryItems").put({
          local_key: `${user.id}:${user.store_id}:502`, local_user_id: user.id, local_store_id: user.store_id,
          id: 502, catalog_product_id: 702, is_catalog_backed: false, category_id: null, label_ids: [], version: 1,
          quantity: 4, price: 1500, sale_price: 1500, purchase_price: 1000, price_missing: false,
          custom_label: "روغن تست", note: null, low_stock_threshold: 1, low_stock_alert: true,
          is_hidden: false, image_url: null, deleted_at: null, status: "in_stock", created_at: captured, updated_at: captured,
          catalog_product: { id: 702, industry_id: 1, name: "روغن تست", description: null, brand: null, image_url: null, is_packaged: false, pack_size: null, created_at: captured },
        });
      }
      transaction.objectStore("barcodes").put({
        local_key: `${user.id}:${user.store_id}:801`, local_user_id: user.id, local_store_id: user.store_id,
        store_id: user.store_id, id: 801, product_id: 501, value: "6260000501", source: "manufacturer",
        symbology: "unknown", meaning: "unit", scan_quantity: 1, is_active: true, is_default: true,
        created_at: captured, updated_at: captured,
      });
      transaction.objectStore("syncMetadata").put({
        key: `${user.id}:${user.store_id}:product-sync-initialized`, value: 1, updatedAt: Date.now(),
      });
      transaction.objectStore("syncMetadata").put({
        key: `${user.id}:${user.store_id}:product-sync-cursor`, value: 0, updatedAt: Date.now(),
      });
      transaction.oncomplete = () => resolve(); transaction.onerror = () => reject(transaction.error);
    });
    database.close();
  }, { user: owner, captured: now, productLabel, withSecondProduct, firstPackSize });
  await page.reload();
}

test("downgraded Free account keeps historical read-only evidence without paid actions", async ({ page }) => {
  await seed(page, [{
    id: 211, invoice_type: "sale", title: "فاکتور تاریخی", counterparty: null,
    status: "posted", total_amount: 100, actor_user_id: owner.id,
    actor_membership_id: owner.membership_id, post_operation_id: "historical-211",
    posted_at: now, lines: [{ product_id: 501, product_name: "کالای تاریخی", quantity: 1,
      unit: "عدد", pack_size: null, base_quantity: 1, unit_price: 100,
      line_total: 100, before_quantity: 2, after_quantity: 1 }],
  }], false);
  await expect(page.getByRole("heading", { name: "فاکتورهای تاریخی" })).toBeVisible();
  await expect(page.getByText("فاکتور تاریخی")).toBeVisible();
  await expect(page.getByRole("tab", { name: "ایجاد و ثبت فاکتور" })).toBeDisabled();
  await expect(page.getByRole("button", { name: "بررسی و ثبت نهایی" })).toHaveCount(0);
  await expect(page.getByRole("button", { name: "دریافت PDF" })).toHaveCount(0);
  await expect(page.getByRole("button", { name: "برگشت اقلام / لغو فاکتور" })).toHaveCount(0);
  expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(1);
});

test("invoice editor keeps the mobile card layout without horizontal overflow", async ({ page }) => {
  await page.setViewportSize({ width: 661, height: 941 });
  await seed(page);
  await page.evaluate(() => localStorage.setItem("inventory-appearance", "dark"));
  await page.reload();
  await expect(page.getByRole("button", { name: "ویرایش" })).toHaveAttribute("aria-pressed", "true");
  await expect(page.locator(".invoice-simple-empty")).toBeVisible();
  await expect(page.locator(".invoice-simple-empty").getByRole("button", { name: "افزودن محصول" })).toBeVisible();
  await expect(page.locator(".invoice-products-toolbar")).toBeVisible();
  await expect(page.getByRole("button", { name: "اسکن بارکد با دوربین" })).toContainText("اسکن بارکد");
  await expect(page.getByRole("button", { name: /اسکن عکس فاکتور/ })).toBeVisible();
  const toolbarActionStyles = await page.locator(".invoice-table-actions .rt-Button").evaluateAll((buttons) => buttons.map((button) => ({
    color: getComputedStyle(button).color,
    background: getComputedStyle(button).backgroundColor,
    border: getComputedStyle(button).borderColor,
  })));
  expect(toolbarActionStyles).toHaveLength(2);
  expect(toolbarActionStyles[0]).not.toEqual(toolbarActionStyles[1]);
  expect(toolbarActionStyles.every((style) => style.background !== "rgba(0, 0, 0, 0)" && style.border !== "rgba(0, 0, 0, 0)")).toBe(true);
  await page.getByRole("button", { name: "ویرایش" }).click();
  await expect(page.getByRole("button", { name: "نمایش ساده" })).toHaveAttribute("aria-pressed", "false");
  await expect(page.getByRole("button", { name: "اسکنر فعال" })).toBeHidden();
  await expect(page.getByRole("button", { name: "اسکن بارکد با دوربین" })).toBeVisible();
  await page.locator(".invoice-products-empty").getByRole("button", { name: "افزودن محصول" }).click();
  const mobilePicker = await page.getByRole("dialog", { name: "انتخاب محصولات" }).boundingBox();
  expect(mobilePicker).not.toBeNull();
  expect(mobilePicker!.width).toBeGreaterThanOrEqual(640);
  expect(mobilePicker!.height).toBeGreaterThanOrEqual(910);
  await page.getByRole("button", { name: "لغو", exact: true }).click();
  await page.locator(".invoice-products-empty").getByRole("button", { name: "افزودن محصول" }).click();
  await page.getByRole("option", { name: /کالای تست/ }).click();
  await page.getByRole("button", { name: "تأیید ۱ محصول" }).click();
  await page.evaluate(() => window.scrollTo(0, 0));
  const firstLine = page.locator("[data-invoice-line='0']");
  const summary = page.locator(".invoice-summary-card");
  await expect(firstLine).toBeVisible();
  await expect(summary).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(1);
  const geometry = await page.evaluate(() => {
    const products = document.querySelector<HTMLElement>(".invoice-products-panel")!;
    const summary = document.querySelector<HTMLElement>(".invoice-summary-card")!;
    const quantity = products.querySelector<HTMLElement>(".invoice-line-quantity")!;
    const unit = products.querySelector<HTMLElement>(".invoice-line-unit")!;
    const price = products.querySelector<HTMLElement>(".invoice-line-price")!;
    return { productsBottom: products.getBoundingClientRect().bottom, summaryTop: summary.getBoundingClientRect().top, quantityTop: quantity.getBoundingClientRect().top, unitTop: unit.getBoundingClientRect().top, priceTop: price.getBoundingClientRect().top };
  });
  expect(geometry.summaryTop).toBeGreaterThanOrEqual(geometry.productsBottom);
  expect(geometry.unitTop).toBeGreaterThan(geometry.quantityTop);
  expect(geometry.priceTop).toBeGreaterThan(geometry.unitTop);
  for (const width of [661, 355]) {
    await page.setViewportSize({ width, height: 941 });
    const totals = await summary.locator("dl").boundingBox();
    const submit = await summary.getByRole("button", { name: "بررسی و ثبت نهایی" }).boundingBox();
    expect(totals).not.toBeNull();
    expect(submit!.y).toBeGreaterThanOrEqual(totals!.y + totals!.height);
    expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(1);
    const stackedCard = await firstLine.evaluate((line) => {
      const box = (selector: string) => line.querySelector<HTMLElement>(selector)!.getBoundingClientRect();
      const media = box(".invoice-line-media");
      const index = box(".invoice-line-index");
      const product = box(".invoice-line-product");
      const description = box(".invoice-scan-review input");
      const priceInput = box(".invoice-price-control input");
      const total = box(".invoice-line-total");
      const remove = box(".invoice-line-delete");
      const toggle = box(".invoice-line-collapse");
      return {
        mediaMatchesFieldsWidth: Math.abs(media.width - product.width) <= 1 && Math.abs(media.left - product.left) <= 1 && Math.abs(media.right - product.right) <= 1,
        mediaCompactHeight: media.height <= 72 && media.height < media.width / 3,
        mediaAboveAllFields: media.bottom <= product.top + 1 && media.bottom <= box(".invoice-line-quantity-group").top + 1,
        indexBadgeOnImageTopRight: index.width < media.width / 3 && index.top >= media.top && index.bottom <= media.bottom
          && index.right <= media.right + 1 && media.right - index.right <= 16 && media.right - index.left < media.width / 2,
        collapseToggleOnImageTopLeft: toggle.width >= 26 && Math.abs(toggle.width - toggle.height) <= 1
          && toggle.top >= media.top && toggle.top - media.top <= 16 && toggle.left >= media.left && toggle.left - media.left <= 16
          && toggle.right < index.left + 1,
        descriptionFieldTaller: description.height >= 76 && description.height >= priceInput.height + 24,
        deleteFullWidthAtBottom: remove.top >= total.bottom - 1 && remove.bottom > total.bottom
          && Math.abs(remove.width - product.width) <= 1 && Math.abs(remove.left - product.left) <= 1 && remove.height >= 40,
      };
    });
    expect(stackedCard).toEqual({
      mediaMatchesFieldsWidth: true,
      mediaCompactHeight: true,
      mediaAboveAllFields: true,
      indexBadgeOnImageTopRight: true,
      collapseToggleOnImageTopLeft: true,
      descriptionFieldTaller: true,
      deleteFullWidthAtBottom: true,
    });
  }
  await page.getByLabel("تعداد ردیف 1").fill("2");
  await page.getByLabel("قیمت ردیف 1").fill("1225000");
  await page.getByRole("button", { name: "نمایش ساده" }).click();
  await expect(page.getByRole("button", { name: "ویرایش" })).toHaveAttribute("aria-pressed", "true");
  await expect(page.locator(".invoice-line")).toHaveCount(0);
  await expect(page.locator(".invoice-products-toolbar")).toBeVisible();
  await expect(page.locator(".invoice-simple-add").getByRole("button", { name: "افزودن محصول" })).toBeVisible();
  const simpleRow = page.locator(".invoice-simple-row[data-simple-line='0']");
  await expect(simpleRow).toBeVisible();
  const simpleCells = await simpleRow.evaluate((row) => Array.from(row.children).map((cell) => (cell.textContent ?? "").trim()));
  const asciiDigits = (value: string) => value.replace(/[۰-۹]/g, (digit) => String("۰۱۲۳۴۵۶۷۸۹".indexOf(digit))).replace(/٬/g, ",");
  expect(simpleCells).toHaveLength(4);
  expect(simpleCells[0]).toBe("کالای تست");
  expect(asciiDigits(simpleCells[1])).toMatch(/^2\s/);
  expect(asciiDigits(simpleCells[2])).toMatch(/^1,225,000\s/);
  expect(asciiDigits(simpleCells[3])).toMatch(/^2,450,000\s/);
  expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(1);
  await page.getByRole("button", { name: "ویرایش" }).click();
  await expect(firstLine).toBeVisible();
  await expect(page.getByLabel("قیمت ردیف 1")).toHaveValue("1,225,000");
  const expandedMobileHeight = await firstLine.evaluate((line) => line.getBoundingClientRect().height);
  await page.getByRole("button", { name: "کوچک‌کردن کارت ردیف 1" }).click();
  await expect(firstLine).toHaveAttribute("data-collapsed", "true");
  await expect(page.getByLabel("قیمت ردیف 1")).toHaveCount(0);
  await expect(firstLine.locator(".invoice-line-collapsed-name")).toHaveText("کالای تست");
  const collapsedMobile = await firstLine.evaluate((line) => {
    const box = line.getBoundingClientRect();
    const total = line.querySelector<HTMLElement>(".invoice-line-collapsed-total")!.getBoundingClientRect();
    const toggle = line.querySelector<HTMLElement>(".invoice-line-collapse")!.getBoundingClientRect();
    return {
      height: box.height,
      totalInside: total.width > 0 && total.left >= box.left && total.right <= box.right + 1,
      toggleInside: toggle.left >= box.left && toggle.right <= box.right + 1,
      totalText: line.querySelector<HTMLElement>(".invoice-line-collapsed-total")!.textContent ?? "",
    };
  });
  expect(collapsedMobile.height).toBeLessThan(expandedMobileHeight * 0.3);
  expect(collapsedMobile.totalInside).toBe(true);
  expect(collapsedMobile.toggleInside).toBe(true);
  expect(collapsedMobile.totalText.replace(/[۰-۹]/g, (digit) => String("۰۱۲۳۴۵۶۷۸۹".indexOf(digit))).replace(/٬/g, ",")).toMatch(/^2,450,000\s/);
  expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(1);
  await expect(page.getByRole("button", { name: "بزرگ‌کردن کارت ردیف 1" })).toHaveAttribute("aria-expanded", "false");
  await page.getByRole("button", { name: "بزرگ‌کردن کارت ردیف 1" }).click();
  await expect(page.getByLabel("قیمت ردیف 1")).toHaveValue("1,225,000");
  await expect(page.getByRole("button", { name: "کوچک‌کردن کارت ردیف 1" })).toHaveAttribute("aria-expanded", "true");
  expect(Math.abs((await firstLine.evaluate((line) => line.getBoundingClientRect().height)) - expandedMobileHeight)).toBeLessThanOrEqual(1);
  await page.getByLabel("قیمت ردیف 1").fill("900");
  const title = page.getByLabel("عنوان فاکتور");
  await title.fill("پیش‌نویس آزمایشی");
  await page.getByRole("tab", { name: "فاکتورهای ثبت‌شده" }).click();
  await expect(summary).toBeHidden();
  await expect(page.getByRole("heading", { name: "تاریخچه فاکتورها" })).toBeVisible();
  await page.getByRole("tab", { name: "ایجاد و ثبت فاکتور" }).click();
  await expect(title).toHaveValue("پیش‌نویس آزمایشی");
  await expect(page.getByRole("heading", { name: "تاریخچه فاکتورها" })).toBeHidden();
});

test("mobile invoice date picker is centered with full-width input and touch targets", async ({ page }) => {
  await page.setViewportSize({ width: 360, height: 740 });
  await seed(page);
  await page.locator("#invoice-date").click();
  const layout = await page.evaluate(() => {
    const picker = document.querySelector<HTMLElement>(".date-picker-popover")!.getBoundingClientRect();
    const field = document.querySelector<HTMLElement>(".invoice-date-field")!.getBoundingClientRect();
    const inputRoot = document.querySelector<HTMLElement>(".invoice-date-field .rt-TextFieldRoot")!.getBoundingClientRect();
    const trigger = document.querySelector<HTMLElement>(".date-picker-trigger-slot .rt-IconButton")!.getBoundingClientRect();
    const day = document.querySelector<HTMLElement>(".date-picker-day")!.getBoundingClientRect();
    return {
      horizontalCenterDelta: Math.abs(picker.left + picker.width / 2 - window.innerWidth / 2),
      verticalCenterDelta: Math.abs(picker.top + picker.height / 2 - window.innerHeight / 2),
      fieldWidthRatio: inputRoot.width / field.width,
      triggerWidth: trigger.width,
      triggerHeight: trigger.height,
      dayHeight: day.height,
      noHorizontalOverflow: document.documentElement.scrollWidth <= document.documentElement.clientWidth + 1,
    };
  });
  expect(layout.horizontalCenterDelta).toBeLessThanOrEqual(2);
  expect(layout.verticalCenterDelta).toBeLessThanOrEqual(2);
  expect(layout.fieldWidthRatio).toBeGreaterThanOrEqual(0.95);
  expect(layout.triggerWidth).toBeGreaterThanOrEqual(44);
  expect(layout.triggerHeight).toBeGreaterThanOrEqual(44);
  expect(layout.dayHeight).toBeGreaterThanOrEqual(40);
  expect(layout.noHorizontalOverflow).toBe(true);
});

test("invoice basics keeps the counterparty add button clear of the invoice date at wide layouts", async ({ page }) => {
  await page.setViewportSize({ width: 1384, height: 900 });
  await seed(page);
  await expect(page.locator(".invoice-counterparty-field .rt-Button")).toBeVisible();
  for (const width of [1384, 1199, 1100]) {
    await page.setViewportSize({ width, height: 900 });
    const layout = await page.evaluate(() => {
      const box = (selector: string) => document.querySelector<HTMLElement>(selector)!.getBoundingClientRect();
      const customer = box(".invoice-counterparty-field");
      const add = box(".invoice-counterparty-field .rt-Button");
      const date = box(".invoice-date-field");
      const pill = document.querySelector<HTMLElement>(".invoice-doc-code")!;
      return {
        addInsideCustomer: add.left >= customer.left - 1 && add.right <= customer.right + 1,
        addClearOfDate: add.left >= date.right - 1,
        docCodeFits: pill.scrollWidth <= pill.clientWidth,
        noOverflow: document.documentElement.scrollWidth - document.documentElement.clientWidth <= 1,
      };
    });
    expect(layout).toEqual({ addInsideCustomer: true, addClearOfDate: true, docCodeFits: true, noOverflow: true });
  }
});

test("invoice editor defaults to simple view and keeps add-product available in empty and populated states", async ({ page }, testInfo) => {
  const mobile = testInfo.project.name.includes("mobile");
  await page.setViewportSize({ width: mobile ? 390 : 1384, height: mobile ? 844 : 900 });
  await seed(page, [], true, "کالای تست", true);
  await expect(page.getByRole("button", { name: "ویرایش" })).toHaveAttribute("aria-pressed", "true");
  await expect(page.locator(".invoice-products-toolbar")).toBeVisible();
  await expect(page.locator(".invoice-line")).toHaveCount(0);
  const emptySimple = page.locator(".invoice-simple-empty");
  await expect(emptySimple).toBeVisible();
  await expect(emptySimple.getByRole("button", { name: "افزودن محصول" })).toBeEnabled();
  await emptySimple.getByRole("button", { name: "افزودن محصول" }).click();
  await page.getByRole("option", { name: /کالای تست/ }).click();
  await page.getByRole("button", { name: "تأیید ۱ محصول" }).click();
  await expect(page.locator(".invoice-simple-row[data-simple-line='0']")).toContainText("کالای تست");
  await expect(page.locator(".invoice-line")).toHaveCount(0);
  await expect(page.locator(".invoice-products-toolbar")).toBeVisible();
  await expect(page.locator(".invoice-count-desktop")).toContainText("۱ قلم کالا");
  const simpleAdd = page.locator(".invoice-simple-add").getByRole("button", { name: "افزودن محصول" });
  await expect(simpleAdd).toBeVisible();
  await expect(simpleAdd).toBeEnabled();
  await simpleAdd.click();
  await page.getByRole("option", { name: /روغن تست/ }).click();
  await page.getByRole("button", { name: "تأیید ۱ محصول" }).click();
  await expect(page.locator(".invoice-simple-row[data-simple-line='1']")).toContainText("روغن تست");
  await expect(page.locator(".invoice-simple-row[data-simple-line='0']")).toContainText("کالای تست");
  await expect(simpleAdd).toBeDisabled();
  await expect(page.getByRole("button", { name: "ویرایش" })).toHaveAttribute("aria-pressed", "true");
  await expect(page.locator(".invoice-line")).toHaveCount(0);
  await expect(page.locator(".invoice-products-toolbar")).toBeVisible();
  await expect(page.locator(".invoice-count-desktop")).toContainText("۲ قلم کالا");
  expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(1);
  expect(await page.locator(".invoice-simple-add").evaluate((element) => {
    const panel = element.closest(".invoice-products-panel")!.getBoundingClientRect();
    const action = element.getBoundingClientRect();
    const button = element.querySelector("button")!.getBoundingClientRect();
    return {
      insidePanel: button.left >= panel.left - 1 && button.right <= panel.right + 1,
      fullWidth: Math.abs(button.width - action.width) <= 1,
    };
  })).toEqual({ insidePanel: true, fullWidth: true });
  await page.getByRole("button", { name: "ویرایش" }).click();
  await expect(page.locator("[data-invoice-line]")).toHaveCount(2);
  await expect(page.getByRole("button", { name: "محصول ردیف 1", exact: true })).toContainText("کالای تست");
  await expect(page.getByRole("button", { name: "محصول ردیف 2", exact: true })).toContainText("روغن تست");
  await page.getByRole("button", { name: "نمایش ساده" }).click();
  await expect(page.locator(".invoice-simple-row[data-simple-line]")).toHaveCount(2);
  await expect(page.locator(".invoice-simple-add").getByRole("button", { name: "افزودن محصول" })).toBeVisible();
});

test("product image dialog follows light theme and shows the full product name without clipping", async ({ page }, testInfo) => {
  const longName = "باتری ۱۱ فوق‌العاده حرفه‌ای مدل جدید با بسته‌بندی ویژه و گارانتی طولانی برای آزمایش نمایش کامل نام محصول در مدال";
  const mobile = testInfo.project.name.includes("mobile");
  await page.setViewportSize({ width: mobile ? 390 : 1384, height: mobile ? 844 : 900 });
  await seed(page, [], true, longName);
  await page.evaluate(() => localStorage.setItem("inventory-appearance", "light"));
  await page.reload();
  await page.locator(".invoice-products-empty").getByRole("button", { name: "افزودن محصول" }).click();
  await page.getByRole("option").first().click();
  await page.getByRole("button", { name: "تأیید ۱ محصول" }).click();
  await expect(page.locator(".invoice-simple-row[data-simple-line='0']")).toBeVisible();
  await page.getByRole("button", { name: "ویرایش" }).click();
  await expect(page.locator("[data-invoice-line='0']")).toBeVisible();
  await page.locator(".invoice-line-media").first().click();
  const dialog = page.locator(".app-image-dialog");
  await expect(dialog).toBeVisible();
  await expect(dialog.getByRole("heading")).toContainText(longName);
  const lightDialog = await dialog.evaluate((element) => {
    const title = element.querySelector<HTMLElement>(".app-image-dialog-title-copy .rt-Heading")!;
    const header = element.querySelector<HTMLElement>(".app-image-dialog-header")!;
    const close = element.querySelector<HTMLElement>(".app-image-dialog-close")!;
    const dialogBox = element.getBoundingClientRect();
    const titleBox = title.getBoundingClientRect();
    const headerBox = header.getBoundingClientRect();
    const closeBox = close.getBoundingClientRect();
    const titleStyle = getComputedStyle(title);
    const probe = document.createElement("div");
    probe.style.backgroundColor = "var(--app-surface-raised)";
    element.appendChild(probe);
    const expectedBackground = getComputedStyle(probe).backgroundColor;
    probe.remove();
    return {
      backgroundMatchesTheme: getComputedStyle(element).backgroundColor === expectedBackground,
      lightBackground: getComputedStyle(element).backgroundColor === "rgb(255, 252, 255)",
      titleOverflowVisible: titleStyle.overflow === "visible",
      titleWraps: titleStyle.whiteSpace === "normal",
      titleNotClipped: title.scrollWidth <= title.clientWidth + 1 && title.scrollHeight <= title.clientHeight + 1,
      titleHeightValid: titleBox.height >= parseFloat(titleStyle.lineHeight) - 1,
      titleLineCount: Math.round(titleBox.height / parseFloat(titleStyle.lineHeight)),
      titleInsideHeader: titleBox.left >= headerBox.left - 1 && titleBox.right <= headerBox.right + 1 && titleBox.top >= headerBox.top - 1 && titleBox.bottom <= headerBox.bottom + 1,
      closeInsideDialog: closeBox.left >= dialogBox.left && closeBox.right <= dialogBox.right && closeBox.top >= dialogBox.top && closeBox.bottom <= dialogBox.bottom,
      dialogInsideViewport: dialogBox.left >= 0 && dialogBox.right <= window.innerWidth + 1 && dialogBox.top >= 0 && dialogBox.bottom <= window.innerHeight + 1,
      noHorizontalOverflow: element.scrollWidth <= element.clientWidth + 1 && document.documentElement.scrollWidth - document.documentElement.clientWidth <= 1,
    };
  });
  expect(lightDialog).toMatchObject({
    backgroundMatchesTheme: true,
    lightBackground: true,
    titleOverflowVisible: true,
    titleWraps: true,
    titleNotClipped: true,
    titleHeightValid: true,
    titleInsideHeader: true,
    closeInsideDialog: true,
    dialogInsideViewport: true,
    noHorizontalOverflow: true,
  });
  expect(lightDialog.titleLineCount).toBeGreaterThanOrEqual(mobile ? 2 : 1);
  await page.setViewportSize({ width: 390, height: 480 });
  await page.waitForTimeout(150);
  const shortViewport = await dialog.evaluate((element) => {
    const box = element.getBoundingClientRect();
    return {
      fitsViewport: box.top >= 0 && box.bottom <= window.innerHeight + 1,
      scrollable: getComputedStyle(element).overflowY === "auto",
      noHorizontalOverflow: element.scrollWidth <= element.clientWidth + 1,
    };
  });
  expect(shortViewport).toEqual({ fitsViewport: true, scrollable: true, noHorizontalOverflow: true });
});

test("invoice history follows the redesigned responsive card hierarchy", async ({ page }, testInfo) => {
  const mobile = testInfo.project.name.includes("mobile");
  await page.setViewportSize(mobile ? { width: 355, height: 750 } : { width: 1667, height: 869 });
  await seed(page, [
    { id: 701, invoice_type: "purchase", title: "سیستم سپهر", counterparty: "فروشگاه سپهر", status: "posted", total_amount: 13, actor_user_id: owner.id, actor_membership_id: owner.membership_id, post_operation_id: "history-701", posted_at: now, lines: [{ id: 1701, product_id: 501, product_name: "کالای تست", quantity: 3, unit: "عدد", pack_size: null, base_quantity: 3, unit_price: 13, line_total: 39, before_quantity: 2, after_quantity: 5, returned_base_quantity: 0 }] },
    { id: 702, invoice_type: "sale", title: "پیکسل", counterparty: "علی رضایی", status: "posted", total_amount: 210000, actor_user_id: owner.id, actor_membership_id: owner.membership_id, post_operation_id: "history-702", posted_at: now, lines: [{ id: 1702, product_id: 501, product_name: "کالای تست", quantity: 2, unit: "عدد", pack_size: null, base_quantity: 2, unit_price: 105000, line_total: 210000, before_quantity: 5, after_quantity: 3, returned_base_quantity: 0 }] },
  ]);
  await page.evaluate(() => localStorage.setItem("inventory-appearance", "dark"));
  await page.reload();
  await page.getByRole("tab", { name: "فاکتورهای ثبت‌شده" }).click();
  const history = page.locator(".invoice-history");
  await history.scrollIntoViewIfNeeded();
  await expect(history.getByRole("heading", { name: "تاریخچه فاکتورها" })).toBeVisible();
  await expect(history.locator(".invoice-history-card")).toHaveCount(2);
  await expect(history.getByText("تأییدشده", { exact: true })).toHaveCount(2);
  await expect(history.getByRole("button", { name: "دریافت PDF" }).first()).toBeVisible();
  await expect(history.getByRole("button", { name: "برگشت اقلام / لغو فاکتور" })).toHaveCount(2);
  await history.getByRole("button", { name: "برگشت اقلام / لغو فاکتور" }).first().click();
  const returnDialog = page.getByRole("dialog", { name: "برگشت اقلام فاکتور" });
  await expect(returnDialog).toContainText("فقط پس از تأیید شما موجودی به‌روزرسانی می‌شود");
  await expect(returnDialog.getByText("اثر دقیق روی موجودی پس از تأیید")).toBeVisible();
  const availableQuantity = returnDialog.locator(".invoice-return-line input[readonly]").first();
  const returnQuantity = returnDialog.locator(".invoice-return-line input[type='number']").first();
  await expect(availableQuantity).toHaveAttribute("readonly", "");
  await expect(returnQuantity).not.toHaveValue("");
  await expect(returnDialog.getByRole("button", { name: "تأیید لغو کامل" })).toBeVisible();
  await returnQuantity.fill("0");
  await expect(returnDialog.getByRole("button", { name: "تأیید برگشت اقلام" })).toBeVisible();
  await returnDialog.getByRole("button", { name: "انصراف" }).click();
  expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(1);
  const cards = await history.locator(".invoice-history-card").evaluateAll((items) => items.map((item) => item.getBoundingClientRect()));
  expect(cards[1].top).toBeGreaterThanOrEqual(cards[0].bottom);
});

test("invoice form posts one atomic command and remains responsive", async ({ page }) => {
  await page.setViewportSize({ width: 1667, height: 869 });
  await seed(page);
  await page.evaluate(() => localStorage.setItem("inventory-appearance", "dark"));
  await page.reload();
  await expect(page.getByRole("heading", { name: "فاکتورها", exact: true, level: 1 })).toBeVisible();
  const saleMode = page.getByRole("button", { name: "فروش", exact: true });
  await expect(saleMode).toBeEnabled();
  await saleMode.click();
  await expect(page.locator(".invoice-count-desktop")).toContainText("۰ قلم کالا");
  await expect(page.locator("[data-invoice-line]")).toHaveCount(0);
  await expect(page.getByRole("button", { name: "ویرایش" })).toHaveAttribute("aria-pressed", "true");
  await expect(page.locator(".invoice-simple-empty").getByRole("button", { name: "افزودن محصول" })).toBeVisible();
  await page.getByRole("button", { name: "ویرایش" }).click();
  await expect(page.getByRole("button", { name: "نمایش ساده" })).toHaveAttribute("aria-pressed", "false");
  const scannerToggle = page.getByRole("button", { name: "اسکنر فعال" });
  await expect(scannerToggle).toBeVisible();
  await expect(page.getByLabel("کد بارکد")).toBeEnabled();
  await scannerToggle.click();
  await expect(page.getByRole("button", { name: "فعال‌کردن اسکنر" })).toHaveAttribute("aria-pressed", "false");
  await expect(page.getByLabel("کد بارکد")).toBeDisabled();
  await page.getByRole("button", { name: "فعال‌کردن اسکنر" }).click();
  await page.locator(".invoice-products-empty").getByRole("button", { name: "افزودن محصول" }).click();
  const desktopPicker = await page.getByRole("dialog", { name: "انتخاب محصولات" }).boundingBox();
  expect(desktopPicker).not.toBeNull();
  expect(desktopPicker!.width).toBeLessThan(800);
  expect(desktopPicker!.height).toBeLessThan(800);
  expect(Math.abs(desktopPicker!.x + desktopPicker!.width / 2 - 1667 / 2)).toBeLessThanOrEqual(10);
  await expect(page.getByRole("searchbox", { name: "جست‌وجوی محصول" })).not.toBeFocused();
  await page.getByRole("option", { name: /کالای تست/ }).click();
  await page.getByRole("button", { name: "تأیید ۱ محصول" }).click();
  await expect(page.getByRole("button", { name: "محصول ردیف 1", exact: true })).toContainText("کالای تست");
  await expect(page.getByLabel("قیمت ردیف 1")).toHaveValue("900");
  await page.getByLabel("قیمت ردیف 1").fill("1250000");
  await expect(page.getByLabel("قیمت ردیف 1")).toHaveValue("1,250,000");
  await page.getByLabel("قیمت ردیف 1").fill("900");
  await page.setViewportSize({ width: 1384, height: 768 });
  const productCardLayout = await page.locator("[data-invoice-line='0']").evaluate((line) => {
    const box = (selector: string) => line.querySelector<HTMLElement>(selector)!.getBoundingClientRect();
    const topRow = line.querySelector<HTMLElement>(".invoice-line-top")!;
    const bottomRow = line.querySelector<HTMLElement>(".invoice-line-bottom")!;
    const media = line.querySelector<HTMLElement>(".invoice-line-media")!;
    const index = box(".invoice-line-index");
    const product = box(".invoice-line-product");
    const quantity = box(".invoice-line-quantity");
    const unit = box(".invoice-line-unit");
    const price = box(".invoice-line-price");
    const mediaBox = box(".invoice-line-media");
    const descriptionBox = box(".invoice-scan-review");
    const total = box(".invoice-line-total");
    const divider = box(".invoice-line-divider");
    const remove = box(".invoice-line-delete");
    const rightOf = (first: DOMRect, second: DOMRect) => first.left >= second.right - 1;
    const centerY = (item: DOMRect) => item.top + item.height / 2;
    const topCenter = centerY(product);
    return {
      cardHeight: line.getBoundingClientRect().height,
      topAreas: getComputedStyle(topRow).gridTemplateAreas,
      bottomAreas: getComputedStyle(bottomRow).gridTemplateAreas,
      mediaDisplay: getComputedStyle(media).display,
      hasDragHandle: Boolean(line.querySelector(".invoice-line-handle")),
      mediaPlaceholderIcon: Boolean(line.querySelector(".invoice-line-media > svg")),
      indexLabel: line.querySelector(".invoice-line-index")?.textContent?.trim() ?? "",
      totalHasLabel: line.querySelector(".invoice-line-total")?.textContent?.includes("قیمت کل") ?? false,
      priceHasUnitLabel: line.querySelector(".invoice-line-price > span")?.textContent?.includes("قیمت هر واحد") ?? false,
      topRowSingleLine: [index, product, unit, price, mediaBox].every((item) => Math.abs(centerY(item) - topCenter) <= 6),
      bottomRowBelowTop: Math.min(descriptionBox.top, total.top, remove.top) >= Math.max(product.bottom, quantity.bottom, price.bottom) - 1,
      mediaInTopRowOnly: mediaBox.top <= product.top + 1 && mediaBox.bottom <= descriptionBox.top + 1,
      topRowOrder: rightOf(index, product) && rightOf(product, quantity) && rightOf(quantity, unit) && rightOf(unit, price) && rightOf(price, mediaBox),
      bottomRowOrder: rightOf(descriptionBox, total) && rightOf(total, divider) && rightOf(divider, remove),
      deleteAtBottomLeft: rightOf(total, remove) && remove.top >= product.bottom - 1,
    };
  });
  expect(productCardLayout.topAreas).not.toContain("handle");
  for (const area of ["index", "product", "quantity", "price", "media"]) expect(productCardLayout.topAreas).toContain(area);
  for (const area of ["description", "total", "delete"]) expect(productCardLayout.bottomAreas).toContain(area);
  expect(productCardLayout.indexLabel).toBe("ردیف ۱");
  expect(productCardLayout.totalHasLabel).toBe(true);
  expect(productCardLayout.priceHasUnitLabel).toBe(true);
  expect(productCardLayout.cardHeight).toBeLessThan(250);
  expect(productCardLayout).toMatchObject({
    mediaDisplay: "grid",
    hasDragHandle: false,
    mediaPlaceholderIcon: true,
    topRowSingleLine: true,
    bottomRowBelowTop: true,
    mediaInTopRowOnly: true,
    topRowOrder: true,
    bottomRowOrder: true,
    deleteAtBottomLeft: true,
  });
  const controlGeometry = await page.locator("[data-invoice-line='0']").evaluate((line) => {
    const box = (selector: string) => line.querySelector<HTMLElement>(selector)!.getBoundingClientRect();
    const quantity = box(".invoice-line-quantity");
    const stepper = box(".invoice-stepper");
    const unit = box(".invoice-line-unit");
    const unitInput = box(".invoice-line-unit select");
    const price = box(".invoice-line-price");
    const priceInput = box(".invoice-line-price input");
    const contained = (parent: DOMRect, child: DOMRect) => child.left >= parent.left - 1 && child.right <= parent.right + 1;
    const separated = (first: DOMRect, second: DOMRect) => first.right <= second.left + 1 || second.right <= first.left + 1;
    return {
      stepperContained: contained(quantity, stepper),
      unitContained: contained(unit, unitInput),
      priceContained: contained(price, priceInput),
      quantityUnitSeparated: separated(stepper, unitInput),
      unitPriceSeparated: separated(unitInput, priceInput),
    };
  });
  expect(controlGeometry).toEqual({ stepperContained: true, unitContained: true, priceContained: true, quantityUnitSeparated: true, unitPriceSeparated: true });
  const stepperGeometry = await page.getByRole("button", { name: "یک واحد بیشتر برای ردیف 1" }).evaluate((button) => {
    const input = button.parentElement?.querySelector("input");
    const icon = button.querySelector("svg");
    const buttonBox = button.getBoundingClientRect();
    const inputBox = input?.getBoundingClientRect();
    const iconBox = icon?.getBoundingClientRect();
    const controlBox = button.parentElement?.getBoundingClientRect();
    return {
      buttonWidth: buttonBox.width,
      buttonHeight: buttonBox.height,
      inputHeight: inputBox?.height ?? 0,
      controlHeight: controlBox?.height ?? 0,
      iconOffsetX: iconBox ? Math.abs((iconBox.left + iconBox.width / 2) - (buttonBox.left + buttonBox.width / 2)) : 99,
      iconOffsetY: iconBox ? Math.abs((iconBox.top + iconBox.height / 2) - (buttonBox.top + buttonBox.height / 2)) : 99,
    };
  });
  expect(stepperGeometry.buttonWidth).toBeGreaterThanOrEqual(24);
  expect(stepperGeometry.buttonHeight).toBeGreaterThanOrEqual(20);
  expect(Math.abs(stepperGeometry.controlHeight - stepperGeometry.inputHeight)).toBeLessThanOrEqual(1);
  expect(stepperGeometry.iconOffsetX).toBeLessThanOrEqual(1);
  expect(stepperGeometry.iconOffsetY).toBeLessThanOrEqual(1);
  await page.getByRole("button", { name: "نمایش ساده" }).click();
  await expect(page.locator(".invoice-simple-head")).toBeVisible();
  await expect(page.locator(".invoice-simple-add").getByRole("button", { name: "افزودن محصول" })).toBeVisible();
  await expect(page.locator(".invoice-products-toolbar")).toBeVisible();
  const simpleDesktop = await page.locator(".invoice-simple-row[data-simple-line='0']").evaluate((row) => {
    const boxes = Array.from(row.children).map((cell) => cell.getBoundingClientRect());
    const middle = (boxes[0].top + boxes[0].bottom) / 2;
    return {
      columns: boxes.length,
      descendingRtl: boxes.every((box, index) => index === 0 || box.right <= boxes[index - 1].right + 1),
      sameLine: boxes.every((box) => Math.abs((box.top + box.bottom) / 2 - middle) <= 3),
      fullCardHidden: document.querySelectorAll(".invoice-line").length === 0,
      toolbarVisible: Boolean(document.querySelector(".invoice-products-toolbar")),
    };
  });
  expect(simpleDesktop).toEqual({ columns: 4, descendingRtl: true, sameLine: true, fullCardHidden: true, toolbarVisible: true });
  await page.getByRole("button", { name: "ویرایش" }).click();
  const desktopLine = page.locator("[data-invoice-line='0']");
  await expect(desktopLine).toBeVisible();
  await expect(page.getByLabel("قیمت ردیف 1")).toHaveValue("900");
  const expandedDesktopHeight = await desktopLine.evaluate((line) => line.getBoundingClientRect().height);
  const desktopToggle = await page.getByRole("button", { name: "کوچک‌کردن کارت ردیف 1" }).evaluate((button) => {
    const buttonBox = button.getBoundingClientRect();
    const card = button.closest<HTMLElement>(".invoice-line")!.getBoundingClientRect();
    return { width: buttonBox.width, inside: buttonBox.left >= card.left && buttonBox.right <= card.right && buttonBox.top >= card.top && buttonBox.bottom <= card.bottom };
  });
  expect(desktopToggle.width).toBeGreaterThanOrEqual(30);
  expect(desktopToggle.inside).toBe(true);
  await page.getByRole("button", { name: "کوچک‌کردن کارت ردیف 1" }).click();
  await expect(desktopLine).toHaveAttribute("data-collapsed", "true");
  await expect(page.getByLabel("قیمت ردیف 1")).toHaveCount(0);
  await expect(desktopLine.locator(".invoice-line-collapsed-name")).toHaveText("کالای تست");
  const collapsedDesktop = await desktopLine.evaluate((line) => {
    const box = line.getBoundingClientRect();
    const row = line.querySelector<HTMLElement>(".invoice-line-collapsed")!;
    const total = line.querySelector<HTMLElement>(".invoice-line-collapsed-total")!.getBoundingClientRect();
    return {
      height: box.height,
      singleRow: row.getBoundingClientRect().height < 56,
      totalInside: total.width > 0 && total.left >= box.left && total.right <= box.right + 1,
    };
  });
  expect(collapsedDesktop.height).toBeLessThan(expandedDesktopHeight * 0.6);
  expect(collapsedDesktop.singleRow).toBe(true);
  expect(collapsedDesktop.totalInside).toBe(true);
  await expect(page.getByRole("button", { name: "بزرگ‌کردن کارت ردیف 1" })).toHaveAttribute("aria-expanded", "false");
  await page.getByRole("button", { name: "بزرگ‌کردن کارت ردیف 1" }).click();
  await expect(page.getByLabel("قیمت ردیف 1")).toHaveValue("900");
  await expect(page.getByRole("button", { name: "کوچک‌کردن کارت ردیف 1" })).toHaveAttribute("aria-expanded", "true");
  expect(Math.abs((await desktopLine.evaluate((line) => line.getBoundingClientRect().height)) - expandedDesktopHeight)).toBeLessThanOrEqual(1);
  await page.getByRole("button", { name: "نمایش تصویر کالای تست" }).click();
  await expect(page.getByRole("heading", { name: "تصویر کالای تست" })).toBeVisible();
  const previewGeometry = await page.locator(".app-image-dialog").evaluate((dialog) => {
    const image = dialog.querySelector("img")!;
    const body = dialog.querySelector(".app-image-dialog-body")!;
    const frame = dialog.querySelector(".app-image-dialog-frame")!;
    const dialogBox = dialog.getBoundingClientRect();
    const imageBox = image.getBoundingClientRect();
    return {
      width: dialog.offsetWidth,
      height: dialog.offsetHeight,
      imageHeight: image.offsetHeight,
      viewportHeight: window.innerHeight,
      bodyPadding: parseFloat(getComputedStyle(body).paddingLeft),
      framePadding: parseFloat(getComputedStyle(frame).paddingLeft),
      hasHeader: Boolean(dialog.querySelector(".app-image-dialog-header")),
      hasVisibleTitle: Boolean(dialog.querySelector(".rt-Heading")?.textContent?.includes("تصویر")),
      imageHorizontalInset: Math.min(imageBox.left - dialogBox.left, dialogBox.right - imageBox.right),
      imageBottomInset: dialogBox.bottom - imageBox.bottom,
    };
  });
  expect(previewGeometry.width).toBeGreaterThan(previewGeometry.height);
  expect(Math.abs(previewGeometry.imageHeight - previewGeometry.viewportHeight * 0.7)).toBeLessThanOrEqual(1);
  expect(previewGeometry).toMatchObject({ hasHeader: true, hasVisibleTitle: true });
  expect(previewGeometry.bodyPadding).toBeGreaterThanOrEqual(13);
  expect(previewGeometry.framePadding).toBeGreaterThanOrEqual(5);
  expect(previewGeometry.imageHorizontalInset).toBeGreaterThanOrEqual(15);
  expect(previewGeometry.imageBottomInset).toBeGreaterThanOrEqual(15);
  await page.getByRole("button", { name: "بستن تصویر" }).click();
  await page.getByLabel("تعداد ردیف 1").fill("1");
  const increaseBox = await page.getByRole("button", { name: "یک واحد بیشتر برای ردیف 1" }).boundingBox();
  expect(increaseBox).not.toBeNull();
  await page.mouse.move(increaseBox!.x + increaseBox!.width / 2, increaseBox!.y + increaseBox!.height / 2);
  await page.mouse.down();
  await page.waitForTimeout(700);
  await page.mouse.up();
  await expect.poll(async () => Number(await page.getByLabel("تعداد ردیف 1").inputValue())).toBeGreaterThan(2);
  await page.setViewportSize({ width: 390, height: 844 });
  const mobileCardLayout = await page.locator("[data-invoice-line='0']").evaluate((line) => {
    const card = line.getBoundingClientRect();
    const selectors = [".invoice-line-product", ".invoice-line-quantity-group", ".invoice-line-price", ".invoice-scan-review", ".invoice-line-total"];
    const fields = selectors.map((selector) => line.querySelector<HTMLElement>(selector)!.getBoundingClientRect());
    return {
      fieldsAreFullWidth: fields.every((field) => field.width >= card.width - 30),
      fieldsAreStacked: fields.every((field, index) => index === 0 || field.top >= fields[index - 1].bottom - 1),
    };
  });
  expect(mobileCardLayout).toEqual({ fieldsAreFullWidth: true, fieldsAreStacked: true });
  await page.locator("[data-invoice-line='0']").screenshot({ path: "test-results/invoice-card-grid-mobile-final.png" });
  expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(1);
  await page.getByLabel("عنوان فاکتور").fill("فروش آزمایشی");
  await page.getByLabel("تعداد ردیف 1").fill("2");
  await expect(page.getByLabel("قیمت ردیف 1")).toHaveValue("900");
  await page.getByRole("button", { name: "بررسی و ثبت نهایی" }).click();
  await expect(page.getByRole("heading", { name: "تأیید ثبت فاکتور" })).toBeVisible();
  const confirmDialog = page.getByRole("alertdialog", { name: "تأیید ثبت فاکتور" });
  await expect(confirmDialog.getByText("جمع کل فاکتور")).toBeVisible();
  await expect(confirmDialog.getByText("تعداد ردیف‌ها")).toBeVisible();
  await expect(confirmDialog.getByText("اثر موجودی")).toBeVisible();
  await expect(confirmDialog).not.toContainText("کالای تست");
  const confirmLayout = await confirmDialog.evaluate((dialog) => {
    const box = dialog.getBoundingClientRect();
    const labels = [...dialog.querySelectorAll<HTMLElement>(".invoice-confirm-stat dt, .invoice-confirm-meta dt")];
    return {
      fitsViewport: box.left >= -1 && box.right <= window.innerWidth + 1,
      labelsStayOnOneLine: labels.every((label) => label.getBoundingClientRect().height <= parseFloat(getComputedStyle(label).lineHeight) * 1.5),
      noHorizontalOverflow: dialog.scrollWidth <= dialog.clientWidth + 1,
    };
  });
  expect(confirmLayout).toEqual({ fitsViewport: true, labelsStayOnOneLine: true, noHorizontalOverflow: true });
  await confirmDialog.screenshot({ path: "test-results/invoice-confirm-summary-mobile.png" });
  await page.getByRole("button", { name: "تأیید و ثبت" }).click();
  await expect(page.getByRole("heading", { name: "فاکتور ثبت شد" })).toBeVisible();
  const successDialog = page.getByRole("dialog", { name: "فاکتور ثبت شد" });
  const successActionStyles = await successDialog.locator(".invoice-success-action").evaluateAll((buttons) => buttons.map((button) => ({
    color: getComputedStyle(button).color,
    background: getComputedStyle(button).backgroundColor,
  })));
  expect(new Set(successActionStyles.map((style) => style.color)).size).toBeGreaterThanOrEqual(4);
  expect(successActionStyles.every((style) => style.background !== "rgba(0, 0, 0, 0)")).toBe(true);
  const closeStyle = await successDialog.getByRole("button", { name: "بستن" }).evaluate((button) => ({
    width: button.getBoundingClientRect().width,
    color: getComputedStyle(button).color,
    background: getComputedStyle(button).backgroundColor,
    border: getComputedStyle(button).borderColor,
  }));
  expect(closeStyle.width).toBeGreaterThanOrEqual(136);
  expect(closeStyle.color).toMatch(/rgb\((?:1\d\d|2\d\d),/);
  expect(closeStyle.background).not.toBe("rgba(0, 0, 0, 0)");
  expect(closeStyle.border).not.toBe("rgba(0, 0, 0, 0)");
  const state = await page.evaluate(async () => {
    const request = indexedDB.open("tanzim-db-v2");
    const database = await new Promise<IDBDatabase>((resolve, reject) => { request.onsuccess = () => resolve(request.result); request.onerror = () => reject(request.error); });
    const read = (store: string) => new Promise<unknown[]>((resolve, reject) => { const tx = database.transaction(store); const value = tx.objectStore(store).getAll(); value.onsuccess = () => resolve(value.result); value.onerror = () => reject(value.error); });
    const [products, invoices] = await Promise.all([read("inventoryItems"), read("invoices")]); database.close();
    return { products, invoices };
  });
  expect(state.products).toEqual(expect.arrayContaining([expect.objectContaining({ id: 501, quantity: 3, sale_price: 900, purchase_price: 600 })]));
  expect(state.invoices).toHaveLength(1);
  expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(1);
});

test("hardware scan selects without changing stock and exports a real offline Persian PDF", async ({ page, context }) => {
  await seed(page);
  await page.getByRole("button", { name: "ویرایش" }).click();
  await expect(page.getByLabel("کد بارکد")).toBeVisible();
  await expect(page.locator("#invoice-date")).toHaveValue(/^[۰-۹]{4}\/[۰-۹]{2}\/[۰-۹]{2}$/);
  await page.locator("#invoice-date").fill("۱۴۰۴/۱۲/۲۹");
  const before = await page.evaluate(async () => {
    const database = await new Promise<IDBDatabase>((resolve, reject) => { const request = indexedDB.open("tanzim-db-v2"); request.onsuccess = () => resolve(request.result); request.onerror = () => reject(request.error); });
    const count = (store: string) => new Promise<number>((resolve, reject) => { const request = database.transaction(store).objectStore(store).count(); request.onsuccess = () => resolve(request.result); request.onerror = () => reject(request.error); });
    const values = await Promise.all([count("inventoryMovements"), count("invoices"), count("syncQueue")]); database.close(); return values;
  });
  await page.getByLabel("کد بارکد").fill("6260000501");
  await page.getByLabel("کد بارکد").press("Enter");
  await expect(page.getByRole("button", { name: "محصول ردیف 1", exact: true })).toContainText("کالای تست");
  await expect(page.getByLabel("قیمت ردیف 1")).toHaveValue("900");
  await page.getByLabel("کد بارکد").fill("6260000501");
  await page.getByLabel("کد بارکد").press("Enter");
  await expect(page.getByLabel("تعداد ردیف 1")).toHaveValue("2");
  const afterScan = await page.evaluate(async () => {
    const database = await new Promise<IDBDatabase>((resolve, reject) => { const request = indexedDB.open("tanzim-db-v2"); request.onsuccess = () => resolve(request.result); request.onerror = () => reject(request.error); });
    const count = (store: string) => new Promise<number>((resolve, reject) => { const request = database.transaction(store).objectStore(store).count(); request.onsuccess = () => resolve(request.result); request.onerror = () => reject(request.error); });
    const values = await Promise.all([count("inventoryMovements"), count("invoices"), count("syncQueue")]); database.close(); return values;
  });
  expect(afterScan).toEqual(before);
  await page.getByLabel("عنوان فاکتور").fill("فروش بارکدی");
  await page.getByRole("button", { name: "بررسی و ثبت نهایی" }).click();
  await page.getByRole("button", { name: "تأیید و ثبت" }).click();
  await expect(page.getByRole("heading", { name: "فاکتور ثبت شد" })).toBeVisible();
  const savedInvoice = await page.evaluate(async () => {
    const database = await new Promise<IDBDatabase>((resolve, reject) => { const request = indexedDB.open("tanzim-db-v2"); request.onsuccess = () => resolve(request.result); request.onerror = () => reject(request.error); });
    const rows = await new Promise<Array<{ invoice_date?: string; invoice_number?: string }>>((resolve, reject) => { const request = database.transaction("invoices").objectStore("invoices").getAll(); request.onsuccess = () => resolve(request.result); request.onerror = () => reject(request.error); });
    database.close(); return rows;
  });
  expect(savedInvoice).toEqual([expect.objectContaining({ invoice_date: "2026-03-20", invoice_number: "1404-ف-0001" })]);
  await context.setOffline(true);
  const downloadPromise = page.waitForEvent("download");
  await page.getByRole("button", { name: "PDF", exact: true }).click();
  const download = await downloadPromise;
  expect(download.suggestedFilename()).toMatch(/^invoice-.*\.pdf$/);
  const path = await download.path();
  const bytes = await import("node:fs/promises").then((fs) => fs.readFile(path!));
  expect(bytes.subarray(0, 8).toString()).toBe("%PDF-1.4");
  expect(bytes.toString("latin1").match(/\/Type \/Page\b/g)?.length).toBeGreaterThanOrEqual(1);
  await page.getByRole("button", { name: "ارسال PDF", exact: true }).click();
  await expect(page.getByRole("heading", { name: "فاکتور ثبت شد" })).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(1);
});

test("cancelled purchase snapshot produces a multipage PDF without current product data", async ({ page, context }) => {
  const lines = Array.from({ length: 44 }, (_, index) => ({ id: index + 1, product_id: 9000 + index, product_name: `نام تاریخی بسیار بلند کالای خریداری‌شده ردیف ${index + 1} که دیگر در فهرست جاری وجود ندارد`, quantity: index + 1, unit: "عدد", pack_size: null, base_quantity: index + 1, unit_price: 1234567, line_total: (index + 1) * 1234567, before_quantity: 0, after_quantity: index + 1 }));
  await seed(page, [{ id: 999, invoice_type: "purchase", title: "خرید چندصفحه‌ای باطل‌شده", counterparty: "تأمین‌کننده تاریخی", status: "cancelled", total_amount: lines.reduce((sum, line) => sum + line.line_total, 0), actor_user_id: owner.id, actor_membership_id: owner.membership_id, post_operation_id: "snapshot-reference", cancel_operation_id: "cancel-reference", posted_at: now, cancelled_at: now, lines }]);
  await page.getByRole("tab", { name: "فاکتورهای ثبت‌شده" }).click();
  await expect(page.getByText("خرید چندصفحه‌ای باطل‌شده", { exact: true })).toBeVisible(); await context.setOffline(true);
  const card = page.getByText("خرید چندصفحه‌ای باطل‌شده", { exact: true }).locator("xpath=ancestor::*[contains(@class,'invoice-history-card')]");
  const downloadPromise = page.waitForEvent("download"); await card.getByRole("button", { name: "دریافت PDF" }).click();
  const path = await (await downloadPromise).path(); const bytes = await import("node:fs/promises").then((fs) => fs.readFile(path!));
  expect(bytes.toString("latin1").match(/\/Type \/Page\b/g)?.length).toBeGreaterThan(1);
});

test("dashboard reports only confirmed invoice snapshots and states coverage", async ({ page }) => {
  await seed(page, [
    { id: 301, invoice_type: "purchase", title: "خرید قطعی", counterparty: null, status: "posted", total_amount: 0, actor_user_id: owner.id, actor_membership_id: owner.membership_id, post_operation_id: "purchase-301", posted_at: now, lines: [] },
    { id: 302, invoice_type: "sale", title: "فروش قطعی", counterparty: null, status: "posted", total_amount: 1250, actor_user_id: owner.id, actor_membership_id: owner.membership_id, post_operation_id: "sale-302", posted_at: now, lines: [] },
    { id: 303, invoice_type: "sale", title: "فروش باطل", counterparty: null, status: "cancelled", total_amount: 9000, actor_user_id: owner.id, actor_membership_id: owner.membership_id, post_operation_id: "sale-303", posted_at: now, cancelled_at: now, lines: [] },
  ]);
  await page.goto("/dashboard/reports");

  await expect(page.getByRole("heading", { name: "گزارش خرید و فروش", level: 1 })).toBeVisible();
  await expect(page.getByText(/پوشش کامل آخرین بار/)).toBeVisible();
  const sevenDays = page.getByRole("heading", { name: "۷ روز اخیر", level: 2 }).locator("xpath=ancestor::section");
  await expect(sevenDays.getByText("۰ تومان", { exact: true })).toBeVisible();
  await expect(sevenDays.getByText("۱٬۲۵۰ تومان", { exact: true })).toBeVisible();
  await expect(sevenDays.getByText("۹٬۰۰۰ تومان", { exact: true })).not.toBeVisible();
  await expect(page.getByText(/وجه وصول‌شده نیست/)).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(1);

  for (const [appearance, size] of [["light", "compact"], ["dark", "large"]] as const) {
    await page.evaluate(({ appearance, size }) => {
      localStorage.setItem("inventory-appearance", appearance);
      localStorage.setItem("inventory-display-size", size);
    }, { appearance, size });
    await page.reload();
    await expect(page.locator("html")).toHaveAttribute("data-appearance", appearance);
    await expect(page.locator("html")).toHaveAttribute("data-display-size", size);
    await expect(page.getByRole("heading", { name: "گزارش خرید و فروش", level: 1 })).toBeVisible();
    await page.getByRole("heading", { name: "۳۰ روز اخیر", level: 2 }).scrollIntoViewIfNeeded();
    expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(1);
  }
});

test("receipt review creates an unknown purchase item once and only posts quantity after conversion", async ({ page }) => {
  await seed(page);
  await page.getByRole("button", { name: "ویرایش" }).click();
  await page.route("**/api/invoices/ocr", route => json(route, { invoice_no: "42", lines: [
    { name_raw: "قطعه جدید", quantity: 3, unit_price: 25, matched_product_id: null },
  ] }));
  await page.getByRole("button", { name: "خرید", exact: true }).click();
  await page.getByRole("button", { name: "اسکن فاکتور یا رسید" }).click();
  await page.getByLabel("عکس فاکتور").setInputFiles({ name: "receipt.png", mimeType: "image/png", buffer: Buffer.from("synthetic") });
  await page.getByRole("button", { name: "ارسال و خواندن" }).click();
  await page.getByRole("button", { name: "افزودن ردیف‌های انتخاب‌شده" }).click();
  await expect(page.getByLabel("قیمت ردیف 1")).toHaveValue("25");
  await page.getByRole("button", { name: "بایگانی محلی بدون تغییر موجودی" }).click();
  await expect(page.getByRole("heading", { name: "فاکتور روی دستگاه بایگانی شد" })).toBeVisible();
  await page.getByRole("button", { name: "بستن", exact: true }).click();
  await page.getByRole("button", { name: "بازبینی برای اعمال موجودی" }).click();
  await page.getByRole("button", { name: "تأیید ساخت کالا با موجودی صفر" }).click();
  await expect(page.getByRole("button", { name: "محصول ردیف 1", exact: true })).not.toContainText("انتخاب محصول");
  await page.getByRole("button", { name: "بررسی و ثبت نهایی" }).click();
  await page.getByRole("button", { name: "تأیید و ثبت" }).click();
  await expect(page.getByRole("heading", { name: "فاکتور ثبت شد" })).toBeVisible();
  expect(await storedInvoiceCount(page)).toBe(1);
});

test("quick actions survive navigation and the device PIN protects a reopened session", async ({ page }) => {
  await seed(page);
  await page.getByRole("button", { name: "عملیات سریع" }).click();
  await expect(page.getByRole("button", { name: "ثبت محصول", exact: true })).toBeVisible();
  await page.getByRole("button", { name: "بستن", exact: true }).click();
  await page.getByRole("link", { name: "محصولات" }).last().click();
  await expect(page.getByRole("textbox", { name: "جستجوی محصول" })).toBeVisible();
  await page.getByRole("button", { name: "عملیات سریع" }).click();
  await page.getByRole("button", { name: "ثبت فاکتور", exact: true }).click();
  await expect(page).toHaveURL(/tools\/invoices/);
  await page.goto("/setting/security");
  await page.getByLabel("رمز شش‌رقمی", {exact: true}).fill("123456");
  await page.getByLabel("تکرار رمز", {exact: true}).fill("123456");
  await page.getByRole("button", {name: "ذخیرهٔ رمز دستگاه"}).click();
  await expect(page.getByRole("dialog")).toBeVisible();
  await page.reload();
  await page.getByLabel("رمز دستگاه", {exact: true}).fill("123456");
  await page.getByRole("button", {name: "ورود به برنامه"}).click();
  await expect(page.getByRole("dialog")).not.toBeVisible();
});

test("invoice form shows field-level validation for required and invalid values with focus and warnings", async ({ page }, testInfo) => {
  const mobile = testInfo.project.name.includes("mobile");
  await page.setViewportSize({ width: mobile ? 390 : 1384, height: mobile ? 844 : 900 });
  await seed(page, [], true, "کالای تست", true);

  const submit = page.getByRole("button", { name: "بررسی و ثبت نهایی" });
  const title = page.locator("#invoice-title");
  const validationNote = page.locator("#invoice-validation-summary");
  const normalTitleBorder = await title.evaluate((element) => getComputedStyle(element).borderColor);
  const card = page.locator("[data-invoice-line='0']");
  const expectMessagesInsideCard = async () => {
    const layout = await card.evaluate((line) => {
      const cardBox = line.getBoundingClientRect();
      return {
        messages: Array.from(line.querySelectorAll<HTMLElement>(".field-message")).map((message) => {
          const box = message.getBoundingClientRect();
          return {
            inside: box.left >= cardBox.left - 1 && box.right <= cardBox.right + 1 && box.bottom <= cardBox.bottom + 1,
            fits: message.scrollWidth <= message.clientWidth + 1,
          };
        }),
        pageOverflow: document.documentElement.scrollWidth - document.documentElement.clientWidth,
      };
    });
    expect(layout.messages.length).toBeGreaterThan(0);
    expect(layout.messages.every((message) => message.inside && message.fits)).toBe(true);
    expect(layout.pageOverflow).toBeLessThanOrEqual(1);
  };

  // Submitting the empty form marks the title invalid, focuses it and never opens the review dialog.
  await submit.click();
  await expect(title).toHaveAttribute("aria-invalid", "true");
  await expect(title).toHaveAttribute("aria-describedby", "invoice-title-error");
  await expect(title).toBeFocused();
  const titleError = page.locator("#invoice-title-error");
  await expect(titleError).toBeVisible();
  await expect(titleError).toHaveText("عنوان فاکتور را وارد کنید.");
  await expect(titleError).toHaveAttribute("role", "alert");
  await expect(titleError).toHaveAttribute("data-error-notice", "true");
  expect(await title.evaluate((element) => getComputedStyle(element).borderColor)).not.toBe(normalTitleBorder);
  await expect(validationNote).toBeVisible();
  await expect(validationNote).toContainText("۲ مورد برای اصلاح لازم است");
  await expect(validationNote).toContainText("عنوان فاکتور");
  await expect(page.getByRole("heading", { name: "تأیید ثبت فاکتور" })).toHaveCount(0);

  // Typing a title clears the field error and leaves only the empty-lines issue.
  await title.fill("فروش آزمایشی");
  await expect(title).not.toHaveAttribute("aria-invalid", "true");
  await expect(titleError).toHaveCount(0);
  await expect(validationNote).toContainText("۱ مورد برای اصلاح لازم است");
  await expect(validationNote).toContainText("ردیف‌های فاکتور");

  // Submitting with no lines focuses the add-product action.
  await submit.click();
  const addFirst = page.locator("#invoice-add-first-product");
  await expect(addFirst).toBeFocused();
  await expect(validationNote).toContainText("حداقل یک ردیف کالا به فاکتور اضافه کنید.");

  await addFirst.click();
  await page.getByRole("option", { name: /کالای تست/ }).click();
  await page.getByRole("button", { name: "تأیید ۱ محصول" }).click();
  await expect(page.locator(".invoice-simple-row[data-simple-line='0']")).toContainText("کالای تست");
  await expect(validationNote).toHaveCount(0);

  // The edit view shows inline errors for touched invalid line fields.
  await page.getByRole("button", { name: "ویرایش" }).click();
  const quantity = page.locator("#invoice-line-0-quantity");
  const price = page.locator("#invoice-line-0-price");
  await expect(quantity).toHaveValue("1");
  await expect(price).toHaveValue("900");
  await quantity.fill("0");
  await quantity.blur();
  await expect(quantity).toHaveAttribute("aria-invalid", "true");
  const quantityError = page.locator("#invoice-line-0-quantity-error");
  await expect(quantityError).toHaveText("تعداد باید عدد صحیح مثبت باشد.");
  await expect(quantityError).toHaveAttribute("role", "alert");
  await expect(card).toHaveAttribute("data-invalid", "true");
  await expectMessagesInsideCard();
  await quantity.fill("2");
  await expect(quantity).not.toHaveAttribute("aria-invalid", "true");
  await expect(quantityError).toHaveCount(0);
  await expect(card).not.toHaveAttribute("data-invalid", "true");

  // Price errors turn into non-blocking amber warnings (zero price, then below cost).
  await price.fill("");
  await price.blur();
  await expect(price).toHaveAttribute("aria-invalid", "true");
  await expect(page.locator("#invoice-line-0-price-error")).toHaveText("قیمت هر واحد را وارد کنید.");
  await price.fill("900");
  const normalPriceBorder = await price.evaluate((element) => getComputedStyle(element).borderColor);
  await price.fill("0");
  await expect(price).not.toHaveAttribute("aria-invalid", "true");
  await expect(page.locator("#invoice-line-0-price-error")).toHaveCount(0);
  const priceWarning = page.locator("#invoice-line-0-price-warning");
  await expect(priceWarning).toHaveText("قیمت این ردیف صفر است.");
  await expect(priceWarning).toHaveAttribute("data-variant", "warning");
  await expect(priceWarning).toHaveAttribute("data-warning-notice", "true");
  await expect(priceWarning).toHaveAttribute("role", "status");
  await expect(price).toHaveAttribute("data-field-warning", "true");
  await price.fill("500");
  await expect(priceWarning).toHaveText("قیمت فروش کمتر از قیمت خرید است");
  expect(await price.evaluate((element) => getComputedStyle(element).borderColor)).not.toBe(normalPriceBorder);
  await expectMessagesInsideCard();

  // A sale quantity above current stock is a warning, not a blocking error.
  await price.fill("900");
  await expect(priceWarning).toHaveCount(0);
  await expect(price).not.toHaveAttribute("data-field-warning", "true");
  await quantity.fill("6");
  const stockWarning = page.locator("#invoice-line-0-quantity-warning");
  await expect(stockWarning).toBeVisible();
  await expect(stockWarning).toContainText("موجودی کالا کافی نیست");
  await expect(quantity).toHaveAttribute("data-field-warning", "true");
  await expect(quantity).not.toHaveAttribute("aria-invalid", "true");
  await quantity.fill("2");
  await expect(stockWarning).toHaveCount(0);

  // The Jalali date field reports invalid and empty values with its own message.
  const date = page.locator("#invoice-date");
  await date.fill("۱۴۰۳/۱۳/۰۱");
  await expect(date).toHaveAttribute("aria-invalid", "true");
  const dateError = page.locator("#invoice-date-error");
  await expect(dateError).toHaveText("تاریخ را به شکل ۱۴۰۳/۱۲/۰۱ وارد کنید.");
  await date.fill("");
  await expect(dateError).toHaveText("تاریخ فاکتور را وارد کنید.");
  await date.fill("۱۴۰۴/۱۲/۲۹");
  await expect(date).not.toHaveAttribute("aria-invalid", "true");
  await expect(dateError).toHaveCount(0);

  // Submitting from the simple view with an invalid line switches to edit and focuses the first invalid field.
  await price.fill("");
  await page.getByRole("button", { name: "نمایش ساده" }).click();
  await expect(page.getByRole("button", { name: "ویرایش" })).toHaveAttribute("aria-pressed", "true");
  await expect(card).toHaveCount(0);
  await submit.click();
  await expect(page.locator("#invoice-line-0-price")).toBeVisible();
  await expect(price).toHaveAttribute("aria-invalid", "true");
  await expect(price).toBeFocused();
  await expect(page.locator("#invoice-line-0-price-error")).toBeVisible();
  await expect(validationNote).toContainText("ردیف ۱ · قیمت هر واحد");
  await price.fill("900");
  await expect(validationNote).toHaveCount(0);

  // A valid form still opens the confirmation dialog and posts.
  await submit.click();
  await expect(page.getByRole("heading", { name: "تأیید ثبت فاکتور" })).toBeVisible();
  await expect(page.getByRole("button", { name: "تأیید و ثبت" })).toBeEnabled();
  await page.getByRole("button", { name: "تأیید و ثبت" }).click();
  await expect(page.getByRole("heading", { name: "فاکتور ثبت شد" })).toBeVisible();
  await expect(page.getByRole("heading", { name: "تأیید ثبت فاکتور" })).toHaveCount(0);
});

test("invoice draft and archive actions surface validation errors instead of outputting", async ({ page }) => {
  await page.setViewportSize({ width: 1384, height: 900 });
  await seed(page, [], true, "کالای تست", false);

  let downloads = 0;
  page.on("download", () => { downloads += 1; });
  const title = page.locator("#invoice-title");
  const validationNote = page.locator("#invoice-validation-summary");

  // The PDF draft action is available in the summary card on every screen size.
  await page.getByRole("button", { name: "دانلود PDF" }).click();
  await expect(title).toHaveAttribute("aria-invalid", "true");
  await expect(title).toBeFocused();
  await expect(page.locator("#invoice-title-error")).toBeVisible();
  await expect(validationNote).toBeVisible();
  await expect(validationNote).toContainText("۲ مورد برای اصلاح لازم است");
  await expect(page.locator(".invoice-editor")).toBeVisible();
  await page.waitForTimeout(250);
  expect(downloads).toBe(0);

  await title.fill("بایگانی آزمایشی");
  await page.getByRole("button", { name: "بایگانی محلی بدون تغییر موجودی" }).click();
  await expect(page.locator("#invoice-add-first-product")).toBeFocused();
  await expect(page.locator("#invoice-title-error")).toHaveCount(0);
  await expect(validationNote).toContainText("۱ مورد برای اصلاح لازم است");
  await expect(validationNote).toContainText("حداقل یک ردیف کالا به فاکتور اضافه کنید.");
  await expect(page.getByRole("heading", { name: "فاکتور ثبت شد" })).toHaveCount(0);
  await expect(page.getByRole("heading", { name: "فاکتور روی دستگاه بایگانی شد" })).toHaveCount(0);
  expect(downloads).toBe(0);
});

test("switching an invoice line from unit to pack scales the price and line total", async ({ page }) => {
  await page.setViewportSize({ width: 1366, height: 900 });
  await seed(page, [], true, "کالای بسته‌ای", false, 6);
  await page.getByRole("button", { name: "ویرایش" }).click();
  await page.locator(".invoice-products-empty").getByRole("button", { name: "افزودن محصول" }).click();
  await page.getByRole("option", { name: /کالای بسته‌ای/ }).click();
  await page.getByRole("button", { name: "تأیید ۱ محصول" }).click();
  const line = page.locator("[data-invoice-line='0']");
  const totalText = async () => ((await line.locator(".invoice-line-total strong").textContent()) ?? "")
    .replace(/[۰-۹]/g, (digit) => String("۰۱۲۳۴۵۶۷۸۹".indexOf(digit)))
    .replace(/[٬,]/g, ",");
  await expect(page.getByLabel("قیمت ردیف 1")).toHaveValue("900");
  expect(await totalText()).toMatch(/^900\s/);

  await page.locator("#invoice-line-0-unit").click();
  await page.getByRole("option", { name: "بسته", exact: true }).click();
  await expect(page.getByLabel("قیمت ردیف 1")).toHaveValue("5,400");
  expect(await totalText()).toMatch(/^5,400\s/);

  await page.getByLabel("تعداد ردیف 1").fill("2");
  expect(await totalText()).toMatch(/^10,800\s/);

  await page.locator("#invoice-line-0-unit").click();
  await page.getByRole("option", { name: "عدد", exact: true }).click();
  await expect(page.getByLabel("قیمت ردیف 1")).toHaveValue("900");
  expect(await totalText()).toMatch(/^1,800\s/);
});
