import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

const css = readFileSync(resolve(process.cwd(), "src/style/index.css"), "utf8");

describe("shared notification containment styles", () => {
  it("keeps long toast and callout text inside their surfaces", () => {
    expect(css).toMatch(/\.rt-CalloutRoot\s*\{[^}]*overflow:\s*hidden/s);
    expect(css).toMatch(/\.rt-CalloutRoot\s+:is\([^}]*overflow-wrap:\s*anywhere/s);
    expect(css).toMatch(/\.app-toaster \.app-toast\s*\{[^}]*max-inline-size:\s*100%[^}]*overflow:\s*hidden/s);
    expect(css).toMatch(/\.app-toaster \.app-toast-title\s*\{[^}]*white-space:\s*normal[^}]*overflow-wrap:\s*anywhere/s);
    expect(css).toMatch(/\.app-toaster \.app-toast-description\s*\{[^}]*white-space:\s*normal[^}]*overflow-wrap:\s*anywhere/s);
  });
});
