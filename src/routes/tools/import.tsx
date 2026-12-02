import { ImportWorkflowPage } from "@/features/import-workflow/import-workflow-page";
import { createFileRoute } from "@tanstack/react-router";

export const Route = createFileRoute("/tools/import")({ component: ImportWorkflowPage });
