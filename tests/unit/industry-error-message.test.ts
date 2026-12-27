import { describe, expect, it } from "vitest";
import { ApiError } from "@/shared/api/api-error";
import { formatIndustryErrorMessage } from "@/features/setting/mutations/use-industry";

describe("formatIndustryErrorMessage", () => {
  it("returns a clear Persian message for LEGACY_STORE_REVIEW_REQUIRED", () => {
    const msg = formatIndustryErrorMessage(
      new ApiError(409, "LEGACY_STORE_REVIEW_REQUIRED"),
    );
    expect(msg).toContain("کالا و موجودی ثبت‌شده");
    expect(msg).not.toContain("LEGACY_STORE_REVIEW_REQUIRED");
  });

  it("returns a clear Persian message for BUSINESS_DOMAIN_LOCKED", () => {
    const msg = formatIndustryErrorMessage(
      new ApiError(409, "BUSINESS_DOMAIN_LOCKED"),
    );
    expect(msg).toContain("تثبیت شده");
  });

  it("falls back cleanly for unknown errors", () => {
    expect(formatIndustryErrorMessage(null)).toBe("ثبت حوزه کاری ناموفق بود.");
  });
});
