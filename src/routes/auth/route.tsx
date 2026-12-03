import { Outlet, createFileRoute, redirect } from "@tanstack/react-router";

import { accessState } from "@/shared/access/access-state";
import { requiresIndustrySetup } from "@/shared/auth/onboarding-state";
import { isAuthenticated } from "@/shared/api/token-store";

export const Route = createFileRoute("/auth")({
  beforeLoad: () => {
    if (isAuthenticated()) {
      const user = accessState.user();
      throw redirect({
        to: requiresIndustrySetup(user) ? "/industry" : "/dashboard",
      });
    }
  },

  component: ProtectedLayout,
});

function ProtectedLayout() {
  return <Outlet />;
}
