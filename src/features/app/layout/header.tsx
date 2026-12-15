import { Flex, IconButton, Text } from "@radix-ui/themes";
import { QuestionMarkCircledIcon } from "@radix-ui/react-icons";
import { useRouterState } from "@tanstack/react-router";

import { NotificationPanel } from "@/features/notifications/components/notification-panel";
import { BackupShortcut } from "@/features/backup/components/backup-shortcut";
import ConnectionStatus from "./connection-status";
import { getHeaderSectionTitle } from "./header-section-title";
import { SubscriptionRestrictionDialog } from "@/features/subscription-experience/subscription-experience";
import { startGuidedTour } from "@/features/onboarding/guided-tour";

const Header = () => {
  const pathname = useRouterState({ select: (state) => state.location.pathname });
  const sectionTitle = getHeaderSectionTitle(pathname);

  return (
    <header
      dir="ltr"
      className="app-header grid min-h-14 grid-cols-[1fr_auto_1fr] items-center gap-2 border-b px-3 backdrop-blur-2xl sm:px-4"
    >
      <Flex align="center" justify="start" gap="2" className="app-header-left min-w-0">
        <ConnectionStatus />
      </Flex>

      <Text as="div" dir="rtl" size="3" weight="bold" aria-live="polite" title={sectionTitle} data-contextual={sectionTitle.includes(" · ")} className="app-header-title whitespace-nowrap text-center">
        {sectionTitle}
      </Text>

      <Flex align="center" justify="end" gap={{ initial: "2", sm: "3" }} className="app-header-right min-w-0">
        <IconButton
          type="button"
          size="2"
          variant="soft"
          color="violet"
          aria-label="راهنمای تعاملی این صفحه"
          title="راهنمای تعاملی این صفحه"
          onClick={() => startGuidedTour()}
        >
          <QuestionMarkCircledIcon width="19" height="19" />
        </IconButton>
        <NotificationPanel />
        <BackupShortcut />
      </Flex>
      <SubscriptionRestrictionDialog />
    </header>
  );
};

export default Header;
