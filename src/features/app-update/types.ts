export type AppReleaseFeature = {
  title: string;
  description: string;
  capability?: string;
};

export type AppRelease = {
  version: string;
  released_at: string;
  title: string;
  summary: string;
  features: AppReleaseFeature[];
  build_id?: string;
  built_at?: string;
  /** When true, clients must install before continuing normal use. */
  force?: boolean;
  priority?: "normal" | "important" | "critical";
};

export type AppUpdateStatus =
  | "idle"
  | "checking"
  | "installing"
  | "current"
  | "ready"
  | "deferred"
  | "applying"
  | "unsupported"
  | "failed";

export type AppUpdateSnapshot = {
  status: AppUpdateStatus;
  currentVersion: string;
  currentBuildId: string;
  release: AppRelease | null;
  lastCheckedAt: string | null;
  canInstall: boolean;
  /** True when another tab already activated a newer build; reload to use it. */
  reloadRequired?: boolean;
  error: string | null;
};
