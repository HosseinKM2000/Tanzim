import { Box, Text } from "@radix-ui/themes";
import { Link, useRouterState } from "@tanstack/react-router";
import { primaryNavigationItems } from "./navigation-items";
import { isPathActive, isPrimaryNavigationActive } from "@/shared/lib/navigation/is-path-active";
import { useAuth } from "@/shared/auth/use-auth";
import { PersonIcon } from "@radix-ui/react-icons";
import { QuickActions } from "./quick-actions";
import { isAdmin } from "@/shared/access/authorization";

import type { NavigationItem } from "./navigation-items";
import { useNavigationLayout } from "./use-navigation-layout";
import { useDraggableAdminShortcut } from "./use-draggable-admin-shortcut";
import { isOperationalShellReady } from "@/shared/auth/onboarding-state";

type Props = {
  hidden?: boolean;
};

function NavigationLink({ item, active }: { item: NavigationItem; active: boolean }) {
  const Icon = item.icon;
  return (
    <Link
      to={item.to}
      data-active={active}
      className="app-bottom-navigation-item relative flex min-w-0 flex-col items-center justify-center px-2 py-2 transition-all duration-200 ease-out active:scale-95"
    >
      <Box className={`absolute -top-2 left-1/2 -translate-x-1/2 transition-all duration-300 ${active ? "opacity-100" : "opacity-0"}`}>
        <Box className="app-navigation-indicator h-[3px] w-12 rounded-full" />
      </Box>
      <Box className={`app-navigation-icon transition-all duration-200 ${active ? "scale-105" : ""}`}>
        <Icon width={20} height={20} />
      </Box>
      <Text size="1" className="app-bottom-navigation-label mt-1 whitespace-nowrap transition-all duration-200">
        {item.label}
      </Text>
    </Link>
  );
}

const NavMenu = ({ hidden = false }: Props) => {
  const { navigationRef, keyboardOpen } = useNavigationLayout();

  const pathname = useRouterState({
    select: (state) => state.location.pathname,
  });
  const { user, loading, isAuthenticated } = useAuth();
  const showNavigation = !hidden && isOperationalShellReady({
    isAuthenticated,
    loading,
    user,
    pathname,
  });
  const administrator = isAdmin(user);
  const adminShortcut = useDraggableAdminShortcut(navigationRef, administrator);
  const items = primaryNavigationItems(user);
  const beforeAction = items.slice(0, 2);
  const afterAction = items.slice(2);
  if (!showNavigation) return null;
  return (
    <nav
      ref={navigationRef}
      dir="rtl"
      className="
        app-bottom-navigation
        z-50
        fixed
        w-full
        bottom-0
        overflow-visible
      "
      data-hidden={hidden || keyboardOpen}
      data-has-primary-action="true"
      aria-hidden={hidden || keyboardOpen}
      aria-label="ناوبری اصلی"
    >
      {administrator && (
        <Link
          to="/management"
          aria-label="مدیریت"
          aria-current={isPathActive(pathname, "/management") ? "page" : undefined}
          data-active={isPathActive(pathname, "/management")}
          className="app-admin-shortcut"
          style={adminShortcut.style}
          title="برای جابه‌جایی بکشید"
          draggable={false}
          onClick={adminShortcut.onClick}
          onPointerDown={adminShortcut.onPointerDown}
          onPointerMove={adminShortcut.onPointerMove}
          onPointerUp={adminShortcut.onPointerUp}
          onPointerCancel={adminShortcut.onPointerCancel}
        >
          <PersonIcon width="22" height="22" aria-hidden="true" />
        </Link>
      )}
      <Box
        className="
          app-bottom-navigation-surface
          relative
          grid
          grid-cols-5
          border
          px-1
          py-2
          backdrop-blur-2xl
        "
      >
        <span className="app-bottom-navigation-notch" aria-hidden="true" />
        {beforeAction.map((item) => (
          <NavigationLink key={item.to} item={item} active={isPrimaryNavigationActive(pathname, item.to)} />
        ))}
        <QuickActions />
        {afterAction.map((item) => (
          <NavigationLink key={item.to} item={item} active={isPrimaryNavigationActive(pathname, item.to)} />
        ))}
      </Box>
    </nav>
  );
};

export default NavMenu;
