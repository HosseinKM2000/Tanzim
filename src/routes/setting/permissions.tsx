import { LockClosedIcon } from "@radix-ui/react-icons";
import { createFileRoute } from "@tanstack/react-router";
import { PageGuide } from "@/features/app/layout/page-guide";
import { PermissionSettingsCard } from "@/features/permissions/components/permission-settings-card";

export const Route = createFileRoute("/setting/permissions")({ component: DevicePermissionsPage });

function DevicePermissionsPage() {
  return (
    <div className="space-y-4" dir="rtl">
      <PageGuide section="تنظیمات" sectionTo="/setting" title="دسترسی‌ها" description="مجوزهای دستگاه و مرورگر فعلی را بررسی کنید." icon={LockClosedIcon} />
      <PermissionSettingsCard />
    </div>
  );
}
