import { describe, expect, it } from "vitest";
import { db } from "@/shared/lib/infrastructure/storage/db";
import { makeDraftKey, formDraftService, sanitizeDraftPayload } from "@/shared/lib/drafts/form-draft-service";

describe("TZM-PRELAUNCH-FIX-005 persistent form drafts", () => {
  it("strips authentication secrets and tokens recursively from draft payloads", () => {
    const cleaned = sanitizeDraftPayload({
      name: "لنت ترمز",
      password: "secret",
      nested: { otp: "12345", token: "jwt", quantity: 10 },
    });

    expect(cleaned.name).toBe("لنت ترمز");
    expect("password" in cleaned).toBe(false);
    expect("otp" in cleaned.nested).toBe(false);
    expect("token" in cleaned.nested).toBe(false);
    expect(cleaned.nested.quantity).toBe(10);
  });

  it("partitions draft keys by user, store, formType, and recordId", () => {
    const createKey = makeDraftKey({ userId: 1, storeId: 2, formType: "product_create", recordId: "new" });
    const editKey1 = makeDraftKey({ userId: 1, storeId: 2, formType: "product_edit", recordId: "10" });
    const editKey2 = makeDraftKey({ userId: 1, storeId: 3, formType: "product_edit", recordId: "10" });

    expect(createKey).not.toBe(editKey1);
    expect(editKey1).not.toBe(editKey2);
  });

  it("collects local image paths referenced anywhere in persisted draft payloads", async () => {
    await db.open();
    await db.formDrafts.clear();
    const now = Date.now();
    await db.formDrafts.bulkPut([
      {
        draftKey: "1:2:product_edit:10",
        userId: 1,
        storeId: 2,
        formType: "product_edit",
        recordId: "10",
        schemaVersion: 1,
        updatedAt: now,
        payload: {
          values: {
            image_url: "local://product-primary.webp",
            catalog_product: { image_url: "local://product-nested.webp" },
            label_ids: [],
          },
          pendingBarcodes: [],
        },
      },
      {
        draftKey: "1:2:product_create:new",
        userId: 1,
        storeId: 2,
        formType: "product_create",
        recordId: "new",
        schemaVersion: 1,
        updatedAt: now + 1,
        payload: {
          values: { image_url: "/uploads/remote.png" },
          extra: ["local://product-array.webp", null],
        },
      },
    ]);

    await expect(formDraftService.listLocalImagePaths()).resolves.toEqual(new Set([
      "local://product-primary.webp",
      "local://product-nested.webp",
      "local://product-array.webp",
    ]));

    await db.formDrafts.clear();
  });
});
