"use client";

import { Button as RadixButton } from "@radix-ui/themes";

import type { ComponentPropsWithoutRef, ReactNode } from "react";

type ButtonProps = ComponentPropsWithoutRef<typeof RadixButton> & {
  loading?: boolean;
  leftIcon?: ReactNode;
  rightIcon?: ReactNode;
  intent?: "positive";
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
  if (asChild) {
    return (
      <RadixButton
        size="3"
        asChild
        loading={loading}
        disabled={disabled || loading}
        data-intent={intent}
        {...props}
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
    >
      {!loading && leftIcon}

      {children}

      {!loading && rightIcon}
    </RadixButton>
  );
}
