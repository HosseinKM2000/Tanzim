import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

const css = readFileSync(resolve(process.cwd(), "src/style/index.css"), "utf8");

describe("shared notification layout styles", () => {
  it("wraps long text without clipping toast chrome or status icons", () => {
    expect(css).toMatch(/\.rt-CalloutRoot\s*\{[^}]*overflow:\s*hidden/s);
    expect(css).toMatch(/\.rt-CalloutRoot\s+:is\([^}]*overflow-wrap:\s*anywhere/s);
    expect(css).toMatch(/\.app-toaster \.app-toast\s*\{[^}]*max-inline-size:\s*100%[^}]*overflow:\s*visible[^}]*pointer-events:\s*auto[^}]*cursor:\s*grab/s);
    expect(css).toMatch(/\.app-toaster \.app-toast-content\s*\{[^}]*overflow:\s*visible/s);
    expect(css).toMatch(/\.app-toaster \.app-toast \.app-toast-icon\s*\{[^}]*flex:\s*0 0 32px[^}]*overflow:\s*visible[^}]*border:\s*0[^}]*background:\s*transparent[^}]*box-shadow:\s*none/s);
    expect(css).toMatch(/\.app-toaster \.app-toast-icon > svg\s*\{[^}]*width:\s*25px[^}]*height:\s*25px/s);
    expect(css).toMatch(/\.app-toaster \.app-toast \.app-toast-close\s*\{[^}]*left:\s*10px\s*!important[^}]*transform:\s*none\s*!important/s);
    expect(css).toMatch(/\.app-toaster \.app-toast-title\s*\{[^}]*white-space:\s*normal[^}]*overflow-wrap:\s*anywhere/s);
    expect(css).toMatch(/\.app-toaster \.app-toast-description\s*\{[^}]*white-space:\s*normal[^}]*overflow-wrap:\s*anywhere/s);
    expect(css).toMatch(/\.app-notification-card\s*\{[^}]*overflow:\s*visible/s);
    expect(css).toMatch(/\.app-notification-icon\s*\{[^}]*flex:\s*0 0 32px[^}]*overflow:\s*visible[^}]*background:\s*transparent/s);
    expect(css).toMatch(/\.app-notification-icon > svg\s*\{[^}]*width:\s*25px[^}]*height:\s*25px/s);
    expect(css).toMatch(/\.app-toaster \.app-toast\[data-swipe-out="true"\]\[data-swipe-direction="left"\]\s*\{[^}]*animation-duration:\s*260ms/s);
  });
});
