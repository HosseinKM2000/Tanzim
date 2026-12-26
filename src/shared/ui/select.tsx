import { Select as RadixSelect } from "@radix-ui/themes";
import { forwardRef, type ComponentPropsWithoutRef, type ElementRef } from "react";
import "./select.css";

type ContentProps = Omit<ComponentPropsWithoutRef<typeof RadixSelect.Content>, "position">;

const Content = forwardRef<ElementRef<typeof RadixSelect.Content>, ContentProps>(
  ({ className, ...props }, ref) => (
    <RadixSelect.Content
      {...props}
      ref={ref}
      position="popper"
      className={className ? `app-select-content ${className}` : "app-select-content"}
    />
  ),
);
Content.displayName = "Select.Content";

export const Select = { ...RadixSelect, Content };
