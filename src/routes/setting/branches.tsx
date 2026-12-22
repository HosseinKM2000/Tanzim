import { createFileRoute } from "@tanstack/react-router";
import { BranchesPage } from "@/features/branches/branches-page";

export const Route = createFileRoute("/setting/branches")({
  component: BranchesPage,
});
