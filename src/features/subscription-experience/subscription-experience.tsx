import { Badge, Box, Callout, Card, Dialog, Flex, Progress, Text } from "@radix-ui/themes";
import { Link } from "@tanstack/react-router";
import { useQuery } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { CheckIcon, LightningBoltIcon, StarFilledIcon } from "@radix-ui/react-icons";
import { Button } from "@/shared/ui/button/button";
import { getCheckoutStatus, listAvailablePlans } from "@/features/setting/api/plans.api";
import { planKeys } from "@/features/setting/query/query-keys";
import { formatJalaliDate, formatJalaliDateTime } from "@/shared/lib/date/jalali";
import {
  subscriptionRestrictionEvent, subscriptionRestrictionMessage, type SubscriptionRestriction,
} from "@/shared/access/subscription-limit";
import { isSyncAccountCurrent, type SyncAccountContext } from "@/shared/lib/infrastructure/sync/sync-account-context";
import { useSubscriptionUsage } from "./use-subscription-usage";
import { suitableUpgrade, usageLevel, type UpgradeNeed, type UsageKey, type UsageMeter } from "./usage-model";
import "./subscription-showcase.css";

const number = (value: number) => value.toLocaleString("fa-IR");
const levelOf = (meter: UsageMeter) => meter.used === null ? "normal" : usageLevel(meter.used, meter.limit, meter.enabled);
const urgency = { unavailable: 0, normal: 0, approaching: 1, near: 2, critical: 3, full: 4 };

function mostUrgent(meters: UsageMeter[]) {
  return meters.reduce<UsageMeter | undefined>((top, meter) =>
    urgency[levelOf(meter)] > (top ? urgency[levelOf(top)] : 0) ? meter : top, undefined);
}

function UsageIndicator({ meter }: { meter: UsageMeter }) {
  const level = levelOf(meter);
  const color = level === "full" ? "red" : urgency[level] >= 2 ? "amber" : "violet";
  const { used, limit } = meter;
  return <Box className="min-w-0">
    <Flex justify="between" align="baseline" gap="2" wrap="wrap">
      <Text size="2" weight="medium">{meter.label}</Text>
      <Text size="2" color={color}>
        {!meter.enabled ? "در دسترس نیست" : limit === null ? (used === null ? "نامحدود" : `${number(used)} ثبت‌شده · نامحدود`)
          : used === null ? `سقف ${number(limit)} · مصرف نامشخص`
          : `${number(used)} از ${number(limit)} · ${number(meter.remaining ?? 0)} باقی‌مانده`}
      </Text>
    </Flex>
    {meter.enabled && used !== null && limit !== null && limit > 0
      ? <Progress aria-label={meter.label} value={Math.min(100, used / limit * 100)} color={color} size="1" mt="2" /> : null}
  </Box>;
}

function UsageSource({ usage }: { usage: ReturnType<typeof useSubscriptionUsage> }) {
  if (!usage.measuredAt && !usage.localOnly) return null;
  return <Text as="div" size="1" color="gray">
    {usage.localOnly ? "ظرفیت کالا بر اساس همین دستگاه."
      : `${usage.cached ? "آخرین آمار ذخیره‌شده" : "آخرین تأیید سرور"}: ${formatJalaliDateTime(usage.measuredAt!)}`}
    {usage.pendingAdds > 0 ? ` · ${number(usage.pendingAdds)} افزودن محلیِ هنوز ارسال‌نشده، جدا از عدد سرور` : ""}
  </Text>;
}

