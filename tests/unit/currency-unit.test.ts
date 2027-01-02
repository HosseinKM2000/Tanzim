import { afterEach, describe, expect, it } from "vitest";
import { accessState } from "@/shared/access/access-state";
import {
  currencyUnitLabel,
  formatMoney,
  getStoreCurrencyUnit,
  normalizeStoreCurrencyUnit,
} from "@/shared/lib/currency";
import { canonicalToDisplay, displayToCanonical } from "@/shared/lib/money/money";
import { productClipboardText } from "@/features/app/inventory/services/clipboard.service";
import {
  MAX_PRODUCT_PRICE,
  productPriceError,
  productPriceMarginDetail,
} from "@/features/app/inventory/domain/product-validation";
import type { User } from "@/features/auth/types";

function makeUser(currency?: "toman" | "rial" | null): User {
  return {
    id: 40,
    first_name: "علی",
    last_name: "کورانی",
    username: "korani",
    email: null,
    phone: "09962533952",
    industry_id: 1,
    plan: "free",
    is_active: true,
    is_admin: false,
    role: "USER",
    is_system_admin: false,
    subscription_started_at: null,
    subscription_expires_at: null,
    created_at: "2026-12-01T00:00:00Z",
    store_id: 40,
    store_name: "لوازم یدکی کورانی",
    is_store_owner: true,
    store_currency_unit: currency,
    price_display_unit: currency === "rial" ? "RIAL" : "TOMAN",
  };
}

describe("store currency unit (canonical toman with x10 rial display)", () => {
  afterEach(() => {
    accessState.clear();
  });

  it("defaults to toman when unset or unknown", () => {
    expect(normalizeStoreCurrencyUnit(undefined)).toBe("toman");
    expect(normalizeStoreCurrencyUnit(null)).toBe("toman");
    expect(normalizeStoreCurrencyUnit("other")).toBe("toman");
    expect(getStoreCurrencyUnit()).toBe("toman");
    expect(currencyUnitLabel()).toBe("تومان");
    expect(formatMoney(50000)).toBe(`${(50000).toLocaleString("fa-IR")} تومان`);
  });

  it("multiplies canonical toman prices by 10 when displayed in rial", () => {
    accessState.saveUser(makeUser("rial"));

    expect(getStoreCurrencyUnit()).toBe("rial");
    expect(currencyUnitLabel()).toBe("ریال");
    expect(canonicalToDisplay(50000)).toBe(500000);
    expect(displayToCanonical(500000)).toBe(50000);
    expect(formatMoney(50000)).toBe(`${(500000).toLocaleString("fa-IR")} ریال`);
    expect(productClipboardText("فیلتر روغن", 50000)).toContain(`${(500000).toLocaleString("fa-IR")} ریال`);
    expect(productPriceError(MAX_PRODUCT_PRICE + 1, "قیمت فروش")).toContain("ریال");
    expect(productPriceMarginDetail(10000, 15000)).toContain(`${(50000).toLocaleString("fa-IR")} ریال`);
  });

  it("switches back to toman immediately without altering canonical values", () => {
    accessState.saveUser(makeUser("rial"));
    expect(formatMoney(12500)).toBe(`${(125000).toLocaleString("fa-IR")} ریال`);

    accessState.saveUser(makeUser("toman"));
    expect(currencyUnitLabel()).toBe("تومان");
    expect(formatMoney(12500)).toBe(`${(12500).toLocaleString("fa-IR")} تومان`);
    expect(productClipboardText("فیلتر روغن", 12500)).toContain(`${(12500).toLocaleString("fa-IR")} تومان`);
  });
});
