import { useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { Badge, Box, Button, Callout, Card, Flex, Grid, Spinner, Text, TextField } from "@radix-ui/themes";
import { Select } from "@/shared/ui/select";
import { ArrowRightIcon, ClipboardIcon, ImageIcon, MagnifyingGlassIcon, PlusIcon, StackIcon } from "@radix-ui/react-icons";
import { toast } from "sonner";

import { PageGuide } from "@/features/app/layout/page-guide";
import { useAdoptCatalogFamily, useProducts } from "@/features/app/inventory/mutations/use-products";
import { catalogAdoptionDraft } from "@/features/app/inventory/services/catalog-adoption-draft";
import { getCurrentCatalogRelease } from "@/features/catalog-offline/catalog-offline.api";
import { ContextualCapacity } from "@/features/subscription-experience/subscription-experience";
import { accessState } from "@/shared/access/access-state";
import { useAuth } from "@/shared/auth/use-auth";
import { getAllCatalogFamilyProducts } from "../api/catalogs.api";
import { useCatalogImage } from "../hooks/use-catalog-image";
import { useCatalogFamilies, useCatalogFamilyProducts } from "../mutations/use-catalog";
import { useCategories } from "../mutations/use-categories";
import type { CatalogProduct } from "../types";

function CatalogImage({ product, persistent, releaseId, releaseFailed }: { product: CatalogProduct; persistent: boolean; releaseId?: string; releaseFailed: boolean }) {
  const image = useCatalogImage(null, product.reference_preview_url, product.image_url, {
    enabled: persistent, failed: persistent && releaseFailed, asset: product.reference_preview,
    releaseId, familySlug: product.reference_family_slug,
  });
  return <Flex height="150px" align="center" justify="center" className="overflow-hidden rounded-md bg-gray-3">
    {image.src ? <img src={image.src} alt={product.name} loading="lazy" decoding="async" onError={image.onError} className="h-full w-full object-cover" />
      : <ImageIcon width="32" height="32" aria-label="بدون تصویر" />}
  </Flex>;
}

export function CatalogAdoptionV2({ offlineCacheEnabled = false }: { offlineCacheEnabled?: boolean }) {
  const { user } = useAuth();
  const industryId = user?.industry_id ?? undefined;
  const [selectedFamilyId, setSelectedFamilyId] = useState<number>();
  const [search, setSearch] = useState("");
  const [categoryId, setCategoryId] = useState<number>();
  const families = useCatalogFamilies(industryId, Boolean(industryId));
  const familyProducts = useCatalogFamilyProducts(selectedFamilyId, industryId, search.trim() || undefined);
  const inventory = useProducts({ include_hidden: true });
  const categories = useCategories();
  const adoptMany = useAdoptCatalogFamily();
  const release = useQuery({ queryKey: ["catalog", "current-release", industryId], queryFn: getCurrentCatalogRelease,
    enabled: offlineCacheEnabled && Boolean(industryId), staleTime: 60_000 });

  const selectedFamily = families.data?.find((family) => family.id === selectedFamilyId);
  const products = useMemo(() => familyProducts.data?.pages.flatMap((page) => page.items) ?? [], [familyProducts.data]);
  const adopted = useMemo(() => new Map((inventory.data ?? []).filter((item) => item.is_catalog_backed && !item.deleted_at)
    .map((item) => [item.catalog_product_id, item.id])), [inventory.data]);
  const canAdopt = accessState.canWrite() && accessState.hasStorePermission("products.create");
  const canBulkAdopt = canAdopt && accessState.hasStorePermission("products.bulk");

  const adoptFamily = async () => {
    if (!selectedFamilyId || !industryId) return;
    try {
      if (!categoryId) return void toast.error("برای افزودن محصولات، ابتدا دسته‌بندی مقصد را انتخاب کنید.");
      const all = await getAllCatalogFamilyProducts(selectedFamilyId, industryId);
      const drafts = all.map((product) => catalogAdoptionDraft(product, categoryId));
      if (!drafts.length) return void toast.info("همه محصولات این دسته قبلاً اضافه شده‌اند.");
      const created = await adoptMany.mutateAsync(drafts);
      toast.success(`${created.length.toLocaleString("fa-IR")} محصول اضافه شد؛ قیمت و تعداد را بعداً تکمیل کنید.`);
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "افزودن دسته کاتالوگ انجام نشد.");
    }
  };

  return <Box dir="rtl" className="mx-auto max-w-5xl space-y-5">
    <PageGuide section="ابزارها" sectionTo="/tools" title="کاتالوگ حوزه کاری"
      description="یک دسته را انتخاب کنید و محصولات آن را تکی یا یکجا به محصولات فروشگاه اضافه کنید."
      icon={ClipboardIcon} helpTopic="catalog" />
    <ContextualCapacity usageKey="catalog_items" />
    {!industryId ? <Callout.Root color="amber"><Callout.Text>ابتدا حوزه کاری فروشگاه را انتخاب کنید.</Callout.Text></Callout.Root>
    : families.isLoading || inventory.isLoading ? <Flex justify="center" py="8"><Spinner size="3" /></Flex>
    : families.isError || inventory.isError ? <Callout.Root color="red"><Callout.Text>دریافت دسته‌های کاتالوگ انجام نشد.</Callout.Text></Callout.Root>
    : !selectedFamily ? <>
      <Text size="5" weight="bold">دسته‌های کاتالوگ</Text>
      {families.data?.length ? <Grid columns={{ initial: "1", sm: "2", lg: "3" }} gap="4">
        {families.data.map((family) => <Card key={family.id} size="3" asChild>
          <button type="button" className="w-full text-right" onClick={() => setSelectedFamilyId(family.id)}>
            <Flex direction="column" gap="3">
              <Flex justify="between" align="center"><StackIcon width="28" height="28" /><Badge color="violet">{family.product_count.toLocaleString("fa-IR")} محصول</Badge></Flex>
              <Text size="4" weight="bold">{family.name}</Text>
              <Text size="2" color="gray">مشاهده و افزودن تکی یا یکجای محصولات</Text>
            </Flex>
          </button>
        </Card>)}
      </Grid> : <Callout.Root color="gray"><Callout.Text>برای حوزه کاری شما هنوز دسته کاتالوگی تعریف نشده است.</Callout.Text></Callout.Root>}
    </> : <>
      <Flex justify="between" align="center" gap="3" wrap="wrap">
        <Flex align="center" gap="2"><Button variant="soft" onClick={() => { setSelectedFamilyId(undefined); setSearch(""); }}><ArrowRightIcon />بازگشت</Button>
          <Box><Text as="div" size="5" weight="bold">{selectedFamily.name}</Text><Text size="2" color="gray">{selectedFamily.product_count.toLocaleString("fa-IR")} محصول</Text></Box></Flex>
        <Flex gap="2" align="center" wrap="wrap">
          <Select.Root value={categoryId ? String(categoryId) : undefined} onValueChange={(value) => setCategoryId(Number(value))}>
            <Select.Trigger aria-label="دسته‌بندی مقصد محصولات کاتالوگ" placeholder="انتخاب دسته‌بندی مقصد" />
            <Select.Content>{(categories.data ?? []).filter((category) => category.is_active).map((category) =>
              <Select.Item key={category.id} value={String(category.id)}>{category.name}</Select.Item>)}</Select.Content>
          </Select.Root>
          <Button disabled={!canBulkAdopt || !categoryId || adoptMany.isPending} onClick={() => void adoptFamily()}>
            {adoptMany.isPending ? <Spinner /> : <PlusIcon />} افزودن یکجای دسته
          </Button>
        </Flex>
      </Flex>
      {!canBulkAdopt ? <Callout.Root color="amber"><Callout.Text>افزودن یکجا به دسترسی عملیات گروهی نیاز دارد؛ افزودن تکی در دسترس است.</Callout.Text></Callout.Root> : null}
      <TextField.Root value={search} onChange={(event) => setSearch(event.target.value)} placeholder="جست‌وجو در محصولات این دسته" aria-label="جست‌وجوی محصولات دسته"><TextField.Slot><MagnifyingGlassIcon /></TextField.Slot></TextField.Root>
      {familyProducts.isLoading ? <Flex justify="center" py="8"><Spinner size="3" /></Flex>
      : familyProducts.isError && !products.length ? <Callout.Root color="red"><Callout.Text>دریافت محصولات این دسته انجام نشد.</Callout.Text></Callout.Root>
      : !products.length ? <Callout.Root color="gray"><Callout.Text>محصولی مطابق جست‌وجو وجود ندارد.</Callout.Text></Callout.Root>
      : <Grid columns={{ initial: "1", sm: "2", lg: "3" }} gap="4">
        {products.map((product) => {
          const inventoryId = adopted.get(product.id);
          return <Card key={product.id} size="3"><Flex direction="column" gap="3" height="100%">
            <CatalogImage product={product} persistent={offlineCacheEnabled} releaseId={release.data?.id} releaseFailed={release.isError} />
            <Box><Flex gap="2" align="center" wrap="wrap"><Text size="4" weight="bold">{product.name}</Text>{inventoryId ? <Badge color="green">در محصولات شما</Badge> : null}</Flex>{product.brand ? <Text as="div" size="2" color="gray">برند: {product.brand}</Text> : null}<Text as="div" size="2" mt="2" className="line-clamp-3">{product.description}</Text></Box>
            <Box mt="auto">{inventoryId ? <Button asChild variant="soft"><Link to="/inventory/edit" search={{ id: inventoryId }}>تکمیل قیمت و موجودی</Link></Button>
              : <Button asChild disabled={!canAdopt}><Link to="/inventory/add" search={{ catalogId: product.id }}>افزودن این محصول</Link></Button>}</Box>
          </Flex></Card>;
        })}
      </Grid>}
      {familyProducts.hasNextPage ? <Flex justify="center"><Button variant="soft" disabled={familyProducts.isFetchingNextPage} onClick={() => void familyProducts.fetchNextPage()}>نمایش بیشتر</Button></Flex> : null}
    </>}
  </Box>;
}
