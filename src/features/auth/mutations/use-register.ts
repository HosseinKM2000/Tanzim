import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { toast } from "sonner";

import { clearToken, setToken } from "@/shared/api/token-store";
import { syncService } from "@/shared/lib/infrastructure/sync/sync-service";
import { syncMetadataStorage } from "@/shared/lib/infrastructure/storage/sync-metadata-storage";

import {
  getMe,
  login,
  logout,
  register,
  requestOtp,
  verifyOtp,
  updatePassword,
  updateProfile,
} from "../api/auth.api";

import type { AuthResponse } from "../types";
import { authKeys } from "../query/query-keys";
import { accessState } from "@/shared/access/access-state";
import { entitlementService } from "@/shared/access/entitlement-service";
import { transitionToAccount } from "@/shared/auth/account-transition";
import { logAppOperation } from "@/shared/lib/diagnostics/remote-logger";
import { captureSyncAccountContext, isSyncAccountCurrent } from "@/shared/lib/infrastructure/sync/sync-account-context";
import { recoverPhonePartitionIfNeeded } from "@/shared/lib/infrastructure/sync/phone-partition-recovery.service";



export function useMe(enabled = true) {
  return useQuery({
    queryKey: authKeys.me,
    queryFn: getMe,
    enabled,
    retry: false,
  });
}

export function useLogin() {
  const navigate = useNavigate();
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: login,

    onSuccess: async (data: AuthResponse, variables) => {
      setToken(data.access_token, variables.remember ?? true);
      const previousUser = transitionToAccount(queryClient, data.user);

      if (data.user.temporary_password_required) {
        queryClient.setQueryData(authKeys.me, data.user);
        toast.warning("برای ادامه رمز عبور موقت را تغییر دهید");
        await navigate({ to: "/setting/security" });
        return;
      }

      const recovered = await recoverPhonePartitionIfNeeded(data.user, previousUser).catch(() => null);
      if (recovered?.recovered && recovered.counts.products > 0) {
        toast.success(`کش محلی شما بازیابی شد (${recovered.counts.products} کالا در صف همگام‌سازی قرار گرفت)`);
      }

      await entitlementService.verify();

      await syncMetadataStorage.set("product-sync-cursor", 0);

      await syncMetadataStorage.set("product-sync-initialized", 0);

      await syncService.sync();

      queryClient.setQueryData(authKeys.me, data.user);

      await queryClient.invalidateQueries({
        queryKey: authKeys.me,
      });

      toast.success("با موفقیت وارد شدید");

      logAppOperation(
        "login",
        `ورود موفق کاربر به حساب: ${data.user.phone || data.user.id}`,
        { role: data.user.role },
        "auth",
        data.user.store_id ?? data.user.id,
        data.user.phone
      );

      navigate({
        to: "/dashboard",
      });
    },
  });
}

export function useRequestOtp() {
  return useMutation({
    mutationFn: requestOtp,
  });
}

export function useVerifyOtp() {
  const navigate = useNavigate();
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: verifyOtp,

    onSuccess: async (data: AuthResponse, variables) => {
      setToken(data.access_token, variables.remember ?? true);
      const previousUser = transitionToAccount(queryClient, data.user);

      if (data.user.temporary_password_required) {
        queryClient.setQueryData(authKeys.me, data.user);
        toast.warning("برای ادامه رمز عبور موقت را تغییر دهید");
        await navigate({ to: "/setting/security" });
        return;
      }

      queryClient.setQueryData(authKeys.me, data.user);
      const account = captureSyncAccountContext();
      toast.success("با موفقیت وارد شدید");
      await navigate({ to: "/", replace: true });

      // Sync failures leave entitlement verification pending, without reopening the OTP form.
      void (async () => {
        if (!isSyncAccountCurrent(account)) return;
        const recovered = await recoverPhonePartitionIfNeeded(data.user, previousUser).catch(() => null);
        if (recovered?.recovered && recovered.counts.products > 0) {
          toast.success(`کش محلی شما بازیابی شد (${recovered.counts.products} کالا در صف همگام‌سازی قرار گرفت)`);
        }
        if (!isSyncAccountCurrent(account) || !await entitlementService.verify()) return;
        if (!isSyncAccountCurrent(account)) return;
        await syncMetadataStorage.set("product-sync-cursor", 0);
        if (!isSyncAccountCurrent(account)) return;
        await syncMetadataStorage.set("product-sync-initialized", 0);
        if (isSyncAccountCurrent(account)) await syncService.sync();
      })().catch(() => {
        // The existing sync listeners retry on reconnect and focus.
      });
    },
  });
}

export function useRegister() {
  const navigate = useNavigate();
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: register,

    onSuccess: async (data: AuthResponse) => {
      setToken(data.access_token);
      const previousUser = transitionToAccount(queryClient, data.user);

      queryClient.setQueryData(authKeys.me, data.user);
      toast.success("ثبت نام با موفقیت انجام شد");

      logAppOperation(
        "register",
        `ثبت‌نام فروشگاه/کاربر جدید: ${data.user.phone || data.user.id}`,
        { role: data.user.role },
        "auth",
        data.user.store_id ?? data.user.id,
        data.user.phone
      );

      const recovered = await recoverPhonePartitionIfNeeded(data.user, previousUser).catch(() => null);
      if (recovered?.recovered && recovered.counts.products > 0) {
        toast.success(`کش محلی شما بازیابی شد (${recovered.counts.products} کالا در صف همگام‌سازی قرار گرفت)`);
      }

      await navigate({ to: data.user.industry_id ? "/dashboard" : "/industry" });
      await entitlementService.verify();
      await syncMetadataStorage.set("product-sync-cursor", 0);
      await syncMetadataStorage.set("product-sync-initialized", 0);
      await syncService.sync();
    },
  });
}

export function useUpdateProfile() {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: updateProfile,

    onSuccess: (user) => {
      accessState.saveUser(user);
      queryClient.setQueryData(authKeys.me, user);

      toast.success("اطلاعات بروزرسانی شد");
    },
  });
}

export function useUpdatePassword() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: updatePassword,

    onSuccess: async () => {
      const user = await getMe();
      accessState.saveUser(user);
      queryClient.setQueryData(authKeys.me, user);
      toast.success("رمز عبور تغییر کرد");
    },
  });
}

export function useLogout() {
  const navigate = useNavigate();
  const queryClient = useQueryClient();

  return async () => {
    // Start revocation with the current token, then end the local session immediately.
    void logout().catch(() => undefined);
    clearToken();
    accessState.clear();
    queryClient.clear();
    await navigate({ to: "/auth/login", replace: true });
  };
}
