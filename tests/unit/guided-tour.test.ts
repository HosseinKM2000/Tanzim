import { beforeEach, describe, expect, it } from "vitest";

import { contextualTourId, GUIDED_TOURS } from "@/features/onboarding/guided-tour-config";
import { calculateTooltipPosition, readGuidedTourStatus } from "@/features/onboarding/guided-tour";

describe("contextual spotlight guide", () => {
  beforeEach(() => localStorage.clear());

  it("selects a focused guide for important application routes", () => {
    expect(contextualTourId("/dashboard")).toBe("app-overview");
    expect(contextualTourId("/inventory/list")).toBe("products");
    expect(contextualTourId("/inventory/add")).toBe("product-form");
    expect(contextualTourId("/tools/import")).toBe("product-import");
    expect(contextualTourId("/tools/invoices")).toBe("invoices");
    expect(contextualTourId("/setting/profile")).toBe("page-actions");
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
  });

  it("partitions completion state by authenticated person and store", () => {
    localStorage.setItem("tanzim:guided-tour:v2:10:20:app-overview", "completed");
    localStorage.setItem("tanzim:guided-tour:v2:10:21:app-overview", "skipped");

    expect(readGuidedTourStatus(10, 20)).toBe("completed");
    expect(readGuidedTourStatus(10, 21)).toBe("skipped");
    expect(readGuidedTourStatus(11, 20)).toBeNull();
  });

  it("keeps the tooltip inside a narrow mobile viewport", () => {
    const position = calculateTooltipPosition(
      { top: 620, left: 12, right: 378, bottom: 690, width: 366, height: 70 },
      "auto",
      { width: 390, height: 720 },
      { width: 366, height: 230 },
    );

    expect(position.placement).toBe("top");
    expect(position.left).toBeGreaterThanOrEqual(12);
    expect(position.left + 366).toBeLessThanOrEqual(378);
    expect(position.top).toBeGreaterThanOrEqual(12);
  });
});
