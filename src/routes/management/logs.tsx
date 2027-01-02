import { useState } from "react";
import { useMutation, useQuery } from "@tanstack/react-query";
import { createFileRoute } from "@tanstack/react-router";
import {
  Badge,
  Box,
  Button,
  Callout,
  Card,
  Code,
  Flex,
  Switch,
  Table,
  Text,
  TextField,
} from "@radix-ui/themes";
import { Select } from "@/shared/ui/select";
import {
  ActivityLogIcon,
  ExclamationTriangleIcon,
  MagnifyingGlassIcon,
  PaperPlaneIcon,
  ReloadIcon,
} from "@radix-ui/react-icons";
import { toast } from "sonner";

import { ManagementPage } from "@/features/app/layout/management-page";
import {
  listAdminLogs,
  sendTestTelegramAlert,
} from "@/features/setting/api/platform-admin.api";

export const Route = createFileRoute("/management/logs")({
  component: AdminLogsPage,
});

function levelBadgeColor(level: string): "red" | "orange" | "blue" | "gray" {
  switch (level.toLowerCase()) {
    case "critical":
    case "error":
      return "red";
    case "warn":
    case "warning":
      return "orange";
    case "info":
      return "blue";
    default:
      return "gray";
  }
}

function formatDateTime(iso: string) {
  try {
    return new Intl.DateTimeFormat("fa-IR", {
      dateStyle: "short",
      timeStyle: "medium",
    }).format(new Date(iso));
  } catch {
    return iso;
  }
}

