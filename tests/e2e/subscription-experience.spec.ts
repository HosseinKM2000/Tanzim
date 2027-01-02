import { expect, test } from "@playwright/test";

test("subscription status is visible without interruption and follows the confirmed policy", async ({ page }, testInfo) => {
  const now = new Date();
  const expires = new Date(now.getTime() + 2 * 86_400_000);
  const user = {
    id: 7401, username: "qa-subscription", first_name: "کاربر", last_name: "آزمایشی",
    email: null, phone: "09120007401", industry_id: 1, store_id: 7410, membership_id: 7411,
    is_active: true, is_store_owner: true, is_admin: false, is_system_admin: false, role: "USER",
    plan: "pro", store_operating_mode: "solo", store_policy_version: 1,
    subscription_expires_at: expires.toISOString(), created_at: now.toISOString(),
  };
  const entitlement = {
    user_id: user.id, store_id: user.store_id, plan: "pro", label: "پرو", account_status: "active", status: "active",
    started_at: null, expires_at: expires.toISOString(), server_time: now.toISOString(), synced_at: now.toISOString(),
    capabilities: { "inventory.read": true, "inventory.write": true, "dashboard.analytics": true, sync: true },
    limits: { inventory_items: 15000 }, policy_revision: 4, grant_id: null, entitlement_source: "subscription",
  };
  let used = 14900;
  await page.addInitScript(({ user, entitlement, appearance }) => {
    localStorage.setItem("access_token", JSON.stringify("synthetic-subscription-token"));
    localStorage.setItem("inventory-last-user", JSON.stringify(user));
    localStorage.setItem("inventory-appearance", appearance);
    localStorage.setItem(`inventory-entitlement-v2:${user.id}:${user.store_id}`, JSON.stringify({
      ...entitlement, verified_at: entitlement.server_time, captured_at_ms: Date.now(), last_observed_at_ms: Date.now(),
    }));
  }, { user, entitlement, appearance: testInfo.project.name.includes("mobile") ? "dark" : "light" });

  await page.route(url => url.pathname.startsWith("/api/"), async route => {
    const path = new URL(route.request().url()).pathname;
    const payload = path === "/api/auth/me" ? user
      : path === "/api/health" ? { status: "ok", database: "connected" }
      : path === "/api/plans/current" ? entitlement
      : path === "/api/plans/usage" ? {
        user_id: user.id, store_id: user.store_id, plan: "pro", policy_revision: 4, grant_id: null,
        measured_at: now.toISOString(), meters: [{ key: "inventory_items", label: "تعداد کالا", enabled: true,
          unit: "record", capability: "inventory.write", used, limit: 15000, remaining: 15000 - used }],
      }
      : path === "/api/sync/changes" ? { cursor: 0, changes: [] }
      : path === "/api/plans/checkout-status" ? { gateway_ready: false, first_month_eligible: false }
      : undefined;
    await route.fulfill({ json: payload ?? { detail: "Not Found" }, status: payload === undefined ? 404 : 200 });
  });

  await page.goto("/dashboard");
  const card = page.locator('[aria-label="وضعیت اشتراک"]');
  await expect(card).toContainText("اشتراک پرو");
  await expect(card).toContainText("نزدیک انقضا");
  await expect(card).toContainText("۱۰۰");
  await expect(page.getByRole("dialog")).toHaveCount(0);
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(
    await page.evaluate(() => document.documentElement.clientWidth + 1),
  );
  const path = testInfo.outputPath("subscription-dashboard.png");
  await page.screenshot({ path });
  await testInfo.attach("subscription-dashboard", { path, contentType: "image/png" });

  used = 15000;
  await page.reload();
  await expect(card).toContainText("۰ باقی‌مانده");
  const fullPath = testInfo.outputPath("subscription-full.png");
  await page.screenshot({ path: fullPath });
  await testInfo.attach("subscription-full", { path: fullPath, contentType: "image/png" });
  await page.context().setOffline(true);
  await expect(card).toContainText("آخرین آمار ذخیره‌شده");
  await expect(card).toContainText("۰ باقی‌مانده");
  await page.context().setOffline(false);

  used = 1200;
  await page.reload();
  await expect(card).toContainText("اشتراک پرو");
  await expect(card.getByRole("progressbar")).toHaveCount(0);
  await expect(card.getByRole("link", { name: "تمدید اشتراک" })).toHaveAttribute("href", /renew=true/);
  const normalPath = testInfo.outputPath("subscription-normal.png");
  await page.screenshot({ path: normalPath });
  await testInfo.attach("subscription-normal", { path: normalPath, contentType: "image/png" });
});
