import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  Badge,
  Box,
  Button,
  Callout,
  Card,
  Dialog,
  Flex,
  Grid,
  Heading,
  Separator,
  Table,
  Text,
  TextField,
} from "@radix-ui/themes";
import {
  ArrowRightIcon,
  CheckCircledIcon,
  InfoCircledIcon,
  LayersIcon,
  PlusIcon,
} from "@radix-ui/react-icons";
import { notifyToast } from "@/shared/lib/notifications/toast";
import { PageGuide } from "@/features/app/layout/page-guide";
import { OnlineGuard } from "@/shared/access/online-guard";
import { accessState } from "@/shared/access/access-state";
import { apiFetch } from "@/shared/api/client";
import { Select } from "@/shared/ui/select";
import { syncService } from "@/shared/lib/infrastructure/sync/sync-service";
import {
  createBranch,
  createBranchTransfer,
  listBranches,
  listBranchTransfers,
  switchBranch,
  type BranchItem,
  type BranchMutationResponse,
} from "./branches.api";

interface ProductOption {
  id: number;
  product_name?: string;
  name?: string;
  quantity: number;
}

function formatNum(n: number): string {
  return Number(n || 0).toLocaleString("fa-IR");
}

export function BranchesPage() {
  const queryClient = useQueryClient();
  const [name, setName] = useState("");
  const [code, setCode] = useState("");
  const [address, setAddress] = useState("");
  const [phone, setPhone] = useState("");

  const [transferOpen, setTransferOpen] = useState(false);
  const [toStoreId, setToStoreId] = useState<string>("");
  const [selectedItemId, setSelectedItemId] = useState<string>("");
  const [transferQty, setTransferQty] = useState<string>("1");
  const [transferNote, setTransferNote] = useState("");

  const branchesQuery = useQuery({
    queryKey: ["branches"],
    queryFn: listBranches,
  });

  const transfersQuery = useQuery({
    queryKey: ["branch-transfers"],
    queryFn: listBranchTransfers,
  });

  const activeProductsQuery = useQuery({
    queryKey: ["branches-active-products", branchesQuery.data?.active_store_id],
    enabled: transferOpen,
    queryFn: async () => {
      const res = await apiFetch<ProductOption[] | { items?: ProductOption[] }>("/inventory?limit=100");
      if (Array.isArray(res)) return res;
      return res?.items ?? [];
    },
  });

  const applyBranchChange = async (data: BranchMutationResponse, message: string) => {
    queryClient.removeQueries();
    accessState.saveUser(data.user);
    try {
      await syncService.sync();
    } catch {
      // Sync will retry automatically when ready
    }
    await queryClient.invalidateQueries({ queryKey: ["branches"] });
    await queryClient.invalidateQueries({ queryKey: ["branch-transfers"] });
    notifyToast.success(message);
  };

  const createMutation = useMutation({
    mutationFn: () =>
      createBranch({
        name: name.trim(),
        branch_code: code.trim() || null,
        branch_address: address.trim() || null,
        branch_phone: phone.trim() || null,
      }),
    onSuccess: async (data) => {
      setName("");
      setCode("");
      setAddress("");
      setPhone("");
      await applyBranchChange(data, `شعبه «${data.branch.name}» ایجاد و فعال شد.`);
    },
    onError: (err: unknown) => {
      const msg = err instanceof Error ? err.message : "";
      if (msg.includes("BRANCH_SUBSCRIPTION_REQUIRED")) {
        notifyToast.error("برای ایجاد شعبه جدید، اشتراک فعال مورد نیاز است.");
      } else if (msg.includes("MAX_BRANCHES_REACHED")) {
        notifyToast.error("ظرفیت حداکثر شعبه‌های این حساب تکمیل شده است.");
      } else {
        notifyToast.error(msg || "خطا در ایجاد شعبه جدید");
      }
    },
  });

  const switchMutation = useMutation({
    mutationFn: (branchId: number) => switchBranch(branchId),
    onSuccess: (data) =>
      applyBranchChange(data, `شعبه فعال به «${data.branch.name}» تغییر یافت.`),
    onError: (err: unknown) => {
      notifyToast.error(err instanceof Error ? err.message : "خطا در جابه‌جایی شعبه");
    },
  });

  const transferMutation = useMutation({
    mutationFn: () => {
      const fromId = branchesQuery.data?.active_store_id;
      if (!fromId || !toStoreId || !selectedItemId) {
        throw new Error("لطفاً شعبه مقصد و کالا را انتخاب کنید.");
      }
      return createBranchTransfer({
        from_store_id: fromId,
        to_store_id: Number(toStoreId),
        note: transferNote.trim() || null,
        lines: [{ source_item_id: Number(selectedItemId), quantity: Math.max(1, Number(transferQty) || 1) }],
      });
    },
    onSuccess: async (data) => {
      setTransferOpen(false);
      setTransferNote("");
      setTransferQty("1");
      setSelectedItemId("");
      await queryClient.invalidateQueries({ queryKey: ["branches"] });
      await queryClient.invalidateQueries({ queryKey: ["branch-transfers"] });
      notifyToast.success(`انتقال ${data.transfer_code} با موفقیت ثبت شد.`);
    },
    onError: (err: unknown) => {
      const msg = err instanceof Error ? err.message : "";
      if (msg.includes("INSUFFICIENT_SOURCE_STOCK")) {
        notifyToast.error("موجودی شعبه مبدأ برای این انتقال کافی نیست.");
      } else {
        notifyToast.error(msg || "خطا در انتقال موجودی بین شعبه‌ها");
      }
    },
  });

  const data = branchesQuery.data;
  const branches: BranchItem[] = data?.branches ?? [];
  const otherOwnedBranches = branches.filter((b) => b.is_owner && !b.is_active);
  const products = activeProductsQuery.data ?? [];

  return (
    <Box dir="rtl" className="settings-detail-workspace mx-auto w-full max-w-5xl">
      <PageGuide
        section="تنظیمات"
        sectionTo="/setting"
        title="مدیریت شعبه‌ها و انتقال موجودی"
        description="هر شعبه انبار، پرسنل، فاکتور و سینک مستقل خودش را دارد. از این بخش شعبه‌های خود را بسازید، جابه‌جا شوید و موجودی را به‌صورت اتمیک منتقل کنید."
        icon={LayersIcon}
        helpTopic="account"
      />
      <OnlineGuard>
        <Flex direction="column" gap="4" mt="4">
          {data && (
            <Grid columns={{ initial: "2", sm: "4" }} gap="3">
              <Card size="2">
                <Text size="1" color="gray">تعداد شعبه‌ها</Text>
                <Heading size="6" mt="1">{formatNum(data.summary.branch_count)}</Heading>
              </Card>
              <Card size="2">
                <Text size="1" color="gray">کل اقلام فعال</Text>
                <Heading size="6" mt="1">{formatNum(data.summary.total_items)}</Heading>
              </Card>
              <Card size="2">
                <Text size="1" color="gray">مجموع موجودی عددی</Text>
                <Heading size="6" mt="1">{formatNum(data.summary.total_quantity)}</Heading>
              </Card>
              <Card size="2">
                <Text size="1" color="gray">ارزش کل شعبه‌ها (تومان)</Text>
                <Heading size="5" mt="1">{formatNum(data.summary.total_value)}</Heading>
              </Card>
            </Grid>
          )}

          <Card size="3">
            <Flex justify="between" align="center" wrap="wrap" gap="3" mb="3">
              <Box>
                <Heading size="4">فهرست شعبه‌های شما</Heading>
                <Text size="2" color="gray">
                  {data ? `${formatNum(data.owned_count)} از ${formatNum(data.max_branches)} شعبه ملکی` : "در حال بارگذاری..."}
                </Text>
              </Box>
              {otherOwnedBranches.length > 0 && (
                <Dialog.Root open={transferOpen} onOpenChange={setTransferOpen}>
                  <Dialog.Trigger>
                    <Button variant="soft" color="blue">
                      <ArrowRightIcon /> انتقال موجودی بین شعبه‌ها
                    </Button>
                  </Dialog.Trigger>
                  <Dialog.Content dir="rtl" maxWidth="480px">
                    <Dialog.Title>انتقال موجودی از شعبه فعال</Dialog.Title>
                    <Dialog.Description size="2" color="gray">
                      کالا به‌صورت اتمیک از انبار شعبه فعلی کسر و به شعبه مقصد اضافه می‌شود و هر دو سند حرکت ثبت می‌گردند.
                    </Dialog.Description>
                    <Flex direction="column" gap="3" mt="4">
                      <Box>
                        <Text size="2" weight="medium" mb="1" as="div">شعبه مقصد</Text>
                        <Select.Root value={toStoreId} onValueChange={setToStoreId}>
                          <Select.Trigger placeholder="انتخاب شعبه مقصد" style={{ width: "100%" }} />
                          <Select.Content>
                            {otherOwnedBranches.map((b) => (
                              <Select.Item key={b.store_id} value={String(b.store_id)}>
                                {`${b.name}${b.branch_code ? ` (${b.branch_code})` : ""}`}
                              </Select.Item>
                            ))}
                          </Select.Content>
                        </Select.Root>
                      </Box>
                      <Box>
                        <Text size="2" weight="medium" mb="1" as="div">کالا در شعبه مبدأ</Text>
                        <Select.Root value={selectedItemId} onValueChange={setSelectedItemId}>
                          <Select.Trigger placeholder="انتخاب کالا" style={{ width: "100%" }} />
                          <Select.Content>
                            {products.map((p) => (
                              <Select.Item key={p.id} value={String(p.id)}>
                                {`${p.product_name || p.name || `کالا #${p.id}`} (موجودی: ${p.quantity})`}
                              </Select.Item>
                            ))}
                          </Select.Content>
                        </Select.Root>
                      </Box>
                      <Box>
                        <Text size="2" weight="medium" mb="1" as="div">تعداد انتقال</Text>
                        <TextField.Root
                          type="number"
                          min="1"
                          value={transferQty}
                          onChange={(e) => setTransferQty(e.target.value)}
                        />
                      </Box>
                      <Box>
                        <Text size="2" weight="medium" mb="1" as="div">توضیحات (اختیاری)</Text>
                        <TextField.Root
                          placeholder="مثلاً تکمیل قفسه شعبه غرب"
                          value={transferNote}
                          onChange={(e) => setTransferNote(e.target.value)}
                        />
                      </Box>
                      <Flex justify="end" gap="2" mt="2">
                        <Dialog.Close>
                          <Button variant="soft" color="gray">انصراف</Button>
                        </Dialog.Close>
                        <Button
                          onClick={() => transferMutation.mutate()}
                          loading={transferMutation.isPending}
                          disabled={!toStoreId || !selectedItemId}
                        >
                          تأیید و ثبت انتقال
                        </Button>
                      </Flex>
                    </Flex>
                  </Dialog.Content>
                </Dialog.Root>
              )}
            </Flex>

            <Flex direction="column" gap="3">
              {branches.map((branch) => (
                <Card key={branch.store_id} variant="surface">
                  <Flex justify="between" align="center" wrap="wrap" gap="3">
                    <Box>
                      <Flex align="center" gap="2" wrap="wrap">
                        <Text size="3" weight="bold">{branch.name}</Text>
                        {branch.branch_code && (
                          <Badge color="gray" variant="soft">{branch.branch_code}</Badge>
                        )}
                        {branch.is_main_branch && (
                          <Badge color="blue" variant="soft">شعبه اصلی</Badge>
                        )}
                        {branch.is_active && (
                          <Badge color="green">
                            <CheckCircledIcon /> فعال
                          </Badge>
                        )}
                        {branch.low_stock_count > 0 && (
                          <Badge color="amber" variant="soft">
                            {formatNum(branch.low_stock_count)} کم‌موجود
                          </Badge>
                        )}
                      </Flex>
                      <Text size="2" color="gray" mt="1" as="div">
                        {formatNum(branch.item_count)} کالا • {formatNum(branch.total_quantity)} عدد • ارزش {formatNum(branch.total_value)} تومان
                      </Text>
                      {(branch.branch_address || branch.branch_phone) && (
                        <Text size="1" color="gray" as="div">
                          {[branch.branch_address, branch.branch_phone].filter(Boolean).join(" • ")}
                        </Text>
                      )}
                    </Box>
                    {!branch.is_active && (
                      <Button
                        variant="solid"
                        size="2"
                        loading={switchMutation.isPending}
                        onClick={() => switchMutation.mutate(branch.store_id)}
                      >
                        ورود به این شعبه
                      </Button>
                    )}
                  </Flex>
                </Card>
              ))}
            </Flex>
          </Card>

          <Card size="3">
            <Heading size="4" mb="2">افزودن شعبه جدید</Heading>
            <Text size="2" color="gray" mb="3" as="div">
              هر شعبه جدید به‌عنوان یک فضای کاری مستقل متصل به شعبه اصلی شما ساخته می‌شود.
            </Text>
            {data && !data.can_create_more && data.requires_subscription && (
              <Callout.Root color="amber" mb="3">
                <Callout.Icon><InfoCircledIcon /></Callout.Icon>
                <Callout.Text>برای افزودن شعبه جدید، ارتقای اشتراک الزامی است.</Callout.Text>
              </Callout.Root>
            )}
            <Grid columns={{ initial: "1", sm: "2" }} gap="3">
              <Box>
                <Text size="2" weight="medium" mb="1" as="div">نام شعبه *</Text>
                <TextField.Root
                  placeholder="مثلاً شعبه ۲ - سعادت‌آباد"
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                />
              </Box>
              <Box>
                <Text size="2" weight="medium" mb="1" as="div">کد شعبه (اختیاری)</Text>
                <TextField.Root
                  placeholder="مثلاً BR-02"
                  value={code}
                  onChange={(e) => setCode(e.target.value)}
                />
              </Box>
              <Box>
                <Text size="2" weight="medium" mb="1" as="div">آدرس (اختیاری)</Text>
                <TextField.Root
                  placeholder="آدرس دقیق شعبه"
                  value={address}
                  onChange={(e) => setAddress(e.target.value)}
                />
              </Box>
              <Box>
                <Text size="2" weight="medium" mb="1" as="div">تلفن شعبه (اختیاری)</Text>
                <TextField.Root
                  placeholder="مثلاً 02122334455"
                  value={phone}
                  onChange={(e) => setPhone(e.target.value)}
                />
              </Box>
            </Grid>
            <Flex justify="end" mt="3">
              <Button
                disabled={name.trim().length < 2 || Boolean(data && !data.can_create_more)}
                loading={createMutation.isPending}
                onClick={() => createMutation.mutate()}
              >
                <PlusIcon /> ایجاد شعبه جدید
              </Button>
            </Flex>
          </Card>

          {(transfersQuery.data?.length ?? 0) > 0 && (
            <Card size="3">
              <Heading size="4" mb="2">تاریخچه انتقال‌های بین‌شعبه‌ای</Heading>
              <Separator size="4" mb="3" />
              <Table.Root variant="surface">
                <Table.Header>
                  <Table.Row>
                    <Table.ColumnHeaderCell>کد سند</Table.ColumnHeaderCell>
                    <Table.ColumnHeaderCell>مبدأ ← مقصد</Table.ColumnHeaderCell>
                    <Table.ColumnHeaderCell>اقلام</Table.ColumnHeaderCell>
                    <Table.ColumnHeaderCell>یادداشت</Table.ColumnHeaderCell>
                  </Table.Row>
                </Table.Header>
                <Table.Body>
                  {transfersQuery.data?.map((tr) => (
                    <Table.Row key={tr.id}>
                      <Table.Cell><Badge variant="soft">{tr.transfer_code}</Badge></Table.Cell>
                      <Table.Cell>{tr.from_store_name} ← {tr.to_store_name}</Table.Cell>
                      <Table.Cell>
                        {tr.lines.map((ln) => `${ln.product_name} (${formatNum(ln.quantity)})`).join("، ")}
                      </Table.Cell>
                      <Table.Cell>{tr.note || "-"}</Table.Cell>
                    </Table.Row>
                  ))}
                </Table.Body>
              </Table.Root>
            </Card>
          )}
        </Flex>
      </OnlineGuard>
    </Box>
  );
}
