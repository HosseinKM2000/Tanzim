import { Theme } from "@radix-ui/themes";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";

import { BulkProductPicker, ProductPicker } from "@/features/app/inventory/components/product-picker";
import { product } from "../helpers/product";

describe("ProductPicker", () => {
  it("searches custom product options with thumbnails and returns the selected id", async () => {
    const user = userEvent.setup();
    const onChange = vi.fn();
    const products = [
      product({ id: 11, catalog_product_id: 101, custom_label: "چای بهاره", image_url: "/tea.webp" }),
      product({ id: 22, catalog_product_id: 202, custom_label: "برنج ایرانی", image_url: "/rice.webp" }),
    ];

    const view = render(
      <Theme>
        <ProductPicker products={products} value="" label="انتخاب محصول آزمون" onChange={onChange} />
      </Theme>,
    );

    await user.click(screen.getByRole("button", { name: "انتخاب محصول آزمون" }));
    expect(view.container.ownerDocument.querySelectorAll(".product-picker-thumb")).toHaveLength(3);
    expect(screen.getByRole("searchbox")).not.toHaveFocus();

    await user.click(screen.getByRole("searchbox"));
    await user.type(screen.getByRole("searchbox"), "برنج");
    expect(screen.queryByRole("option", { name: /چای بهاره/ })).not.toBeInTheDocument();
    await user.click(screen.getByRole("option", { name: /برنج ایرانی/ }));
    expect(onChange).not.toHaveBeenCalled();
    await user.click(screen.getByRole("button", { name: "تأیید محصول" }));

    expect(onChange).toHaveBeenCalledWith("22");
  });

  it("confirms multiple products together and can cancel without changing rows", async () => {
    const user = userEvent.setup();
    const onConfirm = vi.fn();
    const products = [
      product({ id: 11, custom_label: "چای بهاره" }),
      product({ id: 22, custom_label: "برنج ایرانی" }),
    ];
    render(<Theme><BulkProductPicker products={products} onConfirm={onConfirm} /></Theme>);

    await user.click(screen.getByRole("button", { name: "انتخاب محصولات" }));
    await user.click(screen.getByRole("option", { name: /چای بهاره/ }));
    await user.click(screen.getByRole("option", { name: /برنج ایرانی/ }));
    await user.click(screen.getByRole("button", { name: "تأیید ۲ محصول" }));
    expect(onConfirm).toHaveBeenCalledWith(["11", "22"]);

    await user.click(screen.getByRole("button", { name: "انتخاب محصولات" }));
    await user.click(screen.getByRole("option", { name: /چای بهاره/ }));
    await user.click(screen.getByRole("button", { name: "لغو" }));
    expect(onConfirm).toHaveBeenCalledTimes(1);
  });
});
