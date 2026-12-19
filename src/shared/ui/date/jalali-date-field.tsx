import { TextField } from "@radix-ui/themes";
import { parseJalaliDate } from "@/shared/lib/date/jalali";
import { FieldMessage } from "@/shared/ui/form/field/field-message";
import type { ReactNode } from "react";

type Props = {
  id: string;
  label: ReactNode;
  value: string;
  onChange: (value: string) => void;
  onBlur?: () => void;
  error?: string | null;
  warning?: string | null;
  required?: boolean;
  icon?: ReactNode;
};

export function JalaliDateField({ id, label, value, onChange, onBlur, error, warning, required = false, icon }: Props) {
  const internalInvalid = value.trim().length > 0 && parseJalaliDate(value) == null;
  const message = error ?? (internalInvalid ? "تاریخ را به شکل ۱۴۰۳/۱۲/۰۱ وارد کنید." : null);
  const errorId = `${id}-error`;
  const warningId = `${id}-warning`;
  const describedBy = [message ? errorId : null, !message && warning ? warningId : null].filter(Boolean).join(" ") || undefined;
  return (
    <label htmlFor={id} className="jalali-date-field">
      <span>
        {label}
        {required ? <b aria-hidden="true"> *</b> : null}
      </span>
      <TextField.Root
        id={id}
        dir="ltr"
        inputMode="numeric"
        autoComplete="off"
        placeholder="۱۴۰۳/۱۲/۰۱"
        value={value}
        required={required || undefined}
        aria-required={required || undefined}
        aria-invalid={message ? true : undefined}
        aria-describedby={describedBy}
        onBlur={onBlur}
        onChange={(event) => onChange(event.target.value)}
      >
        {icon ? <TextField.Slot side="right" className="jalali-date-slot">{icon}</TextField.Slot> : null}
      </TextField.Root>
      <FieldMessage id={errorId} variant="error">{message}</FieldMessage>
      <FieldMessage id={warningId} variant="warning">{!message ? warning : null}</FieldMessage>
    </label>
  );
}
