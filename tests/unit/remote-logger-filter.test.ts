import { describe, expect, it } from "vitest";
import { isBenignBrowserError } from "@/shared/lib/diagnostics/remote-logger";

describe("isBenignBrowserError", () => {
  it("ignores harmless ResizeObserver and transient ServiceWorker update notifications", () => {
    expect(isBenignBrowserError("ResizeObserver loop completed with undelivered notifications.")).toBe(true);
    expect(isBenignBrowserError("ResizeObserver loop limit exceeded")).toBe(true);
    expect(
      isBenignBrowserError(
        "Failed to update a ServiceWorker for scope ('https://app.tanzimapp.ir/') with script ('https://app.tanzimapp.ir/sw.js'): An unknown error occurred when fetching the script.",
      ),
    ).toBe(true);
  });

  it("keeps real runtime errors reportable", () => {
    expect(isBenignBrowserError("TypeError: Cannot read properties of undefined")).toBe(false);
    expect(isBenignBrowserError("SYNC_REQUEST_FAILED")).toBe(false);
    expect(isBenignBrowserError("")).toBe(false);
    expect(isBenignBrowserError(null)).toBe(false);
  });
});
