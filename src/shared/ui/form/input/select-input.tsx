import { Select } from "@/shared/ui/select";
import type { ComponentProps } from "react";

type Option = {
  label: string;
  value: string;
};

type TriggerProps = Omit<ComponentProps<typeof Select.Trigger>, "placeholder"> & {
  [key: `data-${string}`]: string | undefined;
};

type SelectInputProps = Omit<ComponentProps<typeof Select.Root>, "children"> & {
  options: Option[];
  placeholder?: string;
  triggerProps?: TriggerProps;
};

export function SelectInput({
  options,
  placeholder = "Select...",
  triggerProps,
  ...props
}: SelectInputProps) {
  const triggerClassName = triggerProps?.className
    ? `app-select-trigger w-full! min-w-0 max-w-full ${triggerProps.className}`
    : "app-select-trigger w-full! min-w-0 max-w-full";
  return (
    <Select.Root {...props}>
      <Select.Trigger {...triggerProps} dir="rtl" className={triggerClassName} placeholder={placeholder} />

      <Select.Content>
        {options.map((option) => (
          <Select.Item key={option.value} value={option.value}>
            {option.label}
          </Select.Item>
        ))}
      </Select.Content>
    </Select.Root>
  );
}
