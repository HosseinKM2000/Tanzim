"use client";

import Header from "@/features/app/layout/header";
import NavMenu from "@/features/app/layout/nav-menu";
import ConnectionStatus from "@/features/app/layout/connection-status";
import DesktopSidebar from "@/features/app/layout/desktop-sidebar";
import { PermissionOnboardingCard } from "@/features/permissions/components/permission-onboarding-card";
import { InteractiveGuidedTour } from "@/features/onboarding/guided-tour";
import { AndroidUpdateBanner } from "@/features/android-update/android-update-banner";
import { ForceUpdateGate } from "@/features/app-update/components/force-update-gate";
import { VoiceAssistantFab } from "@/features/voice-assistant/voice-assistant-drawer";

import { accessState } from "@/shared/access/access-state";
import { isAuthenticated as hasAuthToken } from "@/shared/api/token-store";
import { isOperationalShellReady, requiresIndustrySetup } from "@/shared/auth/onboarding-state";
import { useAuth } from "@/shared/auth/use-auth";
import { Navigate, Outlet, createFileRoute, redirect, useRouterState } from "@tanstack/react-router";

export const Route = createFileRoute("/(app)")({
  beforeLoad: ({ location }) => {
    if (!hasAuthToken()) {
      throw redirect({
        to: "/auth/login",
      });
    }
    const normalized = location.pathname.replace(/\/+$/, "") || "/";
    const user = accessState.user();
    if (normalized !== "/industry" && requiresIndustrySetup(user)) {
      throw redirect({
        to: "/industry",
      });
    }
  },

  component: ProtectedLayout,
});

function ProtectedLayout() {
  const pathname = useRouterState({
    select: (state) => state.location.pathname,
  });
  const { user, loading, isAuthenticated } = useAuth();
  const normalized = pathname.replace(/\/+$/, "") || "/";

  if (loading) return null;
  if (!isAuthenticated) return <Navigate to="/auth/login" replace />;
  if (normalized !== "/industry" && requiresIndustrySetup(user)) {
    return <Navigate to="/industry" replace />;
  }

  const showOperationalNav = isOperationalShellReady({
    isAuthenticated,
    loading,
    user,
    pathname,
  });

  return (
    <div
      className="app-shell-frame h-dvh min-h-0 overflow-hidden"
      data-nav-hidden={!showOperationalNav}
    >
      {!showOperationalNav && (
        <div className="fixed left-3 top-3 z-50">
          <ConnectionStatus />
        </div>
      )}
      {showOperationalNav && <Header />}
      <div className="app-shell-body min-h-0 min-w-0">
        {showOperationalNav && <DesktopSidebar />}
        <div className="app-shell-main min-h-0 min-w-0">
          <main
            data-scroll-restoration-id="app-shell"
            className="app-shell-content app-route-transition min-h-0 min-w-0 flex-1 overflow-x-hidden overflow-y-auto"
          >
            <ForceUpdateGate />
            <AndroidUpdateBanner />
            <PermissionOnboardingCard active={showOperationalNav} />
            <Outlet />
          </main>
          {showOperationalNav && <VoiceAssistantFab />}
        </div>
      </div>
      {showOperationalNav && <NavMenu />}
      <InteractiveGuidedTour active={showOperationalNav} />
    </div>
  );
}
