import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { Theme } from "@radix-ui/themes";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { SubscriptionPlan } from "@/features/setting/types";

const mocks = vi.hoisted(() => ({
  getCheckoutStatus: vi.fn(),
  startPlanCheckout: vi.fn(),
  verifyPlanPayment: vi.fn(),
  plans: [] as SubscriptionPlan[],
}));

vi.mock("@/shared/auth/use-auth", () => ({
  useAuth: () => ({
    user: {
      id: 101,
      store_id: 201,
      username: "shop_owner",
      role: "USER",
      is_admin: false,
      is_system_admin: false,
      is_store_owner: true,
    },
  }),
}));

vi.mock("@/shared/access/use-entitlement", () => ({
  useEntitlementAccess: () => ({
    status: "active",
    requiresOnlineVerification: false,
    remainingMs: null,
    entitlement: {
      plan: "free",
      label: "رایگان",
      capabilities: { "inventory.read": true, "inventory.write": true },
      limits: { inventory_items: 200 },
    },
  }),
}));

vi.mock("@/shared/lib/infrastructure/sync/use-sync-status", () => ({
  useOnline: () => true,
}));

vi.mock("@/features/setting/mutations/use-admin", () => ({
  useAvailablePlans: () => ({ data: mocks.plans, isLoading: false }),
}));

vi.mock("@/features/setting/api/plans.api", () => ({
  getCheckoutStatus: (...args: unknown[]) => mocks.getCheckoutStatus(...args),
  startPlanCheckout: (...args: unknown[]) => mocks.startPlanCheckout(...args),
  verifyPlanPayment: (...args: unknown[]) => mocks.verifyPlanPayment(...args),
}));

vi.mock("@/features/app/layout/page-guide", () => ({
  PageGuide: ({ title }: { title: string }) => <h1>{title}</h1>,
}));

vi.mock("@/features/subscription-experience/subscription-experience", () => ({
  SubscriptionStatusCard: () => <div />,
}));

vi.mock("@tanstack/react-router", () => ({
  Link: ({ children }: { children: React.ReactNode }) => <a>{children}</a>,
}));

import SubscriptionSettings from "@/features/setting/components/subscription";

function makePlan(overrides: Partial<SubscriptionPlan> & Pick<SubscriptionPlan, "id" | "name">): SubscriptionPlan {
  return {
    description: null,
    price_minor: 0,
    price_toman: 0,
    currency: "IRR",
    duration: 30,
    duration_unit: "day",
    is_offer_available: true,
    is_active: true,
    features: { sync: true, personnel: false },
    limits: { inventory_items: 200, catalog_items: 100, active_personnel: 0 },
    policy_revision: 1,
    commercial_status: "legacy_unapproved",
    configuration_errors: [],
    created_at: "2026-12-01T00:00:00Z",
    updated_at: "2026-12-01T00:00:00Z",
    ...overrides,
  };
}

describe("SubscriptionSettings monthly/annual switch and DongiPay annual checkout", () => {
  beforeEach(() => {
    mocks.getCheckoutStatus.mockReset();
    mocks.startPlanCheckout.mockReset();
    mocks.verifyPlanPayment.mockReset();

    mocks.plans = [
      makePlan({ id: "free", name: "رایگان", price_minor: 0, price_toman: 0, duration: null, duration_unit: null, is_offer_available: false }),
      makePlan({
        id: "personal",
        name: "پلاس",
        price_minor: 9_950_000,
        price_toman: 995_000,
        first_month_price_toman: 555_000,
        discount_percent: 44,
        annual_price_toman: 11_940_000,
        annual_first_purchase_price_toman: 8_358_000,
        annual_discount_percent: 30,
        annual_savings_toman: 3_582_000,
        annual_monthly_equivalent_toman: 696_500,
        annual_term_days: 365,
        limits: { inventory_items: 3000, catalog_items: 1000, active_personnel: 0 },
      }),
      makePlan({
        id: "pro",
        name: "پرو",
        price_minor: 24_900_000,
        price_toman: 2_490_000,
        first_month_price_toman: 1_850_000,
        discount_percent: 26,
        annual_price_toman: 29_880_000,
        annual_first_purchase_price_toman: 20_916_000,
        annual_discount_percent: 30,
        annual_savings_toman: 8_964_000,
        annual_monthly_equivalent_toman: 1_743_000,
        annual_term_days: 365,
        limits: { inventory_items: 15000, catalog_items: 5000, active_personnel: 0 },
      }),
    ];

    mocks.getCheckoutStatus.mockResolvedValue({
      gateway_ready: true,
      first_month_eligible: true,
      annual_first_purchase_discount_percent: 30,
      annual_term_days: 365,
      campaign: null,
      reserved_grants: [],
    });

    mocks.startPlanCheckout.mockResolvedValue({
      payment_id: 99,
      order_ref: "tz_201_personal_y_test",
      dp_id: "dp_test",
      pay_url: "https://pdongi.ir/pay/annual",
      plan_id: "personal",
      billing_cycle: "annual",
      term_days: 365,
      amount_toman: 8_358_000,
      is_first_month_discount: true,
    });
  });

  it("switches to annual mode, renders 30% savings + monthly equivalent, and sends billing_cycle=annual to DongiPay", async () => {
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={qc}>
        <Theme>
          <SubscriptionSettings />
        </Theme>
      </QueryClientProvider>,
    );

    const annualRadio = await screen.findByRole("radio", { name: /سالانه/ });
    await waitFor(() => {
      expect(annualRadio).toHaveTextContent("۳۰٪ صرفه‌جویی");
    });

    fireEvent.click(annualRadio);
    expect(annualRadio).toHaveAttribute("aria-checked", "true");

    // Verify Personal annual total, strikethrough regular annual, monthly equivalent, savings, and first-subscription badge
    expect(screen.getByText("۸٬۳۵۸٬۰۰۰")).toBeInTheDocument();
    expect(screen.getByText("معادل ۶۹۶٬۵۰۰ تومان در ماه")).toBeInTheDocument();
    expect(screen.getByText(/۳٬۵۸۲٬۰۰۰ تومان صرفه‌جویی/)).toBeInTheDocument();
    expect(screen.getByText("۲۰٬۹۱۶٬۰۰۰")).toBeInTheDocument();
    expect(screen.getByText("معادل ۱٬۷۴۳٬۰۰۰ تومان در ماه")).toBeInTheDocument();
    expect(screen.getAllByText("۳۰٪ تخفیف اولین اشتراک").length).toBeGreaterThanOrEqual(2);

    // Click Personal annual checkout CTA -> passes billingCycle="annual" to DongiPay checkout API
    const buyPersonalAnnual = screen.getByRole("button", { name: /خرید سالانه پلاس \(۳۰٪ تخفیف\)/ });
    fireEvent.click(buyPersonalAnnual);

    await waitFor(() => {
      expect(mocks.startPlanCheckout).toHaveBeenCalledWith("personal", "annual");
    });
  });
});
