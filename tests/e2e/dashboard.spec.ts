import { expect, test, type Page } from "@playwright/test";

async function seedAuthenticatedUser(page: Page) {
  await page.addInitScript(() => {
    const now = new Date().toISOString();
    const user = {
      id: 7201, first_name: "Dashboard", last_name: "Tester",
      username: "dashboard-tester", email: null, phone: null,
      industry_id: 1, plan: "pro", is_active: true, is_admin: false,
      role: "USER", is_system_admin: false,
      is_store_owner: false, store_permissions: ["dashboard.view", "products.view"],
      subscription_started_at: now,
      subscription_expires_at: "2099-01-01T00:00:00.000Z",
      created_at: now,
    };
    localStorage.setItem("access_token", JSON.stringify("dashboard-test-token"));
    localStorage.setItem("inventory-last-user", JSON.stringify(user));
    localStorage.setItem(`tanzim:guided-tour:v2:${user.id}:${user.id}:app-overview`, "completed");
    localStorage.setItem(`inventory-entitlement-v2:${user.id}`, JSON.stringify({
      user_id: user.id, plan: "pro", label: "Pro", status: "active",
      account_status: "active", started_at: now, expires_at: "2099-01-01T00:00:00.000Z",
      server_time: now, synced_at: now, verified_at: now,
      captured_at_ms: Date.now(), last_observed_at_ms: Date.now(),
      capabilities: { "inventory.read": true, "inventory.write": true, "categories.write": true },
      limits: { inventory_items: null },
    }));
  });
  await page.route("http://localhost:8000/api/**", (route) => route.abort());
}

const orderedLabels = [
  "نیاز به خرید", "بدون قیمت", "اقدام‌های امروز", "مجموع کالاها",
  "عدم موجودی", "کمبود موجودی", "ارزشمندترین‌ها", "ارزش موجودی",
  "محصولات بدون دسته یا برچسب", "بدون تصویر",
  "محصولات افزوده‌شده امروز", "محصولات مخفی",
];

test("getting-started roadmap fits mobile and desktop and keeps its controls usable", async ({ page }) => {
  const now = new Date().toISOString();
  const user = {
    id: 8801, store_id: 8802, membership_id: 8803, industry_id: 1,
    username: "roadmap-owner", first_name: "کاربر", last_name: "آزمایشی",
    is_active: true, is_store_owner: true, role: "USER", plan: "pro",
    store_operating_mode: "solo", store_policy_version: 1,
  };
  const entitlement = {
    user_id: user.id, store_id: user.store_id, plan: "pro", label: "بیزینس",
    account_status: "active", status: "active", started_at: null, expires_at: null,
    server_time: now, synced_at: now,
    capabilities: { "inventory.read": true, "inventory.write": true, "categories.write": true, sync: false },
    limits: { inventory_items: 15000 },
  };
  await page.addInitScript(({ user, entitlement, now }) => {
    localStorage.setItem("access_token", JSON.stringify("synthetic-roadmap-token"));
    localStorage.setItem("inventory-last-user", JSON.stringify(user));
    localStorage.setItem(`tanzim:guided-tour:v2:${user.id}:${user.store_id}:app-overview`, "completed");
    localStorage.setItem(`inventory-entitlement-v2:${user.id}:${user.store_id}`, JSON.stringify({
      ...entitlement, verified_at: now, captured_at_ms: Date.now(), last_observed_at_ms: Date.now(),
    }));
  }, { user, entitlement, now });
  await page.route(url => url.pathname.startsWith("/api/"), route => {
    const path = new URL(route.request().url()).pathname;
    const body = path === "/api/auth/me" ? user
      : path === "/api/health" ? { status: "ok", database: "connected" }
      : path === "/api/plans/current" ? entitlement
      : path === "/api/categories" ? []
      : path === "/api/sync/changes" ? { cursor: 0, changes: [] }
      : null;
    return route.fulfill({ status: body === null ? 404 : 200, json: body ?? { detail: "Not Found" } });
  });
  for (const width of [390, 1440]) {
    await page.setViewportSize({ width, height: 900 });
    await page.goto("/dashboard");
    const roadmap = page.getByRole("region", { name: "نقشه راه شروع فعالیت" });
    await expect(roadmap).toBeVisible();
    await expect(roadmap.locator(".getting-started__step")).toHaveCount(5);
    await roadmap.getByRole("button", { name: "راهنمای تعاملی" }).click();
    const guide = page.getByRole("dialog", { name: /نمای کلی مجموعه/ });
    await expect(guide).toBeVisible();
    await expect(page.locator(".guided-tour-spotlight")).toBeVisible();
    await guide.getByRole("button", { name: "بستن راهنما" }).click();
    await expect(guide).toBeHidden();
    await expect(roadmap.locator(".getting-started__segments > span")).toHaveCount(5);
    const fits = await roadmap.evaluate((element) => {
      const bounds = element.getBoundingClientRect();
      return [...element.querySelectorAll(".getting-started__step, .getting-started__footer")]
        .every((child) => child.getBoundingClientRect().right <= bounds.right + 1);
    });
    expect(fits).toBe(true);
    await roadmap.getByRole("button", { name: "بعداً انجام می‌دهم" }).click();
    await expect(roadmap.locator(".getting-started__step")).toHaveCount(0);
    await roadmap.getByRole("button", { name: "نمایش مراحل" }).click();
    await expect(roadmap.locator(".getting-started__step")).toHaveCount(5);
  }
});

