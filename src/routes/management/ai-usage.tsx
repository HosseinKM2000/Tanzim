import { useQuery } from "@tanstack/react-query";
import { createFileRoute } from "@tanstack/react-router";
import {
  Badge,
  Box,
  Button,
  Callout,
  Card,
  Code,
  Flex,
  Grid,
  Heading,
  Progress,
  Table,
  Text,
} from "@radix-ui/themes";
import {
  CubeIcon,
  ExclamationTriangleIcon,
  ReloadIcon,
} from "@radix-ui/react-icons";

import { ManagementPage } from "@/features/app/layout/management-page";
import { getAdminAiUsage } from "@/features/setting/api/platform-admin.api";

export const Route = createFileRoute("/management/ai-usage")({
  component: AdminAiUsagePage,
});

function formatNumber(n: number) {
  return new Intl.NumberFormat("fa-IR").format(Math.round(n));
}

function formatDateTime(iso: string | null) {
  if (!iso) return "-";
  try {
    return new Intl.DateTimeFormat("fa-IR", {
      dateStyle: "short",
      timeStyle: "medium",
    }).format(new Date(iso));
  } catch {
    return iso;
  }
}

function AdminAiUsagePage() {
  const { data, isLoading, isError, refetch, isFetching } = useQuery({
    queryKey: ["admin", "ai-usage"],
    queryFn: getAdminAiUsage,
    refetchInterval: 30000,
  });

  const liveRequests = data?.dongigpt_live?.usage_24h?.requests ?? 0;
  const livePages = data?.dongigpt_live?.usage_24h?.pages ?? 0;
  const dailyLimit = data?.dongigpt_live?.limits?.pages_per_day ?? 2000;
  const quotaPct = Math.min(100, Math.round((livePages / Math.max(dailyLimit, 1)) * 100));

  return (
    <ManagementPage
      title="مصرف و هزینه خدمات پردازش و OCR"
      description="پایش زنده سهمیه DongiGPT، مدل فعال خواندن فاکتور و گزارش مصرف و هزینه به تفکیک مدل و فروشگاه."
      icon={CubeIcon}
    >
      <Flex direction="column" gap="4" mt="4">
        <Flex align="center" justify="between" wrap="wrap" gap="3">
          <Flex align="center" gap="2" wrap="wrap">
            <Badge size="2" color="green" variant="soft">
              مدل فعال بینایی: {data?.active_vision_model ?? "oc-mimo-v2.6-free"}
            </Badge>
            <Badge size="2" color="indigo" variant="soft">
              تعرفه: رایگان / کم‌هزینه (OpenCode Free + Dongi OCR)
            </Badge>
          </Flex>
          <Button variant="soft" loading={isFetching} onClick={() => refetch()}>
            <ReloadIcon /> بروزرسانی گزارش
          </Button>
        </Flex>

        {isError ? (
          <Callout.Root color="red">
            <Callout.Icon><ExclamationTriangleIcon /></Callout.Icon>
            <Callout.Text>دریافت گزارش مصرف خدمات پردازش ناموفق بود.</Callout.Text>
          </Callout.Root>
        ) : null}

        <Card size="3">
          <Flex direction="column" gap="3">
            <Flex justify="between" align="center" wrap="wrap" gap="2">
              <Heading size="4">سهمیه زنده DongiGPT (۲۴ ساعت گذشته)</Heading>
              <Badge color={data?.dongigpt_live ? "green" : "gray"} variant="soft">
                {data?.dongigpt_live
                  ? `کلید: ${data.dongigpt_live.key?.name ?? "-"} (${data.dongigpt_live.key?.prefix ?? "-"})`
                  : "عدم دسترسی به آمار زنده"}
              </Badge>
            </Flex>
            <Progress value={quotaPct} size="3" color={quotaPct > 85 ? "red" : "green"} />
            <Flex justify="between" wrap="wrap" gap="3">
              <Text size="2">
                مصرف ۲۴ ساعت: <strong>{formatNumber(livePages)}</strong> صفحه ({formatNumber(liveRequests)} درخواست)
              </Text>
              <Text size="2" color="gray">
                سقف روزانه: {formatNumber(dailyLimit)} صفحه | محدودیت سرعت: {formatNumber(data?.dongigpt_live?.limits?.requests_per_minute ?? 60)} درخواست/دقیقه
              </Text>
            </Flex>
          </Flex>
        </Card>

        <Grid columns={{ initial: "1", sm: "2", md: "4" }} gap="3">
          <Card size="2">
            <Text size="2" color="gray">درخواست‌های امروز (تنظیم)</Text>
            <Heading size="6" mt="1">{formatNumber(data?.today_requests ?? 0)}</Heading>
          </Card>
          <Card size="2">
            <Text size="2" color="gray">۷ روز اخیر / ۳۰ روز اخیر</Text>
            <Heading size="6" mt="1">
              {formatNumber(data?.week_requests ?? 0)}{" "}
              <Text size="2" color="gray" weight="regular">/ {formatNumber(data?.month_requests ?? 0)}</Text>
            </Heading>
          </Card>
          <Card size="2">
            <Text size="2" color="gray">موفق / ناموفق</Text>
            <Heading size="6" mt="1">
              <Text color="green">{formatNumber(data?.success_count ?? 0)}</Text>
              {" / "}
              <Text color="red">{formatNumber(data?.failed_count ?? 0)}</Text>
            </Heading>
          </Card>
          <Card size="2">
            <Text size="2" color="gray">هزینه کل تخمینی</Text>
            <Heading size="6" mt="1" color="green">
              {formatNumber(data?.total_estimated_cost_toman ?? 0)} <Text size="2" weight="regular">تومان</Text>
            </Heading>
          </Card>
        </Grid>

        <Grid columns={{ initial: "1", md: "2" }} gap="3">
          <Card size="2">
            <Heading size="3" mb="3">تفکیک مصرف بر اساس مدل</Heading>
            <Table.Root variant="surface" size="1">
              <Table.Header>
                <Table.Row>
                  <Table.ColumnHeaderCell>مدل</Table.ColumnHeaderCell>
                  <Table.ColumnHeaderCell>تعداد</Table.ColumnHeaderCell>
                  <Table.ColumnHeaderCell>موفق</Table.ColumnHeaderCell>
                  <Table.ColumnHeaderCell>هزینه (تومان)</Table.ColumnHeaderCell>
                </Table.Row>
              </Table.Header>
              <Table.Body>
                {!data?.by_model?.length ? (
                  <Table.Row>
                    <Table.Cell colSpan={4}><Text size="2" color="gray">هنوز مصرفی ثبت نشده است.</Text></Table.Cell>
                  </Table.Row>
                ) : (
                  data.by_model.map((m) => (
                    <Table.Row key={m.model}>
                      <Table.Cell><Code size="1">{m.model}</Code></Table.Cell>
                      <Table.Cell>{formatNumber(m.count)}</Table.Cell>
                      <Table.Cell>{formatNumber(m.success_count)}</Table.Cell>
                      <Table.Cell>{formatNumber(m.estimated_cost_toman)}</Table.Cell>
                    </Table.Row>
                  ))
                )}
              </Table.Body>
            </Table.Root>
          </Card>

          <Card size="2">
            <Heading size="3" mb="3">تفکیک مصرف بر اساس فروشگاه</Heading>
            <Table.Root variant="surface" size="1">
              <Table.Header>
                <Table.Row>
                  <Table.ColumnHeaderCell>فروشگاه</Table.ColumnHeaderCell>
                  <Table.ColumnHeaderCell>تعداد</Table.ColumnHeaderCell>
                  <Table.ColumnHeaderCell>موفق</Table.ColumnHeaderCell>
                  <Table.ColumnHeaderCell>آخرین استفاده</Table.ColumnHeaderCell>
                </Table.Row>
              </Table.Header>
              <Table.Body>
                {!data?.by_store?.length ? (
                  <Table.Row>
                    <Table.Cell colSpan={4}><Text size="2" color="gray">هنوز مصرفی ثبت نشده است.</Text></Table.Cell>
                  </Table.Row>
                ) : (
                  data.by_store.map((s) => (
                    <Table.Row key={String(s.store_id)}>
                      <Table.Cell>{s.store_name}</Table.Cell>
                      <Table.Cell>{formatNumber(s.count)}</Table.Cell>
                      <Table.Cell>{formatNumber(s.success_count)}</Table.Cell>
                      <Table.Cell><Text size="1">{formatDateTime(s.last_used_at)}</Text></Table.Cell>
                    </Table.Row>
                  ))
                )}
              </Table.Body>
            </Table.Root>
          </Card>
        </Grid>

        <Card size="2">
          <Heading size="3" mb="3">آخرین درخواست‌های OCR و خدمات پردازش</Heading>
          <Box style={{ overflowX: "auto" }}>
            <Table.Root variant="surface" size="2">
              <Table.Header>
                <Table.Row>
                  <Table.ColumnHeaderCell>زمان</Table.ColumnHeaderCell>
                  <Table.ColumnHeaderCell>وضعیت</Table.ColumnHeaderCell>
                  <Table.ColumnHeaderCell>پیام</Table.ColumnHeaderCell>
                  <Table.ColumnHeaderCell>فروشگاه</Table.ColumnHeaderCell>
                  <Table.ColumnHeaderCell>جزئیات</Table.ColumnHeaderCell>
                </Table.Row>
              </Table.Header>
              <Table.Body>
                {isLoading ? (
                  <Table.Row>
                    <Table.Cell colSpan={5}><Text color="gray">در حال بارگذاری...</Text></Table.Cell>
                  </Table.Row>
                ) : !data?.recent_logs?.length ? (
                  <Table.Row>
                    <Table.Cell colSpan={5}><Text color="gray">هنوز درخواست OCR ثبت نشده است.</Text></Table.Cell>
                  </Table.Row>
                ) : (
                  data.recent_logs.map((log) => (
                    <Table.Row key={log.id}>
                      <Table.Cell><Text size="1">{formatDateTime(log.created_at)}</Text></Table.Cell>
                      <Table.Cell>
                        <Badge color={log.level === "info" ? "green" : "red"} variant="soft">
                          {log.event}
                        </Badge>
                      </Table.Cell>
                      <Table.Cell>{log.message}</Table.Cell>
                      <Table.Cell>{log.store_id ? `#${log.store_id}` : "-"}</Table.Cell>
                      <Table.Cell>
                        <Text size="1" color="gray">
                          {log.details ? `${String(log.details.model ?? "-")} (${String(log.details.duration_ms ?? "-")}ms)` : "-"}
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
