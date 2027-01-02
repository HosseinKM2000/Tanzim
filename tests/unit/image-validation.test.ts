import { describe, expect, it } from "vitest";
import { IMAGE_LIMITS } from "@/shared/lib/infrastructure/media/image.constants";
import { validateOriginalImage } from "@/shared/lib/infrastructure/media/image.validation";

describe("image upload validation", () => {
  it("rejects an oversized image before memory-intensive decoding", () => {
    const oversized = new File([new Uint8Array(13 * 1024 * 1024)], "large.jpg", { type: "image/jpeg" });
    expect(() => validateOriginalImage(oversized, IMAGE_LIMITS.product)).toThrow(
      /12|۱۲/,
    );
  });
});
