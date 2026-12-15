"use client";

import { Button as RadixButton } from "@radix-ui/themes";

import type { ComponentPropsWithoutRef, ReactNode } from "react";

type ButtonProps = ComponentPropsWithoutRef<typeof RadixButton> & {
  loading?: boolean;
  leftIcon?: ReactNode;
  rightIcon?: ReactNode;
  intent?: "positive";
  "data-spotlight-id"?: string;
};

export function Button({
  children,
  loading = false,
  disabled,
  leftIcon,
  rightIcon,
  intent,
  asChild,
  ...props
}: ButtonProps) {
  const spotlightId = props["data-spotlight-id"] ?? (props.type === "submit" ? "primary-form-action" : undefined);
  if (asChild) {
    return (
      <RadixButton
        size="3"
        asChild
        loading={loading}
        disabled={disabled || loading}
        data-intent={intent}
        {...props}
        data-spotlight-id={spotlightId}
      >
        {children}
      </RadixButton>
    );
  }

  return (
    <RadixButton
      size="3"
      loading={loading}
      disabled={disabled || loading}
      data-intent={intent}
      {...props}
      data-spotlight-id={spotlightId}
    >
      {!loading && leftIcon}

      {children}

      {!loading && rightIcon}
    </RadixButton>
  );
}
