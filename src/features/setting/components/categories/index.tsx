import { useMemo, useState } from "react";
import { LayersIcon, LockClosedIcon, MagnifyingGlassIcon, MixerHorizontalIcon, PlusIcon, ReloadIcon } from "@radix-ui/react-icons";
import { Badge, Box, Callout, Card, Flex, Spinner, Text, TextField } from "@radix-ui/themes";
import { Select } from "@/shared/ui/select";
import { toast } from "sonner";
import { Button } from "@/shared/ui/button/button";
import { ConfirmDialog } from "@/shared/ui/dialog/confirm-dialog";
import { PageGuide } from "@/features/app/layout/page-guide";
import { useOnline } from "@/shared/lib/infrastructure/sync/use-sync-status";
import { filterCategoriesByGuidance } from "../../services/category-guidance";
import { useCategories, useReactivateCategory, useRefreshCategoriesFromServer } from "../../mutations/use-categories";
import CategoryFormDialog from "./category-form-dialog";
import DeleteCategoryDialog from "./delete-category-dialog";
import { useNavigate } from "@tanstack/react-router";
import {
  clearContextualReturn,
  completeContextualReturn,
  getContextualReturn,
} from "@/shared/lib/navigation/contextual-return";
import "./categories.css";

type Scope = "all" | "system" | "custom";

