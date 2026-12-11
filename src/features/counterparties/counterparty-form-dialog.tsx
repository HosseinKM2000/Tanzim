import { Button } from "@/shared/ui/button/button";
import { Form } from "@/shared/ui/form/form";
import { Box, Dialog, Flex, Text, TextArea, TextField } from "@radix-ui/themes";
import { Building2, ContactRound, MapPin, Phone, Plus, Save, UserRound, X } from "lucide-react";
import { useRef, useState, type FormEvent } from "react";

import type { Counterparty, CounterpartyInput } from "./api";
import { getContactPicker, readContactCard, type ContactFields } from "./contact-card";

type Props = {
  item: Counterparty | null;
  initialName?: string;
  loading: boolean;
  onOpenChange: (open: boolean) => void;
  onSubmit: (input: CounterpartyInput) => void;
};

const EMPTY_FORM: CounterpartyInput = { kind: "person", name: "", phone: null, address: null };

export function CounterpartyForm({ item, initialName, loading, onSubmit, onCancel }: Omit<Props, "onOpenChange"> & { onCancel?: () => void }) {
  const [form, setForm] = useState<CounterpartyInput>(() => item
    ? { kind: item.kind, name: item.name, phone: item.phone, address: item.address }
    : { ...EMPTY_FORM, name: initialName ?? "" });
  const [readingContact, setReadingContact] = useState(false);
  const [contactError, setContactError] = useState("");
  const contactFile = useRef<HTMLInputElement>(null);
  const contactPicker = getContactPicker();
  const editing = item !== null;
  const isDirty = item
    ? form.kind !== item.kind || form.name !== item.name || form.phone !== item.phone || form.address !== item.address
    : Boolean(form.name || form.phone || form.address || form.kind !== "person");

  const submit = (event: FormEvent) => {
    event.preventDefault();
    const name = form.name.trim();
    if (!name) return;
    onSubmit({
      kind: form.kind,
      name,
      phone: form.phone?.trim() || null,
      address: form.address?.trim() || null,
    });
  };

  const applyContact = ({ name, phone }: ContactFields) => {
    if (!name?.trim() && !phone?.trim()) {
      setContactError("نام یا شماره‌ای برای این مخاطب در دسترس نیست.");
      return;
    }
    setForm((current) => ({
      ...current,
      name: name?.trim().slice(0, 160) || current.name,
      phone: phone?.trim().slice(0, 32) || current.phone,
    }));
  };

  const pickContact = async () => {
    if (!contactPicker) return;
    setReadingContact(true);
    setContactError("");
    try {
      const [contact] = await contactPicker.select(["name", "tel"], { multiple: false });
      if (contact) applyContact({ name: contact.name?.[0], phone: contact.tel?.[0] });
    } catch (error) {
      if (!(error instanceof DOMException && error.name === "AbortError")) {
        setContactError("انتخاب مستقیم مخاطب در دسترس نیست. از فایل مخاطب استفاده کنید.");
      }
    } finally {
      setReadingContact(false);
    }
  };

  const importContact = async (file: File) => {
    setReadingContact(true);
    setContactError("");
    try {
      const contact = file.size <= 2 * 1024 * 1024 ? readContactCard(await file.text()) : null;
      if (contact) applyContact(contact);
      else setContactError("یک فایل VCF معتبر حاوی یک مخاطب و حداکثر ۲ مگابایت انتخاب کنید.");
    } catch {
      setContactError("خواندن فایل مخاطب انجام نشد.");
    } finally {
      setReadingContact(false);
    }
  };

  return (
        <Form onSubmit={submit} isSubmitting={loading} isDirty={isDirty} className="counterparty-dialog-form">
          <fieldset className="counterparty-kind-fieldset">
            <legend>نوع طرف‌حساب</legend>
            <div className="counterparty-kind-switch">
              <button
                type="button"
                data-active={form.kind === "person" || undefined}
                aria-pressed={form.kind === "person"}
                onClick={() => setForm((current) => ({ ...current, kind: "person" }))}
              >
                <UserRound aria-hidden="true" /> فرد
              </button>
              <button
                type="button"
                data-active={form.kind === "organization" || undefined}
                aria-pressed={form.kind === "organization"}
                onClick={() => setForm((current) => ({ ...current, kind: "organization" }))}
              >
                <Building2 aria-hidden="true" /> مجموعه
              </button>
            </div>
          </fieldset>

          <div>
            <Flex gap="2" wrap="wrap" align="center">
              {contactPicker && <Button type="button" size="2" variant="soft" disabled={loading || readingContact} onClick={() => void pickContact()}>
                <ContactRound size={16} aria-hidden="true" /> انتخاب از مخاطبین
              </Button>}
              <Button type="button" size="2" variant={contactPicker ? "ghost" : "soft"} disabled={loading || readingContact} onClick={() => contactFile.current?.click()}>
                ورود فایل مخاطب
              </Button>
              <input ref={contactFile} type="file" accept=".vcf,text/vcard,text/x-vcard" aria-label="فایل مخاطب" hidden onChange={(event) => {
                const file = event.currentTarget.files?.[0];
                event.currentTarget.value = "";
                if (file) void importContact(file);
              }} />
            </Flex>
            {!contactPicker && <Text as="div" size="1" color="gray" mt="1">یک مخاطب را از برنامه مخاطبین گوشی به‌صورت فایل VCF ذخیره و اینجا انتخاب کنید.</Text>}
            {contactError && <Text as="div" size="1" color="red" role="alert" mt="1">{contactError}</Text>}
          </div>

          <label className="counterparty-field">
            <span>نام <b aria-hidden="true">*</b></span>
            <TextField.Root
              size="3"
              aria-label="نام طرف‌حساب"
              autoFocus={editing}
              required
              maxLength={160}
              value={form.name}
              placeholder={form.kind === "person" ? "مثلاً علی رضایی" : "مثلاً فروشگاه سپهر"}
              onChange={(event) => setForm((current) => ({ ...current, name: event.target.value }))}
            >
              <TextField.Slot side="right"><UserRound aria-hidden="true" /></TextField.Slot>
            </TextField.Root>
            <Text size="1" color="gray">نام واضح و یکتا، انتخاب طرف‌حساب در فاکتور را سریع‌تر می‌کند.</Text>
          </label>

          <label className="counterparty-field">
            <span>تلفن <small>(اختیاری)</small></span>
            <TextField.Root
              size="3"
              dir="ltr"
              inputMode="tel"
              aria-label="تلفن طرف‌حساب"
              maxLength={32}
              value={form.phone ?? ""}
              placeholder="0912..."
              onChange={(event) => setForm((current) => ({ ...current, phone: event.target.value }))}
            >
              <TextField.Slot><Phone aria-hidden="true" /></TextField.Slot>
            </TextField.Root>
            <Text size="1" color="gray">برای تماس سریع‌تر، شماره تلفن را وارد کنید.</Text>
          </label>

          <label className="counterparty-field">
            <span>نشانی <small>(اختیاری)</small></span>
            <Box className="counterparty-address-field">
              <MapPin aria-hidden="true" />
              <TextArea
                aria-label="نشانی طرف‌حساب"
                maxLength={300}
                rows={3}
                value={form.address ?? ""}
                placeholder="مثلاً تهران، خیابان مطهری، پلاک ۴۵"
                onChange={(event) => setForm((current) => ({ ...current, address: event.target.value }))}
              />
            </Box>
            <Text size="1" color="gray">ثبت نشانی به پیگیری خرید، فروش و ارسال‌ها کمک می‌کند.</Text>
          </label>

          <div className="counterparty-form-actions">
            <Button type="submit" className="counterparty-dialog-submit" loading={loading} disabled={!form.name.trim() || readingContact}>
              {editing ? <Save aria-hidden="true" /> : <Plus aria-hidden="true" />}
              {editing ? "ذخیره تغییرات" : "افزودن"}
            </Button>
            {onCancel && <Button type="button" variant="soft" color="gray" disabled={loading} onClick={onCancel}>انصراف</Button>}
          </div>
        </Form>
  );
}

export function CounterpartyFormDialog({ onOpenChange, ...form }: Props) {
  return (
    <Dialog.Root open onOpenChange={(open) => { if (!form.loading) onOpenChange(open); }}>
      <Dialog.Content dir="rtl" maxWidth="500px" className="counterparty-dialog">
        <div className="counterparty-dialog-handle" aria-hidden="true" />
        <Dialog.Close>
          <button type="button" className="counterparty-dialog-close" aria-label="بستن فرم">
            <X aria-hidden="true" />
          </button>
        </Dialog.Close>
        <div className="counterparty-dialog-heading">
          <span className="counterparty-dialog-icon" aria-hidden="true"><Save /></span>
          <div>
            <Dialog.Title>ویرایش طرف‌حساب</Dialog.Title>
            <Dialog.Description size="2" color="gray">اطلاعات فرد یا مجموعه را اصلاح کنید.</Dialog.Description>
          </div>
        </div>
        <CounterpartyForm {...form} />
      </Dialog.Content>
    </Dialog.Root>
  );
}
