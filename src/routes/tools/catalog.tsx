import { CatalogPreferences } from "@/features/setting/components/catalog-preferences";
import { CatalogAdoption } from "@/features/setting/components/catalog-adoption";
import { CatalogAdoptionV2 } from "@/features/setting/components/catalog-adoption-v2";
import { Link, createFileRoute } from "@tanstack/react-router";
import { Button, Flex, Spinner } from "@radix-ui/themes";
import { useCatalogAdoptionStatus } from "@/features/setting/mutations/use-catalog";
import { CatalogOfflineBrowser } from "@/features/catalog-offline/catalog-offline-browser";
import { networkService } from "@/shared/lib/infrastructure/network/network-service";
import { useSyncExternalStore } from "react";
import { DownloadIcon } from "@radix-ui/react-icons";

export const Route = createFileRoute("/tools/catalog")({ component: CatalogRoute });

function CatalogRoute() {
  const status = useCatalogAdoptionStatus();
  const offline = useSyncExternalStore(
    (listener) => networkService.subscribe(listener),
    () => networkService.isOffline(),
    () => false,
  );
  if (status.isLoading) return <Flex justify="center" py="8"><Spinner size="3" /></Flex>;
  const content = status.data?.offline_families_v1_enabled && offline
    ? <CatalogOfflineBrowser />
    : status.data?.enabled === true && status.data.cursor_read_v2_enabled
      ? <CatalogAdoptionV2 offlineCacheEnabled={status.data.offline_families_v1_enabled} />
      : status.data?.enabled === true
        ? <CatalogAdoption />
        : <CatalogPreferences />;

  return <>
    {status.data?.offline_families_v1_enabled ? <Flex dir="rtl" justify="end" className="mx-auto mb-3 w-full max-w-5xl">
      <Button asChild variant="soft"><Link to="/setting/catalog-images"><DownloadIcon />مدیریت بسته‌های آفلاین</Link></Button>
    </Flex> : null}
    {content}
  </>;
}
