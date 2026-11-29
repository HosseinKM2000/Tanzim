import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { Theme } from "@radix-ui/themes";

import { OtpLogin } from "@/features/auth/components/OtpLogin";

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

describe("OtpLogin Component", () => {
  it("renders phone input form and disables submit button when phone is incomplete", () => {
    renderWithClient(<OtpLogin />);

    expect(screen.getByLabelText(/شماره موبایل/i)).toBeInTheDocument();
    const submitBtn = screen.getByRole("button", { name: /دریافت کد تایید/i });
    expect(submitBtn).toBeDisabled();

    // Type 4 digits -> still disabled
    const input = screen.getByLabelText(/شماره موبایل/i) as HTMLInputElement;
    fireEvent.change(input, { target: { value: "0912" } });
    expect(submitBtn).toBeDisabled();

    // Type 11 digits -> enabled
    fireEvent.change(input, { target: { value: "09123456789" } });
    expect(submitBtn).toBeDisabled();
    fireEvent.click(screen.getByRole("checkbox"));
    expect(submitBtn).not.toBeDisabled();
  });

  it("converts Persian digits to Latin automatically", () => {
    renderWithClient(<OtpLogin />);

    const input = screen.getByLabelText(/شماره موبایل/i) as HTMLInputElement;
    fireEvent.change(input, { target: { value: "۰۹۱۲۳۴۵۶۷۸۹" } });

    expect(input.value).toBe("09123456789");
  });
});
