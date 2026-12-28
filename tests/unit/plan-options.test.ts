import { describe, expect, it } from "vitest";

import {
  resolvePlanCardPricing,
  sortPlansByPrice,
} from "@/features/setting/components/subscription-management/plan-options";

describe("subscription plan presentation", () => {
  it("orders plans from free through the highest configured price without mutating the response", () => {
    const plans = [
      { id: "team", price_toman: 900_000 },
      { id: "legacy", price_toman: null },
      { id: "free", price_toman: null },
      { id: "pro", price_toman: 300_000 },
    ] as const;

    const sorted = sortPlansByPrice(plans);

    expect(sorted.map((plan) => plan.id)).toEqual(["free", "pro", "team", "legacy"]);
    expect(plans.map((plan) => plan.id)).toEqual(["team", "legacy", "free", "pro"]);
  });

  it("computes 30% first-subscription annual pricing, monthly equivalent, and savings", () => {
    const personal = {
      id: "personal",
      price_toman: 995_000,
      first_month_price_toman: 555_000,
      discount_percent: 44,
      annual_price_toman: 11_940_000,
      annual_first_purchase_price_toman: 8_358_000,
      annual_discount_percent: 30,
      annual_term_days: 365,
      duration: 30,
      duration_unit: "day" as const,
    };

    const firstAnnual = resolvePlanCardPricing(personal, {
      billingCycle: "annual",
      firstPurchaseEligible: true,
    });
    expect(firstAnnual).toMatchObject({
      isPaid: true,
      billingCycle: "annual",
      regularToman: 11_940_000,
      payableToman: 8_358_000,
      monthlyEquivalentToman: 696_500,
      savingsToman: 3_582_000,
      discountPercent: 30,
      discountKind: "first_annual",
      termDays: 365,
    });

    const returningAnnual = resolvePlanCardPricing(personal, {
      billingCycle: "annual",
      firstPurchaseEligible: false,
    });
    expect(returningAnnual).toMatchObject({
      regularToman: 11_940_000,
      payableToman: 11_940_000,
      monthlyEquivalentToman: 995_000,
      savingsToman: 0,
      discountPercent: null,
      discountKind: "none",
      termDays: 365,
    });

    const firstMonthly = resolvePlanCardPricing(personal, {
      billingCycle: "monthly",
      firstPurchaseEligible: true,
    });
    expect(firstMonthly).toMatchObject({
      regularToman: 995_000,
      payableToman: 555_000,
      discountKind: "first_month",
      termDays: 30,
    });

    const freeAnnual = resolvePlanCardPricing(
      { id: "free", price_toman: 0 },
      { billingCycle: "annual", firstPurchaseEligible: true },
    );
    expect(freeAnnual.isPaid).toBe(false);
    expect(freeAnnual.payableToman).toBe(0);

    const vipCustomAnnual = resolvePlanCardPricing(
      {
        id: "vip",
        price_toman: 4_950_000,
        annual_price_toman: 59_400_000,
        annual_first_purchase_price_toman: 41_580_000,
        annual_discount_percent: 30,
        annual_term_days: 365,
      },
      {
        billingCycle: "annual",
        firstPurchaseEligible: true,
        customOffer: {
          plan_id: "vip",
          billing_cycle: "annual",
          final_price_toman: 12_849_000,
          discount_percent: 78,
          label: "تخفیف ویژه اختصاصی",
        },
      },
    );
    expect(vipCustomAnnual).toMatchObject({
      regularToman: 59_400_000,
      payableToman: 12_849_000,
      monthlyEquivalentToman: 1_070_750,
      savingsToman: 46_551_000,
      discountPercent: 78,
      discountKind: "custom_offer",
      termDays: 365,
    });
  });
});
