import {VoiceAssistantFab} from "@/features/voice-assistant/voice-assistant-drawer";
import { Navigate, Outlet, useRouterState } from "@tanstack/react-router";

import Header from "./header";
import NavMenu from "./nav-menu";
import DesktopSidebar from "./desktop-sidebar";
import { useAuth } from "@/shared/auth/use-auth";
import { isOperationalShellReady, requiresIndustrySetup } from "@/shared/auth/onboarding-state";

export function SectionLayout() {
  const pathname = useRouterState({
    select: (state) => state.location.pathname,
  });
  const { user, loading, isAuthenticated } = useAuth();

  if (loading) return null;
  if (!isAuthenticated) return <Navigate to="/auth/login" replace />;
  if (requiresIndustrySetup(user)) {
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
      {showOperationalNav && <Header />}
      <div className="app-shell-body min-h-0 min-w-0">
        {showOperationalNav && <DesktopSidebar />}
        <div className="app-shell-main min-h-0 min-w-0">
          <main className="workspace-shell app-responsive-page app-shell-content min-h-0 min-w-0 flex-1 overflow-x-hidden overflow-y-auto">
            <Outlet />
          </main>
          {showOperationalNav && (pathname.startsWith("/tools") || ["/setting/appearance","/setting/products","/setting/support"].includes(pathname)) && <VoiceAssistantFab />}
        </div>
      </div>
      {showOperationalNav && <NavMenu />}
    </div>
  );
}
