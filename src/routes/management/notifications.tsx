import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { createFileRoute } from "@tanstack/react-router";
import {
  Badge,
  Box,
  Button,
  Card,
  Checkbox,
  Flex,
  Heading,
  IconButton,
  Select,
  Switch,
  Text,
  TextArea,
  TextField,
} from "@radix-ui/themes";
import { BellIcon, PaperPlaneIcon, TrashIcon } from "@radix-ui/react-icons";
import { toast } from "sonner";

import { ManagementPage } from "@/features/app/layout/management-page";
import { apiFetch } from "@/shared/api/client";
import {
  notificationsApi,
  type NotificationKind,
} from "@/features/notifications/notifications.api";

export const Route = createFileRoute("/management/notifications")({
  component: ManagementNotificationsPage,
});

type AdminUserRow = {
  id: number;
  first_name?: string | null;
  last_name?: string | null;
  username?: string | null;
  phone?: string | null;
  is_active?: boolean;
};

const KIND_LABELS: Record<NotificationKind, { label: string; color: "indigo" | "green" | "orange" | "violet" }> = {
  info: { label: "اطلاع‌رسانی", color: "indigo" },
  promo: { label: "پیشنهاد / معرفی محصول", color: "violet" },
  success: { label: "خبر خوب", color: "green" },
  warning: { label: "هشدار / اختلال", color: "orange" },
};