const CategoriesCards = () => {
  const navigate = useNavigate();
  const contextual = getContextualReturn();
  const isContextualCategory = contextual?.entityType === "category";
  const { data: categories = [], isLoading, isError, error } = useCategories();
  const online = useOnline();
  const [refreshOpen, setRefreshOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [scope, setScope] = useState<Scope>("all");
  const [sort, setSort] = useState<"default" | "name">("default");
  const refreshMutation = useRefreshCategoriesFromServer();
  const reactivateMutation = useReactivateCategory();
  const visibleCategories = useMemo(() => {
    const filtered = filterCategoriesByGuidance(categories, query).filter((category) => scope === "all" || (scope === "system" ? category.origin === "system" : category.origin !== "system"));
    return sort === "name" ? [...filtered].sort((a, b) => a.name.localeCompare(b.name, "fa")) : filtered;
  }, [categories, query, scope, sort]);

  const refresh = async () => {
    try { await refreshMutation.mutateAsync(); setRefreshOpen(false); toast.success("دسته‌بندی‌های محلی از سرور تازه‌سازی شدند"); }
    catch (cause) { toast.error(cause instanceof Error ? cause.message : "تازه‌سازی دسته‌بندی‌ها ناموفق بود"); }
  };

  return <Box className="categories-page" dir="rtl">
    <PageGuide section="ابزارها" sectionTo="/tools" title="دسته‌بندی‌ها" description="ساختار اصلی محصولات را با دسته‌های روشن و ماندگار مرتب کنید و در صورت نیاز آخرین اطلاعات تأییدشده مجموعه را بگیرید." icon={LayersIcon} helpTopic="classification" />
    <Flex className="category-actions" gap="3" wrap="wrap" justify="end">
      {isContextualCategory && contextual && (
        <Button
          variant="soft"
          color="gray"
          onClick={() => {
            clearContextualReturn();
            void navigate({ to: contextual.returnTo });
          }}
        >
          بازگشت به فرم قبلی
        </Button>
      )}
      <CategoryFormDialog
        mode="create"
        defaultOpen={isContextualCategory}
        onCreated={(created) => {
          if (isContextualCategory) {
            const returnTo = completeContextualReturn(created.id, created.name);
            if (returnTo) void navigate({ to: returnTo });
          }
        }}
        trigger={<Button><PlusIcon />افزودن دسته‌بندی</Button>}
      />
      <Button variant="soft" disabled={!online} loading={refreshMutation.isPending} onClick={() => setRefreshOpen(true)}><ReloadIcon />تازه‌سازی از سرور</Button>
    </Flex>
    {!isLoading && !isError && categories.length > 0 && <Card size="3" className="category-toolbar">
      <Box className="category-search"><TextField.Root value={query} onChange={(event) => setQuery(event.target.value)} placeholder="جست‌وجوی نام یا نمونه؛ مانند سیبک" aria-label="جست‌وجوی دسته‌بندی"><TextField.Slot><MagnifyingGlassIcon /></TextField.Slot></TextField.Root><Text as="p" size="1" color="gray" mt="1">نمونه‌ها فقط برای یافتن دسته و محصول‌اند و دسته تازه‌ای ایجاد نمی‌کنند.</Text></Box>
      <Flex gap="2" wrap="wrap" align="center"><Select.Root value={scope} onValueChange={(value) => setScope(value as Scope)}><Select.Trigger aria-label="نوع دسته‌بندی" /><Select.Content><Select.Item value="all">همه دسته‌ها</Select.Item><Select.Item value="system">سیستمی</Select.Item><Select.Item value="custom">اختصاصی و قدیمی</Select.Item></Select.Content></Select.Root><Select.Root value={sort} onValueChange={(value) => setSort(value as "default" | "name")}><Select.Trigger aria-label="مرتب‌سازی" /><Select.Content><Select.Item value="default">مرتب‌سازی: پیش‌فرض</Select.Item><Select.Item value="name">مرتب‌سازی: نام</Select.Item></Select.Content></Select.Root><MixerHorizontalIcon aria-hidden="true" /></Flex>
    </Card>}
    {isLoading && <Flex justify="center" align="center" height="300px"><Spinner size="3" /></Flex>}
    {isError && <Callout.Root color="red"><Callout.Text>{error instanceof Error ? error.message : "خطا در دریافت دسته‌بندی"}</Callout.Text></Callout.Root>}
    {!isLoading && !isError && categories.length === 0 && <Card><Flex direction="column" align="center" gap="3" py="8"><Box className="card-empty-icon"><LayersIcon width="26" height="26" /></Box><Text size="4" weight="medium">هنوز هیچ دسته‌بندی ثبت نشده است</Text><Text color="gray" size="2">اولین دسته‌بندی را ایجاد کنید.</Text></Flex></Card>}
    {!isLoading && !isError && visibleCategories.length > 0 && <div className="category-grid">{visibleCategories.map((category) => <Card key={category.id} className="category-card">
      <div className="category-card-main"><span className="category-icon"><LayersIcon width="23" height="23" /></span><Box className="category-copy"><Flex gap="2" align="center" wrap="wrap"><Text size="4" weight="bold">{category.name}</Text><Badge color={category.is_active === false ? "gray" : category.origin === "system" ? "violet" : "amber"}>{category.is_active === false ? "غیرفعال" : category.origin === "system" ? "سیستمی" : category.origin === "legacy" ? "قدیمی" : "اختصاصی"}</Badge></Flex><Text as="p" mt="2" color="gray" size="2" className="category-description">{category.description || "بدون توضیحات"}</Text></Box></div>
      <div className="category-card-footer">{category.origin === "system" ? <Text size="2" color="gray"><LockClosedIcon /> عنوان و کد ثابت است</Text> : <Flex gap="2" align="center"><CategoryFormDialog mode="edit" category={category} trigger={<Button size="2" color="amber" variant="surface">ویرایش</Button>} />{category.is_active !== false ? <DeleteCategoryDialog category={category} /> : category.origin === "custom" ? <Button size="2" variant="soft" loading={reactivateMutation.isPending} onClick={() => reactivateMutation.mutate(category.id, { onSuccess: () => toast.success(`دسته «${category.name}» دوباره فعال شد`), onError: (cause) => toast.error(cause instanceof Error ? cause.message : "فعال‌سازی دسته ناموفق بود") })}>فعال‌سازی دوباره</Button> : null}</Flex>}</div>
    </Card>)}</div>}
    {!isLoading && !isError && categories.length > 0 && visibleCategories.length === 0 && <Callout.Root color="gray"><Callout.Text>برای این عبارت یا فیلتر دسته‌ای پیدا نشد.</Callout.Text></Callout.Root>}
    <ConfirmDialog open={refreshOpen} onOpenChange={setRefreshOpen} title="دسته‌بندی‌ها تازه‌سازی شوند؟" description="نسخه سرور جایگزین دسته‌بندی‌های فعلی می‌شود." confirmLabel="تازه‌سازی" variant="warning" loading={refreshMutation.isPending} onConfirm={() => { void refresh(); }} />
  </Box>;
};

export default CategoriesCards;
