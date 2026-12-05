import { accessState } from "@/shared/access/access-state";
import { requiresIndustrySetup } from "@/shared/auth/onboarding-state";
import { isAuthenticated } from "@/shared/api/token-store";
import { createFileRoute, redirect } from "@tanstack/react-router";

export const Route = createFileRoute("/")({
  beforeLoad: () => {
    if (!isAuthenticated()) {
      throw redirect({ to: "/auth/login" });
    }
    const user = accessState.user();
    throw redirect({
      to: requiresIndustrySetup(user) ? "/industry" : "/dashboard",
    });
  },
});
