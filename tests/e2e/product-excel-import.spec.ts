import { expect, test } from "@playwright/test";
import { workbookToBytes } from "@office-kit/xlsx/io";
import { addWorksheet, createWorkbook } from "@office-kit/xlsx/workbook";
import { setCell } from "@office-kit/xlsx/worksheet";

const user = {
  id: 7505, store_id: 7515, membership_id: 7525, industry_id: 1, username: "qa-excel",
  first_name: "QA", last_name: "Excel", is_active: true, is_store_owner: true, role: "USER",
  plan: "pro", store_operating_mode: "solo", store_policy_version: 1,
};

async function workbook() {
  const book = createWorkbook();
  const sheet = addWorksheet(book, "محصولات");
  ["نام محصول", "تعداد", "قیمت فروش", "قیمت خرید", "توضیحات", "یادداشت", "بارکد اصلی"].forEach((header, index) => setCell(sheet, 1, index + 1, header));
  for (let row = 2; row <= 5; row += 1) {
    setCell(sheet, row, 1, `کالای اکسل ${row}`);
    setCell(sheet, row, 2, row);
    setCell(sheet, row, 3, row * 10_000);
  }
  return Buffer.from(await workbookToBytes(book));
}

test("Excel import keeps the review in place and exposes stable product progress", async ({ page }) => {
  const now = new Date().toISOString();
  const entitlement = {
    user_id: user.id, store_id: user.store_id, plan: "pro", label: "Pro", status: "active", account_status: "active",
    started_at: null, expires_at: null, synced_at: now, server_time: now,
    capabilities: { "inventory.read": true, "inventory.write": true, "import.xlsx": true, sync: false },
    limits: { inventory_items: 100, import_rows_per_file: 100 },
  };
  await page.addInitScript(({ storedUser, storedEntitlement, capturedAt }) => {
    localStorage.setItem("access_token", JSON.stringify("synthetic-excel-token"));
    localStorage.setItem("inventory-last-user", JSON.stringify(storedUser));
    localStorage.setItem(`inventory-entitlement-v2:${storedUser.id}:${storedUser.store_id}`, JSON.stringify({
      ...storedEntitlement, verified_at: capturedAt, captured_at_ms: Date.now(), last_observed_at_ms: Date.now(),
    }));
  }, { storedUser: user, storedEntitlement: entitlement, capturedAt: now });
  await page.route(url => url.pathname.startsWith("/api/"), route => {
    const path = new URL(route.request().url()).pathname;
    if (path === "/api/auth/me") return route.fulfill({ json: user });
    if (path === "/api/health") return route.fulfill({ json: { status: "ok", database: "connected" } });
    if (path === "/api/plans/current") return route.fulfill({ json: entitlement });
    return route.fulfill({ status: 404, json: { detail: "Not Found" } });
  });

  await page.goto("/tools/import?method=excel");
  await expect(page.getByRole("button", { name: "دریافت الگوی اکسل" })).toBeVisible();
  await page.getByLabel("فایل اکسل محصولات").setInputFiles({
    name: "products.xlsx",
    mimeType: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    buffer: await workbook(),
  });
  await expect(page.getByText("پیش‌نمایش ۴ ردیف")).toBeVisible();
  const importButton = page.getByRole("button", { name: "ورود محصولات" });
  await importButton.scrollIntoViewIfNeeded();
  const scrollBeforeCommit = await page.evaluate(() => window.scrollY);
  await importButton.click();

  await expect(page.getByRole("progressbar", { name: "پیشرفت افزودن محصولات" })).toBeVisible();
  await expect(page.getByText("افزودن محصولات کامل شد")).toBeVisible();
  await expect(page.getByText("پیش‌نمایش ۴ ردیف")).toBeVisible();
  await expect.poll(() => page.evaluate(() => window.scrollY)).toBe(scrollBeforeCommit);
});
