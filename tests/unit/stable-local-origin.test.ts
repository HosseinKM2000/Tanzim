import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

const root = resolve(import.meta.dirname, "../..");
const readProjectFile = (path: string) => readFileSync(resolve(root, path), "utf8");

describe("stable local browser origin", () => {
  it("keeps Vite on the fixed port without fallback or environment overrides", () => {
    const viteConfig = readProjectFile("vite.config.ts");

    expect(viteConfig).toContain("port: 4173");
    expect(viteConfig).toContain("strictPort: true");
    expect(viteConfig).not.toContain("TANZIM_FRONTEND_PORT");
    expect(viteConfig).not.toContain("TANZIM_FRONTEND_STRICT_PORT");
  });

  it.each([
    "scripts/dev-runner.mjs",
    "scripts/dev.bat",
    "run-dev.bat",
    ".vscode/launch.json",
    ".vscode/tasks.json",
  ])("keeps %s aligned with port 4173", (path) => {
    expect(readProjectFile(path)).toContain("4173");
  });
});
