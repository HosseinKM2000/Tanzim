import { useEntitlementAccess } from "@/shared/access/use-entitlement";
import { isAdmin } from "@/shared/access/authorization";
import { useAuth } from "@/shared/auth/use-auth";
import { queryClient } from "@/shared/api/query-client";
import {
  CalendarIcon,
  CheckCircledIcon,
  ClockIcon,
  DesktopIcon,
  ExclamationTriangleIcon,
  StarIcon,
  TimerIcon,
  TokensIcon,
} from "@radix-ui/react-icons";
import {
  Badge,
  Box,
  Button,
  Callout,
  Card,
  Flex,
  Grid,
  Separator,
  Text,
} from "@radix-ui/themes";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { Link } from "@tanstack/react-router";
import { useQuery } from "@tanstack/react-query";
import { toast } from "sonner";
import { useAvailablePlans } from "../../mutations/use-admin";
import {
  getCheckoutStatus,
  startPlanCheckout,
  verifyPlanPayment,
  type BillingCycle,
} from "../../api/plans.api";
import {
  DEFAULT_ANNUAL_FIRST_PURCHASE_DISCOUNT_PERCENT,
  FEATURE_LABELS,
  formatPlanPrice,
  resolvePlanCardPricing,
  sortPlansByPrice,
} from "../subscription-management/plan-options";
import { formatJalaliDate } from "@/shared/lib/date/jalali";
import { PageGuide } from "@/features/app/layout/page-guide";
import { SubscriptionStatusCard } from "@/features/subscription-experience/subscription-experience";
import { PillTabs, type PillTabItem } from "@/shared/ui/tabs/pill-tabs";
import { entitlementService } from "@/shared/access/entitlement-service";
import { planKeys } from "../../query/query-keys";
import { useOnline } from "@/shared/lib/infrastructure/sync/use-sync-status";

type SubscriptionTab = "current" | "others";
const SUBSCRIPTION_TABS: readonly PillTabItem<SubscriptionTab>[] = [
  { id: "current", label: "اشتراک من" },
  { id: "others", label: "سایر اشتراک‌ها" },
];

const date = (value: string | null | undefined) =>
  value
    ? formatJalaliDate(value)
    : "—";

function InfoCard({
  label,
  value,
  accent,
  icon,
}: {
  label: string;
  value: string;
  accent?: "green" | "red" | "violet";
  icon: ReactNode;
}) {
  return (
    <Card>
      <Flex align="center" gap="3">
        <Box className="card-metric-icon" aria-hidden="true">
          {icon}
        </Box>
        <Box className="min-w-0">
          <Text as="div" size="1" color="gray">
            {label}
          </Text>
          <Text as="div" size="3" weight="bold" color={accent}>
            {value}
          </Text>
        </Box>
      </Flex>
    </Card>
  );
}

