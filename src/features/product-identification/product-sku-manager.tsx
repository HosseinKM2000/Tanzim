import type { Product } from "@/features/app/inventory/types";
import { productKeys } from "@/features/app/inventory/query/query-keys";
import { Button } from "@/shared/ui/button/button";
import { TextInput } from "@/shared/ui/form/input/text-input";
import { userErrorMessage } from "@/shared/lib/presentation/user-error";
import { Box, Callout, Card, Flex, Text } from "@radix-ui/themes";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { toast } from "sonner";
import { getIdentificationSettingsForProductForm } from "./identification-settings.api";
import { productSkuRepository } from "./product-sku.repository";
import { productSkuService } from "./product-sku.service";

export function ProductSkuManager({ product, readOnly }: { product: Product; readOnly: boolean }) {
  const queryClient = useQueryClient();
  const [value, setValue] = useState("");
  const history = useQuery({
    queryKey: ["product-skus", product.id],
    queryFn: () => productSkuRepository.forProduct(product.id),
  });
  const policy = useQuery({
    queryKey: ["store-identification-settings", "product-form"],
    queryFn: getIdentificationSettingsForProductForm,
    staleTime: 60_000,
  });
  const active = history.data?.find((item) => item.status === "active") ?? null;
  const canReplace = policy.data?.sku_mode === "manual"
    || policy.data?.sku_mode === "hybrid"
    || (policy.data?.sku_mode === "automatic" && policy.data.allow_manual_override);
  const mutation = useMutation({
    mutationFn: () => {
      if (!active) throw new Error("SKU_NOT_FOUND");
      return productSkuService.replace(active.id, value);
    },
    onSuccess: async () => {
      setValue("");
      await queryClient.invalidateQueries({ queryKey: ["product-skus", product.id] });
      await queryClient.invalidateQueries({ queryKey: productKeys.all });
      toast.success("SKU جدید ثبت و SKU قبلی بازنشسته شد");
    },
    onError: (error) => toast.error(userErrorMessage(error, "تعویض SKU انجام نشد.")),
  });

  return <Card size="3" className="rounded-3xl md:col-span-3">
    <Flex direction="column" gap="3">
      <Box>
        <Text as="div" size="5" weight="bold">کد محصول (SKU)</Text>
        <Text as="div" size="2" color="gray" mt="1">SKU قبلی هرگز overwrite یا بازیافت نمی‌شود و در تاریخچه باقی می‌ماند.</Text>
      </Box>
      <Flex direction={{ initial: "column", sm: "row" }} gap="3" align={{ sm: "end" }}>
        <Box className="grow">
          <Text as="div" size="2" color="gray">SKU فعال</Text>
          <Text as="div" dir="ltr" weight="bold">{active?.raw_value ?? product.primary_sku ?? "—"}</Text>
        </Box>
        {!readOnly && active && canReplace ? <>
          <Box className="grow"><TextInput dir="ltr" maxLength={160} value={value} placeholder="SKU جایگزین" onChange={(event) => setValue(event.target.value)} /></Box>
          <Button type="button" variant="soft" disabled={!value.trim()} loading={mutation.isPending} onClick={() => mutation.mutate()}>ثبت جایگزین</Button>
        </> : null}
      </Flex>
      {(history.data?.filter((item) => item.status === "retired").length ?? 0) > 0 ? <Text size="1" color="gray">{history.data?.filter((item) => item.status === "retired").length.toLocaleString("fa-IR")} SKU بازنشسته در تاریخچه محفوظ است.</Text> : null}
      {!readOnly && active && !canReplace ? <Callout.Root color="amber"><Callout.Text>سیاست فعلی فروشگاه اجازه جایگزینی دستی SKU را نمی‌دهد.</Callout.Text></Callout.Root> : null}
    </Flex>
  </Card>;
}
