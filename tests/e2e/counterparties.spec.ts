import { expect, test, type Page, type Route } from "@playwright/test";

const now = new Date().toISOString();
const owner = {
  id: 8701, first_name: "مالک", last_name: "آزمایشی", username: "counterparty-owner",
  email: null, phone: "09120008701", industry_id: 1, plan: "free", is_active: true,
  is_admin: false, role: "USER", is_system_admin: false, is_store_owner: true,
  store_id: 9701, membership_id: 10701, store_operating_mode: "solo", store_policy_version: 1,
  subscription_started_at: null, subscription_expires_at: null, created_at: now,
};

async function json(route: Route, body: unknown, status = 200) {
  await route.fulfill({ status, contentType: "application/json", body: JSON.stringify(body) });
}

async function openCounterparties(page: Page) {
  const records: Array<Record<string, unknown>> = [];
  await page.addInitScript(({ user, captured }) => {
    localStorage.setItem("access_token", JSON.stringify("counterparty-layout-token"));
    localStorage.setItem("inventory-last-user", JSON.stringify(user));
    localStorage.setItem(`inventory-entitlement-v2:${user.id}:${user.store_id}`, JSON.stringify({
      user_id: user.id, store_id: user.store_id, plan: "free", label: "Synthetic counterparties",
      status: "active", account_status: "active", started_at: null, expires_at: null,
      server_time: captured, synced_at: captured, verified_at: captured,
      captured_at_ms: Date.now(), last_observed_at_ms: Date.now(),
      capabilities: { "inventory.read": true, "invoices.purchase": true, "invoices.sale": true },
      limits: { inventory_items: null },
    }));
  }, { user: owner, captured: now });
  await page.route(url => url.pathname.startsWith("/api/"), async (route) => {
    const path = new URL(route.request().url()).pathname;
    if (path === "/api/health") return json(route, { status: "ok", database: "connected" });
    if (path === "/api/auth/me") return json(route, owner);
    if (path === "/api/plans/current") return json(route, {
      user_id: owner.id, store_id: owner.store_id, plan: "free", label: "Synthetic counterparties",
      status: "active", account_status: "active", started_at: null, expires_at: null,
      server_time: now, synced_at: now,
      capabilities: { "inventory.read": true, "invoices.purchase": true, "invoices.sale": true },
      limits: { inventory_items: null },
    });
    if (path === "/api/counterparties" && route.request().method() === "GET") return json(route, records);
    if (path === "/api/counterparties" && route.request().method() === "POST") {
      const input = route.request().postDataJSON();
      const created = { id: 51, ...input, created_at: now, updated_at: now };
      records.push(created);
      return json(route, created, 201);
    }
    const match = /^\/api\/counterparties\/(\d+)$/.exec(path);
    if (match && route.request().method() === "PATCH") {
      const index = records.findIndex((item) => item.id === Number(match[1]));
      records[index] = { ...records[index], ...route.request().postDataJSON(), updated_at: now };
      return json(route, records[index]);
    }
    if (match && route.request().method() === "DELETE") {
      const index = records.findIndex((item) => item.id === Number(match[1]));
      records.splice(index, 1);
      return route.fulfill({ status: 204 });
    }
    return json(route, { detail: "Not Found" }, 404);
  });
  const entitlementVerified = page.waitForResponse((response) =>
    new URL(response.url()).pathname === "/api/plans/current" && response.status() === 200,
  );
  await page.goto("/tools/counterparties");
  await entitlementVerified;
  await page.reload();
  return records;
}

