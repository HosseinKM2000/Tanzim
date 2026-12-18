import { expect, test, type Page } from "@playwright/test";

const user = {
  id: 7405, store_id: 7415, membership_id: 7425, industry_id: 1, username: "qa-camera",
  first_name: "QA", last_name: "Camera", is_active: true, is_store_owner: true, role: "USER",
  plan: "pro", store_operating_mode: "solo", store_policy_version: 1,
};
const image = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jP+8AAAAASUVORK5CYII=", "base64");

async function stock(page: Page) {
  return page.evaluate(async () => {
    const request = indexedDB.open("tanzim-db-v2");
    const database = await new Promise<IDBDatabase>((resolve, reject) => {
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
    const transaction = database.transaction(["inventoryItems", "invoices"], "readonly");
    const get = <T,>(query: IDBRequest<T>) => new Promise<T>((resolve, reject) => {
      query.onsuccess = () => resolve(query.result);
      query.onerror = () => reject(query.error);
    });
    try {
      const [product, invoices] = await Promise.all([
        get(transaction.objectStore("inventoryItems").get("7405:7415:501")),
        get(transaction.objectStore("invoices").count()),
      ]);
      return { quantity: product?.quantity, purchasePrice: product?.purchase_price, invoices };
    } finally { database.close(); }
  });
}

test("camera import uses the product OCR endpoint and applies stock without creating invoices", async ({ page }) => {
  const now = new Date().toISOString();
  const entitlement = {
    user_id: user.id, store_id: user.store_id, plan: "pro", label: "Pro", status: "active", account_status: "active",
    started_at: null, expires_at: null, synced_at: now, server_time: now,
    capabilities: { "inventory.read": true, "inventory.write": true, "import.xlsx": true, sync: false }, limits: { inventory_items: 100 },
  };
  await page.addInitScript(({ user, entitlement, now }) => {
    localStorage.setItem("access_token", JSON.stringify("synthetic-camera-token"));
    localStorage.setItem("inventory-last-user", JSON.stringify(user));
    localStorage.setItem(`inventory-entitlement-v2:${user.id}:${user.store_id}`, JSON.stringify({
      ...entitlement, verified_at: now, captured_at_ms: Date.now(), last_observed_at_ms: Date.now(),
    }));
  }, { user, entitlement, now });
  let ocrRequests = 0;
  let failNextOcr = true;
  await page.route(url => url.pathname.startsWith("/api/"), async (route) => {
    switch (new URL(route.request().url()).pathname) {
      case "/api/auth/me": return route.fulfill({ json: user });
      case "/api/health": return route.fulfill({ json: { status: "ok", database: "connected" } });
      case "/api/plans/current": return route.fulfill({ json: entitlement });
      case "/api/imports/ocr":
        ocrRequests += 1;
        expect(route.request().postDataJSON().image_base64).toMatch(/^data:image\//);
        if (failNextOcr) {
          failNextOcr = false;
          return route.fulfill({ status: 422, json: { detail: "تصویر خوانده نشد؛ تصویر واضح‌تری انتخاب کنید." } });
        }
        return route.fulfill({ json: { quality: { ok: true }, lines: [{ name_raw: "کالای آزمایشی", quantity: 2, unit_price: 70, matched_product_id: 501 }] } });
      default: return route.fulfill({ status: 404, json: { detail: "Not Found" } });
    }
  });
  await page.goto("/tools/import?method=camera");
  await expect(page.getByRole("tab", { name: "اسکن با دوربین" })).toHaveAttribute("aria-selected", "true");
  await expect(page.getByLabel("تصویر دوربین")).toHaveAttribute("capture", "environment");
  await expect(page.getByLabel("فایل تصویر")).not.toHaveAttribute("capture");
  await page.evaluate(async ({ user, now }) => {
    const { inventoryRepository } = await import("/src/features/app/inventory/services/inventory.repository.ts" as string);
    const { createProductInitialValues } = await import("/src/features/app/inventory/form/product-form.initial.ts" as string);
    const initial = createProductInitialValues();
    await inventoryRepository.save({ ...initial, id: 501, custom_label: "کالای آزمایشی", quantity: 5,
      purchase_price: 50, sale_price: 100, is_hidden: false, created_at: now, updated_at: now,
      catalog_product_id: 501, catalog_product: { ...initial.catalog_product, name: "کالای آزمایشی", industry_id: user.industry_id } });
  }, { user, now });

  await page.getByLabel("فایل تصویر").setInputFiles({ name: "unreadable.png", mimeType: "image/png", buffer: image });
  await page.getByRole("button", { name: "خواندن تصویر" }).click();
  const extractionError = page.locator('.rt-CalloutRoot[data-accent-color="red"]').filter({ hasText: "تصویر خوانده نشد" });
  await expect(extractionError).toBeVisible();
  await expect(extractionError).toBeInViewport();
  await expect(page.locator("[data-sonner-toast]").filter({ hasText: "تصویر خوانده نشد" })).toBeVisible();

  const apply = async (direction: "increase" | "decrease") => {
    await page.getByLabel("فایل تصویر").setInputFiles({ name: `${direction}.png`, mimeType: "image/png", buffer: image });
    await page.getByRole("button", { name: "خواندن تصویر" }).click();
    await expect(page.getByLabel("تعداد ردیف 1")).toHaveValue("2");
    await expect(page.getByLabel("قیمت فروش ردیف 1")).toHaveValue("");
    await page.getByLabel("تغییر موجودی").selectOption(direction);
    const checkbox = page.getByRole("checkbox", { name: "به‌روزرسانی قیمت کالاهای موجود" });
    await checkbox.setChecked(direction === "decrease");
    expect(await stock(page)).toMatchObject({ quantity: direction === "increase" ? 5 : 7, invoices: 0 });
    await page.getByRole("button", { name: "بررسی و اعمال در موجودی" }).click();
    const scrollBeforeCommit = await page.evaluate(() => window.scrollY);
    await page.getByRole("button", { name: "اعمال موجودی", exact: true }).click();
    await expect(page.getByRole("progressbar", { name: "پیشرفت افزودن محصولات" })).toBeVisible();
    await expect(page.getByText("ردیف در موجودی ثبت شد")).toBeVisible();
    await expect.poll(() => page.evaluate(() => window.scrollY)).toBe(scrollBeforeCommit);
    await expect(page.getByRole("button", { name: "بررسی و اعمال در موجودی" })).toBeDisabled();
  };

  await apply("increase");
  expect(await stock(page)).toEqual({ quantity: 7, purchasePrice: 50, invoices: 0 });
  await apply("decrease");
  expect(await stock(page)).toEqual({ quantity: 5, purchasePrice: 70, invoices: 0 });
  expect(ocrRequests).toBe(3);
  await page.getByRole("tab", { name: "فایل اکسل" }).click();
  await expect(page.getByRole("tab", { name: "فایل اکسل" })).toHaveAttribute("aria-selected", "true");
  await page.getByRole("button", { name: "عملیات سریع", exact: true }).click();
  await page.getByRole("button", { name: "ورود با دوربین" }).click();
  await expect(page.getByRole("tab", { name: "اسکن با دوربین" })).toHaveAttribute("aria-selected", "true");
});
