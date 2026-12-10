import { getIndustries, setIndustry as saveIndustry } from "../../api/industry.api";

import { preventEventHandler } from "@/shared/lib/prevent-event";
import { FormField } from "@/shared/ui/form/field/form-field";
import { Form } from "@/shared/ui/form/form";
import { SelectInput } from "@/shared/ui/form/input/select-input";
import { ConfirmDialog } from "@/shared/ui/dialog/confirm-dialog";
import { Box, Button, Callout, Card, Flex, Heading, Text } from "@radix-ui/themes";
import { CubeIcon, LockClosedIcon } from "@radix-ui/react-icons";
import { useEffect, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { adoptTaxonomy, getReferenceSectors, getTaxonomyState } from "../../api/taxonomy.api";
import { getMe } from "@/features/auth/api/auth.api";
import { authKeys } from "@/features/auth/query/query-keys";
import { accessState } from "@/shared/access/access-state";
import { useAuth } from "@/shared/auth/use-auth";
import { useNavigate } from "@tanstack/react-router";
import { notifyToast } from "@/shared/lib/notifications/toast";
import { syncMetadataStorage } from "@/shared/lib/infrastructure/storage/sync-metadata-storage";
import { categoryStorage } from "@/shared/lib/infrastructure/storage/category-storage";
import { getCategories } from "../../api/categories.api";
import { categoryKeys } from "../../query/query-keys";
import { formatIndustryErrorMessage } from "../../mutations/use-industry";

type IndustryFormProps = {
  mode?: "onboarding" | "settings";
};

function IndustryForm({ mode = "onboarding" }: IndustryFormProps) {
  const embedded = mode === "settings";
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const { user, logout } = useAuth();
  const [industry, setIndustry] = useState<string>("");
  const [confirmOpen, setConfirmOpen] = useState(false);

  const { data: sectors = [], isLoading: industriesLoading, isError, error } = useQuery({
    queryKey: ["taxonomy", "sectors"],
    queryFn: getReferenceSectors,
    staleTime: Infinity,
  });
  const stateQuery = useQuery({ queryKey: ["taxonomy", "state"], queryFn: getTaxonomyState });
  const legacy = !embedded && stateQuery.data?.adoption_enabled === false && !stateQuery.data.taxonomy_version;
  const industries = useQuery({
    queryKey: ["industries", "onboarding"],
    queryFn: getIndustries,
    enabled: legacy || embedded,
  });

  const domainLocked = Boolean(
    user?.industry_id != null ||
      stateQuery.data?.sector_code != null ||
      stateQuery.data?.taxonomy_version != null,
  );
  const legacyReviewRequired = Boolean(
    !domainLocked && stateQuery.data?.has_historical_inventory_usage,
  );

  useEffect(() => {
    if (!embedded && domainLocked) {
      void navigate({ to: "/dashboard", replace: true });
    }
  }, [embedded, domainLocked, navigate]);

  const currentSector = sectors.find((s) => s.code === stateQuery.data?.sector_code);
  const currentIndustry = (industries.data ?? []).find((item) => item.id === user?.industry_id);
  const currentDomainLabel = currentSector
    ? `${currentSector.code} — ${currentSector.name_fa}`
    : currentIndustry?.name ?? "تثبیت‌شده";

  const setIndustryMutation = useMutation({
    mutationFn: async () => {
      if (domainLocked) throw new Error("حوزه کاری این مجموعه تثبیت شده و قابل تغییر نیست.");
      if (legacy) {
        const updatedUser = await saveIndustry(Number(industry));
        return { state: null, updatedUser };
      }
      const state = await adoptTaxonomy(industry, stateQuery.data?.taxonomy_policy_version ?? 0);
      const updatedUser = await getMe();
      return { state, updatedUser };
    },
    onSuccess: async ({ state, updatedUser }) => {
      setConfirmOpen(false);
      if (state) {
        const selected = sectors.find((sector) => sector.code === state.sector_code);
        await Promise.all([
          syncMetadataStorage.set("taxonomy-version", state.taxonomy_version),
          syncMetadataStorage.set("taxonomy-sector-code", state.sector_code),
          syncMetadataStorage.set("taxonomy-custom-categories", selected?.custom_categories_allowed ? "1" : "0"),
        ]);
      }
      if (updatedUser) {
        accessState.saveUser(updatedUser);
        queryClient.setQueryData(authKeys.me, updatedUser);
      }
      try {
        const remoteCategories = await getCategories();
        if (remoteCategories.length > 0) {
          await categoryStorage.replaceAll(remoteCategories);
        }
      } catch {
        // Categories will sync on next online pull
      }
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ["taxonomy"] }),
        queryClient.invalidateQueries({ queryKey: authKeys.me }),
        queryClient.invalidateQueries({ queryKey: categoryKeys.all }),
      ]);
      notifyToast.success("حوزه کاری فروشگاه ثبت شد.");
      void navigate({ to: "/dashboard", replace: true });
    },
    onError: (err) => {
      setConfirmOpen(false);
      notifyToast.error(formatIndustryErrorMessage(err));
    },
  });

  const serverError = setIndustryMutation.isError
    ? formatIndustryErrorMessage(setIndustryMutation.error)
    : null;

  const selectedLabel = legacy
    ? (industries.data ?? []).find((item) => String(item.id) === industry)?.name ?? ""
    : (() => {
        const s = sectors.find((item) => item.code === industry);
        return s ? `${s.code} — ${s.name_fa}` : "";
      })();

  if (domainLocked) {
    return (
      <Flex className="industry-selector-shell" data-embedded={embedded || undefined} data-mode={mode}>
        <Box className="industry-selector-form w-full">
          <Flex direction="column" gapY="4" className="industry-selector-panel">
            <Box className="industry-selector-heading">
              <span className="industry-selector-icon" aria-hidden="true">
                <LockClosedIcon width="22" height="22" />
              </span>
              <Box>
                <Heading as="h2" size="6">حوزه کاری مجموعه</Heading>
                <Text as="p" size="2" color="gray">
                  حوزه کاری این مجموعه پس از راه‌اندازی اولیه تثبیت شده است.
                </Text>
              </Box>
            </Box>

            <Card size="3">
              <Flex direction="column" gap="2" dir="rtl">
                <Text size="2" color="gray">حوزه کاری فعال</Text>
                <Text size="4" weight="bold">{currentDomainLabel}</Text>
                <Text size="2" color="gray" mt="1">
                  دسته‌بندی‌ها و بارکدهای اختصاصی تنظیم بر اساس این حوزه کاری ساخته شده‌اند؛ بنابراین تغییر حوزه کاری برای مجموعه فعلی مجاز نیست.
                </Text>
              </Flex>
            </Card>

            <Callout.Root color="blue" dir="rtl">
              <Callout.Text>
                برای راه‌اندازی کسب‌وکار دیگری با حوزه کاری متفاوت، می‌توانید با حساب کاربری جدید وارد شوید؛ اطلاعات این مجموعه بدون تغییر باقی می‌ماند.
              </Callout.Text>
            </Callout.Root>

            {!embedded ? (
              <Button
                type="button"
                onClick={() => void navigate({ to: "/dashboard", replace: true })}
              >
                ورود به داشبورد
              </Button>
            ) : null}

            <Button
              type="button"
              variant="soft"
              onClick={() => {
                logout();
                void navigate({ to: "/auth/login" });
              }}
            >
              ورود یا ساخت حساب با حوزه کاری دیگر
            </Button>
          </Flex>
        </Box>
      </Flex>
    );
  }

  if (legacyReviewRequired) {
    return (
      <Flex className="industry-selector-shell" data-embedded={embedded || undefined} data-mode={mode}>
        <Box className="industry-selector-form w-full">
          <Flex direction="column" gapY="4" className="industry-selector-panel">
            <Box className="industry-selector-heading">
              <span className="industry-selector-icon" aria-hidden="true">
                <LockClosedIcon width="22" height="22" />
              </span>
              <Box>
                <Heading as="h2" size="6">حوزه کاری مجموعه</Heading>
                <Text as="p" size="2" color="gray">
                  این فروشگاه دارای کالاها و موجودی ثبت‌شده قبلی است.
                </Text>
              </Box>
            </Box>

            <Callout.Root color="amber" dir="rtl" role="status">
              <Callout.Text>
                برای جلوگیری از تداخل یا تغییر ناخواسته در دسته‌بندی‌ها و کالاهای فعلی، انتخاب یا تغییر خودکار حوزه کاری برای فروشگاه‌های دارای کالا غیرفعال است. در صورت نیاز به تنظیم حوزه کاری با پشتیبانی تنظیم تماس بگیرید.
              </Callout.Text>
            </Callout.Root>

            {!embedded ? (
              <Button
                type="button"
                onClick={() => void navigate({ to: "/dashboard", replace: true })}
              >
                ورود به داشبورد
              </Button>
            ) : null}
          </Flex>
        </Box>
      </Flex>
    );
  }

  return (
    <Flex className="industry-selector-shell" data-embedded={embedded || undefined} data-mode={mode}>
      <Form
        isDirty={industry !== ""}
        className={embedded ? "industry-selector-form w-full" : "industry-selector-form min-h-dvh w-full"}
        isSubmitting={setIndustryMutation.isPending}
        onSubmit={preventEventHandler(() => {
          if (!industry) return;
          setConfirmOpen(true);
        })}
      >
        <Flex direction="column" gapY="5" className="industry-selector-panel">
          <Box className="industry-selector-heading">
            <span className="industry-selector-icon" aria-hidden="true"><CubeIcon width="22" height="22" /></span>
            <Box>
              <Heading as="h2" size="6">حوزه کاری مجموعه</Heading>
              <Text as="p" size="2" color="gray">
                برای آماده‌سازی کاتالوگ و ابزارهای مرتبط، حوزه فعالیت مجموعه را انتخاب کنید.
              </Text>
            </Box>
          </Box>

          <Callout.Root color="amber" dir="rtl" role="status">
            <Callout.Text>
              دسته‌بندی‌ها و بارکدهای اختصاصی تنظیم بر اساس حوزه کاری شما ایجاد می‌شوند. به همین دلیل، پس از راه‌اندازی مجموعه امکان تغییر حوزه کاری وجود ندارد. لطفاً حوزه کاری خود را با دقت انتخاب کنید.
            </Callout.Text>
          </Callout.Root>

          {serverError && (
            <Callout.Root color="red" dir="rtl" className="w-full">
              <Callout.Text>{serverError}</Callout.Text>
            </Callout.Root>
          )}
          {isError && (
            <Callout.Root color="red">
              <Callout.Text>
                {error instanceof Error ? error.message : "خطا در دریافت حوزه‌های کاری"}
              </Callout.Text>
            </Callout.Root>
          )}
          {!legacy && stateQuery.data && !stateQuery.data.adoption_enabled && !stateQuery.data.taxonomy_version ? (
            <Callout.Root color="amber" role="status">
              <Callout.Text>
                ثبت حوزه‌های جدید تا تکمیل آزمون خوانایی و چاپ بارکد غیرفعال است. اطلاعات فعلی فروشگاه تغییری نمی‌کند.
              </Callout.Text>
            </Callout.Root>
          ) : null}

          <Box className="industry-selector-control">
            <FormField id="industry" label="حوزه فعالیت">
              <SelectInput
                name="industry"
                size="3"
                options={
                  legacy
                    ? (industries.data ?? []).filter((item) => item.is_active).map((item) => ({ label: item.name, value: String(item.id) }))
                    : sectors.map((sector) => ({
                        label: `${sector.code} — ${sector.name_fa}`,
                        value: sector.code,
                      }))
                }
                placeholder={industriesLoading ? "در حال دریافت حوزه‌ها…" : "انتخاب حوزه کاری"}
                value={industry ?? ""}
                onValueChange={(value: string) => setIndustry(value ?? "")}
              />
            </FormField>
          </Box>
          <Box className="industry-selector-actions">
            <Button
              type="submit"
              style={{ width: "100%" }}
              loading={setIndustryMutation.isPending}
              disabled={industriesLoading || stateQuery.isLoading || (!legacy && stateQuery.data?.adoption_enabled !== true) || !industry}
            >
              تأیید و ثبت نهایی حوزه کاری
            </Button>
          </Box>
        </Flex>
      </Form>
      <ConfirmDialog
        open={confirmOpen}
        onOpenChange={setConfirmOpen}
        title="تثبیت حوزه کاری مجموعه"
        description={`حوزه «${selectedLabel}» برای این مجموعه ثبت می‌شود و پس از تأیید، امکان تغییر آن وجود نخواهد داشت. ادامه می‌دهید؟`}
        confirmLabel="تأیید نهایی"
        cancelLabel="بازبینی"
        loading={setIndustryMutation.isPending}
        onConfirm={() => setIndustryMutation.mutate()}
      />
    </Flex>
  );
}

export default IndustryForm;
