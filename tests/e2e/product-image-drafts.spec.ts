import { expect, test, type Page } from "@playwright/test";

test.setTimeout(60_000);

const png = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAEAAAABACAYAAACqaXHeAAAAAXNSR0IArs4c6QAAAARnQU1BAACxjwv8YQUAAAAJcEhZcwAADsMAAA7DAcdvqGQAAAFhSURBVHhe7dDLbQMxDIThLdGFpY105V4c6GAg+AE9KJG7BDiH7zIHcTTX6+f9qexiUI0GYFCNBmBQjQZgUI0GYFCNBmAQ5fN7mfGNCKED8EMn+LaXsAH4AQ+84cF9AJaOwJsnXAdg0Ui8vctlAJa7E7tYHQ/AQk9gJwsNwMCCRZ7Ebqu2B2CBDNhxhQZgsIKHM2HXGfMAPJgRO49oAAYzPJYRO4+YBuChzNi9RwMwGOGRzNi9RwMwGOGRzNi9RwMw6OGB7Ni/Z3mAhkcyY/ceDcBghEcyY/ceDcBghEcyY/ceDcBghocyYucRDcBghscyYucR8wAND2bCrjNbAzQ8nAE7rtAADCxY4EnstupogIZFnsBOFhqAwQ4WuhO7WLkM8MVykXh7l+sADYtG4M0T7gN8sbQH3vAQNkDDD5zg215CB/iPH1rBNyLcNkBWGoBBNRqAQTUagEE1GoBBNeUH+ANdCfzP91fWLQAAAABJRU5ErkJggg==",
  "base64",
);

async function seedProductUser(page: Page, options: { offline?: boolean } = {}) {
  const { offline = true } = options;
  await page.addInitScript((simulateOffline) => {
    if (simulateOffline) {
      Object.defineProperty(window.navigator, "onLine", { configurable: true, get: () => false });
    }
    const now = new Date().toISOString();
    const storePermissions = [
      "products.view", "products.create", "products.edit", "products.delete",
      "products.quantity.change", "products.sale_price.view", "products.sale_price.change",
      "barcodes.lookup", "barcodes.manage", "labels.print",
    ];
    const user = {
      id: 7111, store_id: 7111, membership_id: 7112,
      first_name: "Product", last_name: "Image", username: "product-image",
      email: null, phone: null, industry_id: 1, plan: "pro", is_active: true,
      is_admin: false, role: "USER", is_system_admin: false, is_store_owner: false,
      store_permissions: storePermissions,
      subscription_started_at: now, subscription_expires_at: "2099-01-01T00:00:00.000Z",
      created_at: now,
    };
    localStorage.setItem("access_token", JSON.stringify("product-image-token"));
    localStorage.setItem("inventory-last-user", JSON.stringify(user));
    localStorage.setItem(`inventory-entitlement-v2:${user.id}:${user.store_id}`, JSON.stringify({
      user_id: user.id, store_id: user.store_id, plan: "pro", label: "Pro", status: "active",
      account_status: "active", started_at: now, expires_at: "2099-01-01T00:00:00.000Z",
      server_time: now, synced_at: now, verified_at: now, captured_at_ms: Date.now(),
      last_observed_at_ms: Date.now(),
      capabilities: { "inventory.read": true, "inventory.write": true },
      limits: { inventory_items: null },
    }));
  }, offline);
  await page.route((url) => url.pathname.startsWith("/api/"), async (route) => {
    const path = new URL(route.request().url()).pathname;
    if (path === "/api/auth/me") {
      return route.fulfill({ json: {
        id: 7111, store_id: 7111, membership_id: 7112, first_name: "Product", last_name: "Image",
        username: "product-image", email: null, phone: null, industry_id: 1, plan: "pro",
        is_active: true, is_admin: false, role: "USER", is_system_admin: false, is_store_owner: false,
        store_operating_mode: "solo", store_policy_version: 1,
        store_permissions: ["products.view", "products.create", "products.edit", "products.delete", "products.quantity.change", "products.sale_price.view", "products.sale_price.change"],
        subscription_started_at: new Date().toISOString(), subscription_expires_at: "2099-01-01T00:00:00.000Z",
        created_at: new Date().toISOString(),
      } });
    }
    if (path === "/api/health") return route.fulfill({ json: { status: "ok", database: "connected" } });
    if (path === "/api/plans/current") {
      const now = new Date().toISOString();
      return route.fulfill({ json: {
        user_id: 7111, store_id: 7111, plan: "pro", label: "Pro", status: "active",
        account_status: "active", started_at: null, expires_at: "2099-01-01T00:00:00.000Z",
        server_time: now, synced_at: now,
        capabilities: { "inventory.read": true, "inventory.write": true },
        limits: { inventory_items: null },
      } });
    }
    return route.fulfill({ status: 404, json: { detail: "Not Found" } });
  });
}