function AdminLogsPage() {
  const [level, setLevel] = useState<string>("all");
  const [query, setQuery] = useState("");
  const [autoRefresh, setAutoRefresh] = useState(true);

  const { data, isLoading, isError, refetch, isFetching } = useQuery({
    queryKey: ["admin", "logs", { level, query }],
    queryFn: () =>
      listAdminLogs({
        level: level === "all" ? undefined : level,
        query: query.trim() || undefined,
        limit: 100,
      }),
    refetchInterval: autoRefresh ? 10000 : false,
  });

  const testTelegramMutation = useMutation({
    mutationFn: sendTestTelegramAlert,
    onSuccess: (res) => {
      toast.success(res.message || "پیام تست به تلگرام ارسال شد.");
    },
    onError: () => {
      toast.error("ارسال پیام تست به تلگرام ناموفق بود.");
    },
  });

  return (
    <ManagementPage
      title="لاگ‌های سیستم و تلگرام"
      description="پایش لحظه‌ای رویدادها، خطاهای سرور و وضعیت ارسال اعلان‌های تلگرام (مشابه اپلیکیشن شاگرد)."
      icon={ActivityLogIcon}
    >
      <Flex direction="column" gap="4" mt="4">
        <Card size="2">
          <Flex gap="3" align="center" justify="between" wrap="wrap">
            <Flex gap="3" align="center" wrap="wrap" style={{ flex: 1 }}>
              <Box style={{ flex: 1, minWidth: 220 }}>
                <TextField.Root
                  placeholder="جستجو در پیام، رویداد یا مسیر API..."
                  value={query}
                  onChange={(e) => setQuery(e.target.value)}
                >
                  <TextField.Slot>
                    <MagnifyingGlassIcon />
                  </TextField.Slot>
                </TextField.Root>
              </Box>

              <Select.Root value={level} onValueChange={setLevel}>
                <Select.Trigger placeholder="سطح لاگ" />
                <Select.Content>
                  <Select.Item value="all">همه سطوح</Select.Item>
                  <Select.Item value="info">INFO</Select.Item>
                  <Select.Item value="warn">WARN</Select.Item>
                  <Select.Item value="error">ERROR</Select.Item>
                  <Select.Item value="critical">CRITICAL</Select.Item>
                </Select.Content>
              </Select.Root>

              <Flex align="center" gap="2">
                <Switch
                  checked={autoRefresh}
                  onCheckedChange={setAutoRefresh}
                />
                <Text size="2">بروزرسانی خودکار (۱۰ ثانیه)</Text>
              </Flex>
            </Flex>

            <Flex gap="2" wrap="wrap">
              <Button variant="soft" loading={isFetching} onClick={() => refetch()}>
                <ReloadIcon /> تازه‌سازی
              </Button>
              <Button
                variant="soft"
                color="indigo"
                loading={testTelegramMutation.isPending}
                onClick={() => testTelegramMutation.mutate()}
              >
                <PaperPlaneIcon /> تست تلگرام
              </Button>
            </Flex>
          </Flex>
        </Card>

        {isError ? (
          <Callout.Root color="red">
            <Callout.Icon><ExclamationTriangleIcon /></Callout.Icon>
            <Callout.Text>دریافت لاگ‌های سیستم ناموفق بود.</Callout.Text>
          </Callout.Root>
        ) : null}

        <Card size="2">
          <Flex justify="between" align="center" mb="3">
            <Text size="2" color="gray">
              مجموع لاگ‌های یافت‌شده: <strong>{data?.total ?? 0}</strong>
            </Text>
          </Flex>

          <Box style={{ overflowX: "auto" }}>
            <Table.Root variant="surface" size="2">
              <Table.Header>
                <Table.Row>
                  <Table.ColumnHeaderCell>زمان</Table.ColumnHeaderCell>
                  <Table.ColumnHeaderCell>سطح</Table.ColumnHeaderCell>
                  <Table.ColumnHeaderCell>منبع / رویداد</Table.ColumnHeaderCell>
                  <Table.ColumnHeaderCell>پیام</Table.ColumnHeaderCell>
                  <Table.ColumnHeaderCell>مسیر / وضعیت</Table.ColumnHeaderCell>
                  <Table.ColumnHeaderCell>کاربر / فروشگاه</Table.ColumnHeaderCell>
                </Table.Row>
              </Table.Header>
              <Table.Body>
                {isLoading ? (
                  <Table.Row>
                    <Table.Cell colSpan={6}>
                      <Text color="gray">در حال دریافت لاگ‌ها...</Text>
                    </Table.Cell>
                  </Table.Row>
                ) : !data?.items?.length ? (
                  <Table.Row>
                    <Table.Cell colSpan={6}>
                      <Text color="gray">هنوز لاگی ثبت نشده است.</Text>
                    </Table.Cell>
                  </Table.Row>
                ) : (
                  data.items.map((log) => (
                    <Table.Row key={log.id}>
                      <Table.Cell>
                        <Text size="1" style={{ whiteSpace: "nowrap" }}>
                          {formatDateTime(log.created_at)}
                        </Text>
                      </Table.Cell>
                      <Table.Cell>
                        <Badge color={levelBadgeColor(log.level)} variant="soft">
                          {log.level.toUpperCase()}
                        </Badge>
                      </Table.Cell>
                      <Table.Cell>
                        <Flex direction="column">
                          <Text size="2" weight="medium">{log.event}</Text>
                          <Text size="1" color="gray">{log.source}</Text>
                        </Flex>
                      </Table.Cell>
                      <Table.Cell style={{ maxWidth: 360 }}>
                        <Text size="2">{log.message}</Text>
                      </Table.Cell>
                      <Table.Cell>
                        <Flex direction="column" gap="1">
                          {log.path ? <Code size="1" dir="ltr">{log.path}</Code> : <Text size="1" color="gray">-</Text>}
                          {log.status_code ? (
                            <Badge
                              size="1"
                              color={log.status_code >= 500 ? "red" : log.status_code >= 400 ? "orange" : "green"}
                              variant="outline"
                            >
                              HTTP {log.status_code}
                            </Badge>
                          ) : null}
                        </Flex>
                      </Table.Cell>
                      <Table.Cell>
                        <Text size="1" color="gray">
                          {log.user_id ? `کاربر #${log.user_id}` : "-"}
                          {log.store_id ? ` / فروشگاه #${log.store_id}` : ""}
                        </Text>
                      </Table.Cell>
                    </Table.Row>
                  ))
                )}
              </Table.Body>
            </Table.Root>
          </Box>
        </Card>
      </Flex>
    </ManagementPage>
  );
}
