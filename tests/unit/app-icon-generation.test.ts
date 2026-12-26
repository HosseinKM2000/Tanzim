import { existsSync, readFileSync } from "node:fs";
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

describe("application favicon", () => {
  it("uses the canonical box icon instead of the legacy lightning favicon", () => {
    const html = readFileSync(resolve("index.html"), "utf8");
    expect(html).not.toContain("favicon.svg");
    expect(html).toContain('href="/favicon-48.png?v=4"');
    expect(html).toContain('href="/favicon-32.png?v=4"');
    expect(html).toContain('href="/favicon-16.png?v=4"');
    expect(existsSync(resolve("public/favicon.svg"))).toBe(false);
  });
});
