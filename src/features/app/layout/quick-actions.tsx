import { Popover, Flex, Text } from "@radix-ui/themes";
import { PlusIcon } from "@radix-ui/react-icons";
import { Link } from "@tanstack/react-router";
import { accessState } from "@/shared/access/access-state";
import { useEntitlementAccess } from "@/shared/access/use-entitlement";
import { useAuth } from "@/shared/auth/use-auth";
import { toolsNavigationItems, visibleNavigationItems } from "./navigation-items";

export function QuickActions({ desktop = false }: { desktop?: boolean }) {
  const access = useEntitlementAccess();
  const { user } = useAuth();
  const tools = visibleNavigationItems(toolsNavigationItems, user, access);
  const create = !access.requiresOnlineVerification && accessState.canWrite() && accessState.hasStorePermission("products.create");
  return <Popover.Root><Popover.Trigger><button type="button" aria-label="ثبت و دسترسی سریع" className={desktop ? "desktop-sidebar-add" : "app-bottom-navigation-add relative min-w-0"}>
    <span className={desktop ? "" : "app-bottom-navigation-add-button"}><PlusIcon width={desktop ? 20 : 32} height={desktop ? 20 : 32} /></span>
    {desktop && <span className="desktop-sidebar-label">ثبت و دسترسی سریع</span>}
  </button></Popover.Trigger><Popover.Content dir="rtl" maxWidth="310px">
    <Flex direction="column" gap="3"><Text weight="bold">ثبت و دسترسی سریع</Text>
      {create && <Popover.Close><Link to="/inventory/add" search={{catalogId: undefined}}>ثبت محصول</Link></Popover.Close>}
      {tools.filter(item => ["invoices", "scanner", "counterparties"].includes(item.id)).map(item => <Popover.Close key={item.id}><Link to={item.to}>{item.id === "invoices" && accessState.hasStorePermission("invoices.post") ? "ثبت فاکتور" : item.label}</Link></Popover.Close>)}
      <Popover.Close><Link to="/inventory/list">فهرست موجودی</Link></Popover.Close>
    </Flex></Popover.Content></Popover.Root>;
}
