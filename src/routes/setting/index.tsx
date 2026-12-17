import { QuickAccessPage } from "@/features/app/layout/quick-access-page";
import { settingsNavigationItems } from "@/features/app/layout/navigation-items";
import { useLogout } from "@/features/auth/mutations/use-register";
import { Button } from "@/shared/ui/button/button";
import { ExitIcon, GearIcon, RocketIcon } from "@radix-ui/react-icons";
import { createFileRoute, useNavigate } from "@tanstack/react-router";
import { PermissionSettingsCard } from "@/features/permissions/components/permission-settings-card";
import { useAuth } from "@/shared/auth/use-auth";
import { writeRoadmapPrefs } from "@/features/app/dashboard/services/getting-started-roadmap";
import { SubscriptionStatusCard } from "@/features/subscription-experience/subscription-experience";

export const Route = createFileRoute("/setting/")({ component: SettingsAccessPage });

function SettingsAccessPage() {
  const logout = useLogout();
  const navigate = useNavigate();
  const { user } = useAuth();
  return (
    <QuickAccessPage
      title="تنظیمات"
      description="اطلاعات حساب، امنیت، ظاهر برنامه و تنظیمات شخصی را از اینجا مدیریت کنید."
      items={settingsNavigationItems}
      icon={GearIcon}
      sectionTo="/setting"
      topContent={<SubscriptionStatusCard detail showcase />}
      footer={
        <div className="flex w-full flex-col gap-4">
          <PermissionSettingsCard />
          <div className="flex flex-wrap items-center gap-3">
            <Button
              variant="soft"
              color="violet"
              onClick={() => {
                writeRoadmapPrefs({ dismissed: false, collapsed: false }, user?.id, user?.store_id);
                void navigate({ to: "/dashboard" });
              }}
            >
              <RocketIcon width="16" height="16" aria-hidden="true" />
              نمایش نقشه راه شروع فعالیت
            </Button>
            <Button color="red" variant="soft" onClick={logout} className="settings-logout-button">
              <ExitIcon width="18" height="18" aria-hidden="true" />
              خروج از حساب کاربری
            </Button>
          </div>
        </div>
      }
    />
  );
}
