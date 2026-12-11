import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Badge, Box, Button, Card, Flex, Heading, IconButton, Text } from "@radix-ui/themes";
import { Bell, Check, ExternalLink, Info, Sparkles, TriangleAlert, X } from "lucide-react";

import { useOnline } from "@/shared/lib/infrastructure/sync/use-sync-status";
import { notificationsApi, type NotificationKind } from "../notifications.api";

const KIND_STYLE: Record<
  NotificationKind,
  { badge: "indigo" | "green" | "orange" | "violet"; label: string; border: string }
> = {
  info: { badge: "indigo", label: "اطلاع‌رسانی", border: "border-indigo-200 bg-indigo-50/60" },
  success: { badge: "green", label: "خبر خوب", border: "border-emerald-200 bg-emerald-50/60" },
  warning: { badge: "orange", label: "هشدار", border: "border-amber-200 bg-amber-50/70" },
  promo: { badge: "violet", label: "پیشنهاد ویژه", border: "border-violet-200 bg-violet-50/70" },
};

function KindIcon({ kind }: { kind: NotificationKind }) {
  if (kind === "promo") return <Sparkles size={16} className="shrink-0 text-violet-600" />;
  if (kind === "warning") return <TriangleAlert size={16} className="shrink-0 text-amber-600" />;
  if (kind === "success") return <Check size={16} className="shrink-0 text-emerald-600" />;
  return <Info size={16} className="shrink-0 text-indigo-600" />;
}

export function UserNotificationsBanner() {
  const online = useOnline();
  const qc = useQueryClient();

  const { data } = useQuery({
    queryKey: ["notifications", "mine"],
    queryFn: () => notificationsApi.listMine(true),
    enabled: online,
    staleTime: 60_000,
    retry: false,
  });

  const markRead = useMutation({
    mutationFn: (id: number) => notificationsApi.markRead(id),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ["notifications", "mine"] });
    },
  });

  const items = data?.items ?? [];
  if (items.length === 0) return null;

  return (
    <Flex direction="column" gap="2" mb="4" dir="rtl" aria-label="اعلان‌های تنظیم">
      {items.slice(0, 3).map((item) => {
        const style = KIND_STYLE[item.kind] ?? KIND_STYLE.info;
        const isExternal = item.action_url?.startsWith("http");
        return (
          <Card key={item.id} size="2" className={`border ${style.border}`}>
            <Flex align="start" justify="between" gap="3">
              <Flex align="start" gap="2" className="min-w-0 flex-1">
                <Box mt="1">
                  <KindIcon kind={item.kind} />
                </Box>
                <Flex direction="column" gap="1" className="min-w-0 flex-1">
                  <Flex align="center" gap="2" wrap="wrap">
                    <Heading size="3">{item.title}</Heading>
                    <Badge size="1" variant="soft" color={style.badge}>
                      <Bell size={11} /> {style.label}
                    </Badge>
                  </Flex>
                  <Text as="p" size="2" color="gray" style={{ whiteSpace: "pre-line", lineHeight: 1.7 }}>
                    {item.body}
                  </Text>
                  {item.action_url ? (
                    <Box mt="2">
                      <Button asChild size="2" variant="solid" color={style.badge}>
                        <a
                          href={item.action_url}
                          target={isExternal ? "_blank" : undefined}
                          rel={isExternal ? "noopener noreferrer" : undefined}
                        >
                          {item.action_label || "مشاهده"}
                          {isExternal ? <ExternalLink size={14} /> : null}
                        </a>
                      </Button>
                    </Box>
                  ) : null}
                </Flex>
              </Flex>
              <IconButton
                type="button"
                size="1"
                variant="ghost"
                color="gray"
                aria-label="بستن اعلان"
                disabled={markRead.isPending}
                onClick={() => markRead.mutate(item.id)}
              >
                <X size={16} />
              </IconButton>
            </Flex>
          </Card>
        );
      })}
    </Flex>
  );
}
