import { createFileRoute } from "@tanstack/react-router";
import { useQuery, useQueryClient } from "@tanstack/react-query";

import { apiFetch } from "@/shared/api/client";
import { useOnline } from "@/shared/lib/infrastructure/sync/use-sync-status";
import { SupportPage, type SupportTicket, type SupportTicketRecord } from "@/features/support/support-page";

export const Route = createFileRoute("/setting/support")({ component: ConnectedSupportPage });

function ConnectedSupportPage() {
  const online = useOnline();
  const qc = useQueryClient();

  const ticketsQuery = useQuery({
    queryKey: ["support", "tickets", "me"],
    queryFn: () => apiFetch<{ items: SupportTicketRecord[] }>("/support/tickets/me"),
    enabled: online,
    staleTime: 15_000,
    retry: false,
  });

  const sendTicket = async (ticket: SupportTicket) => {
    await apiFetch<SupportTicketRecord>("/support/tickets", {
      method: "POST",
      json: ticket,
    });
    await qc.invalidateQueries({ queryKey: ["support", "tickets", "me"] });
  };

  const replyTicket = async (ticketId: number, message: string) => {
    await apiFetch<SupportTicketRecord>(`/support/tickets/${ticketId}/messages`, {
      method: "POST",
      json: { message },
    });
    await qc.invalidateQueries({ queryKey: ["support", "tickets", "me"] });
  };

  return (
    <SupportPage
      phoneNumber="09192472218"
      sendTicket={sendTicket}
      tickets={ticketsQuery.data?.items ?? []}
      replyTicket={replyTicket}
    />
  );
}
