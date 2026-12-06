import { useEffect, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Dialog, Flex, Text } from "@radix-ui/themes";
import { MobileIcon } from "@radix-ui/react-icons";
import { Button } from "@/shared/ui/button/button";
import { FormField } from "@/shared/ui/form/field/form-field";
import { TextInput } from "@/shared/ui/form/input/text-input";
import {
  confirmPhoneChangeOtp,
  getAuthConfig,
  requestPhoneChangeOtp,
} from "@/features/auth/api/auth.api";
import { authKeys } from "@/features/auth/query/query-keys";
import { notifyToast } from "@/shared/lib/notifications/toast";
import { userErrorMessage } from "@/shared/lib/presentation/user-error";
import { useOnline } from "@/shared/lib/infrastructure/sync/use-sync-status";

function cleanDigits(value: string) {
  return value
    .replace(/[۰-۹]/g, (c) => String("۰۱۲۳۴۵۶۷۸۹".indexOf(c)))
    .replace(/[٠-٩]/g, (c) => String("٠١٢٣٤٥٦٧٨٩".indexOf(c)))
    .replace(/\D/g, "");
}

export function PhoneChangeDialog({ currentPhone }: { currentPhone: string }) {
  const online = useOnline();
  const queryClient = useQueryClient();
  const [open, setOpen] = useState(false);
  const [step, setStep] = useState<"phone" | "code">("phone");
  const [newPhone, setNewPhone] = useState("");
  const [code, setCode] = useState("");
  const [channel, setChannel] = useState<"sms" | "bale">("sms");
  const [countdown, setCountdown] = useState(0);

  const authConfig = useQuery({
    queryKey: ["auth", "config"],
    queryFn: getAuthConfig,
    enabled: open && online,
    staleTime: 5 * 60_000,
  });

  useEffect(() => {
    if (countdown <= 0) return;
    const timer = window.setInterval(() => {
      setCountdown((prev) => (prev > 0 ? prev - 1 : 0));
    }, 1000);
    return () => window.clearInterval(timer);
  }, [countdown]);

  const resetState = () => {
    setStep("phone");
    setNewPhone("");
    setCode("");
    setChannel("sms");
    setCountdown(0);
  };

  const requestMutation = useMutation({
    mutationFn: (selectedChannel: "sms" | "bale") =>
      requestPhoneChangeOtp(newPhone, selectedChannel),
    onSuccess: (data, selectedChannel) => {
      setChannel(selectedChannel);
      setStep("code");
      setCountdown(data.cooldown || 60);
      setCode("");
      notifyToast.success(
        selectedChannel === "bale"
          ? "کد تایید از طریق پیام‌رسان بله ارسال شد"
          : "کد تایید به شماره جدید ارسال شد",
      );
    },
    onError: (error) => {
      notifyToast.error(userErrorMessage(error, "ارسال کد تایید انجام نشد."));
    },
  });

  const confirmMutation = useMutation({
    mutationFn: () => confirmPhoneChangeOtp(newPhone, code),
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: authKeys.me });
      notifyToast.success("شماره تلفن با موفقیت تغییر یافت");
      setOpen(false);
      resetState();
    },
    onError: (error) => {
      notifyToast.error(userErrorMessage(error, "تایید شماره تلفن ناموفق بود."));
    },
  });

  const validPhone = /^09\d{9}$/.test(newPhone) && newPhone !== currentPhone;
  const baleEnabled = Boolean(authConfig.data?.bale_enabled);

  return (
    <Dialog.Root
      open={open}
      onOpenChange={(next) => {
        setOpen(next);
        if (!next) resetState();
      }}
    >
      <Dialog.Trigger>
        <Button type="button" size="2" variant="soft" disabled={!online}>
          <MobileIcon /> تغییر شماره تلفن
        </Button>
      </Dialog.Trigger>

      <Dialog.Content dir="rtl" maxWidth="420px">
        <Dialog.Title>تغییر شماره تلفن</Dialog.Title>
        <Dialog.Description size="2" color="gray" mb="4">
          برای حفظ امنیت حساب، شماره تلفن جدید باید با کد تایید ۵ رقمی احراز شود.
        </Dialog.Description>

        {step === "phone" ? (
          <form
            onSubmit={(e) => {
              e.preventDefault();
              if (!validPhone) {
                notifyToast.error("شماره موبایل جدید معتبر و متفاوت از شماره فعلی وارد کنید");
                return;
              }
              requestMutation.mutate("sms");
            }}
          >
            <Flex direction="column" gap="3">
              <FormField id="new_phone_input" label="شماره موبایل جدید">
                <TextInput
                  id="new_phone_input"
                  size="3"
                  dir="ltr"
                  inputMode="numeric"
                  placeholder="09123456789"
                  value={newPhone}
                  onChange={(e) => setNewPhone(cleanDigits(e.target.value).slice(0, 11))}
                  autoFocus
                />
              </FormField>
              <Flex gap="2" justify="end" mt="2">
                <Dialog.Close>
                  <Button type="button" variant="soft" color="gray">
                    انصراف
                  </Button>
                </Dialog.Close>
                <Button
                  type="submit"
                  loading={requestMutation.isPending}
                  disabled={!validPhone}
                >
                  ارسال کد تایید
                </Button>
              </Flex>
            </Flex>
          </form>
        ) : (
          <form
            onSubmit={(e) => {
              e.preventDefault();
              if (code.length !== 5) {
                notifyToast.error("کد تایید ۵ رقمی را وارد کنید");
                return;
              }
              confirmMutation.mutate();
            }}
          >
            <Flex direction="column" gap="3">
              <Text size="2" color="gray">
                کد ۵ رقمی ارسال‌شده به <strong dir="ltr">{newPhone}</strong> را وارد کنید.
              </Text>
              <FormField id="phone_change_code" label="کد تایید">
                <TextInput
                  id="phone_change_code"
                  size="3"
                  dir="ltr"
                  inputMode="numeric"
                  maxLength={5}
                  placeholder="— — — — —"
                  value={code}
                  onChange={(e) => setCode(cleanDigits(e.target.value).slice(0, 5))}
                  autoFocus
                />
              </FormField>
              <Flex justify="between" align="center" wrap="wrap" gap="2">
                {countdown > 0 ? (
                  <Text size="1" color="gray">
                    ارسال مجدد تا {countdown.toLocaleString("fa-IR")} ثانیه دیگر
                  </Text>
                ) : (
                  <Button
                    type="button"
                    size="1"
                    variant="ghost"
                    onClick={() => requestMutation.mutate(channel)}
                    disabled={requestMutation.isPending}
                  >
                    ارسال مجدد کد
                  </Button>
                )}
                {baleEnabled && channel === "sms" ? (
                  <Button
                    type="button"
                    size="1"
                    variant="ghost"
                    onClick={() => requestMutation.mutate("bale")}
                    disabled={requestMutation.isPending}
                  >
                    دریافت از طریق بله
                  </Button>
                ) : null}
              </Flex>
              <Flex gap="2" justify="end" mt="2">
                <Button
                  type="button"
                  variant="soft"
                  color="gray"
                  onClick={() => {
                    setStep("phone");
                    setCode("");
                  }}
                >
                  تغییر شماره
                </Button>
                <Button
                  type="submit"
                  loading={confirmMutation.isPending}
                  disabled={code.length !== 5}
                >
                  تأیید و ثبت شماره
                </Button>
              </Flex>
            </Flex>
          </form>
        )}
      </Dialog.Content>
    </Dialog.Root>
  );
}
