import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { shellVersionFromUserAgent, shouldOfferAndroidUpdate } from "@/features/android-update/android-shell";

describe("android shell update offer", () => {
  it("reads the version suffix added by the new shell", () => {
    expect(shellVersionFromUserAgent("Mozilla/5.0 TanzimAndroid/8")).toBe(8);
    expect(shellVersionFromUserAgent("Mozilla/5.0")).toBeNull();
  });

  it("offers an update to an old shell that cannot report its version", () => {
    expect(shouldOfferAndroidUpdate({
      packageName: "ir.tanzimapp.android",
      inAndroidShell: true,
      shellVersion: null,
      remoteVersion: 8,
    })).toBe(true);
  });

  it("stays quiet for the current shell and for ordinary browsers", () => {
    expect(shouldOfferAndroidUpdate({
      packageName: "ir.tanzimapp.android",
      inAndroidShell: true,
      shellVersion: 8,
      remoteVersion: 8,
    })).toBe(false);
    expect(shouldOfferAndroidUpdate({
      packageName: "",
      inAndroidShell: false,
      shellVersion: null,
      remoteVersion: 8,
    })).toBe(false);
  });
});

describe("android shell scroll safety", () => {
  it("does not wrap the SPA WebView in SwipeRefreshLayout and prevents browser pull-to-refresh", () => {
    const root = process.cwd();
    const layoutXml = fs.readFileSync(
      path.join(root, "android", "src", "main", "res", "layout", "activity_main.xml"),
      "utf8",
    );
    const mainActivity = fs.readFileSync(
      path.join(root, "android", "src", "main", "java", "ir", "tanzimapp", "android", "MainActivity.java"),
      "utf8",
    );
    const globalCss = fs.readFileSync(
      path.join(root, "src", "style", "index.css"),
      "utf8",
    );

    expect(layoutXml).not.toContain("SwipeRefreshLayout");
    expect(layoutXml).toContain('android:overScrollMode="never"');
    expect(mainActivity).not.toContain("SwipeRefreshLayout");
    expect(mainActivity).not.toContain("webView.reload()");
    expect(mainActivity).toContain("OVER_SCROLL_NEVER");
    expect(globalCss).toContain("overscroll-behavior-y: none;");
  });
});
