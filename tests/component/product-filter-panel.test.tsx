import { fireEvent, render, screen, within } from "@testing-library/react";
import { Theme } from "@radix-ui/themes";
import { describe, expect, it, vi } from "vitest";

import FilterPanel from "@/features/app/inventory/components/filter-panel";

vi.mock("@tanstack/react-router", () => ({ useNavigate: () => vi.fn() }));
vi.mock("@/shared/auth/use-auth", () => ({ useAuth: () => ({ user: null }) }));

describe("product filter panel", () => {
  it("keeps the required control order and updates the shared filter callbacks", () => {
    const setSearch = vi.fn();
    const setCatalogHidden = vi.fn();
    const setViewMode = vi.fn();
    const setSort = vi.fn();
    const setCategoryId = vi.fn();
    const clearLabels = vi.fn();

    render(
      <Theme>
        <FilterPanel
          search=""
          setSearch={setSearch}
          sort="newest"
          setSort={setSort}
          categories={[]}
          categoryId={null}
          setCategoryId={setCategoryId}
          labels={[]}
          selectedLabelIds={[]}
          onToggleLabel={vi.fn()}
          onRemoveLabel={vi.fn()}
          onClearLabels={clearLabels}
          catalogProductsHidden={false}
          onCatalogVisibilityChange={setCatalogHidden}
          viewMode="grid"
          onViewModeChange={setViewMode}
          products={[]}
          categoryNames={new Map()}
          capacityFull={false}
        />
      </Theme>,
    );

    const toolbar = [
      screen.getByRole("button", { name: "ثبت محصول" }),
      screen.getByRole("button", { name: "فیلترها" }),
      screen.getByRole("group", { name: "انتخاب چیدمان محصولات" }),
      screen.getByRole("button", { name: "دانلود و اشتراک‌گذاری فهرست محصولات" }),
    ];
    for (let index = 1; index < toolbar.length; index += 1) {
      expect(toolbar[index - 1].compareDocumentPosition(toolbar[index]) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    }

    fireEvent.change(screen.getByRole("textbox", { name: "جستجوی محصول" }), { target: { value: "چای" } });
    fireEvent.click(screen.getByRole("button", { name: "نمای فشرده" }));
    fireEvent.click(screen.getByRole("button", { name: "فیلترها" }));
    const dialog = screen.getByRole("dialog");
    expect(within(dialog).getByText("دسته‌بندی")).toBeVisible();
    expect(within(dialog).getByText("مرتب‌سازی")).toBeVisible();
    expect(within(dialog).getByText("برچسب‌ها")).toBeVisible();
    const showResults = within(dialog).getByRole("button", { name: "مشاهده نتایج" });
    expect(showResults).toBeDisabled();
    fireEvent.click(within(dialog).getByRole("switch", { name: "مخفی کردن محصولات کاتالوگ در پنجره فیلترها" }));
    expect(setCatalogHidden).not.toHaveBeenCalled();
    expect(showResults).toBeEnabled();
    fireEvent.click(showResults);
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(setSearch).toHaveBeenCalledWith("چای");
    expect(setViewMode).toHaveBeenCalledWith("compact");
    expect(setCatalogHidden).toHaveBeenCalledWith(true);
    expect(setCategoryId).not.toHaveBeenCalled();
    expect(setSort).not.toHaveBeenCalled();
    expect(clearLabels).not.toHaveBeenCalled();
  });
});