export default function SubscriptionSettings({ selectedPlan, renew, paymentId, initialBillingCycle }: {
  selectedPlan?: string; renew?: true; paymentId?: string; initialBillingCycle?: BillingCycle;
} = {}) {
  const { user } = useAuth();
  const administrator = isAdmin(user);
  const access = useEntitlementAccess();
  const online = useOnline();
  const current = access.entitlement;
  const plans = useAvailablePlans(online);
  const checkoutStatus = useQuery({
    queryKey: [...planKeys.all, "checkout-status", user?.id, user?.store_id],
    queryFn: getCheckoutStatus,
    enabled: online,
  });
  const [payingPlanId, setPayingPlanId] = useState<string | null>(null);
  const [activeTab, setActiveTab] = useState<SubscriptionTab>("others");
  const [billingCycle, setBillingCycle] = useState<BillingCycle>(initialBillingCycle ?? "monthly");
  const [activeSlideId, setActiveSlideId] = useState<string>(selectedPlan ?? (renew ? current?.plan : undefined) ?? "pro");
  const sliderRef = useRef<HTMLDivElement | null>(null);
  const cardRefs = useRef<Record<string, HTMLDivElement | null>>({});

  const scrollToPlan = (planId: string) => {
    setActiveSlideId(planId);
    const el = cardRefs.current[planId];
    if (el) {
      el.scrollIntoView({ behavior: "smooth", block: "nearest", inline: "center" });
    }
  };
  const [paymentBanner, setPaymentBanner] = useState<{
    kind: "success" | "error" | "info";
    text: string;
  } | null>(null);
  const verifiedDpRef = useRef<string | null>(null);
  useEffect(() => {
    const target = selectedPlan ?? (renew ? current?.plan : undefined);
    if (!target || !plans.data?.some(item => item.id === target)) return;
    cardRefs.current[target]?.scrollIntoView?.({ block: "nearest", inline: "center" });
  }, [selectedPlan, renew, current?.plan, plans.data]);

  useEffect(() => {
    if (typeof window === "undefined") return;
    const dpId = paymentId;
    if (!dpId || verifiedDpRef.current === dpId) return;
    verifiedDpRef.current = dpId;

    setPaymentBanner({
      kind: "info",
      text: "در حال استعلام و تأیید پرداخت از درگاه دُنگی‌پی...",
    });
    void verifyPlanPayment(dpId)
      .then(async (res) => {
        if (res.verified) {
          const cycleNote = res.billing_cycle === "annual" ? " سالانه (۳۶۵ روز)" : "";
          setPaymentBanner({
            kind: "success",
            text: res.reserved && res.starts_at
              ? `پرداخت با موفقیت تأیید و اشتراک${cycleNote} شما رزرو شد. فعال‌سازی خودکار از ${date(res.starts_at)}${res.ends_at ? ` تا ${date(res.ends_at)}` : ""}.${res.ref_code ? ` (کد پیگیری: ${res.ref_code})` : ""}`
              : `پرداخت با موفقیت تأیید شد و اشتراک${cycleNote} شما فعال گردید.${res.ref_code ? ` (کد پیگیری: ${res.ref_code})` : ""}`,
          });
          const refreshed = await entitlementService.verify();
          await queryClient.invalidateQueries({ queryKey: planKeys.all });
          if (refreshed) {
            toast.success("وضعیت جدید اشتراک دریافت شد");
          } else {
            setPaymentBanner({ kind: "info", text: "پرداخت تأیید شد. برای دریافت وضعیت جدید اشتراک، اتصال را بررسی کنید." });
          }
        } else {
          setPaymentBanner({
            kind: "error",
            text: "پرداخت تکمیل نشد یا توسط کاربر لغو گردید.",
          });
        }
      })
      .catch((err) => {
        setPaymentBanner(previous => previous?.kind === "success"
          ? { kind: "info", text: "پرداخت تأیید شد. برای دریافت وضعیت جدید اشتراک، اتصال را بررسی کنید." }
          : { kind: "error", text: err instanceof Error ? err.message : "تأیید پرداخت ناموفق بود." });
      })
      .finally(() => {
        const cleanUrl = `${window.location.pathname}`;
        window.history.replaceState({}, "", cleanUrl);
      });
  }, [paymentId]);

  const handleSelectPlan = async (planId: string) => {
    if (!user?.is_store_owner || administrator || !checkoutStatus.data?.gateway_ready || access.requiresOnlineVerification) return;
    setPayingPlanId(planId);
    try {
      const res = await startPlanCheckout(planId, billingCycle);
      window.location.assign(res.pay_url);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "امکان اتصال به درگاه دُنگی‌پی فراهم نشد.");
      setPayingPlanId(null);
    }
  };

  const plan = plans.data?.find((item) => item.id === current?.plan);
  const sortedPlans = sortPlansByPrice(plans.data ?? []);
  const campaign = checkoutStatus.data?.campaign?.active ? checkoutStatus.data.campaign : null;
  const reservedGrants = checkoutStatus.data?.reserved_grants ?? [];
  const customOffers = checkoutStatus.data?.custom_offers ?? [];
  const hasActivePaid = Boolean(checkoutStatus.data?.active_paid_until);
  const firstMonthEligible = Boolean(checkoutStatus.data?.first_month_eligible === true && checkoutStatus.data.gateway_ready && user?.is_store_owner);
  const annualFirstPurchaseDiscountPercent =
    checkoutStatus.data?.annual_first_purchase_discount_percent ?? DEFAULT_ANNUAL_FIRST_PURCHASE_DISCOUNT_PERCENT;
  const campaignDiscountValues = campaign ? Object.values(campaign.discounts).filter((v) => v > 0) : [];
  const campaignMaxDiscount = campaignDiscountValues.length > 0 ? Math.max(...campaignDiscountValues) : 0;
  const campaignUniformDiscount =
    campaignDiscountValues.length > 0 && new Set(campaignDiscountValues).size === 1
      ? campaignDiscountValues[0]
      : null;
  const isYaldaCampaign = campaign?.id?.startsWith("yalda") ?? false;
  const campaignEmoji = isYaldaCampaign ? "🍉" : "🔥";
  const campaignBadgePrefix = campaign?.badge_prefix ?? (isYaldaCampaign ? "تخفیف یلدا" : "تخفیف ویژه امروز");
  const customAnnualMaxDiscount = customOffers
    .filter((o) => o.billing_cycle === "annual")
    .reduce((max, o) => Math.max(max, o.discount_percent), 0);
  const annualSwitchSavingsPercent = Math.max(
    customAnnualMaxDiscount,
    campaignMaxDiscount,
    firstMonthEligible ? annualFirstPurchaseDiscountPercent : 0,
  ) || null;
  const annualSwitchPrefixUpTo =
    customAnnualMaxDiscount > 0 || (campaignMaxDiscount > 0 && campaignUniformDiscount == null);
  const faNumber = new Intl.NumberFormat("fa-IR");
  const expired = access.status === "expired";
  const verifying = access.requiresOnlineVerification;
  const remaining = access.remainingMs == null
    ? null
    : access.remainingMs >= 86_400_000
      ? `${Math.ceil(access.remainingMs / 86_400_000)} روز`
      : `${Math.floor(access.remainingMs / 3_600_000)} ساعت و ${Math.ceil((access.remainingMs % 3_600_000) / 60_000)} دقیقه`;
  const enabled = Object.entries(current?.capabilities ?? {}).filter(
    ([, value]) => administrator || value,
  );

  return (
    <Box>
      <PageGuide section="تنظیمات" sectionTo="/setting" title="اشتراک من" description="مدیریت طرح فعلی، مقایسه و خرید سایر اشتراک‌ها" icon={StarIcon} helpTopic="account" />

      {!online ? (
        <Callout.Root color="amber" mt="5" dir="rtl" role="status">
          <Callout.Icon><ExclamationTriangleIcon /></Callout.Icon>
          <Callout.Text>برای دیدن سایر اشتراک‌ها و قیمت‌های به‌روز، به اتصال اینترنت نیاز دارید. اطلاعات طرح فعلیِ ذخیره‌شده همچنان قابل مشاهده است.</Callout.Text>
        </Callout.Root>
      ) : null}

      {paymentBanner ? (
        <Callout.Root
          color={paymentBanner.kind === "success" ? "green" : paymentBanner.kind === "error" ? "red" : "blue"}
          mt="5"
          dir="rtl"
        >
          <Callout.Text>{paymentBanner.text}</Callout.Text>
        </Callout.Root>
      ) : null}

      {expired && (
        <Callout.Root color="red" mt="5" dir="rtl">
          <Callout.Icon>
            <ExclamationTriangleIcon />
          </Callout.Icon>
          <Callout.Text>
            اشتراک شما منقضی شده است. مشاهده موجودی همچنان فعال است، اما عملیات
            نوشتن و قابلیت‌های آنلاین تا تمدید اشتراک محدود هستند.
            {user?.is_store_owner && checkoutStatus.data?.gateway_ready ? " برای تمدید، طرح را در همین صفحه انتخاب کنید." : " برای تمدید، از مالک مجموعه یا پشتیبانی پیگیری کنید."}
          </Callout.Text>
        </Callout.Root>
      )}

      {expired ? (
        <Callout.Root color="amber" mt="3" dir="rtl">
          <Callout.Text>
            محصولات، فاکتورها، تصاویر و شواهد بازیابی حذف نشده‌اند. کارهای ثبت‌شده روی این دستگاه
            پس از اتصال با سیاست فعلی سرور بررسی می‌شوند؛ نتیجهٔ ردشده یا نامشخص موفق تلقی نمی‌شود.
            وضعیت هر کار را در <Link to="/setting/sync">همگام‌سازی</Link> ببینید و برای تصمیم‌گیری
            دربارهٔ شواهد حل‌نشده به <Link to="/tools/recovery">بازیابی</Link> بروید.
          </Callout.Text>
        </Callout.Root>
      ) : null}

      {verifying && (
        <Callout.Root color="blue" mt="5" dir="rtl">
          <Callout.Icon><ClockIcon /></Callout.Icon>
          <Callout.Text>برای استفاده از امکانات اشتراکی، وضعیت حساب باید به‌صورت آنلاین با سرور تأیید شود.</Callout.Text>
        </Callout.Root>
      )}

      <Box mt="5" data-spotlight-id="subscription-tabs">
        <PillTabs
          tabs={SUBSCRIPTION_TABS}
          value={activeTab}
          onValueChange={setActiveTab}
          ariaLabel="بخش‌های اشتراک"
        />
      </Box>

      {activeTab === "current" && (
        <Box
          id="pill-panel-current"
          role="tabpanel"
          aria-labelledby="pill-tab-current"
          mt="5"
          className="product-form-tab-panel"
        >
          <Card size="3">
        <Flex justify="between" align="start" wrap="wrap" gap="4">
          <Flex align="center" gap="3">
            <Flex
              align="center"
              justify="center"
              className="grid h-12 w-12 place-items-center rounded-xl bg-violet-500/10 text-violet-600"
            >
              <StarIcon width="24" height="24" />
            </Flex>
            <Box>
              <Text size="2" color="gray">
                طرح فعلی
              </Text>
              <Text as="div" size="6" weight="bold">
                {current?.label ?? "اطلاعات اشتراک"}
              </Text>
              <Text size="1" color="gray">
                {current?.plan ?? "—"}
              </Text>
            </Box>
          </Flex>
          <Flex gap="2" align="center" wrap="wrap">
            {administrator && (
              <Badge color="violet" size="2">
                مدیر — دسترسی کامل
              </Badge>
            )}
            <Badge color={expired ? "red" : verifying ? "blue" : access.status === "expiring" ? "amber" : "green"} size="2">
              {expired ? "منقضی" : verifying ? "نیازمند تأیید آنلاین" : access.status === "expiring" ? "نزدیک انقضا" : "فعال"}
            </Badge>
            {current?.entitlement_source === "grant" ? <Badge color="amber" size="2">هدیه زمان‌دار تا {date(current.grant_expires_at)}</Badge> : null}
          </Flex>
        </Flex>

        <Grid columns={{ initial: "1", sm: "2", lg: "4" }} gap="3" mt="5">
          <InfoCard
            icon={
              <Flex align={"center"} justify={"center"} height={"100%"}>
                <CalendarIcon />
              </Flex>
            }
            label="تاریخ خرید / شروع"
            value={date(current?.started_at)}
          />
          <InfoCard
            icon={
              <Flex align={"center"} justify={"center"} height={"100%"}>
                <CalendarIcon />
              </Flex>
            }
            label="تاریخ انقضا"
            value={
              current?.expires_at ? date(current.expires_at) : "بدون انقضا"
            }
            accent={expired ? "red" : undefined}
          />
          <InfoCard
            icon={
              <Flex align={"center"} justify={"center"} height={"100%"}>
                <TimerIcon />
              </Flex>
            }
            label="زمان باقی‌مانده"
            value={remaining ?? "نامحدود"}
            accent={expired ? "red" : "green"}
          />
          <InfoCard
            icon={
              <Flex align={"center"} justify={"center"} height={"100%"}>
                <TokensIcon />
              </Flex>
            }
            label="قیمت طرح"
            value={plan ? formatPlanPrice(plan) : "قیمت تعیین نشده"}
            accent="violet"
          />
        </Grid>

        <Separator size="4" my="5" />
        {current?.entitlement_source === "grant" ? (
          <Callout.Root color="amber" mb="5" dir="rtl">
            <Callout.Text>طرح مؤثر از یک گرنت زمان‌دار است. پس از پایان یا لغو، اشتراک پایه «{current.base_plan ?? current.plan}» بدون حذف داده دوباره مؤثر می‌شود.</Callout.Text>
          </Callout.Root>
        ) : null}
        <Grid columns={{ initial: "1", md: "2" }} gap="5">
          <Box>
            <Text as="div" weight="bold">
              قابلیت‌های فعال
            </Text>
            <Flex direction="column" gap="2" mt="3">
              {enabled.map(([key]) => (
                <Flex key={key} align="center" gap="2">
                  <CheckCircledIcon color="var(--green-9)" />
                  <Text size="2">{FEATURE_LABELS[key] ?? key}</Text>
                </Flex>
              ))}
              {enabled.length === 0 && (
                <Text size="2" color="gray">
                  قابلیت فعالی برای این طرح ثبت نشده است.
                </Text>
              )}
            </Flex>
          </Box>
          <Box>
            <Text as="div" weight="bold" mb="3">مصرف و ظرفیت</Text>
            <SubscriptionStatusCard detail usageOnly />
            <Flex align="center" gap="2" mt="4">
              <ClockIcon />
              <Text size="1" color="gray">
                آخرین تأیید سرور: {date(current?.verified_at)}
              </Text>
            </Flex>
          </Box>
        </Grid>
        {plan?.description && (
          <Text as="div" size="2" color="gray" mt="5">
            {plan.description}
          </Text>
        )}
        {administrator && (
          <Callout.Root color="violet" mt="5">
            <Callout.Text>
              دسترسی مدیر مستقل از طرح اشتراک است و سرور مجوز کامل مدیریتی را
              اعمال می‌کند.
            </Callout.Text>
          </Callout.Root>
        )}
          </Card>
        </Box>
      )}

      {activeTab === "others" && (
        <Box
          id="pill-panel-others"
          role="tabpanel"
          aria-labelledby="pill-tab-others"
          mt="5"
          className="product-form-tab-panel"
        >
          <Callout.Root color="blue" dir="rtl">
            <Callout.Icon><DesktopIcon /></Callout.Icon>
            <Callout.Text>
              تعداد دستگاه محدود نیست. استفاده یک مالک روی چند دستگاه مجاز است؛ اما برای کار هم‌زمان چند نفر باید طرح «تیم» فعال باشد و هر نفر با حساب و نقش مستقل وارد شود. اشتراک‌گذاری نام کاربری یا رمز عبور پشتیبانی نمی‌شود.
            </Callout.Text>
          </Callout.Root>

          {campaign ? (
            <Callout.Root
              color="crimson"
              mt="4"
              dir="rtl"
              style={{
                background: "linear-gradient(135deg, rgba(225, 29, 72, 0.10), rgba(16, 185, 129, 0.08))",
                border: "1px solid rgba(225, 29, 72, 0.35)",
              }}
            >
              <Callout.Text>
                <strong>
                  {campaignEmoji} {campaign.title}:{" "}
                  {campaignUniformDiscount != null
                    ? `${faNumber.format(campaignUniformDiscount)}٪ تخفیف ویژه روی همه طرح‌های ماهانه و سالانه (پلاس، پرو و بیزینس)!`
                    : `${faNumber.format(campaign.discounts.personal ?? campaignMaxDiscount)}٪ تخفیف روی طرح پلاس و ${faNumber.format(campaign.discounts.pro ?? campaignMaxDiscount)}٪ تخفیف روی طرح‌های پرو و بیزینس!`}
                </strong>
                {" "}
                {campaign.id === "special-40-14051009"
                  ? `فقط تا پایان امروز (${date(campaign.ends_at)} ساعت ۲۳:۵۹) فرصت دارید.`
                  : `اعتبار پیشنهاد تا ${date(campaign.ends_at)} است.`}
                {hasActivePaid
                  ? " اگر همین حالا اشتراک فعال دارید، خرید جدید شما به‌صورت خودکار رزرو شده و بلافاصله پس از پایان اشتراک فعلی فعال می‌شود."
                  : " کاربرانی که قبلاً اشتراک خریده‌اند نیز می‌توانند با همین تخفیف خرید کرده و اشتراک خود را برای پایان دوره فعلی رزرو کنند."}
              </Callout.Text>
            </Callout.Root>
          ) : null}

          {customOffers.length > 0 ? (
            <Callout.Root
              color="amber"
              mt="4"
              dir="rtl"
              style={{
                background: "linear-gradient(135deg, rgba(245, 158, 11, 0.14), rgba(110, 86, 207, 0.10))",
                border: "1px solid rgba(245, 158, 11, 0.45)",
              }}
            >
              <Callout.Text>
                <Flex justify="between" align="center" wrap="wrap" gap="3">
                  <Box>
                    <strong>✨ پیشنهاد ویژه اختصاصی فروشگاه شما فعال است:</strong>{" "}
                    {customOffers.map((co) => {
                      const targetName = sortedPlans.find((p) => p.id === co.plan_id)?.name ?? co.plan_id;
                      const cycleLabel = co.billing_cycle === "annual" ? "یک‌ساله (۳۶۵ روز)" : "ماهانه";
                      return `اشتراک ${cycleLabel} «${targetName}» با ${faNumber.format(co.discount_percent)}٪ تخفیف فقط ${faNumber.format(co.final_price_toman)} تومان (معادل ${faNumber.format(co.monthly_equivalent_toman)} تومان در ماه)`;
                    }).join(" • ")}
                    {customOffers[0]?.expires_at ? ` — اعتبار تا ${date(customOffers[0].expires_at)}` : ""}
                  </Box>
                  <Button
                    size="2"
                    color="amber"
                    variant="solid"
                    onClick={() => {
                      const topOffer = customOffers[0];
                      if (!topOffer) return;
                      setBillingCycle(topOffer.billing_cycle);
                      scrollToPlan(topOffer.plan_id);
                    }}
                  >
                    مشاهده پیشنهاد ویژه
                  </Button>
                </Flex>
              </Callout.Text>
            </Callout.Root>
          ) : null}

          {reservedGrants.length > 0 ? (
            <Callout.Root color="green" mt="4" dir="rtl">
              <Callout.Text>
                <strong>اشتراک‌های رزروشده فروشگاه شما:</strong>{" "}
                {reservedGrants.map((g) => `${g.plan_name} (از ${date(g.starts_at)} تا ${date(g.ends_at)})`).join("، ")}
                {" — به‌صورت خودکار پس از پایان دوره قبل فعال می‌شوند."}
              </Callout.Text>
            </Callout.Root>
          ) : null}

          <Box mt="5">
        <Flex justify="between" align="center" wrap="wrap" gap="3">
          <Box>
            <Text as="div" size="5" weight="bold">انتخاب و ارتقای طرح اشتراک</Text>
            <Text as="p" size="2" color="gray" mt="1">قابلیت‌های محلی پایه در طرح رایگان باقی می‌مانند؛ ارتقا برای ظرفیت، همگام‌سازی ابری و همکاری امن تیمی است.</Text>
          </Box>
          {campaign ? (
            <Badge color="crimson" variant="solid" size="2">
              {campaignEmoji} {campaignBadgePrefix} فعال است
            </Badge>
          ) : firstMonthEligible ? (
            <Badge color="crimson" variant="soft" size="2">
              {billingCycle === "annual"
                ? `🎉 طرح ویژه اولین اشتراک: ${faNumber.format(annualFirstPurchaseDiscountPercent)}٪ تخفیف سالانه`
                : "🎉 تخفیف ویژه ماه اول برای خرید اول فعال است"}
            </Badge>
          ) : null}
        </Flex>

        <Flex justify="center" align="center" direction="column" gap="2" mt="4">
          <div
            role="radiogroup"
            aria-label="دوره پرداخت اشتراک"
            data-testid="billing-cycle-switch"
            style={{
              display: "inline-flex",
              alignItems: "center",
              gap: "6px",
              padding: "5px",
              borderRadius: "999px",
              background: "var(--gray-a3)",
              border: "1px solid var(--gray-a6)",
              boxShadow: "inset 0 1px 2px rgba(0, 0, 0, 0.04)",
            }}
          >
            <button
              type="button"
              role="radio"
              aria-checked={billingCycle === "monthly"}
              onClick={() => setBillingCycle("monthly")}
              style={{
                border: "none",
                borderRadius: "999px",
                padding: "9px 22px",
                fontSize: "14px",
                fontWeight: 700,
                cursor: "pointer",
                whiteSpace: "nowrap",
                transition: "all 0.2s ease",
                background: billingCycle === "monthly" ? "var(--violet-9)" : "transparent",
                color: billingCycle === "monthly" ? "#ffffff" : "var(--gray-12)",
                boxShadow: billingCycle === "monthly" ? "0 4px 12px rgba(110, 86, 207, 0.32)" : "none",
              }}
            >
              ماهانه
            </button>
            <button
              type="button"
              role="radio"
              aria-checked={billingCycle === "annual"}
              onClick={() => setBillingCycle("annual")}
              style={{
                display: "inline-flex",
                alignItems: "center",
                gap: "8px",
                border: "none",
                borderRadius: "999px",
                padding: "9px 20px",
                fontSize: "14px",
                fontWeight: 700,
                cursor: "pointer",
                whiteSpace: "nowrap",
                transition: "all 0.2s ease",
                background: billingCycle === "annual" ? "var(--violet-9)" : "transparent",
                color: billingCycle === "annual" ? "#ffffff" : "var(--gray-12)",
                boxShadow: billingCycle === "annual" ? "0 4px 12px rgba(110, 86, 207, 0.32)" : "none",
              }}
            >
              <span>سالانه</span>
              {annualSwitchSavingsPercent ? (
                <span
                  style={{
                    display: "inline-flex",
                    alignItems: "center",
                    padding: "2px 9px",
                    borderRadius: "999px",
                    fontSize: "11.5px",
                    fontWeight: 800,
                    background: billingCycle === "annual" ? "#f59e0b" : "var(--crimson-9)",
                    color: billingCycle === "annual" ? "#1c1326" : "#ffffff",
                  }}
                >
                  {annualSwitchPrefixUpTo ? `تا ${faNumber.format(annualSwitchSavingsPercent)}٪ صرفه‌جویی` : `${faNumber.format(annualSwitchSavingsPercent)}٪ صرفه‌جویی`}
                </span>
              ) : null}
            </button>
          </div>
          {billingCycle === "annual" && firstMonthEligible && !campaign ? (
            <Text size="1" color="crimson" weight="medium">
              طرح ویژه اولین اشتراک: {faNumber.format(annualFirstPurchaseDiscountPercent)}٪ تخفیف روی کل مبلغ سالانه (۳۶۵ روز اعتبار کامل)
            </Text>
          ) : null}
        </Flex>

        <Flex justify="between" align="center" wrap="wrap" gap="3" mt="4">
          <div
            role="tablist"
            aria-label="انتخاب سریع طرح"
            style={{
              display: "inline-flex",
              gap: "6px",
              padding: "5px",
              borderRadius: "999px",
              background: "var(--gray-a3)",
              border: "1px solid var(--gray-a5)",
              overflowX: "auto",
              maxWidth: "100%",
            }}
          >
            {sortedPlans.map((candidate) => {
              const selected = activeSlideId === candidate.id;
              return (
                <button
                  key={candidate.id}
                  type="button"
                  role="tab"
                  aria-selected={selected}
                  onClick={() => scrollToPlan(candidate.id)}
                  style={{
                    border: "none",
                    borderRadius: "999px",
                    padding: "7px 18px",
                    fontSize: "13px",
                    fontWeight: 700,
                    cursor: "pointer",
                    whiteSpace: "nowrap",
                    transition: "all 0.2s ease",
                    background: selected ? "var(--violet-9)" : "transparent",
                    color: selected ? "#ffffff" : "var(--gray-12)",
                    boxShadow: selected ? "0 4px 12px rgba(110, 86, 207, 0.35)" : "none",
                  }}
                >
                  {candidate.name}
                  {candidate.id === "pro" ? " ✨" : ""}
                </button>
              );
            })}
          </div>
          <Text size="1" color="gray">← برای مشاهده همه طرح‌ها به چپ یا راست بکشید →</Text>
        </Flex>

        <div
          ref={sliderRef}
          dir="rtl"
          style={{
            display: "flex",
            gap: "16px",
            overflowX: "auto",
            scrollSnapType: "x mandatory",
            scrollBehavior: "smooth",
            padding: "16px 4px 20px 4px",
            WebkitOverflowScrolling: "touch",
            scrollbarWidth: "thin",
          }}
        >
          {sortedPlans.map((candidate) => {
            const isPaid = candidate.id !== "free";
            const isCurrent = current?.plan === candidate.id && !expired;
            const isPro = candidate.id === "pro";
            const isAnnual = billingCycle === "annual";
            const matchedCustomOffer =
              customOffers.find((o) => o.plan_id === candidate.id && o.billing_cycle === billingCycle) ?? null;
            const pricing = resolvePlanCardPricing(candidate, {
              billingCycle,
              firstPurchaseEligible: firstMonthEligible,
              campaignDiscounts: campaign?.discounts ?? null,
              customOffer: matchedCustomOffer,
            });
            const hasCustomOffer = pricing.discountKind === "custom_offer";
            const hasCampaignDiscount = pricing.discountKind === "campaign";
            const hasFirstAnnualDiscount = pricing.discountKind === "first_annual";
            const hasFirstMonthDiscount = pricing.discountKind === "first_month";
            const fa = faNumber;
            return (
              <div
                key={candidate.id}
                ref={(el) => { cardRefs.current[candidate.id] = el; }}
                onClick={() => setActiveSlideId(candidate.id)}
                style={{
                  flex: "0 0 min(320px, 84vw)",
                  scrollSnapAlign: "center",
                }}
              >
                <Card
                  size="3"
                  style={{
                    height: "100%",
                    borderRadius: "20px",
                    borderColor: isPro ? "var(--violet-9)" : activeSlideId === candidate.id ? "var(--violet-7)" : "var(--gray-a5)",
                    borderWidth: isPro || activeSlideId === candidate.id ? "2px" : "1px",
                    background: isPro
                      ? "linear-gradient(165deg, var(--violet-a2) 0%, var(--iris-a2) 100%)"
                      : undefined,
                    boxShadow: isPro
                      ? "0 18px 36px rgba(110, 86, 207, 0.16)"
                      : "0 8px 24px rgba(0, 0, 0, 0.04)",
                    display: "flex",
                    flexDirection: "column",
                    justifyContent: "space-between",
                    gap: "16px",
                  }}
                >
                  <Box>
                    <Flex justify="between" align="center" gap="2" wrap="wrap">
                      <Text size="5" weight="bold">{candidate.name}</Text>
                      <Flex gap="1" align="center" wrap="wrap">
                        {isPro ? <Badge color="violet" variant="solid">محبوب‌ترین</Badge> : null}
                        {hasCustomOffer && pricing.discountPercent ? (
                          <Badge color="amber" variant="solid">
                            ✨ {fa.format(pricing.discountPercent)}٪ {pricing.customOfferLabel ?? "تخفیف ویژه اختصاصی"}
                          </Badge>
                        ) : hasCampaignDiscount && pricing.discountPercent ? (
                          <Badge color="crimson" variant="solid">
                            {campaignEmoji} {fa.format(pricing.discountPercent)}٪ {campaignBadgePrefix}
                          </Badge>
                        ) : hasFirstAnnualDiscount && pricing.discountPercent ? (
                          <Badge color="crimson" variant="solid">
                            {fa.format(pricing.discountPercent)}٪ تخفیف اولین اشتراک
                          </Badge>
                        ) : hasFirstMonthDiscount && pricing.discountPercent ? (
                          <Badge color="crimson" variant="soft">
                            {fa.format(pricing.discountPercent)}٪ تخفیف ماه اول
                          </Badge>
                        ) : null}
                      </Flex>
                    </Flex>

                    {!isPaid ? (
                      <Box mt="3">
                        <Flex align="baseline" gap="1">
                          <Text size="7" weight="bold">رایگان</Text>
                        </Flex>
                        <Text as="div" size="1" color="gray" mt="1">
                          بدون محدودیت زمانی
                        </Text>
                      </Box>
                    ) : isAnnual && pricing.payableToman != null ? (
                      <Box mt="3">
                        {pricing.savingsToman > 0 && pricing.regularToman != null ? (
                          <Text as="div" size="2" color="gray" style={{ textDecoration: "line-through" }}>
                            {fa.format(pricing.regularToman)} تومان / سال
                          </Text>
                        ) : null}
                        <Flex align="baseline" gap="1" mt={pricing.savingsToman > 0 ? "1" : "0"} wrap="wrap">
                          <Text
                            size="7"
                            weight="bold"
                            color={hasCustomOffer || hasCampaignDiscount ? "crimson" : hasFirstAnnualDiscount ? (isPro ? "violet" : "crimson") : undefined}
                          >
                            {fa.format(pricing.payableToman)}
                          </Text>
                          <Text size="2" weight="bold">تومان</Text>
                          <Text size="1" color="gray">/ سال</Text>
                        </Flex>
                        {pricing.monthlyEquivalentToman != null ? (
                          <Box
                            mt="2"
                            px="3"
                            py="2"
                            style={{
                              borderRadius: "12px",
                              background: pricing.savingsToman > 0 ? "var(--violet-a3)" : "var(--gray-a3)",
                              border: "1px solid var(--violet-a5)",
                            }}
                          >
                            <Text as="div" size="2" weight="bold" color={pricing.savingsToman > 0 ? "violet" : undefined}>
                              معادل {fa.format(pricing.monthlyEquivalentToman)} تومان در ماه
                            </Text>
                            {pricing.savingsToman > 0 ? (
                              <Text as="div" size="1" color="green" weight="medium" mt="1">
                                {fa.format(pricing.savingsToman)} تومان صرفه‌جویی ({hasCustomOffer ? (pricing.customOfferLabel ?? "تخفیف ویژه اختصاصی") : hasCampaignDiscount ? campaignBadgePrefix : hasFirstAnnualDiscount ? "طرح ویژه اولین اشتراک" : "تخفیف سالانه"})
                              </Text>
                            ) : null}
                          </Box>
                        ) : null}
                        <Text as="div" size="1" color="gray" mt="2">
                          {hasActivePaid
                            ? "رزرو خودکار برای ۳۶۵ روز پس از پایان اشتراک فعلی"
                            : pricing.savingsToman > 0 && pricing.regularToman != null
                              ? `مدت اعتبار: ۳۶۵ روز • تمدید سال بعد: ${fa.format(pricing.regularToman)} تومان`
                              : "مدت اعتبار: ۳۶۵ روز (۱۲ ماه کامل)"}
                        </Text>
                      </Box>
                    ) : hasCampaignDiscount && pricing.payableToman != null && pricing.regularToman != null ? (
                      <Box mt="3">
                        <Text as="div" size="2" color="gray" style={{ textDecoration: "line-through" }}>
                          {fa.format(pricing.regularToman)} تومان / ماه
                        </Text>
                        <Flex align="baseline" gap="1" mt="1">
                          <Text size="7" weight="bold" color="crimson">
                            {fa.format(pricing.payableToman)}
                          </Text>
                          <Text size="2" weight="bold">تومان</Text>
                          <Text size="1" color="gray">/ دوره ۳۰ روزه</Text>
                        </Flex>
                        <Text as="div" size="1" color="gray" mt="1">
                          {hasActivePaid
                            ? "رزرو خودکار برای پس از پایان اشتراک فعلی"
                            : campaign?.id === "special-40-14051009"
                              ? `فقط تا پایان امروز (${date(candidate.campaign_ends_at)} ساعت ۲۳:۵۹)`
                              : `ویژه ${campaign?.title ?? "پیشنهاد ویژه"} تا ${date(candidate.campaign_ends_at)}`}
                        </Text>
                      </Box>
                    ) : hasFirstMonthDiscount && pricing.payableToman != null && pricing.regularToman != null ? (
                      <Box mt="3">
                        <Text as="div" size="2" color="gray" style={{ textDecoration: "line-through" }}>
                          {fa.format(pricing.regularToman)} تومان / ماه
                        </Text>
                        <Flex align="baseline" gap="1" mt="1">
                          <Text size="7" weight="bold" color={isPro ? "violet" : "crimson"}>
                            {fa.format(pricing.payableToman)}
                          </Text>
                          <Text size="2" weight="bold">تومان</Text>
                          <Text size="1" color="gray">/ ماه اول</Text>
                        </Flex>
                        <Text as="div" size="1" color="gray" mt="1">
                          تمدید ماه‌های بعد: {fa.format(pricing.regularToman)} تومان
                        </Text>
                      </Box>
                    ) : (
                      <Box mt="3">
                        <Flex align="baseline" gap="1">
                          <Text size="7" weight="bold">
                            {formatPlanPrice(candidate)}
                          </Text>
                          <Text size="1" color="gray">/ ماه</Text>
                        </Flex>
                        <Text as="div" size="1" color="gray" mt="1">
                          {candidate.duration && candidate.duration_unit
                            ? `مدت اعتبار: ${fa.format(candidate.duration)} ${{ day: "روز", month: "ماه", year: "سال" }[candidate.duration_unit]}`
                            : "مدت اعتبار تعیین نشده"}
                        </Text>
                      </Box>
                    )}

                    <Box mt="4">
                      {isPaid ? (
                        <Button
                          size="3"
                          className="w-full!"
                          color={isPro ? "violet" : "iris"}
                          variant={isCurrent && !isAnnual ? "soft" : "solid"}
                          disabled={administrator || !user?.is_store_owner || !checkoutStatus.data?.gateway_ready
                            || !candidate.is_offer_available || verifying || payingPlanId !== null || candidate.price_toman == null || !candidate.duration
                            || !candidate.duration_unit || candidate.configuration_errors.length > 0}
                          loading={payingPlanId === candidate.id}
                          onClick={(e) => {
                            e.stopPropagation();
                            void handleSelectPlan(candidate.id);
                          }}
                        >
                          {isAnnual
                            ? hasActivePaid
                              ? `رزرو سالانه ${candidate.name}`
                              : (hasCustomOffer || hasCampaignDiscount || hasFirstAnnualDiscount) && pricing.discountPercent
                                ? `خرید سالانه ${candidate.name} (${fa.format(pricing.discountPercent)}٪ تخفیف)`
                                : current?.plan === candidate.id
                                  ? `تمدید سالانه ${candidate.name}`
                                  : `انتخاب سالانه ${candidate.name}`
                            : hasCustomOffer && pricing.discountPercent
                              ? `خرید ${candidate.name} (${fa.format(pricing.discountPercent)}٪ تخفیف ویژه)`
                              : hasActivePaid && hasCampaignDiscount && pricing.discountPercent
                                ? `رزرو ${candidate.name} (${fa.format(pricing.discountPercent)}٪ تخفیف)`
                                : hasCampaignDiscount && pricing.discountPercent
                                  ? `خرید ${candidate.name} (${fa.format(pricing.discountPercent)}٪ تخفیف)`
                                  : current?.plan === candidate.id
                                    ? `تمدید ${candidate.name}`
                                    : `انتخاب ${candidate.name}`}
                        </Button>
                      ) : (
                        <Button size="3" className="w-full!" variant="soft" color="gray" disabled>
                          {isCurrent ? "طرح فعلی شما" : "طرح پایه رایگان"}
                        </Button>
                      )}
                    </Box>

                    <Separator size="4" my="4" />

                    <Flex direction="column" gap="2">
                      <Flex align="center" gap="2">
                        <CheckCircledIcon color="var(--green-9)" />
                        <Text size="2">تا {candidate.limits.inventory_items?.toLocaleString("fa-IR") ?? "نامحدود"} کالا در انبار</Text>
                      </Flex>
                      <Flex align="center" gap="2">
                        <CheckCircledIcon color="var(--green-9)" />
                        <Text size="2">تا {candidate.limits.catalog_items?.toLocaleString("fa-IR") ?? "نامحدود"} کالای کاتالوگی آماده</Text>
                      </Flex>
                      <Flex align="center" gap="2">
                        <CheckCircledIcon color="var(--green-9)" />
                        <Text size="2">{candidate.features.sync ? "همگام‌سازی ابری آنی بین موبایل و وب" : "استفاده محلی روی همین دستگاه"}</Text>
                      </Flex>
                      <Flex align="center" gap="2">
                        <CheckCircledIcon color="var(--green-9)" />
                        <Text size="2">{candidate.features.personnel ? `مدیریت تیم: مالک + ${candidate.limits.active_personnel ?? 0} همکار` : "تک‌کاربره (مالک فروشگاه)"}</Text>
                      </Flex>
                      <Flex align="center" gap="2">
                        <CheckCircledIcon color="var(--green-9)" />
                        <Text size="2">فاکتور خرید و فروش، بارکدخوان و چاپ لیبل</Text>
                      </Flex>
                    </Flex>
                  </Box>
                </Card>
              </div>
            );
          })}
        </div>
          </Box>
          <Text as="div" size="2" color="gray" mt="3">
            پرداخت آنلاین به‌صورت امن از طریق درگاه دُنگی‌پی (pdongi.ir) انجام می‌شود و اشتراک بلافاصله پس از تأیید پرداخت فعال می‌گردد.
          </Text>
        </Box>
      )}
    </Box>
  );
}
