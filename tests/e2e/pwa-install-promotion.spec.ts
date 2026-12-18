import { expect, test } from "@playwright/test";
import path from "node:path";

const now = "2026-12-16T12:00:00.000Z";
const user = {
  id: 7301, first_name: "کاربر", last_name: "آزمایشی", username: "install-preview",
  email: null, phone: null, industry_id: 1, plan: "pro", is_active: true,
  is_admin: false, role: "USER", is_system_admin: false, is_store_owner: true,
  store_id: 8301, membership_id: 9301, store_operating_mode: "solo", store_policy_version: 1,
  subscription_started_at: now, subscription_expires_at: "2099-01-01T00:00:00.000Z", created_at: now,
};
const entitlement = {
  user_id: user.id, store_id: user.store_id, plan: "pro", label: "حرفه‌ای", status: "active",
  account_status: "active", started_at: now, expires_at: "2099-01-01T00:00:00.000Z",
  server_time: now, synced_at: now, verified_at: now, captured_at_ms: Date.now(),
  last_observed_at_ms: Date.now(), capabilities: { "inventory.read": true, "inventory.write": true },
  limits: { inventory_items: null },
};

test.beforeEach(async ({ page }) => {
  await page.addInitScript(({ seededUser, seededEntitlement }) => {
    Object.defineProperty(window.navigator, "onLine", { configurable: true, get: () => false });
    localStorage.setItem("access_token", JSON.stringify("pwa-install-preview-token"));
    localStorage.setItem("inventory-last-user", JSON.stringify(seededUser));
    localStorage.setItem(`inventory-entitlement-v2:${seededUser.id}`, JSON.stringify(seededEntitlement));
    localStorage.removeItem("tanzim-pwa-install-promotion-dismissed-v1");
  }, { seededUser: user, seededEntitlement: entitlement });
  await page.route("**/api/**", route => {
    const pathname = new URL(route.request().url()).pathname;
    if (pathname === "/api/auth/me") return route.fulfill({ json: user });
    if (pathname === "/api/plans/current") return route.fulfill({ json: entitlement });
    if (pathname === "/api/auth/config") return route.fulfill({ json: { bale_enabled: false, otp_enabled: false, registration_enabled: true } });
    return route.abort();
  });
});

test("install modal stays ordered and inside desktop and mobile viewports", async ({ page }, testInfo) => {
  await page.goto("/dashboard");
  await expect(page.locator(".app-shell-frame")).toBeVisible();
  await page.evaluate(() => {
    const event = new Event("beforeinstallprompt", { cancelable: true });
    Object.defineProperties(event, {
      prompt: { value: async () => undefined },
      userChoice: { value: Promise.resolve({ outcome: "dismissed" }) },
    });
    window.dispatchEvent(event);
  });

  const modal = page.getByRole("dialog", { name: "تنظیم را به دستگاه خود اضافه کنید" });
  await expect(modal).toBeVisible();
  await expect(page.locator(".guided-tour-root")).toHaveCount(0);
  await expect(modal.getByRole("button", { name: "نصب برنامه" })).toBeVisible();
  await expect(modal.getByRole("button", { name: "بعداً" })).toBeVisible();

  const bounds = await modal.boundingBox();
  const viewport = page.viewportSize();
  expect(bounds).not.toBeNull();
  expect(viewport).not.toBeNull();
  expect(bounds!.x).toBeGreaterThanOrEqual(0);
  expect(bounds!.y).toBeGreaterThanOrEqual(0);
  expect(bounds!.x + bounds!.width).toBeLessThanOrEqual(viewport!.width);
  expect(bounds!.y + bounds!.height).toBeLessThanOrEqual(viewport!.height);
  expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(1);

  const mobile = testInfo.project.name.includes("mobile");
  await page.screenshot({
    path: path.join("artifacts", "pwa-install-modal", mobile ? "mobile.png" : "desktop.png"),
    animations: "disabled",
  });
});
