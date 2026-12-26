import { useState, type ReactNode } from "react";
import { Box, Callout, Dialog, Flex } from "@radix-ui/themes";
import { Button } from "@/shared/ui/button/button";
import { FormField } from "@/shared/ui/form/field/form-field";
import { TextInput } from "@/shared/ui/form/input/text-input";
import { SelectInput } from "@/shared/ui/form/input/select-input";
import { useIndustries } from "../../mutations/use-industry";
import { useCreateCatalogFamily } from "../../mutations/use-catalog";

export function CatalogFamilyDialog({ trigger }: { trigger: ReactNode }) {
  const [open, setOpen] = useState(false);
  const [industryId, setIndustryId] = useState(0);
  const [name, setName] = useState("");
  const [slug, setSlug] = useState("");
  const industries = useIndustries();
  const create = useCreateCatalogFamily();
  const valid = industryId > 0 && name.trim().length > 0 && /^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(slug);

  return <Dialog.Root open={open} onOpenChange={setOpen}>
    <Dialog.Trigger>{trigger}</Dialog.Trigger>
    <Dialog.Content maxWidth="480px" dir="rtl">
      <Dialog.Title>افزودن دسته کاتالوگ</Dialog.Title>
      <Flex direction="column" gap="4">
        {create.isError ? <Callout.Root color="red"><Callout.Text>ایجاد دسته انجام نشد.</Callout.Text></Callout.Root> : null}
        <FormField id="family-industry" label="حوزه کاری"><SelectInput value={industryId ? String(industryId) : ""}
          placeholder="انتخاب حوزه کاری" options={(industries.data ?? []).map((item) => ({ label: item.name, value: String(item.id) }))}
          onValueChange={(value) => setIndustryId(Number(value))} /></FormField>
        <FormField id="family-name" label="عنوان دسته"><TextInput id="family-name" value={name} maxLength={200} onChange={(event) => setName(event.target.value)} /></FormField>
        <FormField id="family-slug" label="شناسه لاتین"><TextInput id="family-slug" dir="ltr" value={slug} maxLength={120} placeholder="auto-connectors" onChange={(event) => setSlug(event.target.value.toLowerCase().trim())} /></FormField>
        <Box><Callout.Root color="gray"><Callout.Text>شناسه لاتین پس از استفاده باید پایدار بماند و فقط شامل حروف کوچک، عدد و خط تیره باشد.</Callout.Text></Callout.Root></Box>
      </Flex>
      <Flex justify="end" gap="3" mt="6"><Dialog.Close><Button variant="soft" color="gray">لغو</Button></Dialog.Close>
        <Button disabled={!valid} loading={create.isPending} onClick={() => create.mutate({ industry_id: industryId, name: name.trim(), slug, sort_order: 0 }, { onSuccess: () => { setOpen(false); setName(""); setSlug(""); } })}>ایجاد دسته</Button></Flex>
    </Dialog.Content>
  </Dialog.Root>;
}
