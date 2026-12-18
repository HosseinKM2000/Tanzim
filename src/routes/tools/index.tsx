import { QuickAccessPage } from "@/features/app/layout/quick-access-page";
import { toolsNavigationItems } from "@/features/app/layout/navigation-items";
import { createFileRoute } from "@tanstack/react-router";
import { CubeIcon } from "@radix-ui/react-icons";

export const Route = createFileRoute("/tools/")({ component: ToolsAccessPage });

function ToolsAccessPage() {
  return (
    <QuickAccessPage
      title="ابزارها"
      description="ابزارهای ورود و خروج داده، سازمان‌دهی موجودی، کاتالوگ و بازیابی را یکجا در دسترس دارید."
      items={toolsNavigationItems}
      icon={CubeIcon}
      sectionTo="/tools"
    />
  );
}
