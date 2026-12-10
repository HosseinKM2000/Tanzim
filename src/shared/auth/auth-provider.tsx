import { useCallback, useEffect, useMemo, useSyncExternalStore } from "react";
import type { PropsWithChildren } from "react";

import { useMe, useLogout } from "@/features/auth/mutations/use-register";
import { getToken } from "@/shared/api/token-store";

import { AuthContext } from "./auth-context";
import { accessState } from "@/shared/access/access-state";
import { storagePersistenceService } from "@/shared/lib/infrastructure/storage/storage-persistence.service";
import { recoverPhonePartitionIfNeeded } from "@/shared/lib/infrastructure/sync/phone-partition-recovery.service";

function readAccountSnapshot(revision: number) {
  // Storage reads must be refreshed when accessState publishes a change.
  void revision;
  const token = getToken();
  return { token, cachedUser: token ? accessState.user() : null };
}

export function AuthProvider({
  children,
}: PropsWithChildren) {
  const logout = useLogout();
  const revision = useSyncExternalStore(accessState.subscribe, accessState.revision, accessState.revision);
  const { token, cachedUser } = readAccountSnapshot(revision);
  const hasToken = Boolean(token);

  const {
    data: user,
    isLoading,
    isFetching,
    refetch,
  } = useMe(hasToken);

  const effectiveUser = hasToken ? user ?? cachedUser : null;

  useEffect(() => {
    if (token && token === getToken() && user) {
      const previous = accessState.user();
      accessState.saveUser(user);
      if (
        previous &&
        (previous.id !== user.id || (previous.store_id ?? previous.id) !== (user.store_id ?? user.id))
      ) {
        void recoverPhonePartitionIfNeeded(user, previous).catch(() => undefined);
      }
    }
  }, [token, user]);

  useEffect(() => {
    if (effectiveUser) void storagePersistenceService.ensure();
  }, [effectiveUser]);

  const refetchUser = useCallback(async () => {
    await refetch();
  }, [refetch]);

  const value = useMemo(
    () => ({
      user: effectiveUser,

      // A cached, user-bound account is enough to unlock supported local
      // routes. Online revalidation continues in the background and must not
      // blank the offline application while the backend is slow or down.
      loading: hasToken && !effectiveUser && (isLoading || isFetching),

      isAuthenticated: !!effectiveUser,

      logout,

      refetchUser,
    }),
    [
      effectiveUser,
      hasToken,
      isLoading,
      isFetching,
      logout,
      refetchUser,
    ],
  );

  return (
    <AuthContext.Provider value={value}>
      {children}
    </AuthContext.Provider>
  );
}
