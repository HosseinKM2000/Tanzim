import { IdentificationSettingsPage } from "@/features/product-identification/identification-settings-page";
import { createFileRoute } from "@tanstack/react-router";

export const Route = createFileRoute("/setting/products")({
  component: IdentificationSettingsPage,
});