function ManagementNotificationsPage() {
  const qc = useQueryClient();
  const [broadcast, setBroadcast] = useState(true);
  const [selectedIds, setSelectedIds] = useState<number[]>([]);
  const [title, setTitle] = useState("");
  const [body, setBody] = useState("");
  const [kind, setKind] = useState<NotificationKind>("info");
  const [actionUrl, setActionUrl] = useState("");
  const [actionLabel, setActionLabel] = useState("");
  const [expiresInDays, setExpiresInDays] = useState("14");

  const usersQuery = useQuery({
    queryKey: ["admin", "users-for-notifications"],
    queryFn: async () => {
      const res = await apiFetch<AdminUserRow[] | { items: AdminUserRow[] }>("/admin/users?limit=200");
      return Array.isArray(res) ? res : (res.items ?? []);
    },
  });

  const historyQuery = useQuery({
    queryKey: ["admin", "notifications"],
    queryFn: () => notificationsApi.adminList(50),
  });

  const sendMutation = useMutation({
    mutationFn: () =>
      notificationsApi.adminSend({
        title: title.trim(),
        body: body.trim(),
        kind,
        action_url: actionUrl.trim() || null,
        action_label: actionLabel.trim() || null,
        broadcast,
        user_ids: broadcast ? [] : selectedIds,
        expires_in_days: Number(expiresInDays) || 14,
      }),
    onSuccess: (res) => {
      toast.success(`نوتیفیکیشن داخل اپ با موفقیت ثبت شد (${res.created_count} مورد).`);
      setTitle("");
      setBody("");
      setActionUrl("");
      setActionLabel("");
      setSelectedIds([]);
      void qc.invalidateQueries({ queryKey: ["admin", "notifications"] });
    },
    onError: (err) => {
      toast.error(err instanceof Error ? err.message : "ارسال نوتیفیکیشن ناموفق بود.");
    },
  });

  const deleteMutation = useMutation({
    mutationFn: (id: number) => notificationsApi.adminDelete(id),
    onSuccess: () => {
      toast.success("اعلان حذف شد.");
      void qc.invalidateQueries({ queryKey: ["admin", "notifications"] });
    },
  });

  const toggleUser = (id: number) => {
    setSelectedIds((curr) =>
      curr.includes(id) ? curr.filter((x) => x !== id) : [...curr, id],
    );
  };

  const canSubmit =
    title.trim().length >= 2 &&
    body.trim().length >= 2 &&
    (broadcast || selectedIds.length > 0) &&
    !sendMutation.isPending;

  return (
    <ManagementPage
      title="ارسال نوتیفیکیشن داخل اپ"
      description="ارسال پیام، اطلاعیه یا معرفی محصول به‌صورت همگانی یا برای کاربران مشخص در داشبورد تنظیم."
      icon={BellIcon}
    >
      <Flex direction="column" gap="5" mt="4" dir="rtl">
        <Card size="3">
          <Flex direction="column" gap="4">
            <Heading size="4">ارسال اعلان جدید</Heading>

            <Flex align="center" justify="between" wrap="wrap" gap="3">
              <Flex align="center" gap="2">
                <Switch checked={broadcast} onCheckedChange={setBroadcast} />
                <Text size="2" weight="bold">
                  {broadcast ? "ارسال همگانی به همه کاربران" : `ارسال به کاربران انتخاب‌شده (${selectedIds.length} نفر)`}
                </Text>
              </Flex>

              <Flex align="center" gap="2">
                <Text size="2" color="gray">نوع اعلان:</Text>
                <Select.Root value={kind} onValueChange={(v) => setKind(v as NotificationKind)}>
                  <Select.Trigger />
                  <Select.Content>
                    <Select.Item value="info">اطلاع‌رسانی</Select.Item>
                    <Select.Item value="promo">پیشنهاد / معرفی محصول</Select.Item>
                    <Select.Item value="success">خبر خوب</Select.Item>
                    <Select.Item value="warning">هشدار / اختلال</Select.Item>
                  </Select.Content>
                </Select.Root>
              </Flex>
            </Flex>

            {!broadcast ? (
              <Box className="max-h-52 overflow-y-auto rounded-lg border border-slate-200 p-3">
                <Flex direction="column" gap="2">
                  {(usersQuery.data ?? []).map((u) => {
                    const name = `${u.first_name || ""} ${u.last_name || ""}`.trim() || u.username || `کاربر #${u.id}`;
                    return (
                      <label key={u.id} className="flex cursor-pointer items-center gap-2 text-sm">
                        <Checkbox
                          checked={selectedIds.includes(u.id)}
                          onCheckedChange={() => toggleUser(u.id)}
                        />
                        <span>{name}</span>
                        {u.phone ? <Text size="1" color="gray" dir="ltr">({u.phone})</Text> : null}
                      </label>
                    );
                  })}
                </Flex>
              </Box>
            ) : null}

            <Flex direction="column" gap="1">
              <Text size="2" weight="bold">عنوان اعلان *</Text>
              <TextField.Root
                value={title}
                onChange={(e) => setTitle(e.target.value)}
                placeholder="مثلاً: دعوت به تجربه اپلیکیشن شاگرد"
                maxLength={160}
              />
            </Flex>

            <Flex direction="column" gap="1">
              <Text size="2" weight="bold">متن پیام *</Text>
              <TextArea
                rows={4}
                value={body}
                onChange={(e) => setBody(e.target.value)}
                placeholder="متن کامل اعلان که در بالای داشبورد کاربر نمایش داده می‌شود..."
                maxLength={2000}
              />
            </Flex>

            <Flex gap="3" wrap="wrap">
              <Box className="min-w-[220px] flex-1">
                <Text size="2" weight="bold">لینک دکمه (اختیاری)</Text>
                <TextField.Root
                  dir="ltr"
                  value={actionUrl}
                  onChange={(e) => setActionUrl(e.target.value)}
                  placeholder="https://shagerdapp.ir یا /setting/subscription"
                />
              </Box>
              <Box className="min-w-[180px] flex-1">
                <Text size="2" weight="bold">متن دکمه (اختیاری)</Text>
                <TextField.Root
                  value={actionLabel}
                  onChange={(e) => setActionLabel(e.target.value)}
                  placeholder="مشاهده اپلیکیشن شاگرد"
                />
              </Box>
              <Box className="w-32">
                <Text size="2" weight="bold">اعتبار (روز)</Text>
                <TextField.Root
                  type="number"
                  min={1}
                  max={365}
                  value={expiresInDays}
                  onChange={(e) => setExpiresInDays(e.target.value)}
                />
              </Box>
            </Flex>

            <Flex justify="end">
              <Button
                size="3"
                disabled={!canSubmit}
                loading={sendMutation.isPending}
                onClick={() => sendMutation.mutate()}
              >
                <PaperPlaneIcon /> ارسال نوتیفیکیشن داخل اپ
              </Button>
            </Flex>
          </Flex>
        </Card>

        <Card size="3">
          <Flex direction="column" gap="3">
            <Heading size="4">تاریخچه اعلان‌های ارسال‌شده</Heading>
            {(historyQuery.data?.items ?? []).length === 0 ? (
              <Text size="2" color="gray">هنوز اعلانی ارسال نشده است.</Text>
            ) : (
              (historyQuery.data?.items ?? []).map((item) => {
                const meta = KIND_LABELS[item.kind] ?? KIND_LABELS.info;
                return (
                  <Box key={item.id} className="rounded-lg border border-slate-200 p-3">
                    <Flex align="start" justify="between" gap="3">
                      <Flex direction="column" gap="1">
                        <Flex align="center" gap="2" wrap="wrap">
                          <Text weight="bold" size="3">{item.title}</Text>
                          <Badge color={meta.color} variant="soft">{meta.label}</Badge>
                          <Badge color="gray" variant="outline">مخاطب: {item.target_label}</Badge>
                          <Badge color="green" variant="soft">خوانده‌شده: {item.read_count}</Badge>
                        </Flex>
                        <Text size="2" color="gray" style={{ whiteSpace: "pre-line" }}>{item.body}</Text>
                      </Flex>
                      <IconButton
                        size="1"
                        variant="ghost"
                        color="red"
                        aria-label="حذف اعلان"
                        onClick={() => deleteMutation.mutate(item.id)}
                      >
                        <TrashIcon />
                      </IconButton>
                    </Flex>
                  </Box>
                );
              })
            )}
          </Flex>
        </Card>
      </Flex>
    </ManagementPage>
  );
}
