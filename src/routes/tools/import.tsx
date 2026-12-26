import { ImportWorkflowPage } from "@/features/import-workflow/import-workflow-page";
import { accessState } from "@/shared/access/access-state";
import { useEntitlementAccess } from "@/shared/access/use-entitlement";
import { useAuth } from "@/shared/auth/use-auth";
import { Navigate, createFileRoute } from "@tanstack/react-router";

export const Route = createFileRoute("/tools/import")({
  validateSearch: (search: Record<string, unknown>) => ({
    method: search.method === "camera" ? "camera" as const : undefined,
  }),
  component: ImportRoute,
});

function ImportRoute() {
  const { method } = Route.useSearch();
  const navigate = Route.useNavigate();
  const { user } = useAuth();
  const access = useEntitlementAccess();
  if (!access.requiresOnlineVerification && (!accessState.canUseTool("import") || !accessState.hasStorePermission("tools.import"))) {
    return <Navigate to="/tools" replace />;
  }
  return <div hidden={access.requiresOnlineVerification} inert={access.requiresOnlineVerification}>
    <ImportWorkflowPage key={`${user?.id}:${user?.store_id}`} method={method ?? "excel"}
      onMethodChange={(next) => void navigate({ search: { method: next === "camera" ? "camera" : undefined }, replace: true })} />
  </div>;
}
