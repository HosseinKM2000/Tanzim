import { describe, expect, it } from "vitest";
import { validateOriginalImage } from "@/shared/lib/infrastructure/media/image.validation";

describe("image upload validation", () => {
  it("allows an image above 12 MB to continue to client-side compression", () => {
    const oversized = new File([new Uint8Array(13 * 1024 * 1024)], "large.jpg", { type: "image/jpeg" });
    expect(() => validateOriginalImage(oversized)).not.toThrow();
  });
});
