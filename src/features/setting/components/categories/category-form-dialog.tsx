import { useEffect, useState, type ReactNode } from "react";
import { Button } from "@/shared/ui/button/button";
import { Callout, Dialog, Flex } from "@radix-ui/themes";
import { FormField } from "@/shared/ui/form/field/form-field";
import { TextInput } from "@/shared/ui/form/input/text-input";
import { TextAreaInput } from "@/shared/ui/form/input/text-area";
import { usePersistentDraft } from "@/shared/lib/drafts/use-persistent-draft";

import { ApiError } from "@/shared/api/api-error";
import type { Category, CategoryInput } from "../../types";

import {
  useCreateCategory,
  useUpdateCategory,
} from "../../mutations/use-categories";

import { useAppForm } from "@/shared/lib/form/use-app-form";
import { categorySchema } from "../../validators/category.schema";
import { toast } from "sonner";
import { userErrorMessage } from "@/shared/lib/presentation/user-error";

type Props = {
  mode: "create" | "edit";
  category?: Category;
  trigger: ReactNode;
  defaultOpen?: boolean;
  onCreated?: (category: Category) => void;
};

const emptyForm: CategoryInput = {
  name: "",
  description: "",
};

const CategoryFormDialog = ({ mode, category, trigger, defaultOpen = false, onCreated }: Props) => {
  const [open, setOpen] = useState(defaultOpen);

  const createMutation = useCreateCategory();
  const updateMutation = useUpdateCategory();

  const mutation = mode === "create" ? createMutation : updateMutation;

  const form = useAppForm({
    schema: categorySchema,

    initialValues: emptyForm,

    onSubmit(values) {
      const payload: CategoryInput = {
        name: values.name,
        description: values.description ?? "",
      };

      if (mode === "create") {
        createMutation.mutate(payload, {
          onSuccess(created) {
            void draft.clearDraft();
            setOpen(false);
            form.reset();
            toast.success("دسته‌بندی ایجاد شد");
            onCreated?.(created);
          },
          onError(error) {
            toast.error(userErrorMessage(error, "ایجاد دسته‌بندی انجام نشد."));
          },
        });

        return;
      }

      if (!category) return;

      updateMutation.mutate(
        {
          id: category.id,
          data: payload,
        },
        {
          onSuccess() {
            void draft.clearDraft();
            setOpen(false);
            form.reset();
            toast.success("دسته‌بندی ویرایش شد");
          },
          onError(error) {
            toast.error(userErrorMessage(error, "ویرایش دسته‌بندی انجام نشد."));
          },
        },
      );
    },
  });

  const draft = usePersistentDraft<CategoryInput>({
    formType: mode === "create" ? "category_create" : "category_edit",
    recordId: mode === "edit" && category?.id ? String(category.id) : "new",
    schemaVersion: 1,
    enabled: open,
    isMeaningful: (payload) => Boolean(payload.name?.trim() || payload.description?.trim()),
    onRestore: (payload) => {
      form.load(payload);
    },
  });

  useEffect(() => {
    if (!open || !form.isDirty) return;
    draft.scheduleSave({
      name: form.values.name,
      description: form.values.description ?? "",
    });
  }, [open, form.isDirty, form.values.name, form.values.description, draft.scheduleSave]);

  function handleOpenChange(next: boolean) {
    setOpen(next);

    if (!next) {
      return;
    }

    mutation.reset();

    if (mode === "edit" && category) {
      form.load({
        name: category.name,
        description: category.description ?? "",
      });

      return;
    }

    form.reset();
  }

  const errorMessage = mutation.error
    ? mutation.error instanceof ApiError
      ? userErrorMessage(mutation.error, "ذخیره دسته‌بندی انجام نشد.")
      : mutation.error instanceof Error
        ? mutation.error.message
        : "ذخیره دسته‌بندی انجام نشد."
    : null;

  const accent = mode === "create" ? "violet" : "amber";

  return (
    <Dialog.Root open={open} onOpenChange={handleOpenChange}>
      <Dialog.Trigger>{trigger}</Dialog.Trigger>

      <Dialog.Content maxWidth="450px">
        <Dialog.Title color={accent}>
          {mode === "create" ? "افزودن دسته بندی" : "ویرایش دسته بندی"}
        </Dialog.Title>

        <Dialog.Description size="2" mb="4" />

        {errorMessage && (
          <Callout.Root color="red" dir="rtl" mb="3">
            <Callout.Text>{errorMessage}</Callout.Text>
          </Callout.Root>
        )}

        <Flex direction="column" gap="3">
          <FormField label="عنوان" id="category-name" error={form.errors.name}>
            <TextInput
              name="name"
              size="3"
              value={form.values.name}
              placeholder="نام دسته‌بندی"
              onChange={form.handleChange}
            />
          </FormField>

          <FormField
            label="توضیحات"
            id="category-description"
            error={form.errors.description}
          >
            <TextAreaInput
              name="description"
              size="3"
              value={form.values.description ?? ""}
              onChange={form.handleChange}
            />
          </FormField>
        </Flex>

        <Flex gap="3" mt="5" justify="end" wrap="wrap-reverse">
          <Dialog.Close>
            <Button variant="soft" color="gray">
              لغو
            </Button>
          </Dialog.Close>

          <Button
            color={accent}
            intent="positive"
            variant="surface"
            disabled={mutation.isPending}
            loading={mutation.isPending}
            onClick={form.submit}
          >
            {mode === "create" ? "افزودن" : "ویرایش"}
          </Button>
        </Flex>
      </Dialog.Content>
    </Dialog.Root>
  );
};

export default CategoryFormDialog;
