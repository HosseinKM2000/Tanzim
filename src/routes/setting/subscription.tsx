import SubscriptionSettings from "@/features/setting/components/subscription";
import type { BillingCycle } from "@/features/setting/api/plans.api";
import { createFileRoute } from "@tanstack/react-router";

export const Route = createFileRoute("/setting/subscription")({
  validateSearch: (
    search: Record<string, unknown>,
  ): { plan?: string; renew?: true; dp_id?: string; billing?: BillingCycle } => ({
    plan: typeof search.plan === "string" ? search.plan : undefined,
    renew: search.renew === true ? true : undefined,
    dp_id: typeof search.dp_id === "string" ? search.dp_id : undefined,
    billing: search.billing === "annual" || search.billing === "monthly" ? search.billing : undefined,
  }),
  component: SubscriptionPage,
});
function SubscriptionPage() {
  const { plan, renew, dp_id, billing } = Route.useSearch();
  return (
    <SubscriptionSettings
      selectedPlan={plan}
      renew={renew}
      paymentId={dp_id}
      initialBillingCycle={billing}
    />
  );
}
