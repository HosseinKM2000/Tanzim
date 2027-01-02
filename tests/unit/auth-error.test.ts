import { describe, expect, it, vi } from "vitest";

import { ApiError } from "@/shared/api/api-error";
import { authErrorMessage } from "@/features/auth/auth-error";

describe("authErrorMessage", () => {
  it("distinguishes invalid credentials from infrastructure failures", () => {
    expect(authErrorMessage(new ApiError(401, "Invalid credentials"))).toContain(
      "نام کاربری یا رمز عبور",
    );
    expect(authErrorMessage(new ApiError(503, "Service Unavailable"))).toContain(
      "سرویس احراز هویت",
    );
  });

  it("reports a disconnected device as an internet problem", () => {
    vi.spyOn(window.navigator, "onLine", "get").mockReturnValue(false);

    expect(authErrorMessage(new TypeError("Failed to fetch"))).toContain(
      "اتصال اینترنت دستگاه قطع است",
    );
  });

  it("reports an unreachable API separately while the browser is online", () => {
    vi.spyOn(window.navigator, "onLine", "get").mockReturnValue(true);

    expect(authErrorMessage(new TypeError("Failed to fetch"))).toContain(
      "سرور در دسترس نیست",
    );
  });

  it("covers timeout, validation, conflict, rate-limit and unknown failures", () => {
    expect(authErrorMessage(new DOMException("aborted", "AbortError"))).toContain("زمان پاسخ");
    expect(authErrorMessage(new ApiError(422, "USERNAME_INVALID"))).toContain("نام کاربری");
    expect(authErrorMessage(new ApiError(409, "Unknown conflict"))).toContain("تداخل");
    expect(authErrorMessage(new ApiError(429, "Too Many Requests"))).toContain("تلاش‌های متعدد");
    expect(authErrorMessage(new Error("unexpected"))).toContain("خطای پیش‌بینی‌نشده");
  });

  it("includes the request id for a server error", () => {
    const message = authErrorMessage(
      new ApiError(500, "Internal Server Error", undefined, { requestId: "req-123" }),
    );

    expect(message).toContain("خطای داخلی سرور");
    expect(message).toContain("req-123");
  });
});
