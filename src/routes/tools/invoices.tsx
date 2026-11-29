import { useAuth } from "@/shared/auth/use-auth";
import { InvoicesPage } from "@/features/invoices/invoices-page";
import { createFileRoute } from "@tanstack/react-router";

export const Route = createFileRoute("/tools/invoices")({ component: ScopedInvoices });

function ScopedInvoices() {
  const { user } = useAuth();
  return <InvoicesPage key={`${user?.id}:${user?.store_id}`} />;
}
