import { useState } from "react";
import { createFileRoute, Link } from "@tanstack/react-router";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  Badge,
  Box,
  Button,
  Callout,
  Card,
  Flex,
  Heading,
  Select,
  Separator,
  Text,
  TextField,
} from "@radix-ui/themes";
import { CheckCircledIcon, InfoCircledIcon, LayersIcon, PlusIcon } from "@radix-ui/react-icons";
import { PageGuide } from "@/features/app/layout/page-guide";
import { OnlineGuard } from "@/shared/access/online-guard";
import { accessState } from "@/shared/access/access-state";
import { getIndustries } from "@/features/setting/api/industry.api";
import {
  createProfile,
  listProfiles,
  switchProfile,
  type ProfileMutationResponse,
} from "@/features/setting/api/profiles.api";
import { syncService } from "@/shared/lib/infrastructure/sync/sync-service";

export const Route = createFileRoute("/setting/profiles")({
  component: ProfilesPage,
});

function ProfilesPage() {
  const queryClient = useQueryClient();
  const [newName, setNewName] = useState("");
  const [industryId, setIndustryId] = useState<string>("none");
  const [feedback, setFeedback] = useState<{ type: "success" | "error"; text: string } | null>(null);

  const profilesQuery = useQuery({
    queryKey: ["profiles"],
    queryFn: listProfiles,
  });

  const industriesQuery = useQuery({
    queryKey: ["industries"],
    queryFn: getIndustries,
  });

  const applyProfileChange = async (data: ProfileMutationResponse, message: string) => {
    queryClient.removeQueries();
    accessState.saveUser(data.user);
    try {
      await syncService.sync();
    } catch {
      // Sync will retry automatically when online/ready
    }
    await queryClient.invalidateQueries({ queryKey: ["profiles"] });
    setFeedback({ type: "success", text: message });
  };

  const switchMutation = useMutation({
    mutationFn: (storeId: number) => switchProfile(storeId),
    onSuccess: (data) => applyProfileChange(data, `پروفایل «${data.profile.name}» فعال شد و داده‌ها همگام‌سازی شدند.`),
    onError: (err: unknown) => {
      const msg = err instanceof Error ? err.message : "خطا در جابه‌جایی پروفایل";
      setFeedback({ type: "error", text: msg });
    },
  });

  const createMutation = useMutation({
    mutationFn: () =>
      createProfile({
        name: newName.trim(),
        industry_id: industryId !== "none" ? Number(industryId) : null,
      }),
    onSuccess: async (data) => {
      setNewName("");
      setIndustryId("none");
      await applyProfileChange(data, `پروفایل جدید «${data.profile.name}» ایجاد و فعال شد.`);
    },
    onError: (err: unknown) => {
      const raw = err instanceof Error ? err.message : "";
      const text = raw.includes("PROFILE_SUBSCRIPTION_REQUIRED")
        ? "برای ایجاد پروفایل جدید، داشتن اشتراک یا بسته فعال الزامی است."
        : raw || "خطا در ایجاد پروفایل جدید";
      setFeedback({ type: "error", text });
    },
  });

  const data = profilesQuery.data;

  return (
    <Box dir="rtl" className="settings-detail-workspace mx-auto w-full max-w-5xl">
      <PageGuide
        section="تنظیمات"
        sectionTo="/setting"
        title="مدیریت و جابه‌جایی پروفایل‌ها"
        description="می‌توانید تا ۳ پروفایل (کسب‌وکار یا انبار مجزا) داشته باشید و بین آن‌ها جابه‌جا شوید."
        icon={LayersIcon}
        helpTopic="account"
      />
      <OnlineGuard>
        <Flex direction="column" gap="4" mt="4">
          {feedback && (
            <Callout.Root color={feedback.type === "success" ? "green" : "red"} size="2">
              <Callout.Icon>
                {feedback.type === "success" ? <CheckCircledIcon /> : <InfoCircledIcon />}
              </Callout.Icon>
              <Callout.Text>{feedback.text}</Callout.Text>
            </Callout.Root>
          )}

          {data && (
            <Card size="3">
              <Flex justify="between" align="center" wrap="wrap" gap="3">
                <Box>
                  <Heading size="4">پروفایل‌های حساب شما</Heading>
                  <Text size="2" color="gray">
                    تعداد پروفایل‌های ملکی: {data.owned_count} از {data.max_profiles}
                    {data.extra_profiles_unlocked > 0
                      ? ` (${data.extra_profiles_unlocked} پروفایل هدیه فعال)`
                      : ""}
                  </Text>
                </Box>
                <Badge color={data.can_create_more ? "green" : "amber"} size="2">
                  {data.owned_count >= data.max_profiles
                    ? "ظرفیت ۳ پروفایل تکمیل است"
                    : data.can_create_more
                      ? "امکان ساخت پروفایل جدید فعال است"
                      : "ایجاد پروفایل بعدی نیازمند اشتراک/بسته"}
                </Badge>
              </Flex>

              <Separator my="4" size="4" />

              <Flex direction="column" gap="3">
                {data.profiles.map((profile) => (
                  <Card key={profile.store_id} variant={profile.is_active ? "classic" : "surface"}>
                    <Flex justify="between" align="center" wrap="wrap" gap="3">
                      <Flex direction="column" gap="1">
                        <Flex align="center" gap="2" wrap="wrap">
                          <Text weight="bold" size="3">
                            {profile.name}
                          </Text>
                          {profile.is_active && (
                            <Badge color="green" variant="solid">
                              پروفایل فعال
                            </Badge>
                          )}
                          <Badge color={profile.plan === "free" ? "gray" : "indigo"} variant="soft">
                            طرح: {profile.plan}
                          </Badge>
                        </Flex>
                        <Text size="2" color="gray">
                          حوزه کاری: {profile.industry_name || "انتخاب‌نشده"} · تعداد کالاها: {profile.item_count}
                        </Text>
                      </Flex>

                      <Button
                        size="2"
                        variant={profile.is_active ? "soft" : "solid"}
                        disabled={profile.is_active || switchMutation.isPending}
                        onClick={() => switchMutation.mutate(profile.store_id)}
                      >
                        {profile.is_active ? "در حال استفاده" : "ورود به این پروفایل"}
                      </Button>
                    </Flex>
                  </Card>
                ))}
              </Flex>
            </Card>
          )}

          {data && data.owned_count < data.max_profiles && (
            <Card size="3">
              <Heading size="4" mb="2">
                ایجاد پروفایل جدید
              </Heading>
              {data.requires_subscription ? (
                <Flex direction="column" gap="3">
                  <Callout.Root color="amber" size="2">
                    <Callout.Icon>
                      <InfoCircledIcon />
                    </Callout.Icon>
                    <Callout.Text>
                      ایجاد هر پروفایل جدید (حداکثر تا ۳ پروفایل) نیازمند فعال‌سازی اشتراک یا بسته است.
                    </Callout.Text>
                  </Callout.Root>
                  <Box>
                    <Button asChild variant="solid">
                      <Link to="/setting/subscription">مشاهده و خرید اشتراک / بسته</Link>
                    </Button>
                  </Box>
                </Flex>
              ) : (
                <Flex direction="column" gap="3">
                  <Text size="2" color="gray">
                    با ساخت پروفایل جدید، یک انبار و کسب‌وکار مستقل با موجودی و فاکتورهای جداگانه ایجاد می‌شود.
                  </Text>
                  <Flex gap="3" wrap="wrap" align="end">
                    <Box className="min-w-[220px] flex-1">
                      <Text as="label" size="2" weight="medium" mb="1" className="block">
                        نام پروفایل / کسب‌وکار
                      </Text>
                      <TextField.Root
                        value={newName}
                        onChange={(e) => setNewName(e.target.value)}
                        placeholder="مثلاً شعبه دوم یا انبار قطعات"
                      />
                    </Box>
                    <Box className="min-w-[200px]">
                      <Text as="label" size="2" weight="medium" mb="1" className="block">
                        حوزه کاری (اختیاری)
                      </Text>
                      <Select.Root value={industryId} onValueChange={setIndustryId}>
                        <Select.Trigger className="w-full" />
                        <Select.Content>
                          <Select.Item value="none">انتخاب‌نشده</Select.Item>
                          {(industriesQuery.data || []).map((ind) => (
                            <Select.Item key={ind.id} value={String(ind.id)}>
                              {ind.name}
                            </Select.Item>
                          ))}
                        </Select.Content>
                      </Select.Root>
                    </Box>
                    <Button
                      disabled={newName.trim().length < 2 || createMutation.isPending}
                      onClick={() => createMutation.mutate()}
                    >
                      <PlusIcon />
                      ایجاد پروفایل
                    </Button>
                  </Flex>
                </Flex>
              )}
            </Card>
          )}
        </Flex>
      </OnlineGuard>
    </Box>
  );
}
