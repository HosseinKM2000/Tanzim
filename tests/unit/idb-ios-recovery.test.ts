import { describe, expect, it, vi } from "vitest";
import {
  isTransientIdbConnectionError,
  withIdbRetry,
  type AppDatabase,
} from "@/shared/lib/infrastructure/storage/db";

describe("iOS IndexedDB transient transaction recovery", () => {
  it("recognizes WebKit 'without an in-progress transaction' UnknownError", () => {
    const err = new Error("Attempt to get a record from database without an in-progress transaction");
    err.name = "UnknownError";
    expect(isTransientIdbConnectionError(err)).toBe(true);
  });

  it("ignores non-IDB errors", () => {
    expect(isTransientIdbConnectionError(new Error("VALIDATION_FAILED"))).toBe(false);
    expect(isTransientIdbConnectionError(Object.assign(new Error("full"), { name: "QuotaExceededError" }))).toBe(false);
  });

  it("reopens closed DB once and retries failed read seamlessly", async () => {
    const close = vi.fn();
    const open = vi.fn().mockResolvedValue(undefined);
    const fakeDb = { isOpen: () => true, close, open } as unknown as AppDatabase;

    let attempts = 0;
    const result = await withIdbRetry(async () => {
      attempts += 1;
      if (attempts === 1) {
        const err = new Error("Attempt to get a record from database without an in-progress transaction");
        err.name = "UnknownError";
        throw err;
      }
      return ["ok"];
    }, fakeDb);

    expect(result).toEqual(["ok"]);
    expect(attempts).toBe(2);
    expect(close).toHaveBeenCalledTimes(1);
    expect(open).toHaveBeenCalledTimes(1);
  });
});
