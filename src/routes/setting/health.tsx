import { createFileRoute } from "@tanstack/react-router";
import { HealthPage } from "@/features/app-update/components/health-page";

export const Route = createFileRoute("/setting/health")({ component: HealthPage });