export function SubscriptionStatusCard({ detail = false, usageOnly = false, showcase = false, className }: {
  detail?: boolean; usageOnly?: boolean; showcase?: boolean; className?: string;
}) {
  const usage = useSubscriptionUsage();
  const entitlement = usage.entitlement;
  if (!usage.user) return null;
  const administrator = entitlement?.entitlement_source === "administrator";
  const expired = usage.status === "expired";
  const expiring = usage.status === "expiring";
  const known = Boolean(entitlement && !usage.requiresOnlineVerification);
  const days = usage.remainingMs == null ? null : Math.ceil(usage.remainingMs / 86_400_000);
  const urgent = mostUrgent(usage.meters);
  const visible = detail ? usage.meters : urgent ? [urgent] : [];
  if (usageOnly && !visible.length) return <Text as="div" size="2" color="gray">آمار معتبر مصرف در دسترس نیست.</Text>;
  if (showcase && !usageOnly) {
    const statusLabel = !known ? "در انتظار تأیید" : expired ? "منقضی" : expiring ? "نزدیک انقضا" : "فعال";
    const actionLabel = usage.user.is_store_owner && known && (expired || expiring) ? "تمدید اشتراک" : "مشاهده و ارتقای طرح";
    return <article className={`subscription-showcase ${className ?? ""}`} dir="rtl" aria-label="اشتراک ویژه">
      <div className="subscription-showcase__art" aria-hidden="true">
        <img src="/subscription-crown-showcase.png" alt="" />
        <span className="subscription-showcase__spark subscription-showcase__spark--one" />
        <span className="subscription-showcase__spark subscription-showcase__spark--two" />
      </div>
      <div className="subscription-showcase__content">
        <div className="subscription-showcase__heading">
          <span className="subscription-showcase__seal" aria-hidden="true"><StarFilledIcon /></span>
          <div>
            <span className="subscription-showcase__eyebrow">اشتراک ویژه تنظیم</span>
            <h2>{known ? (administrator ? "دسترسی کامل مدیریتی" : entitlement?.label) : "قابلیت‌های بیشتر، محدودیت‌های کمتر"}</h2>
          </div>
        </div>
        <p className="subscription-showcase__description">
          وضعیت طرح، ظرفیت‌ها و قابلیت‌های فعال کسب‌وکارتان را یک‌جا ببینید.
        </p>
        <div className="subscription-showcase__benefits" aria-label="مزایای اشتراک">
          <span><CheckIcon aria-hidden="true" /> قابلیت‌های پیشرفته</span>
          <span><CheckIcon aria-hidden="true" /> پشتیبانی اختصاصی</span>
        </div>
        <div className="subscription-showcase__footer">
          <div className="subscription-showcase__status">
            <span className={`subscription-showcase__status-dot subscription-showcase__status-dot--${!known ? "unknown" : expired ? "expired" : expiring ? "expiring" : "active"}`} />
            <span>وضعیت اشتراک</span>
            <strong>{statusLabel}</strong>
          </div>
          {!administrator && <Link
            to="/setting/subscription"
            search={{ plan: undefined, renew: expired || expiring ? true : undefined }}
            className="subscription-showcase__action"
          >
            {actionLabel}<LightningBoltIcon aria-hidden="true" />
          </Link>}
        </div>
        {visible.length > 0 && <div className="subscription-showcase__usage">
          {visible.map(meter => <UsageIndicator key={meter.key} meter={meter} />)}
          <UsageSource usage={usage} />
        </div>}
      </div>
    </article>;
  }
  return <Card size="2" dir="rtl" className={className} aria-label={usageOnly ? "مصرف و ظرفیت اشتراک" : "وضعیت اشتراک"}>
    <Flex direction="column" gap="2">
      {!usageOnly && <Flex align="center" justify="between" gap="2" wrap="wrap">
        <Flex align="center" gap="2" wrap="wrap">
          <Text weight="bold" size="2">اشتراک {known ? (administrator ? "مدیر سامانه" : entitlement?.label) : ""}</Text>
          <Badge color={!known ? "gray" : expired ? "red" : expiring ? "amber" : "violet"}>
            {!known ? "در انتظار تأیید" : expired ? "منقضی" : expiring ? "نزدیک انقضا" : "فعال"}
          </Badge>
        </Flex>
        {!administrator && <Link to="/setting/subscription" search={{ plan: undefined, renew: expired || expiring ? true : undefined }} className="text-sm font-bold text-[var(--accent-11)]">
          {usage.user.is_store_owner && known && (expired || expiring) ? "تمدید اشتراک" : "مدیریت اشتراک"}
        </Link>}
      </Flex>}
      {known && !usageOnly && entitlement?.expires_at && <Text size="1" color="gray">
        پایان اعتبار {formatJalaliDate(entitlement.expires_at)}
        {!expired && days != null ? (days === 1 ? " · کمتر از یک روز باقی مانده" : ` · ${number(days)} روز باقی مانده`) : ""}
      </Text>}
      {visible.map(meter => <UsageIndicator key={meter.key} meter={meter} />)}
      {visible.length > 0 && <UsageSource usage={usage} />}
    </Flex>
  </Card>;
}

