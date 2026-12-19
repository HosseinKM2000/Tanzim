import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

describe("application icon safe areas", () => {
  it("keeps regular and adaptive artwork inset from system-added backgrounds", () => {
    const generator = readFileSync(resolve("scripts/generate-app-icons.ps1"), "utf8");
    expect(generator).toContain("$artSize = [int][Math]::Round($size * 0.82)");
    expect(generator).toMatch(/function Save-MaskablePng[\s\S]*\$safeLayerRatio = 0\.61/);
    expect(generator).toMatch(/function Save-SafeForegroundPng[\s\S]*\$safeLayerRatio = 0\.61/);
  });
});
