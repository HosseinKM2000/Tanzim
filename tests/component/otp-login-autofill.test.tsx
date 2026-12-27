import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { Theme } from "@radix-ui/themes";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { OtpLogin } from "@/features/auth/components/OtpLogin";
import { extractOtpCode } from "@/features/auth/hooks/use-sms-otp-autofill";

const mockRequestMutate = vi.fn();
const mockVerifyMutate = vi.fn();

let verifyState = {
  isPending: false,
  error: null as unknown,
};

vi.mock("@tanstack/react-router", () => ({
  Link: ({ children, to }: { children: React.ReactNode; to: string }) => <a href={to}>{children}</a>,
}));

vi.mock("@/features/auth/mutations/use-register", () => ({
  useRequestOtp: () => ({
    mutate: mockRequestMutate,
    isPending: false,
    error: null,
  }),
  useVerifyOtp: () => ({
    mutate: mockVerifyMutate,
    isPending: verifyState.isPending,
    error: verifyState.error,
  }),
}));

function advanceToCodeStep(isNewUser = false) {
  mockRequestMutate.mockImplementationOnce(
    (_payload: unknown, options?: { onSuccess?: (data: Record<string, unknown>) => void }) => {
      options?.onSuccess?.({
        is_new_user: isNewUser,
        cooldown: 60,
        bot_url: null,
      });
    },
  );

  render(
    <Theme>
      <OtpLogin />
    </Theme>,
  );

  fireEvent.change(screen.getByLabelText(/شماره موبایل/), {
    target: { value: "09123456789" },
  });
  fireEvent.click(screen.getByRole("button", { name: "دریافت کد تایید" }));
}

describe("OtpLogin SMS autofill and auto-submit", () => {
  const originalCredentials = navigator.credentials;
  const originalOtpCredential = (window as unknown as Record<string, unknown>).OTPCredential;

  beforeEach(() => {
    mockRequestMutate.mockReset();
    mockVerifyMutate.mockReset();
    verifyState = { isPending: false, error: null };
  });

  afterEach(() => {
    Object.defineProperty(navigator, "credentials", {
      configurable: true,
      value: originalCredentials,
    });
    if (originalOtpCredential === undefined) {
      delete (window as unknown as Record<string, unknown>).OTPCredential;
    } else {
      (window as unknown as Record<string, unknown>).OTPCredential = originalOtpCredential;
    }
  });

  it("extracts 5-digit OTP codes from full Persian SMS messages and WebOTP lines", () => {
    expect(extractOtpCode("کد تایید تنظیم: ۱۲۳۴۵\n@app.tanzimapp.ir #12345", 5)).toBe("12345");
    expect(extractOtpCode("کد ورود شما: ۵۴۳۲۱", 5)).toBe("54321");
    expect(extractOtpCode("98765", 5)).toBe("98765");
  });

  it("sets iOS/Android one-time-code attributes and auto-submits when 5 Persian digits are entered", async () => {
    advanceToCodeStep(false);

    const input = screen.getByLabelText(/کد تایید ۵ رقمی/);
    expect(input).toHaveAttribute("autocomplete", "one-time-code");
    expect(input).toHaveAttribute("inputmode", "numeric");
    expect(input).toHaveAttribute("pattern", "[0-9]*");

    fireEvent.change(input, { target: { value: "۱۲۳۴۵" } });

    await waitFor(() => {
      expect(mockVerifyMutate).toHaveBeenCalledTimes(1);
    });
    expect(mockVerifyMutate).toHaveBeenCalledWith(
      expect.objectContaining({
        phone: "09123456789",
        code: "12345",
        consent_version: undefined,
      }),
    );
  });

  it("auto-fills via WebOTP API and submits without pressing any button", async () => {
    (window as unknown as Record<string, unknown>).OTPCredential = function OTPCredential() {};
    const mockGet = vi.fn().mockResolvedValue({ code: "73915" });
    Object.defineProperty(navigator, "credentials", {
      configurable: true,
      value: { get: mockGet },
    });

    advanceToCodeStep(false);

    await waitFor(() => {
      expect(mockGet).toHaveBeenCalledWith(
        expect.objectContaining({
          otp: { transport: ["sms"] },
        }),
      );
    });

    await waitFor(() => {
      expect(mockVerifyMutate).toHaveBeenCalledTimes(1);
    });
    expect(mockVerifyMutate).toHaveBeenCalledWith(
      expect.objectContaining({
        phone: "09123456789",
        code: "73915",
      }),
    );
  });

  it("extracts code when pasting a full SMS message and auto-submits without looping on failure", async () => {
    advanceToCodeStep(false);

    const input = screen.getByLabelText(/کد تایید ۵ رقمی/);
    fireEvent.paste(input, {
      clipboardData: {
        getData: () => "کد تایید تنظیم: ۵۴۳۲۱\n@app.tanzimapp.ir #54321",
      },
    });

    await waitFor(() => {
      expect(mockVerifyMutate).toHaveBeenCalledTimes(1);
    });
    expect(mockVerifyMutate).toHaveBeenCalledWith(
      expect.objectContaining({ code: "54321" }),
    );

    // Changing to same value does not re-trigger auto-submit
    fireEvent.change(input, { target: { value: "54321" } });
    expect(mockVerifyMutate).toHaveBeenCalledTimes(1);

    // Editing to a new 5-digit code auto-submits once more
    fireEvent.change(input, { target: { value: "54329" } });
    await waitFor(() => {
      expect(mockVerifyMutate).toHaveBeenCalledTimes(2);
    });
    expect(mockVerifyMutate).toHaveBeenLastCalledWith(
      expect.objectContaining({ code: "54329" }),
    );
  });

  it("requires new users to accept the policy and submit the completed signup", async () => {
    advanceToCodeStep(true);

    const codeInput = screen.getByLabelText(/کد تایید ۵ رقمی/);
    fireEvent.change(codeInput, { target: { value: "11223" } });

    expect(mockVerifyMutate).not.toHaveBeenCalled();

    fireEvent.change(screen.getByLabelText("نام و نام خانوادگی"), {
      target: { value: "علی رضایی" },
    });
    expect(mockVerifyMutate).not.toHaveBeenCalled();

    fireEvent.change(screen.getByLabelText("نام فروشگاه / کسب‌وکار"), {
      target: { value: "فروشگاه رضایی" },
    });

    const signup = screen.getByRole("button", { name: "ساخت حساب و ورود" });
    expect(signup).toBeDisabled();
    expect(mockVerifyMutate).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("checkbox", { name: /می‌پذیرم/ }));
    expect(signup).toBeEnabled();
    fireEvent.click(signup);

    await waitFor(() => {
      expect(mockVerifyMutate).toHaveBeenCalledTimes(1);
    });
    expect(mockVerifyMutate).toHaveBeenCalledWith(
      expect.objectContaining({
        code: "11223",
        consent_version: expect.any(String),
        full_name: "علی رضایی",
        store_name: "فروشگاه رضایی",
      }),
    );
  });
});