export function ContextualCapacity({ usageKey }: { usageKey: UsageKey }) {
  const usage = useSubscriptionUsage();
  const meter = usage.meters.find(item => item.key === usageKey);
  if (!meter || !urgency[levelOf(meter)]) return null;
  return <Callout.Root color={levelOf(meter) === "full" ? "red" : "amber"}>
    <div className="min-w-0 space-y-1">
      <UsageIndicator meter={meter} />
      <UsageSource usage={usage} />
    </div>
  </Callout.Root>;
}

export function SubscriptionRestrictionDialog() {
  const [event, setEvent] = useState<{ restriction: SubscriptionRestriction; account: SyncAccountContext } | null>(null);
  useEffect(() => {
    const show = (event: Event) => setEvent((event as CustomEvent<{ restriction: SubscriptionRestriction; account: SyncAccountContext }>).detail);
    window.addEventListener(subscriptionRestrictionEvent, show);
    return () => window.removeEventListener(subscriptionRestrictionEvent, show);
  }, []);
  const usage = useSubscriptionUsage();
  const current = event && isSyncAccountCurrent(event.account) ? event.restriction : null;
  const canCompare = Boolean(current && usage.online && usage.user?.is_store_owner && usage.entitlement
    && !usage.requiresOnlineVerification && usage.entitlement.entitlement_source !== "administrator");
  const plans = useQuery({ queryKey: planKeys.all, queryFn: listAvailablePlans, enabled: canCompare, staleTime: 60_000 });
  const checkout = useQuery({
    queryKey: [...planKeys.all, "checkout-status", usage.user?.id, usage.user?.store_id],
    queryFn: getCheckoutStatus, enabled: canCompare, staleTime: 60_000,
  });
  const meter = usage.meters.find(item => item.key === current?.usageKey);
  const need: UpgradeNeed | undefined = current?.capability ? { capability: current.capability }
    : meter?.used != null ? { key: meter.key, used: meter.used } : undefined;
  const upgrade = canCompare && checkout.data?.gateway_ready && usage.entitlement && need
    ? suitableUpgrade(plans.data ?? [], usage.entitlement, need) : undefined;
  return <Dialog.Root open={current !== null} onOpenChange={open => { if (!open) setEvent(null); }}>
    <Dialog.Content dir="rtl" maxWidth="430px">
      <Dialog.Title>دسترسی این عملیات</Dialog.Title>
      <Dialog.Description>{current ? subscriptionRestrictionMessage(current) : ""}</Dialog.Description>
      {meter && <Box mt="3"><UsageIndicator meter={meter} /></Box>}
      {current?.usageKey === "inventory_items" && <Text as="p" size="2" color="gray" mt="2">می‌توانید کالاهای موجود را مدیریت کنید یا کالاهای واقعاً بلااستفاده را از موجودی حذف کنید.</Text>}
      {!usage.user?.is_store_owner && <Text as="p" size="2" color="gray" mt="2">برای بررسی دسترسی یا تغییر اشتراک با مالک مجموعه هماهنگ کنید.</Text>}
      <Flex gap="2" justify="end" wrap="wrap" mt="4">
        {upgrade && <Button asChild variant="soft"><Link to="/setting/subscription" search={{ plan: upgrade.id }} target="_blank" rel="noopener noreferrer">مشاهدهٔ طرح {upgrade.name}</Link></Button>}
        <Dialog.Close><Button type="button">بازگشت به کار</Button></Dialog.Close>
      </Flex>
    </Dialog.Content>
  </Dialog.Root>;
}
