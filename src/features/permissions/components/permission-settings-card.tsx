import { useState } from "react";
import { Link } from "@tanstack/react-router";
import { BellIcon, CameraIcon, LayersIcon } from "@radix-ui/react-icons";
import { Badge, Box, Card, Flex, Text } from "@radix-ui/themes";

import { Button } from "@/shared/ui/button/button";
import { useBackupStatus } from "@/features/backup/hooks/use-backup-status";
import {
  permissionManager,
  type DevicePermissionId,
  type DevicePermissionStatus,
} from "@/shared/permissions/permission-manager";
import { usePermissionManager } from "@/shared/permissions/use-permission-manager";

function statusMeta(status: DevicePermissionStatus): { label: string; color: "green" | "amber" | "red" | "gray" | "violet" } {
  switch (status) {
    case "granted":
      return { label: "فعال", color: "green" };
    case "denied":
      return { label: "رد شده", color: "red" };
    case "prompt":
    case "not_requested":
      return { label: "نیازمند تأیید", color: "violet" };
    case "unsupported":
    case "restricted":
      return { label: "غیرقابل پشتیبانی", color: "gray" };
    default:
      return { label: "نامشخص", color: "amber" };
  }
}

function PermissionIcon({ id }: { id: DevicePermissionId }) {
  if (id === "notifications") return <BellIcon width="18" height="18" />;
  if (id === "camera") return <CameraIcon width="18" height="18" />;
  return <LayersIcon width="18" height="18" />;
}

export function PermissionSettingsCard() {
  const snapshot = usePermissionManager();
  const { settings: backup } = useBackupStatus();
  const backupStatus = backup?.mode === "manual" ? "دانلود دستی"
    : backup?.permission === "granted" ? "فعال"
    : backup?.permission === "denied" ? "رد شده"
    : backup?.handle ? "نیازمند تأیید" : "مقصد انتخاب نشده";
  const [busyId, setBusyId] = useState<DevicePermissionId | null>(null);
  const [expandedGuideId, setExpandedGuideId] = useState<DevicePermissionId | null>(null);

  const items = Object.values(snapshot.permissions);

  const handleRequest = async (id: DevicePermissionId) => {
    setBusyId(id);
    try {
      const next = await permissionManager.requestPermission(id);
      if (next === "denied") setExpandedGuideId(id);
    } finally {
      setBusyId(null);
    }
  };

  return (
    <Card size="2" variant="surface" dir="rtl" className="w-full">
      <Flex direction="column" gap="3">
        <Box>
          <Text as="div" size="3" weight="bold">دسترسی‌های این دستگاه</Text>
          <Text as="div" size="1" color="gray" mt="1">
            وضعیت دسترسی‌ها بر اساس مرورگر و دستگاه فعلی بررسی می‌شود.
          </Text>
        </Box>
        {items.map((item) => {
          const meta = statusMeta(item.status);
          const canRequest =
            item.status === "not_requested" ||
            item.status === "prompt" ||
            item.status === "unknown";
          const isDenied = item.status === "denied";

          return (
            <Box key={item.id} className="rounded-xl border border-gray-200/70 p-3 dark:border-gray-800">
              <Flex align="center" justify="between" gap="3" wrap="wrap">
                <Flex align="start" gap="2" className="min-w-0 flex-1">
                  <Box className="mt-0.5 shrink-0 text-violet-600 dark:text-violet-300">
                    <PermissionIcon id={item.id} />
                  </Box>
                  <Box className="min-w-0 flex-1">
                    <Flex align="center" gap="2" wrap="wrap">
                      <Text size="2" weight="bold">{item.title}</Text>
                      <Badge size="1" color={meta.color} variant="soft" radius="full">
                        {meta.label}
                      </Badge>
                    </Flex>
                    <Text as="div" size="1" color="gray" mt="1">{item.benefit}</Text>
                  </Box>
                </Flex>

                {canRequest ? (
                  <Button
                    size="1"
                    variant="soft"
                    loading={busyId === item.id}
                    onClick={() => void handleRequest(item.id)}
                  >
                    فعال‌سازی دسترسی
                  </Button>
                ) : isDenied ? (
                  <Button
                    size="1"
                    variant="soft"
                    color="amber"
                    onClick={() =>
                      setExpandedGuideId((prev) => (prev === item.id ? null : item.id))
                    }
                  >
                    راهنمای فعال‌سازی
                  </Button>
                ) : null}
              </Flex>

              {isDenied && expandedGuideId === item.id ? (
                <Text as="div" size="1" color="amber" mt="2">
                  {item.deniedGuide}
                </Text>
              ) : null}
            </Box>
          );
        })}
        <Flex align="center" justify="between" gap="3" wrap="wrap" className="rounded-xl border border-gray-200/70 p-3 dark:border-gray-800">
          <Box>
            <Text as="div" size="2" weight="bold">نوشتن فایل پشتیبان</Text>
            <Text as="div" size="1" color="gray" mt="1">{backupStatus}</Text>
          </Box>
          <Link to="/setting/backup" className="text-sm underline">مدیریت مقصد و مجوز</Link>
        </Flex>
      </Flex>
    </Card>
  );
}
