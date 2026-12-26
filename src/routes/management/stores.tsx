import { useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { createFileRoute } from "@tanstack/react-router";
import {
  Badge,
  Box,
  Button,
  Callout,
  Card,
  Flex,
  Grid,
  Heading,
  Table,
  Text,
  TextField,
} from "@radix-ui/themes";
import {
  ExclamationTriangleIcon,
  MagnifyingGlassIcon,
  MixIcon,
  ReloadIcon,
} from "@radix-ui/react-icons";

import { ManagementPage } from "@/features/app/layout/management-page";
import { listAdminStores } from "@/features/setting/api/platform-admin.api";

export const Route = createFileRoute("/management/stores")({
  component: AdminStoresPage,
});

function formatNumber(n: number) {
  return new Intl.NumberFormat("fa-IR").format(Math.round(n));
}

function formatDate(iso: string) {
  try {
    return new Intl.DateTimeFormat("fa-IR", {
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
    }).format(new Date(iso));
  } catch {
    return iso;
  }
}

function AdminStoresPage() {
  const [search, setSearch] = useState("");
  const { data: stores, isLoading, isError, refetch, isFetching } = useQuery({
    queryKey: ["admin", "stores"],
    queryFn: listAdminStores,
  });

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    if (!stores) return [];
    if (!q) return stores;
    return stores.filter(
      (s) =>
        s.name.toLowerCase().includes(q) ||
        (s.owner_username ?? "").toLowerCase().includes(q) ||
        (s.owner_name ?? "").toLowerCase().includes(q) ||
        (s.owner_phone ?? "").toLowerCase().includes(q) ||
        (s.industry_name ?? "").toLowerCase().includes(q),
    );
  }, [stores, search]);

  const totals = useMemo(() => {
    if (!stores) return { items: 0, units: 0, value: 0 };
    return stores.reduce(
      (acc, s) => ({
        items: acc.items + s.item_count,
        units: acc.units + s.total_units,
        value: acc.value + s.total_inventory_value,
      }),
      { items: 0, units: 0, value: 0 },
    );
  }, [stores]);

  return (
    <ManagementPage
      title="فروشگاه‌ها و کسب‌وکارها"
      description="نمای کلی تمام فروشگاه‌های ثبت‌شده، مالک هر فروشگاه، صنف، تعداد اقلام و ارزش کل موجودی."
      icon={MixIcon}
    >
      <Flex direction="column" gap="4" mt="4">
        <Grid columns={{ initial: "1", sm: "3" }} gap="3">
          <Card size="2">
            <Text size="2" color="gray">تعداد فروشگاه‌ها</Text>
            <Heading size="6" mt="1">{formatNumber(stores?.length ?? 0)}</Heading>
          </Card>
          <Card size="2">
            <Text size="2" color="gray">کل اقلام ثبت‌شده</Text>
            <Heading size="6" mt="1">
              {formatNumber(totals.items)}{" "}
              <Text size="2" color="gray" weight="regular">({formatNumber(totals.units)} عدد)</Text>
            </Heading>
          </Card>
          <Card size="2">
            <Text size="2" color="gray">ارزش کل موجودی‌ها</Text>
            <Heading size="6" mt="1" color="green">
              {formatNumber(totals.value)} <Text size="2" weight="regular">تومان</Text>
            </Heading>
          </Card>
        </Grid>

        <Card size="2">
          <Flex gap="3" align="center" justify="between" wrap="wrap" mb="3">
            <Box style={{ flex: 1, minWidth: 240 }}>
              <TextField.Root
                placeholder="جستجو بر اساس نام فروشگاه، مالک، شماره موبایل یا صنف..."
                value={search}
                onChange={(e) => setSearch(e.target.value)}
              >
                <TextField.Slot>
                  <MagnifyingGlassIcon />
                </TextField.Slot>
              </TextField.Root>
            </Box>
            <Button variant="soft" loading={isFetching} onClick={() => refetch()}>
              <ReloadIcon /> بروزرسانی
            </Button>
          </Flex>

          {isError ? (
            <Callout.Root color="red" mb="3">
              <Callout.Icon><ExclamationTriangleIcon /></Callout.Icon>
              <Callout.Text>خطا در دریافت لیست فروشگاه‌ها.</Callout.Text>
            </Callout.Root>
          ) : null}

          <Box style={{ overflowX: "auto" }}>
            <Table.Root variant="surface" size="2">
              <Table.Header>
                <Table.Row>
                  <Table.ColumnHeaderCell>فروشگاه</Table.ColumnHeaderCell>
                  <Table.ColumnHeaderCell>مالک / تماس</Table.ColumnHeaderCell>
                  <Table.ColumnHeaderCell>صنف</Table.ColumnHeaderCell>
                  <Table.ColumnHeaderCell>طرح</Table.ColumnHeaderCell>
                  <Table.ColumnHeaderCell>تعداد کالا</Table.ColumnHeaderCell>
                  <Table.ColumnHeaderCell>موجودی کل</Table.ColumnHeaderCell>
                  <Table.ColumnHeaderCell>ارزش موجودی</Table.ColumnHeaderCell>
                  <Table.ColumnHeaderCell>تاریخ ایجاد</Table.ColumnHeaderCell>
                </Table.Row>
              </Table.Header>
              <Table.Body>
                {isLoading ? (
                  <Table.Row>
                    <Table.Cell colSpan={8}>
                      <Text color="gray">در حال بارگذاری...</Text>
                    </Table.Cell>
                  </Table.Row>
                ) : filtered.length === 0 ? (
                  <Table.Row>
                    <Table.Cell colSpan={8}>
                      <Text color="gray">فروشگاهی یافت نشد.</Text>
                    </Table.Cell>
                  </Table.Row>
                ) : (
                  filtered.map((store) => (
                    <Table.Row key={store.id}>
                      <Table.RowHeaderCell>
                        <Flex direction="column">
                          <Text weight="bold">{store.name}</Text>
                          <Text size="1" color="gray">شناسه #{store.id}</Text>
                        </Flex>
                      </Table.RowHeaderCell>
                      <Table.Cell>
                        <Flex direction="column">
                          <Text size="2">{store.owner_name || store.owner_username || "-"}</Text>
                          <Text size="1" color="gray" dir="ltr" style={{ textAlign: "right" }}>
                            {store.owner_phone || "بدون شماره"}
                          </Text>
                        </Flex>
                      </Table.Cell>
                      <Table.Cell>
                        <Badge variant="soft" color={store.industry_name ? "indigo" : "gray"}>
                          {store.industry_name || "انتخاب نشده"}
                        </Badge>
                      </Table.Cell>
                      <Table.Cell>
                        <Badge variant="outline" color={store.plan === "free" ? "gray" : "amber"}>
                          {store.plan}
                        </Badge>
                      </Table.Cell>
                      <Table.Cell>{formatNumber(store.item_count)}</Table.Cell>
                      <Table.Cell>{formatNumber(store.total_units)}</Table.Cell>
                      <Table.Cell>
                        <Text weight="medium" color={store.total_inventory_value > 0 ? "green" : "gray"}>
                          {formatNumber(store.total_inventory_value)}
                        </Text>
                      </Table.Cell>
                      <Table.Cell>{formatDate(store.created_at)}</Table.Cell>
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
