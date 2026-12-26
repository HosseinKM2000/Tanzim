import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";

import { dashboardKeys } from "@/features/app/dashboard/query/dashboard-query-keys";
import { networkService } from "@/shared/lib/infrastructure/network/network-service";
import { syncService } from "@/shared/lib/infrastructure/sync/sync-service";

import { productKeys } from "../query/query-keys";

import { inventoryService } from "../services/inventory-service";

import type { Product, ProductInput, ProductListParams } from "../types";
import type { PendingBarcodeInput } from "@/features/barcode/types";
import type { BulkProductIntent, PendingProductSkuInput } from "../services/inventory-service";
import { exportKeys, planKeys } from "@/features/setting/query/query-keys";
import { notifySubscriptionRestriction } from "@/shared/access/subscription-limit";

function useInvalidateProducts() {
  const queryClient = useQueryClient();

  return () => {
    queryClient.invalidateQueries({ queryKey: productKeys.all });

    queryClient.invalidateQueries({ queryKey: dashboardKeys.all });
    queryClient.invalidateQueries({ queryKey: exportKeys.all });
    queryClient.invalidateQueries({ queryKey: planKeys.localUsage });
    queryClient.invalidateQueries({ queryKey: planKeys.usage });

    if (networkService.isOnline()) {
      void syncService.sync();
    } else {
      void syncService.refreshPending();
    }
  };
}

export function useProducts(params: ProductListParams = {}) {
  return useQuery({
    queryKey: productKeys.list(params),

    queryFn: () => inventoryService.getAll({ ...params, include_hidden: false }),

    staleTime: 0,
  });
}

export function useProduct(id: number | undefined) {
  return useQuery<Product | undefined>({
    queryKey: productKeys.detail(id ?? -1),

    queryFn: () => inventoryService.get(id as number),

    enabled: id !== undefined,
  });
}

export function useCreateProduct() {
  const invalidate = useInvalidateProducts();

  return useMutation({
    mutationFn: ({ product, pendingBarcodes, pendingSku }: { product: Product; pendingBarcodes: PendingBarcodeInput[]; pendingSku?: PendingProductSkuInput | null }) =>
      inventoryService.create(product, pendingBarcodes, pendingSku),

    onSuccess() {
      invalidate();
    },
    onError(error) {
      notifySubscriptionRestriction(error);
    },
  });
}

export function useCreateProducts() {
  const invalidate = useInvalidateProducts();
  return useMutation({
    mutationFn: (products: Product[]) => inventoryService.createMany(products),
    onSuccess: invalidate,
    onError: notifySubscriptionRestriction,
  });
}

export function useAdoptCatalogFamily() {
  const invalidate = useInvalidateProducts();
  return useMutation({
    mutationFn: (products: Product[]) => inventoryService.adoptCatalogFamily(products),
    onSuccess: invalidate,
    onError: notifySubscriptionRestriction,
  });
}

export function useUpdateProduct() {
  const invalidate = useInvalidateProducts();

  return useMutation({
    mutationFn: ({ id, input }: { id: number; input: ProductInput }) =>
      inventoryService.update(id, input),

    onSuccess() {
      invalidate();
    },
    onError(error) {
      notifySubscriptionRestriction(error);
    },
  });
}

export function useAdjustProductQuantity() {
  const invalidate = useInvalidateProducts();

  return useMutation({
    mutationFn: ({ id, delta }: { id: number; delta: number }) =>
      inventoryService.adjustQuantity(id, delta),

    onSuccess() {
      invalidate();
    },
  });
}

export function useDeleteProduct() {
  const invalidate = useInvalidateProducts();

  return useMutation({
    mutationFn: (id: number) => inventoryService.remove(id),

    onSuccess() {
      invalidate();
    },
  });
}

export function useBulkUpdateProducts() {
  const invalidate = useInvalidateProducts();
  return useMutation({
    mutationFn: ({ ids, intent }: { ids: number[]; intent: BulkProductIntent }) =>
      inventoryService.bulkUpdate(ids, intent),
    onSuccess: invalidate,
    onError: notifySubscriptionRestriction,
  });
}

export function useBulkDeleteProducts() {
  const invalidate = useInvalidateProducts();
  return useMutation({
    mutationFn: (ids: number[]) => inventoryService.bulkRemove(ids),
    onSuccess: invalidate,
    onError: notifySubscriptionRestriction,
  });
}
