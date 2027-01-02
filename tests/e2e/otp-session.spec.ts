import { expect, test, type Page } from "@playwright/test";

const user = {
  id: 7401, username: "qa-otp", first_name: "QA", last_name: "User",
  phone: "09120007401", industry_id: 1, store_id: 7410, membership_id: 7411,
  is_active: true, is_store_owner: true, is_admin: false, is_system_admin: false,
  role: "USER", plan: "free", store_operating_mode: "solo", store_policy_version: 1,
};

async function mockOtpApi(page: Page, logoutResponse?: Promise<void>) {
  await page.route(url => url.pathname.startsWith("/api/"), async route => {
    switch (new URL(route.request().url()).pathname) {
      case "/api/auth/config":
        return route.fulfill({ json: { otp_enabled: true, registration_enabled: true } });
      case "/api/auth/otp/request":
        return route.fulfill({ json: { is_new_user: false, cooldown: 60 } });
      case "/api/auth/otp/verify":
        expect(route.request().postDataJSON()).not.toHaveProperty("consent_version");
        return route.fulfill({ json: { user, access_token: "synthetic-otp-session", token_type: "bearer" } });
      case "/api/auth/me":
        return route.request().headers().authorization
          ? route.fulfill({ json: user })
          : route.fulfill({ status: 401, json: { detail: "Unauthorized" } });
      case "/api/auth/logout":
        expect(route.request().headers().authorization).toBe("Bearer synthetic-otp-session");
        await logoutResponse;
        return route.fulfill({ status: 204 });
      case "/api/health":
        return route.fulfill({ json: { status: "ok", database: "connected" } });
      case "/api/plans/current":
        return route.fulfill({ status: 503, json: { detail: "Temporarily unavailable" } });
      default:
        return route.fulfill({ status: 404, json: { detail: "Not Found" } });
    }
  });
}

async function signInWithOtp(page: Page) {
  await page.goto("/auth/login");
  await page.getByLabel("شماره موبایل", { exact: true }).fill(user.phone);
  await page.getByRole("button", { name: "دریافت کد تایید" }).click();
  await page.getByLabel("کد تایید ۵ رقمی").fill("12345");
}

test("verified OTP opens the home page even when entitlement bootstrap fails", async ({ page }) => {
  await mockOtpApi(page);
  await signInWithOtp(page);
  await expect(page).toHaveURL(/\/dashboard$/);
  await expect(page.getByRole("heading", { name: "داشبورد", exact: true })).toBeVisible();
});

test("logout immediately blocks protected pages in browser history while revocation is pending", async ({ page }) => {
  let releaseLogout!: () => void;
  const logoutResponse = new Promise<void>(resolve => { releaseLogout = resolve; });
  await mockOtpApi(page, logoutResponse);
  await signInWithOtp(page);
  await expect(page).toHaveURL(/\/dashboard$/);
  await page.goto("/setting");
  await page.getByRole("button", { name: "خروج از حساب کاربری" }).click();
  try {
    await expect(page).toHaveURL(/\/auth\/login$/);
    await page.goBack();
    await expect(page).toHaveURL(/\/auth\/login$/);
    await expect(page.getByRole("heading", { name: "داشبورد", exact: true })).not.toBeVisible();
    await page.goto("/inventory/list");
    await expect(page).toHaveURL(/\/auth\/login$/);
  } finally {
    releaseLogout();
  }
});
