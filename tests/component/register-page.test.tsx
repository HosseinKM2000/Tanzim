import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { Theme } from "@radix-ui/themes";

const getAuthConfigMock = vi.fn();
const getIndustriesMock = vi.fn();

vi.mock("@tanstack/react-router", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@tanstack/react-router")>();
  return {
    ...actual,
    Link: ({ children }: { children: React.ReactNode }) => <a>{children}</a>,
    useNavigate: () => vi.fn(),
  };
});

vi.mock("@/features/auth/api/auth.api", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/features/auth/api/auth.api")>();
  return {
    ...actual,
    getAuthConfig: (...args: unknown[]) => getAuthConfigMock(...args),
    getIndustries: (...args: unknown[]) => getIndustriesMock(...args),
  };
});

import RegisterComponent from "@/features/auth/components/Register";

function renderWithClient(ui: React.ReactElement) {
  const queryClient = new QueryClient({
    defaultOptions: {
      queries: { retry: false },
      mutations: { retry: false },
    },
  });
  return render(
    <Theme>
      <QueryClientProvider client={queryClient}>
        {ui}
      </QueryClientProvider>
    </Theme>
  );
}

describe("Register Component", () => {
  it("defaults to password registration with explicit consent and hides OTP when disabled", async () => {
    getAuthConfigMock.mockResolvedValue({ otp_enabled: false, registration_enabled: true });
    getIndustriesMock.mockResolvedValue([
      { id: 1, name: "لوازم یدکی خودرو", slug: "auto-parts", is_active: true },
    ]);

    renderWithClient(<RegisterComponent />);

    expect(screen.getByLabelText(/نام کاربری/i)).toBeInTheDocument();
    expect(screen.getByLabelText(/شماره موبایل/i)).toBeInTheDocument();
    expect(screen.queryByLabelText(/صنف و زمینه فعالیت/i)).not.toBeInTheDocument();
    expect(screen.getByLabelText(/^رمز عبور/i)).toBeInTheDocument();
    expect(screen.getByLabelText(/تکرار رمز عبور/i)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /ساخت حساب/i })).toBeInTheDocument();

    expect(screen.getByRole("button", { name: /ساخت حساب/i })).toBeDisabled();
    fireEvent.click(screen.getByRole("checkbox"));
    expect(screen.getByRole("button", { name: /ساخت حساب/i })).toBeEnabled();

    expect(screen.queryByRole("tab", { name: /پیامک/i })).not.toBeInTheDocument();
  });

  it("shows OTP tab and defaults to OTP form when otp_enabled is true, allowing switch to password", async () => {
    getAuthConfigMock.mockResolvedValue({ otp_enabled: true, registration_enabled: true });
    getIndustriesMock.mockResolvedValue([]);

    renderWithClient(<RegisterComponent />);

    const otpTab = await screen.findByRole("tab", { name: /ثبت‌نام با شماره موبایل/i });
    const passwordTab = screen.getByRole("tab", { name: /ثبت‌نام با رمز عبور/i });

    await waitFor(() => {
      expect(otpTab).toHaveAttribute("aria-selected", "true");
    });
    expect(screen.getByRole("button", { name: /دریافت کد تایید/i })).toBeInTheDocument();

    fireEvent.click(passwordTab);
    expect(passwordTab).toHaveAttribute("aria-selected", "true");
    expect(screen.getByLabelText(/نام کاربری/i)).toBeInTheDocument();
  });
});
