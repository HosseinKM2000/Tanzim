import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { Theme } from "@radix-ui/themes";

vi.mock("@tanstack/react-router", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@tanstack/react-router")>();
  return {
    ...actual,
    Link: ({ children }: { children: React.ReactNode }) => <a>{children}</a>,
    useNavigate: () => vi.fn(),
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
  it("renders both OTP and password tabs, defaulting to OTP registration", () => {
    renderWithClient(<RegisterComponent />);

    const otpTab = screen.getByRole("tab", { name: /ثبت‌نام سریع با پیامک/i });
    const passwordTab = screen.getByRole("tab", { name: /ثبت‌نام با رمز عبور/i });

    expect(otpTab).toBeInTheDocument();
    expect(passwordTab).toBeInTheDocument();
    expect(otpTab).toHaveAttribute("aria-selected", "true");
    expect(passwordTab).toHaveAttribute("aria-selected", "false");

    // By default, OTP phone input is visible
    expect(screen.getByLabelText(/شماره موبایل/i)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /دریافت کد تایید/i })).toBeInTheDocument();
  });

  it("switches to classic username/password registration form when tab is clicked", () => {
    renderWithClient(<RegisterComponent />);

    const passwordTab = screen.getByRole("tab", { name: /ثبت‌نام با رمز عبور/i });
    fireEvent.click(passwordTab);

    expect(passwordTab).toHaveAttribute("aria-selected", "true");
    expect(screen.getByLabelText(/نام کاربری/i)).toBeInTheDocument();
    expect(screen.getByLabelText(/^رمز عبور/i)).toBeInTheDocument();
    expect(screen.getByLabelText(/تکرار رمز عبور/i)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /ساخت حساب/i })).toBeInTheDocument();
  });
});
