import { Callout, Card, Flex, Spinner, Text } from "@radix-ui/themes";
import { Select } from "@/shared/ui/select";
import { useState } from "react";

import { useDashboardAnalysis } from "../mutations/use-dashboard";
import { DashboardProductCard } from "./dashboard-product-card";
import { useCurrencyLabel } from "@/shared/lib/currency";

type Mode = "products" | "categories";

export function DashboardHighestValue() {
  const currencyLabel = useCurrencyLabel();
  const [mode, setMode] = useState<Mode>("products");
  const { data, isLoading, isError } = useDashboardAnalysis();
  const empty = mode === "products"
    ? data?.productValues.length === 0
    : data?.categoryValues.length === 0;

  return (
    <Flex direction="column" gap="4" className="app-responsive-page p-4" dir="rtl">
      <Flex justify="between" align="center" gap="3" wrap="wrap">
        <div>
          <Text as="div" role="heading" aria-level={1} size="6" weight="bold">ارزشمندترین‌ها</Text>
          <Text as="p" size="2" color="gray" mt="1">رتبه‌بندی بر اساس تعداد واقعی واحد × قیمت هر واحد</Text>
        </div>
        <Select.Root value={mode} onValueChange={(value) => setMode(value as Mode)}>
          <Select.Trigger aria-label="نوع رتبه‌بندی ارزش موجودی" />
          <Select.Content>
            <Select.Item value="products">محصولات</Select.Item>
            <Select.Item value="categories">دسته‌بندی‌ها</Select.Item>
          </Select.Content>
        </Select.Root>
      </Flex>

      {isLoading && <Flex justify="center" py="9"><Spinner /></Flex>}
      {isError && <Callout.Root color="red"><Callout.Text>خواندن اطلاعات محلی ممکن نبود.</Callout.Text></Callout.Root>}
      {data && data.missingPriceCount > 0 && (
        <Callout.Root color="amber"><Callout.Text>
          ارزش‌ها ناقص‌اند؛ قیمت {data.missingPriceCount.toLocaleString("fa-IR")} محصول ثبت نشده است.
        </Callout.Text></Callout.Root>
      )}
      {data && mode === "categories" && data.excludedUncategorizedValue > 0 && (
        <Text size="2" color="gray">
          ارزش محصولات بدون دسته‌بندی: {data.excludedUncategorizedValue.toLocaleString("fa-IR")} {currencyLabel} (در جمع دسته‌ها لحاظ نشده)
        </Text>
      )}
      {!isLoading && !isError && empty && (
        <Flex justify="center" py="9"><Text color="gray">مورد قیمت‌داری برای محاسبه ارزش موجودی یافت نشد.</Text></Flex>
      )}

      {data && mode === "products" && data.productValues.map(({ product, value }) => (
        <DashboardProductCard key={product.id} product={product} variant="inventory-value" valueLabel={`${value.toLocaleString("fa-IR")} ${currencyLabel}`} />
      ))}

      {data && mode === "categories" && data.categoryValues.map((category) => (
        <Card key={category.categoryId}>
          <Flex justify="between" gap="4" align="center" wrap="wrap">
            <div>
              <Text as="div" weight="bold">{category.name}</Text>
              <Text as="div" size="2" color="gray">
                {category.quantity.toLocaleString("fa-IR")} واحد از {category.pricedProductCount.toLocaleString("fa-IR")} محصول قیمت‌دار
              </Text>
              {category.missingPriceCount > 0 && <Text as="div" size="1" color="amber">
                {category.missingPriceCount.toLocaleString("fa-IR")} محصول بی‌قیمت در جمع نیست
              </Text>}
            </div>
            <div className="text-end">
              <Text as="div" size="1" color="gray">جمع تعداد × قیمت فروش هر محصول</Text>
              <Text as="div" weight="bold" color="green">{category.value.toLocaleString("fa-IR")} {currencyLabel}</Text>
            </div>
          </Flex>
        </Card>
      ))}
    </Flex>
  );
}
