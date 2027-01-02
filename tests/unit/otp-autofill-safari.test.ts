import { describe, expect, it } from "vitest";
import { extractOtpCode } from "@/features/auth/hooks/use-sms-otp-autofill";

describe("extractOtpCode (iOS Safari < 16.4 safe)", () => {
  it("extracts hashed WebOTP code", () => {
    expect(extractOtpCode("کد تایید تنظیم: ۱۲۳۴۵\n@app.tanzimapp.ir #54321")).toBe("54321");
  });

  it("extracts standalone Persian or Latin digits without lookbehind", () => {
    expect(extractOtpCode("کد ورود شما ۴۹۲۸۱ است")).toBe("49281");
    expect(extractOtpCode("98765")).toBe("98765");
  });

  it("ignores longer digit sequences like phone numbers when standalone code exists", () => {
    expect(extractOtpCode("شماره 09123456789 کد 13579")).toBe("13579");
  });

  it("handles partial typing cleanly", () => {
    expect(extractOtpCode("۱۲۳")).toBe("123");
  });
});
