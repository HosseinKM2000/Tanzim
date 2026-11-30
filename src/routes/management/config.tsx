import { useEffect, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { createFileRoute } from "@tanstack/react-router";
import {
  Badge,
  Box,
  Button,
  Callout,
  Card,
  Flex,
  Heading,
  Separator,
  Switch,
  Text,
  TextField,
} from "@radix-ui/themes";
import {
  BellIcon,
  CheckCircledIcon,
  ExclamationTriangleIcon,
  GearIcon,
  MobileIcon,
  PaperPlaneIcon,
  PersonIcon,
} from "@radix-ui/react-icons";
import { toast } from "sonner";

import { ManagementPage } from "@/features/app/layout/management-page";
import {
  getPlatformConfig,
  sendTestTelegramAlert,
  updatePlatformConfig,
  type PlatformConfigPatch,
} from "@/features/setting/api/platform-admin.api";

export const Route = createFileRoute("/management/config")({
  component: PlatformConfigPage,
});

function PlatformConfigPage() {
  const queryClient = useQueryClient();
  const { data: config, isLoading, isError, refetch } = useQuery({
    queryKey: ["admin", "platform-config"],
    queryFn: getPlatformConfig,
  });

  const [telewhatTarget, setTelewhatTarget] = useState("");
  const [telewhatRelayUrl, setTelewhatRelayUrl] = useState("");

  useEffect(() => {
    if (config) {
      setTelewhatTarget(config.telewhat_target ?? "");
      setTelewhatRelayUrl(config.telewhat_relay_url ?? "");
    }
  }, [config]);

  const updateMutation = useMutation({
    mutationFn: (patch: PlatformConfigPatch) => updatePlatformConfig(patch),
    onSuccess: (updated) => {
      queryClient.setQueryData(["admin", "platform-config"], updated);
      queryClient.invalidateQueries({ queryKey: ["auth-config"] });
      queryClient.invalidateQueries({ queryKey: ["admin", "platform-stats"] });
      toast.success("تنظیمات سامانه با موفقیت ذخیره شد.");
    },
    onError: () => {
      toast.error("خطا در ذخیره تنظیمات سامانه.");
    },
  });

  const testTelegramMutation = useMutation({
    mutationFn: sendTestTelegramAlert,
    onSuccess: (res) => {
      toast.success(res.message || "پیام آزمایشی به تلگرام ارسال شد.");
    },
    onError: () => {
      toast.error("ارسال پیام آزمایشی به تلگرام ناموفق بود.");
    },
  });

  const handleToggle = (key: keyof PlatformConfigPatch, value: boolean) => {
    updateMutation.mutate({ [key]: value });
  };

  const handleSaveTelegramTarget = () => {
    updateMutation.mutate({
      telewhat_target: telewhatTarget.trim(),
      telewhat_relay_url: telewhatRelayUrl.trim(),
    });
  };

  return (
    <ManagementPage
      title="تنظیمات کل و OTP"
      description="کنترل مرکزی ورود با پیامک (OTP)، ثبت‌نام عمومی، حالت تعمیر و تنظیمات ارسال گزارش لحظه‌ای به تلگرام."
      icon={GearIcon}
    >
      <Flex direction="column" gap="4" mt="4">
        {isError ? (
          <Callout.Root color="red">
            <Callout.Icon>
              <ExclamationTriangleIcon />
            </Callout.Icon>
            <Callout.Text>
              دریافت تنظیمات سامانه ممکن نشد.{" "}
              <Button size="1" variant="soft" onClick={() => refetch()}>
                تلاش مجدد
              </Button>
            </Callout.Text>
          </Callout.Root>
        ) : null}

        <Card size="3">
          <Flex direction="column" gap="4">
            <Flex align="center" justify="between">
              <Flex align="center" gap="2">
                <MobileIcon width={18} height={18} />
                <Heading size="4">احراز هویت و ثبت‌نام</Heading>
              </Flex>
              <Badge color={config?.otp_enabled ? "green" : "gray"} variant="soft">
                {config?.otp_enabled ? "OTP فعال" : "OTP غیرفعال (رمز عبور)"}
              </Badge>
            </Flex>

            <Separator size="4" />

            <Flex align="center" justify="between" gap="4" wrap="wrap">
              <Box style={{ flex: 1, minWidth: 240 }}>
                <Text as="div" weight="bold" size="3">
                  ورود و ثبت‌نام با پیامک (OTP)
                </Text>
                <Text as="div" size="2" color="gray" mt="1">
                  در صورت غیرفعال بودن، کاربران فقط با نام کاربری / شماره موبایل و رمز عبور وارد می‌شوند و تب پیامک نمایش داده نمی‌شود.
                </Text>
              </Box>
              <Switch
                size="3"
                disabled={isLoading || updateMutation.isPending}
                checked={Boolean(config?.otp_enabled)}
                onCheckedChange={(checked) => handleToggle("otp_enabled", checked)}
              />
            </Flex>

            <Separator size="4" />

            <Flex align="center" justify="between" gap="4" wrap="wrap">
              <Box style={{ flex: 1, minWidth: 240 }}>
                <Flex align="center" gap="2">
                  <PersonIcon />
                  <Text as="div" weight="bold" size="3">
                    ثبت‌نام کاربران جدید
                  </Text>
                </Flex>
                <Text as="div" size="2" color="gray" mt="1">
                  اجازه ساخت حساب کاربری جدید و انتخاب صنف برای فروشگاه‌های تازه.
                </Text>
              </Box>
              <Switch
                size="3"
                disabled={isLoading || updateMutation.isPending}
                checked={config?.registration_enabled ?? true}
                onCheckedChange={(checked) => handleToggle("registration_enabled", checked)}
              />
            </Flex>

            <Separator size="4" />

            <Flex align="center" justify="between" gap="4" wrap="wrap">
              <Box style={{ flex: 1, minWidth: 240 }}>
                <Text as="div" weight="bold" size="3" color="orange">
                  حالت تعمیر و نگهداری (Maintenance Mode)
                </Text>
                <Text as="div" size="2" color="gray" mt="1">
                  علامت‌گذاری سامانه در وضعیت نگهداری هنگام بروزرسانی‌های حساس.
                </Text>
              </Box>
              <Switch
                size="3"
                color="orange"
                disabled={isLoading || updateMutation.isPending}
                checked={Boolean(config?.maintenance_mode)}
                onCheckedChange={(checked) => handleToggle("maintenance_mode", checked)}
              />
            </Flex>
          </Flex>
        </Card>

        <Card size="3">
          <Flex direction="column" gap="4">
            <Flex align="center" justify="between" wrap="wrap" gap="2">
              <Flex align="center" gap="2">
                <BellIcon width={18} height={18} />
                <Heading size="4">گزارش لحظه‌ای تلگرام (سبک شاگرد)</Heading>
              </Flex>
              <Badge color={config?.telewhat_alerts_enabled ? "green" : "red"} variant="soft">
                {config?.telewhat_alerts_enabled ? "اعلان تلگرام فعال" : "اعلان تلگرام متوقف"}
              </Badge>
            </Flex>

            <Separator size="4" />

            <Flex align="center" justify="between" gap="4" wrap="wrap">
              <Box style={{ flex: 1, minWidth: 240 }}>
                <Text as="div" weight="bold" size="3">
                  ارسال خودکار رویدادها به گروه تلگرام
                </Text>
                <Text as="div" size="2" color="gray" mt="1">
                  ثبت‌نام کاربران جدید، ورود به حساب، خطاهای ۵۰۰ سرور و تغییرات مدیریتی به‌صورت کارت‌های فارسی لحظه‌ای ارسال می‌شوند.
                </Text>
              </Box>
              <Switch
                size="3"
                disabled={isLoading || updateMutation.isPending}
                checked={config?.telewhat_alerts_enabled ?? true}
                onCheckedChange={(checked) => handleToggle("telewhat_alerts_enabled", checked)}
              />
            </Flex>

            <Flex direction="column" gap="3">
              <Box>
                <Text as="label" size="2" weight="bold" mb="1" style={{ display: "block" }}>
                  شناسه گروه / کانال تلگرام (Target ID)
                </Text>
                <TextField.Root
                  dir="ltr"
                  value={telewhatTarget}
                  onChange={(e) => setTelewhatTarget(e.target.value)}
                  placeholder="-1004353847525"
                />
              </Box>

              <Box>
                <Text as="label" size="2" weight="bold" mb="1" style={{ display: "block" }}>
                  آدرس سرویس رله Telewhat
                </Text>
                <TextField.Root
                  dir="ltr"
                  value={telewhatRelayUrl}
                  onChange={(e) => setTelewhatRelayUrl(e.target.value)}
                  placeholder="http://127.0.0.1:8100/api/send"
                />
              </Box>

              <Flex gap="3" wrap="wrap" pt="2">
                <Button
                  loading={updateMutation.isPending}
                  onClick={handleSaveTelegramTarget}
                >
                  <CheckCircledIcon /> ذخیره تنظیمات تلگرام
                </Button>
                <Button
                  variant="soft"
                  color="indigo"
                  loading={testTelegramMutation.isPending}
                  onClick={() => testTelegramMutation.mutate()}
                >
                  <PaperPlaneIcon /> ارسال پیام تست به تلگرام
                </Button>
              </Flex>
            </Flex>
          </Flex>
        </Card>
      </Flex>
    </ManagementPage>
  );
}