test("counterparty workspace creates, edits, searches and deletes online records", async ({ page }) => {
  await openCounterparties(page);
  await expect(page.getByRole("heading", { name: "طرف‌حساب‌ها", level: 1 })).toBeVisible();
  await expect(page.locator(".counterparty-directory")).toBeVisible();

  const listTab = page.getByRole("tab", { name: "طرف‌حساب‌ها" });
  await expect(listTab).toHaveAttribute("aria-selected", "true");
  await page.getByRole("tab", { name: "افزودن", exact: true }).click();
  const form = page.getByRole("tabpanel", { name: "افزودن" });
  await expect(form).toBeVisible();
  await form.getByRole("button", { name: "مجموعه" }).click();
  const name = "فروشگاه سپهر qa-very-long-counterparty-name-1234567890";
  await page.getByLabel("نام طرف‌حساب").fill(name);
  await page.getByLabel("تلفن طرف‌حساب").fill("02112345678");
  await page.getByLabel("نشانی طرف‌حساب").fill("تهران، ساختمان آزمایشی، " + "A1".repeat(55));
  await form.getByRole("button", { name: "افزودن" }).click();
  await expect(listTab).toHaveAttribute("aria-selected", "true");
  await expect(page.getByText(name, { exact: true })).toBeVisible();
  if ((page.viewportSize()?.width ?? 0) <= 760) {
    await page.setViewportSize({ width: 320, height: 800 });
    const contained = await page.locator(".counterparty-card").evaluate(card => {
      const bounds = card.getBoundingClientRect();
      return [...card.querySelectorAll(".counterparty-card-title > .rt-Text, .counterparty-card-detail span, .counterparty-card-actions button")]
        .every(element => {
          const item = element.getBoundingClientRect();
          return item.left >= bounds.left - 1 && item.right <= bounds.right + 1 && element.scrollWidth <= element.clientWidth + 1;
        });
    });
    expect(contained).toBe(true);
  }

  await page.getByRole("button", { name: "فرد", exact: true }).click();
  await expect(page.getByText("موردی پیدا نشد")).toBeVisible();
  await page.getByRole("button", { name: "همه", exact: true }).click();

  await page.getByRole("button", { name: `ویرایش ${name}` }).click();
  const dialog = page.getByRole("dialog", { name: "ویرایش طرف‌حساب" });
  await expect(dialog).toBeVisible();
  if ((page.viewportSize()?.width ?? 0) <= 760) {
    const dialogBox = (await dialog.boundingBox())!;
    expect(Math.abs(dialogBox.width - page.viewportSize()!.width)).toBeLessThanOrEqual(1);
    await expect.poll(async () => {
      const box = (await dialog.boundingBox())!;
      return Math.abs(box.y + box.height - page.viewportSize()!.height);
    }).toBeLessThanOrEqual(1);
  }
  await dialog.getByLabel("نام طرف‌حساب").fill("فروشگاه سپهر نو");
  await page.getByRole("button", { name: "ذخیره تغییرات" }).click();
  await page.getByPlaceholder("جست‌وجوی نام یا تلفن").fill("سپهر نو");
  await expect(page.getByText("فروشگاه سپهر نو", { exact: true })).toBeVisible();

  await page.getByLabel("حذف فروشگاه سپهر نو").click();
  await page.getByRole("button", { name: "حذف", exact: true }).click();
  await expect(page.getByText("فروشگاه سپهر نو", { exact: true })).toHaveCount(0);
  expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(1);
});

test("phone contact picker prefills a single counterparty and waits for confirmation", async ({ page }) => {
  await page.addInitScript(() => {
    Object.defineProperty(navigator, "contacts", {
      value: {
        async select(fields: string[], options: { multiple: boolean }) {
          if (fields.join(",") !== "name,tel" || options.multiple) throw new Error("Unexpected contact fields");
          return [{ name: ["علی آزمایشی"], tel: ["+989121234567"] }];
        },
      },
    });
  });
  const records = await openCounterparties(page);
  await page.getByRole("tab", { name: "افزودن", exact: true }).click();
  await page.getByRole("button", { name: "انتخاب از مخاطبین" }).click();
  await expect(page.getByLabel("نام طرف‌حساب")).toHaveValue("علی آزمایشی");
  await expect(page.getByLabel("تلفن طرف‌حساب")).toHaveValue("+989121234567");
  expect(records).toHaveLength(0);
  await page.getByRole("tabpanel", { name: "افزودن" }).getByRole("button", { name: "افزودن" }).click();
  await expect(page.getByText("علی آزمایشی", { exact: true })).toBeVisible();
  expect(records[0]).toMatchObject({ name: "علی آزمایشی", phone: "+989121234567" });
});

test("a single vCard prefills the form when direct contact access is unavailable", async ({ page }) => {
  await page.addInitScript(() => Object.defineProperty(navigator, "contacts", { value: undefined }));
  const records = await openCounterparties(page);
  await page.getByRole("tab", { name: "افزودن", exact: true }).click();
  await expect(page.getByRole("button", { name: "انتخاب از مخاطبین" })).toHaveCount(0);
  const card = "BEGIN:VCARD\r\nVERSION:3.0\r\nFN:سپهر\r\n  آزمایشی\r\nitem1.TEL;TYPE=CELL:tel:+989123456789\r\nEND:VCARD\r\n";
  const input = page.getByLabel("فایل مخاطب", { exact: true });
  await input.setInputFiles({ name: "multiple.vcf", mimeType: "text/vcard", buffer: Buffer.from(card + card) });
  await expect(page.getByRole("alert").filter({ hasText: "یک فایل VCF معتبر" })).toBeVisible();
  await expect(page.getByLabel("نام طرف‌حساب")).toHaveValue("");
  const chooser = page.waitForEvent("filechooser");
  await page.getByRole("button", { name: "ورود فایل مخاطب" }).click();
  await (await chooser).setFiles({ name: "single.vcf", mimeType: "text/vcard", buffer: Buffer.from(card) });
  await expect(page.getByLabel("نام طرف‌حساب")).toHaveValue("سپهر آزمایشی");
  await expect(page.getByLabel("تلفن طرف‌حساب")).toHaveValue("+989123456789");
  expect(records).toHaveLength(0);
});
