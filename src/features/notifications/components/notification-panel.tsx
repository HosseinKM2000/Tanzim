import { BellIcon, CheckCircledIcon, Cross2Icon } from "@radix-ui/react-icons";
import { Badge, Box, Dialog, Flex, IconButton, ScrollArea, Spinner, Text } from "@radix-ui/themes";
import { useMemo, useState } from "react";
import { useNotifications } from "../hooks/use-notifications";
import { NotificationItem } from "./notification-item";
import { PwaInstallButton, usePwaInstallPrompt } from "@/shared/lib/infrastructure/pwa/pwa-install-button";
import { PillTabs, type PillTabItem } from "@/shared/ui/tabs/pill-tabs";

type NotificationFilter = "all" | "alerts" | "info";

const FILTER_TABS: readonly PillTabItem<NotificationFilter>[] = [
  { id: "all", label: "همه" },
  { id: "alerts", label: "بحرانی و هشدار" },
  { id: "info", label: "اطلاع‌رسانی" },
];

export function NotificationPanel() {
  const [open, setOpen] = useState(false);
  const [filter, setFilter] = useState<NotificationFilter>("all");
  const { notifications, count, isLoading, isError } = useNotifications();
  const installController = usePwaInstallPrompt();
  const showInstall = installController.canPromptInstall && filter !== "alerts";

  const visibleNotifications = useMemo(() => {
    if (filter === "all") return notifications;
    if (filter === "info") return notifications.filter((item) => item.severity === "info");
    return notifications.filter((item) => item.severity !== "info");
  }, [filter, notifications]);

  return (
    <Dialog.Root open={open} onOpenChange={setOpen}>
      <Dialog.Trigger>
        <IconButton
          size="2"
          variant="ghost"
          color="gray"
          className="notification-trigger"
          aria-label={count ? `${count} هشدار فعال` : "مرکز اعلان‌ها"}
        >
          <span className="relative inline-flex h-5.5 w-5.5 items-center justify-center">
            <BellIcon width="22" height="22" />
            {count > 0 ? (
              <Badge
                size="1"
                color="red"
                variant="solid"
                radius="full"
                className="notification-count-badge pointer-events-none absolute! z-10 justify-center px-1! leading-none"
              >
                {count > 99 ? "۹۹+" : count.toLocaleString("fa-IR")}
              </Badge>
            ) : null}
          </span>
        </IconButton>
      </Dialog.Trigger>

      <Dialog.Content
        dir="rtl"
        maxWidth="460px"
        className="notification-popover p-0!"
        aria-describedby="notification-center-description"
        onPointerDownOutside={(event) => {
          event.stopPropagation();
        }}
        onInteractOutside={(event) => {
          event.stopPropagation();
        }}
      >
        <Box p="4" className="notification-popover-header">
          <Flex align="start" justify="between" gap="3">
            <Box>
              <Flex align="center" gap="2">
                <Dialog.Title as="h2" size="4" weight="bold" mb="0">
                  مرکز اعلان‌ها
                </Dialog.Title>
                {count > 0 ? (
                  <Badge color="red" variant="soft" radius="full">
                    {count.toLocaleString("fa-IR")}
                  </Badge>
                ) : null}
              </Flex>
              <Text id="notification-center-description" as="p" size="1" color="gray" mt="1">
                موارد نیازمند توجه تا زمان رفع مشکل در اینجا باقی می‌مانند.
              </Text>
            </Box>
            <Dialog.Close>
              <IconButton
                size="2"
                variant="soft"
                color="gray"
                aria-label="بستن مرکز اعلان‌ها"
              >
                <Cross2Icon />
              </IconButton>
            </Dialog.Close>
          </Flex>

          {notifications.length > 0 ? (
            <Box mt="3">
              <PillTabs
                tabs={FILTER_TABS}
                value={filter}
                onValueChange={setFilter}
                ariaLabel="فیلتر اعلان‌ها"
              />
            </Box>
          ) : null}
        </Box>

        <ScrollArea
          type="auto"
          scrollbars="vertical"
          className="notification-scroll-area max-h-[min(65dvh,32rem)]"
        >
          <Flex direction="column" gap="3" p="3">
            {showInstall && <PwaInstallButton presentation="menu" controller={installController} />}
            {isLoading ? (
              <Flex justify="center" py="6">
                <Spinner />
              </Flex>
            ) : null}
            {isError ? (
              <Text color="red" size="2" className="notification-panel-message">
                دریافت اعلان‌ها ناموفق بود.
              </Text>
            ) : null}
            {!isLoading && !isError && visibleNotifications.length === 0 && !showInstall ? (
              <Box py="6" className="notification-empty-state text-center">
                <span className="notification-empty-icon" aria-hidden="true">
                  <CheckCircledIcon width="22" height="22" />
                </span>
                <Text as="div" size="2" weight="medium" mt="3">
                  همه‌چیز مرتب است
                </Text>
                <Text as="div" size="1" color="gray" mt="1">
                  {notifications.length === 0
                    ? "اعلان فعالی وجود ندارد."
                    : "در این دسته اعلانی وجود ندارد."}
                </Text>
              </Box>
            ) : null}
            {visibleNotifications.map((item) => (
              <NotificationItem
                key={item.id}
                item={item}
                onNavigate={() => setOpen(false)}
              />
            ))}
          </Flex>
        </ScrollArea>
      </Dialog.Content>
    </Dialog.Root>
  );
}
