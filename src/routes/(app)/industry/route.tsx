import { accessState } from "@/shared/access/access-state";
import { requiresIndustrySetup } from "@/shared/auth/onboarding-state";
import { isAuthenticated } from "@/shared/api/token-store";
import { Outlet, createFileRoute, redirect } from "@tanstack/react-router";

export const Route = createFileRoute("/(app)/industry")({
  beforeLoad: () => {
    if (!isAuthenticated()) {
      throw redirect({
        to: "/auth/login",
      });
    }
    const user = accessState.user();
    if (user && !requiresIndustrySetup(user)) {
      throw redirect({
        to: "/dashboard",
      });
    }
  },

  component: IndustryOnboardingLayout,
});

function IndustryOnboardingLayout() {
  return (
    <div className="app-responsive-page min-w-0 flex-1 overflow-x-hidden p-4 md:p-10">
      <Outlet />
    </div>
  );
}
