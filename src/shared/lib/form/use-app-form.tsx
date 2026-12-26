import { useCallback, useEffect, useRef, useState } from "react";
import type { ZodType } from "zod";
import { notifyToast } from "@/shared/lib/notifications/toast";

type Options<TValues extends Record<string, unknown>> = {
  schema: ZodType<TValues>;
  initialValues: TValues;
  onSubmit: (values: TValues) => void;
  onValidationError?: (
    firstField: string,
    fieldErrors: Partial<Record<keyof TValues, string>>,
  ) => void;
};

export function useAppForm<TValues extends Record<string, unknown>>({
  schema,
  initialValues,
  onSubmit,
  onValidationError,
}: Options<TValues>) {
  const initialized = useRef(false);
  const [baseline, setBaseline] = useState<TValues>(initialValues);

  const [values, setValues] = useState<TValues>(initialValues);

  const [errors, setErrors] = useState<Partial<Record<keyof TValues, string>>>(
    {},
  );

  useEffect(() => {
    if (initialized.current) return;

    initialized.current = true;

    setValues(initialValues);
    setBaseline(initialValues);
  }, [initialValues]);

  const load = useCallback((values: TValues) => {
    setValues(values);
    setBaseline(values);
    setErrors({});
  }, []);

  function patch(values: Partial<TValues>) {
    setValues((prev) => ({
      ...prev,
      ...values,
    }));
  }

  const reset = useCallback(() => {
    setValues(initialValues);
    setBaseline(initialValues);
    setErrors({});
  }, [initialValues]);

  function clearErrors() {
    setErrors({});
  }

  function setFieldError<K extends keyof TValues>(key: K, message?: string) {
    setErrors((prev) => ({
      ...prev,
      [key]: message,
    }));
  }

  function setValue<K extends keyof TValues>(key: K, value: TValues[K]) {
    setValues((prev) => ({
      ...prev,
      [key]: value,
    }));

    if (errors[key]) {
      setErrors((prev) => ({
        ...prev,
        [key]: undefined,
      }));
    }
  }

  function handleChange(
    e: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>,
  ) {
    const { name, value } = e.target;
    setValue(name as keyof TValues, value as TValues[keyof TValues]);
  }

  function submit() {
    const result = schema.safeParse(values);

    if (!result.success) {
      const fieldErrors: Partial<Record<keyof TValues, string>> = {};

      for (const issue of result.error.issues) {
        const field = issue.path[0];

        if (typeof field === "string" && !(field in fieldErrors)) {
          fieldErrors[field as keyof TValues] = issue.message;
        }
      }

      setErrors(fieldErrors);

      const firstEntry = Object.entries(fieldErrors)[0];
      if (firstEntry) {
        const [firstField, firstMessage] = firstEntry;
        onValidationError?.(firstField, fieldErrors);
        if (firstMessage) notifyToast.error(firstMessage);
        if (typeof document !== "undefined") {
          requestAnimationFrame(() => {
            const target =
              (document.querySelector(`[name="${firstField}"]`) as HTMLElement | null) ??
              (document.getElementById(firstField) as HTMLElement | null) ??
              (document.querySelector('[aria-invalid="true"]') as HTMLElement | null);
            target?.focus?.({ preventScroll: false });
            target?.scrollIntoView?.({ block: "nearest", behavior: "smooth" });
          });
        }
      }

      return;
    }

    clearErrors();

    onSubmit(result.data);
  }

  return {
    values,
    errors,
    isDirty: JSON.stringify(values) !== JSON.stringify(baseline),

    submit,
    reset,

    load,
    patch,

    setValue,
    handleChange,

    clearErrors,
    setFieldError,
  };
}