test("dashboard order is identical at mobile and desktop widths", async ({ page }) => {
  await seedAuthenticatedUser(page);
  for (const viewport of [{ width: 390, height: 640 }, { width: 1440, height: 900 }]) {
    await page.setViewportSize(viewport);
    await page.goto("/dashboard");
    const cards = page.locator("[id^='dashboard-section-']");
    await expect(cards).toHaveCount(orderedLabels.length);
    for (let index = 0; index < orderedLabels.length; index += 1) {
      await expect(cards.nth(index)).toContainText(orderedLabels[index]);
    }
  }
});

test("dashboard restores scroll after browser back and in-app return", async ({ page }) => {
  await seedAuthenticatedUser(page);
  for (const viewport of [{ width: 390, height: 640 }, { width: 1440, height: 640 }]) {
    await page.setViewportSize(viewport);
    await page.goto("/dashboard");
    const shell = page.locator("[data-scroll-restoration-id='app-shell']");

    await shell.hover();
    await page.mouse.wheel(0, 10_000);
    await expect.poll(() => shell.evaluate((element) => element.scrollTop)).toBeGreaterThan(100);
    await page.locator("#dashboard-section-highest-value").click();
    await expect(page).toHaveURL(/\/dashboard\/products\/highest-value/);
    await page.goBack();
    await expect.poll(() => shell.evaluate((element) => element.scrollTop)).toBeGreaterThan(100);

    await page.locator("#dashboard-section-hidden").click();
    await page
      .locator(".app-desktop-sidebar:visible, .app-bottom-navigation:visible")
      .getByRole("link", { name: "داشبورد", exact: true })
      .click();
    await expect(page).toHaveURL(/\/dashboard\/?$/);
    await expect.poll(() => shell.evaluate((element) => element.scrollTop)).toBeGreaterThan(100);
  }
});

test("highest-value mode switching remains available offline", async ({ page, context }) => {
  await seedAuthenticatedUser(page);
  await page.goto("/dashboard/products/highest-value");
  const select = page.getByRole("combobox", { name: "نوع رتبه‌بندی ارزش موجودی" });
  await expect(select).toBeVisible();
  await expect(page.getByText("مورد قیمت‌داری برای محاسبه ارزش موجودی یافت نشد.")).toBeVisible();
  await context.setOffline(true);
  await select.click();
  await page.getByRole("option", { name: "دسته‌بندی‌ها" }).click();
  await expect(select).toContainText("دسته‌بندی‌ها");
});
