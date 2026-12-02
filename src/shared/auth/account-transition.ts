import type { QueryClient } from "@tanstack/react-query";

import type { User } from "@/features/auth/types";
import { accessState } from "@/shared/access/access-state";

/** Prevents in-memory query results from crossing an authenticated account or store boundary. */
export function transitionToAccount(queryClient: QueryClient, user: User) {
  const current = accessState.user();
  if (current?.id !== user.id || (current?.store_id ?? null) !== (user.store_id ?? null)) {
    queryClient.removeQueries();
  }
  accessState.saveUser(user);
}
