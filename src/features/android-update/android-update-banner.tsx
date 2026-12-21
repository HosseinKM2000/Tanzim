"use client";

import { useEffect, useState } from "react";
import { apiFetch } from "@/shared/api/client";
import { readEmbeddedShellVersion, shouldOfferAndroidUpdate } from "./android-shell";

type AndroidShellInfo = {
  package?: string;
  in_android_shell?: boolean;
  versionCode?: number;
  versionName?: string;
  apkUrl?: string;
  releaseNotes?: string;
  force?: boolean;
};

const DISMISS_KEY = "androidUpdate:v1:dismissedCode";

export function AndroidUpdateBanner() {
  const [offer, setOffer] = useState<AndroidShellInfo | null>(null);

  useEffect(() => {
    let cancelled = false;
    apiFetch<AndroidShellInfo>("/android-shell")
      .then((info) => {
        if (cancelled) return;
        const remoteVersion = Number(info.versionCode ?? 0);
        const shellVersion = readEmbeddedShellVersion();
        if (!shouldOfferAndroidUpdate({
          packageName: info.package ?? "",
          inAndroidShell: info.in_android_shell === true,
          shellVersion,
          remoteVersion,
        })) return;
        const forced = info.force === true;
        if (!forced) {
          try {
            if (sessionStorage.getItem(DISMISS_KEY) === String(remoteVersion)) return;
          } catch {
            // Private browsing can block session storage; the banner still shows.
          }
        }
        setOffer(info);
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, []);

  if (!offer?.apkUrl) return null;
  const forced = offer.force === true;
  return (
    <div
      className={
        forced
          ? "fixed inset-0 z-[999] flex items-center justify-center bg-black/55 p-4"
          : "mx-3 mt-3 rounded-xl border border-amber-300 bg-amber-50 px-3 py-3 text-sm text-amber-950"
      }
      role={forced ? "alertdialog" : "status"}
      aria-modal={forced || undefined}
    >
      <div className={forced ? "w-full max-w-md rounded-2xl border border-rose-300 bg-rose-50 px-4 py-4 text-sm text-rose-950 shadow-xl" : undefined} dir="rtl">
        <p className="font-semibold">
          {forced ? "بروزرسانی اجباری اپ اندروید" : "نسخه جدید اپ اندروید آماده است"}
          {offer.versionName ? ` (${offer.versionName})` : ""}.
        </p>
        {offer.releaseNotes ? <p className="mt-1">{offer.releaseNotes}</p> : null}
        <div className="mt-2 flex gap-2">
          <a className={forced ? "rounded-lg bg-rose-700 px-3 py-1.5 text-white" : "rounded-lg bg-amber-700 px-3 py-1.5 text-white"} href={offer.apkUrl}>
            نصب نسخه جدید
          </a>
          {forced ? null : (
            <button
              type="button"
              className="rounded-lg px-3 py-1.5"
              onClick={() => {
                try { sessionStorage.setItem(DISMISS_KEY, String(offer.versionCode ?? "")); } catch { /* keep the dismissal in memory */ }
                setOffer(null);
              }}
            >
              بعداً
            </button>
          )}
        </div>
      </div>
    </div>
  );
}
