import type { QueryClient } from "@tanstack/react-query";

import type { User } from "@/features/auth/types";
import { accessState } from "@/shared/access/access-state";
import { recordPhonePartition } from "@/shared/lib/infrastructure/sync/phone-partition-recovery.service";

/** Prevents in-memory query results from crossing an authenticated account or store boundary. */
export function transitionToAccount(queryClient: QueryClient, user: User): User | null {
  const current = accessState.user();
  if (current) recordPhonePartition(current);
  if (current?.id !== user.id || (current?.store_id ?? null) !== (user.store_id ?? null)) {
    queryClient.removeQueries();
  }
  accessState.saveUser(user);
  return current;
}
