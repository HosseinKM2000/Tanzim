import { beforeEach, describe, expect, it } from "vitest";

import { automaticTourId, contextualTourId, GUIDED_TOURS } from "@/features/onboarding/guided-tour-config";
import { calculateTooltipPosition, hasUsedGuidedTourLauncher, markGuidedTourLauncherUsed, readGuidedTourStatus } from "@/features/onboarding/guided-tour";

describe("contextual spotlight guide", () => {
  beforeEach(() => localStorage.clear());

  it("selects a focused guide for important application routes", () => {
    expect(contextualTourId("/dashboard")).toBe("app-overview");
    expect(contextualTourId("/tools")).toBe("tools-overview");
    expect(contextualTourId("/setting/")).toBe("settings-overview");
    expect(contextualTourId("/inventory/list")).toBe("products");
    expect(contextualTourId("/inventory/add")).toBe("product-form");
    expect(contextualTourId("/tools/import")).toBe("product-import");
    expect(contextualTourId("/tools/invoices")).toBe("invoices");
    expect(contextualTourId("/setting/profile")).toBe("page-actions");
    expect(automaticTourId("/tools")).toBe("tools-overview");
    expect(automaticTourId("/setting/")).toBe("settings-overview");
    expect(automaticTourId("/tools/import")).toBeNull();
  });

  it("remembers the first guide-launcher click per authenticated person and store", () => {
    expect(hasUsedGuidedTourLauncher(10, 20)).toBe(false);
    markGuidedTourLauncherUsed(10, 20);
    expect(hasUsedGuidedTourLauncher(10, 20)).toBe(true);
    expect(hasUsedGuidedTourLauncher(10, 21)).toBe(false);
    expect(hasUsedGuidedTourLauncher(11, 20)).toBe(false);
  });

  it("uses stable spotlight selectors for every configured step", () => {
    const steps = Object.values(GUIDED_TOURS).flatMap((tour) => tour.steps);
    expect(steps.length).toBeGreaterThan(10);
    for (const step of steps) {
      expect(step.id).not.toBe("");
      expect(step.title).not.toBe("");
      expect(step.description.length).toBeGreaterThan(20);
      expect(step.target).not.toMatch(/:nth-|#[0-9]/);
    }
    expect(GUIDED_TOURS["app-overview"].steps[2].target).toBe('[data-spotlight-id="primary-quick-action"]');
    expect(GUIDED_TOURS["settings-overview"].steps[1].target).toBe('[data-spotlight-id="settings-subscription"]');
    expect(GUIDED_TOURS.products.visibleTargetsOnly).toBe(true);
    expect(GUIDED_TOURS.products.steps).toEqual(expect.arrayContaining([
      expect.objectContaining({ id: "filter-button", target: '[data-spotlight-id="products-filter-button"]' }),
      expect.objectContaining({ id: "share-products", target: '[data-spotlight-id="products-share"]' }),
    ]));
  });

  it("partitions completion state by authenticated person and store", () => {
    localStorage.setItem("tanzim:guided-tour:v2:10:20:app-overview", "completed");
    localStorage.setItem("tanzim:guided-tour:v2:10:21:app-overview", "skipped");

    expect(readGuidedTourStatus(10, 20)).toBe("completed");
    expect(readGuidedTourStatus(10, 21)).toBe("skipped");
    expect(readGuidedTourStatus(11, 20)).toBeNull();
  });

  it("centers the tooltip in both mobile and desktop viewports", () => {
    const position = calculateTooltipPosition(
      { top: 620, left: 12, right: 378, bottom: 690, width: 366, height: 70 },
      "auto",
      { width: 390, height: 720 },
      { width: 366, height: 230 },
    );

    expect(position).toMatchObject({ top: 245, left: 12 });

    const desktopPosition = calculateTooltipPosition(
      { top: 80, left: 900, right: 1160, bottom: 140, width: 260, height: 60 },
      "start",
      { width: 1280, height: 800 },
      { width: 360, height: 240 },
    );

    expect(desktopPosition).toMatchObject({ top: 280, left: 460 });
  });
});
