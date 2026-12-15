import { useEffect, useState } from "react";
import { BellIcon, CameraIcon, Cross2Icon, LayersIcon } from "@radix-ui/react-icons";
import { Box, Card, Flex, IconButton, Text } from "@radix-ui/themes";

import { Button } from "@/shared/ui/button/button";
import {
  permissionManager,
  type DevicePermissionId,
  type PermissionDescriptor,
} from "@/shared/permissions/permission-manager";
import { usePermissionManager } from "@/shared/permissions/use-permission-manager";
import { GUIDED_TOUR_STATE_EVENT } from "@/features/onboarding/guided-tour-config";

const ORDER: DevicePermissionId[] = ["notifications", "camera", "persistent_storage"];

function PermissionIcon({ id }: { id: DevicePermissionId }) {
  if (id === "notifications") return <BellIcon width="18" height="18" />;
  if (id === "camera") return <CameraIcon width="18" height="18" />;
  return <LayersIcon width="18" height="18" />;
}

function nextActionablePermission(
  permissions: Record<DevicePermissionId, PermissionDescriptor>,
): PermissionDescriptor | null {
  for (const id of ORDER) {
    const item = permissions[id];
    if (
      !item.dismissed &&
      (item.status === "not_requested" || item.status === "prompt" || item.status === "unknown")
    ) {
      return item;
    }
  }
  return null;
}

export function PermissionOnboardingCard({ active }: { active: boolean }) {
  const snapshot = usePermissionManager();
  const [readyToShow, setReadyToShow] = useState(false);
  const [requesting, setRequesting] = useState(false);
  const [guideOpen, setGuideOpen] = useState(() =>
    typeof document !== "undefined" && document.documentElement.hasAttribute("data-guided-tour-open"),
  );

  useEffect(() => {
    const syncGuideState = (event: Event) => {
      setGuideOpen(Boolean((event as CustomEvent<{ open?: boolean }>).detail?.open));
    };
    window.addEventListener(GUIDED_TOUR_STATE_EVENT, syncGuideState);
    return () => window.removeEventListener(GUIDED_TOUR_STATE_EVENT, syncGuideState);
  }, []);

  useEffect(() => {
    if (!active) {
      setReadyToShow(false);
      return;
    }
    const timer = window.setTimeout(() => setReadyToShow(true), 2500);
    return () => window.clearTimeout(timer);
  }, [active]);

  if (!active || guideOpen || !readyToShow || !snapshot.initialized || snapshot.onboardingDismissed) {
    return null;
  }

  const current = nextActionablePermission(snapshot.permissions);
  if (!current) return null;

  const handleActivate = async () => {
    setRequesting(true);
    try {
      await permissionManager.requestPermission(current.id);
    } finally {
      setRequesting(false);
    }
  };

  return (
    <Box px="3" pt="3" dir="rtl">
      <Card size="2" variant="surface" className="border border-violet-200/70 bg-violet-50/70 dark:border-violet-800/60 dark:bg-violet-950/30">
        <Flex align="start" justify="between" gap="3">
          <Flex align="start" gap="3" className="min-w-0 flex-1">
            <Flex align="center" justify="center" className="mt-0.5 h-9 w-9 shrink-0 rounded-xl bg-violet-600/15 text-violet-700 dark:text-violet-300" aria-hidden="true">
              <PermissionIcon id={current.id} />
            </Flex>
            <Box className="min-w-0 flex-1">
              <Text as="div" size="2" weight="bold">
                {current.title}
              </Text>
              <Text as="div" size="1" color="gray" mt="1">
                {current.benefit}
              </Text>
              <Flex gap="2" mt="3" wrap="wrap">
                <Button size="2" loading={requesting} onClick={() => void handleActivate()}>
                  فعال‌سازی دسترسی
                </Button>
                <Button
                  size="2"
                  variant="soft"
                  color="gray"
                  disabled={requesting}
                  onClick={() => permissionManager.dismissPermission(current.id)}
                >
                  بعداً
                </Button>
              </Flex>
            </Box>
          </Flex>
          <IconButton
            size="1"
            variant="ghost"
            color="gray"
            aria-label="بستن یادآور دسترسی"
            onClick={() => permissionManager.dismissOnboarding()}
          >
            <Cross2Icon />
          </IconButton>
        </Flex>
      </Card>
    </Box>
  );
}
