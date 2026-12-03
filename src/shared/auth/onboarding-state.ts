import { isAdmin } from "@/shared/access/authorization";
import type { User } from "@/features/auth/types";

export function requiresIndustrySetup(user: User | null | undefined): boolean {
  if (!user || isAdmin(user)) return false;
  return user.is_store_owner !== false && !user.industry_id;
}

export function isAuthOrOnboardingPath(pathname: string): boolean {
  const normalized = pathname.replace(/\/+$/, "") || "/";
  return (
    normalized === "/" ||
    normalized.startsWith("/auth") ||
    normalized.startsWith("/legal") ||
    normalized === "/industry"
  );
}

export function isOperationalShellReady(params: {
  isAuthenticated: boolean;
  loading: boolean;
  user: User | null | undefined;
  pathname: string;
}): boolean {
  if (isAuthOrOnboardingPath(params.pathname)) {
    return false;
  }
  if (!params.isAuthenticated || params.loading || !params.user) {
    return false;
  }
  if (requiresIndustrySetup(params.user)) {
    return false;
  }
  return true;
}
