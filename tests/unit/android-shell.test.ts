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
