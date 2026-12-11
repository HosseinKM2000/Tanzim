import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { industryKeys } from "../query/query-keys";
import {
  createIndustry,
  deleteIndustry,
  getIndustries,
  setIndustry,
  updateIndustry,
} from "../api/industry.api";
import { toast } from "sonner";
import { ApiError } from "@/shared/api/api-error";
import { authKeys } from "@/features/auth/query/query-keys";
import type { User } from "@/features/auth/types";
import { useNavigate } from "@tanstack/react-router";
import { syncMetadataStorage } from "@/shared/lib/infrastructure/storage/sync-metadata-storage";
import { syncService } from "@/shared/lib/infrastructure/sync/sync-service";
import { queueService } from "@/shared/lib/infrastructure/sync/queue.service";
import { accessState } from "@/shared/access/access-state";

export function useIndustries() {
  return useQuery({
    queryKey: industryKeys.all,
    queryFn: getIndustries,

    staleTime: Infinity,

    gcTime: Infinity,
  });
}

export function useCreateIndustry() {
  const qc = useQueryClient();

  return useMutation({
    mutationFn: createIndustry,

    onSuccess() {
      toast.success("اطلاعات با موفقیت ثبت شد!");
      qc.invalidateQueries({
        queryKey: industryKeys.all,
      });
    },
  });
}

export function useUpdateIndustry() {
  const qc = useQueryClient();

  return useMutation({
    mutationFn: updateIndustry,

    onSuccess() {
      toast.success("تنظیمات حوزه کاری ذخیره شد.");
      qc.invalidateQueries({
        queryKey: industryKeys.all,
      });
    },
  });
}

export function useDeleteIndustry() {
  const qc = useQueryClient();

  return useMutation({
    mutationFn: deleteIndustry,

    onSuccess() {
      toast.success("حوزه کاری حذف شد.");
      qc.invalidateQueries({
        queryKey: industryKeys.all,
      });
    },
    onError(error) {
      toast.error(
        error instanceof ApiError && error.message === "INDUSTRY_HAS_CATALOG_PRODUCTS"
          ? "حذف این حوزه کاری امکان‌پذیر نیست؛ محصولات کاتالوگ به آن وابسته هستند."
          : error instanceof ApiError && error.message === "INDUSTRY_HAS_USERS"
            ? "حذف این حوزه کاری امکان‌پذیر نیست؛ حساب‌های کاربری به آن وابسته هستند."
          : "حذف حوزه کاری ناموفق بود.",
      );
    },
  });
}

export function formatIndustryErrorMessage(error: unknown): string {
  const raw =
    error instanceof ApiError
      ? error.message
      : error instanceof Error
        ? error.message
        : "";

  switch (raw) {
    case "LEGACY_STORE_REVIEW_REQUIRED":
      return "این فروشگاه از قبل کالا و موجودی ثبت‌شده دارد؛ بنابراین تغییر یا ثبت خودکار حوزه کاری برای حفظ اطلاعات فعلی غیرفعال است. در صورت نیاز با پشتیبانی تنظیم تماس بگیرید.";
    case "BUSINESS_DOMAIN_LOCKED":
      return "حوزه کاری این فروشگاه قبلاً تثبیت شده است و امکان تغییر آن وجود ندارد.";
    case "TAXONOMY_ADOPTION_ENDPOINT_REQUIRED":
      return "برای ثبت حوزه کاری جدید لطفاً صفحه را تازه‌سازی کنید و دوباره تلاش نمایید.";
    case "TAXONOMY_ADOPTION_DISABLED":
      return "ثبت حوزه‌های کاری جدید در حال حاضر غیرفعال است.";
    default:
      return raw || "ثبت حوزه کاری ناموفق بود.";
  }
}

export function useSetIndustry() {
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async (industryId: number) => {
      await syncService.sync();
      if ((await queueService.count()) > 0) {
        throw new Error(
          "پیش از تغییر حوزه کاری، تغییرات محلی در انتظار همگام‌سازی را برطرف کنید.",
        );
      }
      return setIndustry(industryId);
    },
    onSuccess: async (data: User) => {
      accessState.saveUser(data);
      await syncMetadataStorage.set("product-sync-cursor", 0);

      await syncMetadataStorage.set("product-sync-initialized", 0);

      await syncService.sync();

      await queryClient.setQueryData(authKeys.me, (old: User) => {
        if (!old) return old;

        return {
          ...old,
          industry_id: data?.industry_id,
        };
      });
      toast.success("حوزه کاری ثبت شد.");
      navigate({
        to: "/dashboard",
      });
    },
    onError: (error) => {
      toast.error(formatIndustryErrorMessage(error));
    },
  });
}
