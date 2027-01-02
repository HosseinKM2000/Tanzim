import { ApiError } from "@/shared/api/api-error";
import { useNavigate } from "@tanstack/react-router";
import { toast } from "sonner";

import { useCreateProduct } from "../mutations/use-products";
import { ProductForm } from "./inventory-form";
import type { Product } from "../types";
import { userErrorMessage } from "@/shared/lib/presentation/user-error";
import { useCatalogAdoptionStatus, useCatalogProduct } from "@/features/setting/mutations/use-catalog";
import { catalogAdoptionDraft } from "../services/catalog-adoption-draft";
import { Callout, Flex, Spinner } from "@radix-ui/themes";

const AddProductForm = ({ catalogId }: { catalogId?: number }) => {
  const navigate = useNavigate();
  const createProduct = useCreateProduct();
  const adoptionStatus = useCatalogAdoptionStatus();
  const catalog = useCatalogProduct(catalogId ?? 0, Boolean(catalogId) && adoptionStatus.data?.enabled === true);

  if (catalogId && (adoptionStatus.isLoading || catalog.isLoading)) {
    return <Flex justify="center" py="8"><Spinner size="3" /></Flex>;
  }
  if (catalogId && (adoptionStatus.isError || adoptionStatus.data?.enabled !== true || catalog.isError || !catalog.data)) {
    return <Callout.Root color="red" dir="rtl"><Callout.Text>این محصول کاتالوگ برای افزودن در دسترس نیست.</Callout.Text></Callout.Root>;
  }
  const initial = catalog.data ? catalogAdoptionDraft(catalog.data) : undefined;

  return (
    <ProductForm
      mode="create"
      initial={initial}
      submitting={createProduct.isPending}
      errorMessage={createProduct.error instanceof ApiError ? userErrorMessage(createProduct.error, "ایجاد محصول انجام نشد.") : null}
      onSubmit={(input, pendingBarcodes, pendingSku, clearDraft) => createProduct.mutate({ product: input as Product, pendingBarcodes, pendingSku }, {
        onSuccess: async () => {
          await clearDraft?.();
          toast.success("محصول و شناسه‌های آن ایجاد شد");
          void navigate({ to: "/inventory/list" });
        },
        onError: (error) => toast.error(userErrorMessage(error, "ایجاد محصول انجام نشد.")),
      })}
    />
  );
};

export default AddProductForm;
