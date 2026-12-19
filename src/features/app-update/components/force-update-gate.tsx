"use client";

import { Button } from "@/shared/ui/button/button";
import { DownloadIcon, ReloadIcon } from "@radix-ui/react-icons";
import { useAppUpdate } from "../hooks/use-app-update";
import { appUpdateService, releaseMatchesInstalled } from "../services/app-update.service";

/**
 * Full-screen blocker for mandatory web releases. Shown whenever the published
 * app-release.json marks `force` and this client build does not match yet.
 */
export function ForceUpdateGate() {
  const update = useAppUpdate();
  const release = update.release;
  if (!release?.force) return null;
  if (releaseMatchesInstalled(release, update.currentVersion, update.currentBuildId)) return null;

  const ready = ["ready", "deferred", "applying"].includes(update.status);
  const checking = update.status === "checking" || update.status === "installing";
  const applying = update.status === "applying";
  const reloadRequired = Boolean(update.reloadRequired) && !update.canInstall;

  return (
    <div
      className="fixed inset-0 z-[1000] flex items-center justify-center bg-black/55 p-4"
      role="alertdialog"
      aria-modal="true"
      aria-labelledby="force-update-title"
      aria-describedby="force-update-body"
    >
      <div className="w-full max-w-md rounded-2xl bg-white p-5 text-right shadow-xl" dir="rtl">
        <p className="text-xs font-semibold text-rose-700">بروزرسانی اجباری</p>
        <h2 id="force-update-title" className="mt-1 text-lg font-bold text-slate-900">
          {release.title || "نسخه مهم تنظیم آماده است"}
        </h2>
        <p id="force-update-body" className="mt-2 text-sm leading-6 text-slate-700">
          {release.summary}
        </p>
        <p className="mt-2 text-xs text-slate-500">
          نسخه فعلی: {update.currentVersion} → نسخه لازم: {release.version}
        </p>
        {update.error ? (
          <p className="mt-3 rounded-lg bg-amber-50 px-3 py-2 text-sm text-amber-950">{update.error}</p>
        ) : null}
        <div className="mt-4 flex flex-wrap gap-2">
          {reloadRequired ? (
            <Button
              size="3"
              onClick={() => { void appUpdateService.reloadUpdate(); }}
              loading={applying}
              leftIcon={<ReloadIcon />}
            >
              {applying ? "در حال بازنشانی…" : "بازنشانی برنامه"}
            </Button>
          ) : ready ? (
            <Button
              size="3"
              onClick={() => { void appUpdateService.activateUpdate(); }}
              loading={applying}
              disabled={!update.canInstall || applying}
              leftIcon={<DownloadIcon />}
            >
              {applying ? "در حال فعال‌سازی…" : "نصب و ادامه"}
            </Button>
          ) : (
            <Button
              size="3"
              onClick={() => { void appUpdateService.checkForUpdate(); }}
              loading={checking}
              leftIcon={<ReloadIcon />}
            >
              {checking ? "در حال آماده‌سازی…" : "دریافت نسخه جدید"}
            </Button>
          )}
        </div>
      </div>
    </div>
  );
}
