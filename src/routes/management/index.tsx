import { useMutation, useQuery } from "@tanstack/react-query";
import { createFileRoute, Link } from "@tanstack/react-router";
import {
  Badge,
  Box,
  Button,
  Card,
  Flex,
  Grid,
  Heading,
  Text,
} from "@radix-ui/themes";
import {
  ActivityLogIcon,
  GearIcon,
  MixIcon,
  PaperPlaneIcon,
  PersonIcon,
  ReloadIcon,
} from "@radix-ui/react-icons";
import { toast } from "sonner";

import { ManagementPage } from "@/features/app/layout/management-page";
import { managementNavigationItems } from "@/features/app/layout/navigation-items";
import {
  getPlatformStats,
  sendTestTelegramAlert,
} from "@/features/setting/api/platform-admin.api";

export const Route = createFileRoute("/management/")({
  component: ManagementDashboardPage,
});

function formatNumber(n: number) {
  return new Intl.NumberFormat("fa-IR").format(Math.round(n));
}

function ManagementDashboardPage() {
  const { data: stats, isFetching, refetch } = useQuery({
    queryKey: ["admin", "platform-stats"],
    queryFn: getPlatformStats,
  });

  const testTelegramMutation = useMutation({
    mutationFn: sendTestTelegramAlert,
    onSuccess: (res) => {
      toast.success(res.message || "پیام تستی با موفقیت به تلگرام ارسال شد.");
    },
    onError: () => {
      toast.error("ارسال پیام تستی به تلگرام ناموفق بود.");
    },
  });

  return (
    <ManagementPage
      title="پنل مدیریت کل تنظیم"
      description="نمای جامع کاربران، فروشگاه‌ها، موجودی کل، تنظیمات OTP و گزارش‌گیری لحظه‌ای تلگرام."
      icon={PersonIcon}
    >
      <Flex direction="column" gap="5" mt="4">
        <Flex align="center" justify="between" wrap="wrap" gap="3">
          <Flex align="center" gap="2" wrap="wrap">
            <Badge
              size="2"
              variant="soft"
              color={stats?.config?.otp_enabled ? "green" : "gray"}
            >
              OTP پیامکی: {stats?.config?.otp_enabled ? "فعال" : "غیرفعال (ورود با رمز)"}
            </Badge>
            <Badge
              size="2"
              variant="soft"
              color={stats?.config?.telewhat_alerts_enabled ? "indigo" : "red"}
            >
              تلگرام شاگرد: {stats?.config?.telewhat_alerts_enabled ? "متصل و فعال" : "غیرفعال"}
            </Badge>
            {stats?.config?.maintenance_mode ? (
              <Badge size="2" color="orange" variant="solid">
                حالت تعمیر فعال
              </Badge>
            ) : null}
          </Flex>

          <Flex gap="2" wrap="wrap">
            <Button
              size="2"
              variant="soft"
              loading={isFetching}
              onClick={() => refetch()}
            >
              <ReloadIcon /> بروزرسانی آمار
            </Button>
            <Button
              size="2"
              variant="soft"
              color="indigo"
              loading={testTelegramMutation.isPending}
              onClick={() => testTelegramMutation.mutate()}
            >
              <PaperPlaneIcon /> تست تلگرام
            </Button>
          </Flex>
        </Flex>

        <Grid columns={{ initial: "1", sm: "2", md: "4" }} gap="3">
          <Card size="2">
            <Text size="2" color="gray">کاربران کل / فعال</Text>
            <Heading size="6" mt="1">
              {formatNumber(stats?.total_users ?? 0)}{" "}
              <Text size="2" color="green" weight="regular">
                ({formatNumber(stats?.active_users ?? 0)} فعال)
              </Text>
            </Heading>
          </Card>

          <Card size="2">
            <Text size="2" color="gray">فروشگاه‌های فعال</Text>
            <Heading size="6" mt="1">
              {formatNumber(stats?.total_stores ?? 0)}
            </Heading>
          </Card>

          <Card size="2">
            <Text size="2" color="gray">کل کالاها و موجودی</Text>
            <Heading size="6" mt="1">
              {formatNumber(stats?.total_items ?? 0)}{" "}
              <Text size="2" color="gray" weight="regular">
                ({formatNumber(stats?.total_quantity ?? 0)} عدد)
              </Text>
            </Heading>
          </Card>

          <Card size="2">
            <Text size="2" color="gray">ارزش کل موجودی‌ها</Text>
            <Heading size="5" mt="1" color="green">
              {formatNumber(stats?.total_inventory_value ?? 0)}{" "}
              <Text size="2" weight="regular">تومان</Text>
            </Heading>
          </Card>
        </Grid>

        <Grid columns={{ initial: "1", sm: "2" }} gap="3">
          <Card size="2">
            <Flex align="center" justify="between">
              <Box>
                <Text size="2" color="gray">لاگ‌های ثبت‌شده امروز</Text>
                <Heading size="5" mt="1">
                  {formatNumber(stats?.total_logs_today ?? 0)} رویداد
                </Heading>
              </Box>
              <Badge
                size="2"
                color={(stats?.error_logs_today ?? 0) > 0 ? "red" : "green"}
                variant="soft"
              >
                {formatNumber(stats?.error_logs_today ?? 0)} خطای امروز
              </Badge>
            </Flex>
          </Card>

          <Card size="2">
            <Flex align="center" justify="between" gap="2" wrap="wrap">
              <Box>
                <Text size="2" color="gray">دسترسی سریع تنظیمات کلیدی</Text>
                <Text size="2" mt="1" as="div">
                  تغییر وضعیت OTP، مشاهده فروشگاه‌ها و بررسی لاگ‌های لحظه‌ای
                </Text>
              </Box>
              <Flex gap="2">
                <Button asChild size="2" variant="soft">
                  <Link to="/management/config"><GearIcon /> تنظیمات</Link>
                </Button>
                <Button asChild size="2" variant="soft" color="green">
                  <Link to="/management/stores"><MixIcon /> فروشگاه‌ها</Link>
                </Button>
                <Button asChild size="2" variant="soft" color="amber">
                  <Link to="/management/logs"><ActivityLogIcon /> لاگ‌ها</Link>
                </Button>
              </Flex>
            </Flex>
          </Card>
        </Grid>

        <Box>
          <Heading size="4" mb="3">بخش‌های مدیریتی</Heading>
          <Grid columns={{ initial: "1", sm: "2", md: "3" }} gap="3">
            {managementNavigationItems.map((item) => {
              const Icon = item.icon;
              return (
                <Card key={item.id} asChild size="2" style={{ cursor: "pointer" }}>
                  <Link to={item.to} style={{ textDecoration: "none", color: "inherit" }}>
                    <Flex align="start" gap="3">
                      <Box
                        p="2"
                        style={{
                          borderRadius: 10,
                          background: "var(--accent-3)",
                          color: "var(--accent-11)",
                        }}
                      >
                        <Icon width={20} height={20} />
                      </Box>
                      <Box>
                        <Text as="div" weight="bold" size="3">{item.label}</Text>
                        <Text as="div" size="2" color="gray" mt="1">
                          {item.description}
                        </Text>
                      </Box>
                    </Flex>
                  </Link>
                </Card>
              );
            })}
          </Grid>
        </Box>
      </Flex>
    </ManagementPage>
  );
}