async function seedProduct(page: Page) {
  await page.goto("/dashboard");
  await page.evaluate(async () => {
    const database = await new Promise<IDBDatabase>((resolve, reject) => {
      const request = indexedDB.open("tanzim-db-v2");
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
    const now = new Date().toISOString();
    const transaction = database.transaction(["inventoryItems"], "readwrite");
    transaction.objectStore("inventoryItems").put({
      local_key: "7111:7111:8101", local_user_id: 7111, local_store_id: 7111,
      id: 8101, catalog_product_id: 8101, is_catalog_backed: false, category_id: null,
      label_ids: [], version: 1, quantity: 6, price: 350000, sale_price: 350000,
      purchase_price: null, price_missing: false, custom_label: "کالای آزمایشی", note: null,
      low_stock_threshold: 8, low_stock_alert: true, is_hidden: false, image_url: null,
      deleted_at: null, status: "low_stock", created_at: now, updated_at: now,
      catalog_product: { id: 8101, industry_id: 1, is_active: true, name: "کالای آزمایشی",
        description: null, brand: "Tanzim Demo", image_url: null, is_packaged: false,
        pack_size: null, created_at: now },
    });
    await new Promise<void>((resolve, reject) => {
      transaction.oncomplete = () => resolve();
      transaction.onerror = () => reject(transaction.error);
    });
    database.close();
  });
}

async function opfsFiles(page: Page) {
  return page.evaluate(async () => {
    const root = await navigator.storage.getDirectory();
    const dir = await root.getDirectoryHandle("inventory-images", { create: true });
    const names: string[] = [];
    const iterable = dir as unknown as { keys(): AsyncIterable<string> };
    for await (const name of iterable.keys()) names.push(name);
    return names;
  });
}

async function removeOpfsFile(page: Page, name: string) {
  await page.evaluate(async (fileName) => {
    const root = await navigator.storage.getDirectory();
    const dir = await root.getDirectoryHandle("inventory-images");
    await dir.removeEntry(fileName);
  }, name);
}

async function draftKeys(page: Page) {
  return page.evaluate(async () => {
    const database = await new Promise<IDBDatabase>((resolve, reject) => {
      const request = indexedDB.open("tanzim-db-v2");
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
    const transaction = database.transaction(["formDrafts"], "readonly");
    const keys = await new Promise<string[]>((resolve, reject) => {
      const request = transaction.objectStore("formDrafts").getAllKeys();
      request.onsuccess = () => resolve(request.result as string[]);
      request.onerror = () => reject(request.error);
    });
    database.close();
    return keys;
  });
}

async function draftImagePaths(page: Page) {
  return page.evaluate(async () => {
    const database = await new Promise<IDBDatabase>((resolve, reject) => {
      const request = indexedDB.open("tanzim-db-v2");
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
    type DraftRecord = { payload?: { values?: { image_url?: unknown } } };
    const transaction = database.transaction(["formDrafts"], "readonly");
    const drafts = await new Promise<DraftRecord[]>((resolve, reject) => {
      const request = transaction.objectStore("formDrafts").getAll();
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
    database.close();
    return drafts
      .map((draft) => draft?.payload?.values?.image_url)
      .filter((path): path is string => typeof path === "string" && path.length > 0);
  });
}

async function readProducts(page: Page) {
  return page.evaluate(async () => {
    const database = await new Promise<IDBDatabase>((resolve, reject) => {
      const request = indexedDB.open("tanzim-db-v2");
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
    type ProductRecord = { id: number; custom_label: string | null; image_url: string | null };
    const transaction = database.transaction(["inventoryItems"], "readonly");
    const items = await new Promise<ProductRecord[]>((resolve, reject) => {
      const request = transaction.objectStore("inventoryItems").getAll();
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
    database.close();
    return items.map((product) => ({
      id: product.id as number,
      custom_label: product.custom_label as string | null,
      image_url: product.image_url as string | null,
    }));
  });
}

async function waitForStagedDraftImage(page: Page) {
  const input = page.locator('input[type="file"]');
  await input.setInputFiles({ name: "عکس محصول.png", mimeType: "image/png", buffer: png });

  await expect.poll(async () => (await opfsFiles(page)).length).toBe(1);
  const [name] = await opfsFiles(page);
  const localPath = `local://${name}`;
  await expect(page.locator('img[alt="تصویر محصول"]')).toHaveAttribute("src", /^blob:/);
  await expect.poll(async () => (await draftImagePaths(page)).includes(localPath)).toBe(true);
  return { name, localPath };
}

test("create draft keeps its staged image across reload and saves it", async ({ page }) => {
  await seedProductUser(page);
  await seedProduct(page);
  await page.goto("/inventory/add");
  const nameInput = page.locator('input[name="custom_label"]');
  await nameInput.fill("محصول پیش‌نویس");

  const { name, localPath } = await waitForStagedDraftImage(page);
  await expect.poll(() =>
    page.locator('input[type="file"]').evaluate((input) => (input as HTMLInputElement).value),
  ).toBe("");
  await page.reload();

  await expect(page.locator("[data-sonner-toast]").filter({ hasText: "اطلاعات ثبت‌نشده بازیابی شد" })).toBeVisible();
  await expect(nameInput).toHaveValue("محصول پیش‌نویس");
  await expect(page.locator('img[alt="تصویر محصول"]')).toHaveAttribute("src", /^blob:/);
  expect(await opfsFiles(page)).toEqual([name]);

  await page.getByRole("button", { name: "ثبت محصول" }).click();
  await page.waitForURL(/\/inventory\/list$/);

  const saved = (await readProducts(page)).find((product) => product.custom_label === "محصول پیش‌نویس");
  expect(saved?.image_url).toBe(localPath);
  expect(await opfsFiles(page)).toEqual([name]);
});

test("edit clears a legacy draft and never restores or persists unsaved edits and images", async ({ page }) => {
  await seedProductUser(page);
  await seedProduct(page);
  await page.evaluate(async () => {
    const database = await new Promise<IDBDatabase>((resolve, reject) => {
      const request = indexedDB.open("tanzim-db-v2");
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
    const transaction = database.transaction(["formDrafts"], "readwrite");
    transaction.objectStore("formDrafts").put({
      draftKey: "7111:7111:product_edit:8101",
      userId: 7111, storeId: 7111, formType: "product_edit", recordId: "8101",
      schemaVersion: 1,
      payload: {
        values: {
          id: 8101, custom_label: "ویرایش ذخیره‌نشده قدیمی",
          image_url: "local://legacy-edit.webp",
        },
        displaySalePrice: "", displayPurchasePrice: "", pendingBarcodes: [], activeTab: "main",
      },
      updatedAt: Date.now(),
    });
    await new Promise<void>((resolve, reject) => {
      transaction.oncomplete = () => resolve();
      transaction.onerror = () => reject(transaction.error);
    });
    database.close();
  });

  await page.goto("/inventory/edit?id=8101");
  const name = page.locator('input[name="custom_label"]');
  await expect(name).toHaveValue("کالای آزمایشی");
  await expect(page.locator('img[alt="تصویر محصول"]')).toHaveCount(0);
  await expect(page.getByText("اطلاعات ثبت‌نشده بازیابی شد", { exact: true })).toHaveCount(0);
  await expect.poll(() => draftKeys(page)).toEqual([]);

  await name.fill("ویرایش ثبت‌نشده");
  const input = page.locator('input[type="file"]');
  await input.setInputFiles({ name: "عکس محصول.png", mimeType: "image/png", buffer: png });
  await expect(page.locator('img[alt="تصویر محصول"]')).toHaveAttribute("src", /^blob:/);
  expect(await opfsFiles(page)).toHaveLength(1);
  await page.waitForTimeout(500);
  expect(await draftKeys(page)).toEqual([]);

  await page.reload();
  await expect(name).toHaveValue("کالای آزمایشی");
  await expect(page.locator('img[alt="تصویر محصول"]')).toHaveCount(0);
  await expect(page.getByText("انتخاب تصویر", { exact: true })).toBeVisible();
  await expect(page.getByText("اطلاعات ثبت‌نشده بازیابی شد", { exact: true })).toHaveCount(0);
  await expect.poll(async () => (await opfsFiles(page)).length).toBe(0);
});

test("restored draft with a missing image clears it and still submits", async ({ page }) => {
  await seedProductUser(page);
  await seedProduct(page);
  await page.goto("/inventory/add");
  await page.locator('input[name="custom_label"]').fill("پیش‌نویس بدون تصویر");

  const { name } = await waitForStagedDraftImage(page);
  await removeOpfsFile(page, name);
  expect(await opfsFiles(page)).toEqual([]);

  await page.reload();
  await expect(page.locator("[data-sonner-toast]").filter({ hasText: "اطلاعات ثبت‌نشده بازیابی شد" })).toBeVisible();
  await expect(page.locator("[data-sonner-toast]").filter({
    hasText: "تصویر ذخیره‌شده در پیش‌نویس در دسترس نیست؛ لطفاً تصویر محصول را دوباره انتخاب کنید.",
  })).toBeVisible();
  await expect(page.getByText("انتخاب تصویر", { exact: true })).toBeVisible();
  await expect(page.locator('img[alt="تصویر محصول"]')).toHaveCount(0);

  await page.getByRole("button", { name: "ثبت محصول" }).click();
  await page.waitForURL(/\/inventory\/list$/);

  const saved = (await readProducts(page)).find((product) => product.custom_label === "پیش‌نویس بدون تصویر");
  expect(saved?.image_url).toBeNull();
});

test("submitting waits while the selected image is still processing", async ({ page }) => {
  await seedProductUser(page);
  await seedProduct(page);
  await page.goto("/inventory/add");
  await page.locator('input[name="custom_label"]').fill("محصول عجله‌ای");
  await page.evaluate(() => {
    const original = window.createImageBitmap.bind(window);
    Object.defineProperty(window, "createImageBitmap", {
      configurable: true,
      value: async (image: ImageBitmapSource, options?: ImageBitmapOptions) => {
        await new Promise((resolve) => setTimeout(resolve, 1200));
        return original(image, options);
      },
    });
  });

  const input = page.locator('input[type="file"]');
  await input.setInputFiles({ name: "عکس محصول.png", mimeType: "image/png", buffer: png });

  const submit = page.getByRole("button", { name: "ثبت محصول" });
  await expect(submit).toBeDisabled();
  await page.locator("form").evaluate((form) => (form as HTMLFormElement).requestSubmit());
  await expect(page).toHaveURL(/\/inventory\/add$/);

  await expect(submit).toBeEnabled();
  const [name] = await opfsFiles(page);
  await submit.click();
  await page.waitForURL(/\/inventory\/list$/);

  const saved = (await readProducts(page)).find((product) => product.custom_label === "محصول عجله‌ای");
  expect(saved?.image_url).toBe(`local://${name}`);
});

test("an oversized product image is rejected without reloading the form", async ({ page }) => {
  await seedProductUser(page);
  await seedProduct(page);
  await page.goto("/inventory/add");
  await page.locator('input[name="custom_label"]').fill("محصول با تصویر بزرگ");
  await page.evaluate(() => {
    (window as typeof window & { __imageFormLifetime?: string }).__imageFormLifetime = "alive";
  });

  await page.locator('input[type="file"]').setInputFiles({
    name: "large-camera-photo.jpg",
    mimeType: "image/jpeg",
    buffer: Buffer.alloc(13 * 1024 * 1024),
  });

  await expect(page.locator("[data-sonner-toast]").filter({
    hasText: /12|۱۲/,
  })).toBeVisible();
  await expect(page).toHaveURL(/\/inventory\/add$/);
  await expect(page.locator('input[name="custom_label"]')).toHaveValue("محصول با تصویر بزرگ");
  expect(await page.evaluate(() =>
    (window as typeof window & { __imageFormLifetime?: string }).__imageFormLifetime,
  )).toBe("alive");
  expect(await opfsFiles(page)).toEqual([]);
});

async function gotoWithStartupVerification(page: Page, path: string) {
  const startupMe = page.waitForResponse((response) =>
    new URL(response.url()).pathname === "/api/auth/me" && response.status() === 200,
  );
  const startupPlans = page.waitForResponse((response) =>
    new URL(response.url()).pathname === "/api/plans/current" && response.status() === 200,
  );
  await page.goto(path);
  await Promise.all([startupMe, startupPlans]);
}

async function waitForFocusVerification(page: Page) {
  const focusMe = page.waitForResponse((response) =>
    new URL(response.url()).pathname === "/api/auth/me" && response.status() === 200,
  );
  const focusPlans = page.waitForResponse((response) =>
    new URL(response.url()).pathname === "/api/plans/current" && response.status() === 200,
  );
  await page.evaluate(() => window.dispatchEvent(new Event("focus")));
  await Promise.all([focusMe, focusPlans]);
}

async function markFormAlive(page: Page) {
  await page.locator("form").evaluate((form) => {
    (form as HTMLFormElement).dataset.focusMarker = "alive";
    (window as typeof window & { __productFormAlive?: string }).__productFormAlive = "alive";
  });
}

async function expectSameFormAlive(page: Page, form: "edit" | "create") {
  await expect.poll(async () =>
    page.locator("form").evaluate((element) =>
      (element as HTMLFormElement).dataset.focusMarker ?? null,
    ),
  ).toBe("alive");
  expect(await page.evaluate(() =>
    (window as typeof window & { __productFormAlive?: string }).__productFormAlive,
  )).toBe("alive");
  await expect(page.locator('img[alt="تصویر محصول"]')).toHaveAttribute("src", /^blob:/);
  await expect(page.getByRole("button", { name: form === "edit" ? "ثبت تغییرات" : "ثبت محصول" })).toBeVisible();
}

test("online focus after image selection keeps the edit form mounted and unreset", async ({ page }) => {
  await seedProductUser(page, { offline: false });
  await seedProduct(page);
  await gotoWithStartupVerification(page, "/inventory/edit?id=8101");

  const name = page.locator('input[name="custom_label"]');
  await expect(name).toHaveValue("کالای آزمایشی");
  await name.fill("کالای تغییر یافته");
  await markFormAlive(page);
  await page.locator('input[type="file"]').setInputFiles({
    name: "عکس محصول.png",
    mimeType: "image/png",
    buffer: png,
  });
  await expect(page.locator('img[alt="تصویر محصول"]')).toHaveAttribute("src", /^blob:/);

  await waitForFocusVerification(page);
  await expectSameFormAlive(page, "edit");
  await expect(name).toHaveValue("کالای تغییر یافته");
});

test("online focus after image selection keeps the create form mounted and unreset", async ({ page }) => {
  await seedProductUser(page, { offline: false });
  await seedProduct(page);
  await gotoWithStartupVerification(page, "/inventory/add");

  const name = page.locator('input[name="custom_label"]');
  await name.fill("محصول پیش‌نویس");
  await markFormAlive(page);
  await page.locator('input[type="file"]').setInputFiles({
    name: "عکس محصول.png",
    mimeType: "image/png",
    buffer: png,
  });
  await expect(page.locator('img[alt="تصویر محصول"]')).toHaveAttribute("src", /^blob:/);

  await waitForFocusVerification(page);
  await expectSameFormAlive(page, "create");
  await expect(name).toHaveValue("محصول پیش‌نویس");
});
