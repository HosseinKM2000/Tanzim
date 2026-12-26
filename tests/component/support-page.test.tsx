import { fireEvent, render, screen } from "@testing-library/react";
import type { ReactNode } from "react";
import { expect, it, vi } from "vitest";

import { SupportPage } from "@/features/support/support-page";

vi.mock("@tanstack/react-router", () => ({
  Link: ({ to, children }: { to: string; children: ReactNode }) => <a href={to}>{children}</a>,
}));

it("keeps contact and delivery inactive until configured", () => {
  render(<SupportPage />);

  expect(screen.getByText("پشتیبانی تلفنی هنوز فعال نشده است.")).toBeVisible();
  expect(screen.queryByRole("link", { name: "تماس با پشتیبانی" })).not.toBeInTheDocument();
  expect(screen.getByText("ارسال تیکت هنوز فعال نشده است.")).toBeVisible();
  expect(screen.getByRole("status")).toHaveTextContent("متن این فرم ارسال یا ذخیره نمی‌شود");
  expect(screen.getByRole("button", { name: "ارسال تیکت" })).toBeDisabled();
});

it("keeps the ticket on failure and clears it only after successful delivery", async () => {
  const sendTicket = vi.fn().mockRejectedValueOnce(new Error("unavailable")).mockResolvedValueOnce(undefined);
  render(<SupportPage sendTicket={sendTicket} />);

  fireEvent.click(screen.getByRole("radio", { name: "پیشنهاد بهبود" }));
  fireEvent.change(screen.getByLabelText("عنوان"), { target: { value: " ظاهر فاکتور " } });
  fireEvent.change(screen.getByLabelText("شرح درخواست"), { target: { value: " رنگ دکمه را واضح‌تر کنید. " } });
  fireEvent.click(screen.getByRole("button", { name: "ارسال تیکت" }));
  expect(await screen.findByText(/درخواست ارسال نشد/)).toBeVisible();
  expect(screen.getByLabelText("عنوان")).toHaveValue(" ظاهر فاکتور ");
  expect(sendTicket).toHaveBeenCalledWith({ kind: "suggestion", subject: "ظاهر فاکتور", message: "رنگ دکمه را واضح‌تر کنید." });

  fireEvent.click(screen.getByRole("button", { name: "ارسال تیکت" }));
  expect(await screen.findByText("درخواست به پشتیبانی ارسال شد.")).toBeVisible();
  expect(screen.getByLabelText("عنوان")).toHaveValue("");
});
