import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const routerState = vi.hoisted(() => ({ pathname: "/inventory/list" }));

vi.mock("@tanstack/react-router", () => ({
  useRouterState: ({ select }: { select: (state: { location: { pathname: string } }) => unknown }) =>
    select({ location: { pathname: routerState.pathname } }),
}));

vi.mock("@/shared/auth/use-auth", () => ({
  useAuth: () => ({ user: { id: 42, store_id: 84 } }),
}));

vi.mock("@/shared/lib/notifications/toast", () => ({
  notifyToast: { success: vi.fn() },
}));

import {
  InteractiveGuidedTour,
  readGuidedTourStatus,
  startGuidedTour,
} from "@/features/onboarding/guided-tour";

const guidedTourStyles = readFileSync(resolve("src/features/onboarding/guided-tour.css"), "utf8");

const rect = (top: number, left: number, width: number, height: number) => ({
  top,
  left,
  right: left + width,
  bottom: top + height,
  width,
  height,
  x: left,
  y: top,
  toJSON: () => ({}),
});

describe("InteractiveGuidedTour", () => {
  beforeEach(() => {
    localStorage.clear();
    routerState.pathname = "/inventory/list";
    Object.defineProperty(window, "innerWidth", { configurable: true, value: 390 });
    Object.defineProperty(window, "innerHeight", { configurable: true, value: 720 });
  });

  it("starts the overview once when the first dashboard is actually ready", async () => {
    routerState.pathname = "/dashboard";
    const { container, unmount } = render(
      <>
        <header data-spotlight-id="dashboard-overview">داشبورد</header>
        <InteractiveGuidedTour active />
      </>,
    );
    const target = container.querySelector<HTMLElement>('[data-spotlight-id="dashboard-overview"]');
    expect(target).not.toBeNull();
    target!.getBoundingClientRect = () => rect(70, 20, 350, 80);
    target!.scrollIntoView = vi.fn();

    expect(await screen.findByRole("dialog", { name: "نمای کلی مجموعه" })).toBeVisible();
    fireEvent.click(screen.getByRole("button", { name: "رد کردن" }));
    await waitFor(() => expect(readGuidedTourStatus(42, 84, "app-overview")).toBe("skipped"));
    unmount();

    render(
      <>
        <header data-spotlight-id="dashboard-overview">داشبورد</header>
        <InteractiveGuidedTour active />
      </>,
    );
    await new Promise((resolve) => window.setTimeout(resolve, 40));
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  });

  it("opens the products guide on real targets and preserves dismissal per store", async () => {
    const { container } = render(
      <>
        <button data-spotlight-id="products-add">ثبت محصول</button>
        <section data-spotlight-id="products-filters">فیلترها</section>
        <div data-spotlight-id="products-view-mode">چیدمان</div>
        <article data-spotlight-id="product-card">کارت محصول</article>
        <InteractiveGuidedTour active />
      </>,
    );

    for (const [index, element] of [...container.querySelectorAll<HTMLElement>("[data-spotlight-id]")].entries()) {
      element.getBoundingClientRect = () => rect(80 + index * 100, 20, 340, 64);
      element.scrollIntoView = vi.fn();
    }

    startGuidedTour("products");

    const dialog = await screen.findByRole("dialog", { name: "روش‌های ثبت محصول" });
    expect(dialog).toBeVisible();
    expect(document.documentElement).toHaveAttribute("data-guided-tour-open");
    expect(guidedTourStyles).toMatch(/\.guided-tour-mask\s*\{[^}]*backdrop-filter:\s*none;/s);
    expect(guidedTourStyles).toMatch(/\.guided-tour-tooltip\s*\{[^}]*width:\s*min\(22\.5rem[^}]*max-height:\s*calc\(100dvh - 1\.5rem\)/s);
    expect(guidedTourStyles).toMatch(/\.radix-themes\.dark \.guided-tour-root\s*\{[^}]*--tour-panel:\s*var\(--gray-2\)/s);
    await waitFor(() => expect(document.querySelector(".guided-tour-spotlight")).toBeVisible());
    const spotlight = document.querySelector<HTMLElement>(".guided-tour-spotlight");
    await waitFor(() => expect(spotlight).toHaveStyle({ top: "73px", left: "13px", width: "354px", height: "78px" }));
    expect(spotlight?.style.right).toBe("");
    expect(spotlight?.style.bottom).toBe("");
    fireEvent.click(screen.getByRole("button", { name: "بعدی" }));
    expect(await screen.findByRole("dialog", { name: "جست‌وجو و فیلتر" })).toBeVisible();
    fireEvent.click(screen.getByRole("button", { name: "رد کردن" }));

    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
    expect(document.documentElement).not.toHaveAttribute("data-guided-tour-open");
    expect(readGuidedTourStatus(42, 84, "products")).toBe("skipped");
    expect(readGuidedTourStatus(42, 85, "products")).toBeNull();
  });

  it("automatically tours visible tool sections once in their top-to-bottom order", async () => {
    routerState.pathname = "/tools";
    const { container } = render(
      <>
        <header data-spotlight-id="page-guide">ابزارها</header>
        <a data-spotlight-id="tools-invoices" href="/tools/invoices">فاکتورها</a>
        <a data-spotlight-id="tools-import" href="/tools/import">ورودی گروهی</a>
        <InteractiveGuidedTour active />
      </>,
    );

    for (const [index, element] of [...container.querySelectorAll<HTMLElement>("[data-spotlight-id]")].entries()) {
      element.getBoundingClientRect = () => rect(60 + index * 90, 20, 350, 64);
      element.scrollIntoView = vi.fn();
    }

    expect(await screen.findByRole("dialog", { name: "جعبه‌ابزار کار شما" })).toBeVisible();
    fireEvent.click(screen.getByRole("button", { name: "بعدی" }));
    expect(await screen.findByRole("dialog", { name: "فاکتورها" })).toBeVisible();
    fireEvent.click(screen.getByRole("button", { name: "بعدی" }));
    expect(await screen.findByRole("dialog", { name: "ورودی گروهی" })).toBeVisible();
    fireEvent.click(screen.getByRole("button", { name: "پایان راهنما" }));

    await waitFor(() => expect(readGuidedTourStatus(42, 84, "tools-overview")).toBe("completed"));
  });

  it("replays visible settings rows from top to bottom when the header guide is clicked", async () => {
    routerState.pathname = "/setting";
    localStorage.setItem("tanzim:guided-tour:v2:42:84:settings-overview", "completed");
    const { container } = render(
      <>
        <header data-spotlight-id="page-guide">تنظیمات</header>
        <a data-spotlight-id="settings-profile" href="/setting/profile">پروفایل</a>
        <a data-spotlight-id="settings-appearance" href="/setting/appearance">ظاهر برنامه</a>
        <InteractiveGuidedTour active />
      </>,
    );

    for (const [index, element] of [...container.querySelectorAll<HTMLElement>("[data-spotlight-id]")].entries()) {
      element.getBoundingClientRect = () => rect(60 + index * 90, 20, 350, 64);
      element.scrollIntoView = vi.fn();
    }

    await new Promise((resolve) => window.setTimeout(resolve, 40));
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    startGuidedTour();

    expect(await screen.findByRole("dialog", { name: "فرمان دست شماست" })).toBeVisible();
    fireEvent.click(screen.getByRole("button", { name: "بعدی" }));
    expect(await screen.findByRole("dialog", { name: "پروفایل" })).toBeVisible();
    await waitFor(() => expect(document.querySelector(".guided-tour-spotlight")).toHaveStyle({ top: "143px" }));
    fireEvent.click(screen.getByRole("button", { name: "بعدی" }));
    expect(await screen.findByRole("dialog", { name: "ظاهر برنامه" })).toBeVisible();
    await waitFor(() => expect(document.querySelector(".guided-tour-spotlight")).toHaveStyle({ top: "233px" }));
  });
});
