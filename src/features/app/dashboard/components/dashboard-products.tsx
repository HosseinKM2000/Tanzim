import { Callout, Flex, Spinner, Text } from "@radix-ui/themes";

import { useDashboardProducts } from "../mutations/use-dashboard";
import { DashboardFilters, type DashboardFilter } from "../types";
import { DashboardProductCard, type DashboardProductVariant } from "./dashboard-product-card";

type DashboardProductsProps = {
  filter: DashboardFilter;
};

const DashboardProducts = ({ filter }: DashboardProductsProps) => {
  const { data, isLoading, isError } = useDashboardProducts(filter);

  const products = data?.products ?? [];
  const variant: DashboardProductVariant = filter === DashboardFilters.ALL ? "total"
    : filter === DashboardFilters.TODAY ? "today"
    : filter === DashboardFilters.INVENTORY_VALUE ? "inventory-value"
    : filter === DashboardFilters.LOW_STOCK || filter === DashboardFilters.URGENT_PURCHASE ? "low"
    : filter === DashboardFilters.OUT_OF_STOCK ? "out"
    : filter === DashboardFilters.BELOW_COST ? "below-cost"
    : filter === DashboardFilters.NO_PRICE ? "missing-price" : "standard";

  return (
    <Flex direction="column" gap="4" className="app-responsive-page p-4" dir="rtl">
      <Text size="6" weight="bold">
        {data?.title ?? ""}
      </Text>

      {filter === DashboardFilters.URGENT_PURCHASE && (
        <Callout.Root color="amber">
          <Callout.Text>
            این فهرست کالاهایی را نشان می‌دهد که هشدار کمبودشان فعال است و موجودی فعلی به حد هشدار یا پایین‌تر رسیده است. حد هشدار فقط برای اولویت بررسی است و مقدار خرید پیشنهادی محسوب نمی‌شود.
          </Callout.Text>
        </Callout.Root>
      )}

      {filter === DashboardFilters.BELOW_COST && (
        <Callout.Root color="amber">
          <Callout.Text>
            نیازمند بررسی: قیمت فروش این کالاها کمتر از قیمت خرید ثبت‌شده است. اگر فروش زیر قیمت خرید عمدی نیست، روی هر کالا بزنید و قیمت را اصلاح کنید.
          </Callout.Text>
        </Callout.Root>
      )}

      {isLoading && (
        <Flex justify="center" align="center" py="9">
          <Spinner />
        </Flex>
      )}

      {isError && (
        <Callout.Root color="red">
          <Callout.Text>خطا در دریافت محصولات</Callout.Text>
        </Callout.Root>
      )}

      {!isLoading && !isError && products.length === 0 && (
        <Flex justify="center" align="center" py="9">
          <Text color="gray">محصولی یافت نشد</Text>
        </Flex>
      )}

      {products.map((product) => <DashboardProductCard key={product.id} product={product} variant={variant} />)}
    </Flex>
  );
};

export default DashboardProducts;
