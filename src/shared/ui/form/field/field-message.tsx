import { CircleAlert, TriangleAlert } from "lucide-react";
import type { ReactNode } from "react";

export type FieldMessageVariant = "error" | "warning";

type FieldMessageProps = {
  id: string;
  variant?: FieldMessageVariant;
  children?: ReactNode;
  className?: string;
};

/**
 * Small validation message shown directly under a field. It follows the same
 * `role="alert"` / `data-error-notice` contract as FormField so the product-wide
 * error experience announces invalid fields consistently.
 */
export function FieldMessage({ id, variant = "error", children, className }: FieldMessageProps) {
  if (!children) return null;
  const Icon = variant === "warning" ? TriangleAlert : CircleAlert;
  return (
    <small
      id={id}
      className={`field-message${className ? ` ${className}` : ""}`}
      data-variant={variant}
      role={variant === "error" ? "alert" : "status"}
      data-error-notice={variant === "error" ? "true" : undefined}
      data-warning-notice={variant === "warning" ? "true" : undefined}
    >
      <Icon aria-hidden="true" />
      <span>{children}</span>
    </small>
  );
}
