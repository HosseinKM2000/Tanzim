import { expect, test, type Page, type Route } from "@playwright/test";

const now = new Date().toISOString();
const owner = {
  id: 8601, first_name: "مالک", last_name: "آزمایشی", username: "invoice-owner",
  email: null, phone: "09120008601", industry_id: 1, plan: "free", is_active: true,
  is_admin: false, role: "USER", is_system_admin: false, is_store_owner: true,
  store_id: 9601, membership_id: 10601, store_operating_mode: "solo", store_policy_version: 1,
  subscription_started_at: null, subscription_expires_at: null, created_at: now,
};

async function json(route: Route, body: unknown, status = 200) { await route.fulfill({ status, contentType: "application/json", body: JSON.stringify(body) }); }

async function storedInvoiceCount(page: Page) {
  return page.evaluate(async () => {
    const request = indexedDB.open("tanzim-db-v2");
    const database = await new Promise<IDBDatabase>((resolve, reject) => {
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
    if (!database.objectStoreNames.contains("invoices")) { database.close(); return -1; }
    const count = await new Promise<number>((resolve, reject) => {
      const countRequest = database.transaction("invoices", "readonly").objectStore("invoices").count();
      countRequest.onsuccess = () => resolve(countRequest.result);
      countRequest.onerror = () => reject(countRequest.error);
    });
    database.close();
    return count;
  });
}

async function localState(page: Page) {
  return page.evaluate(async () => {
    const request = indexedDB.open("tanzim-db-v2");
    const database = await new Promise<IDBDatabase>((resolve, reject) => {
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
    const read = (store: string) => new Promise<Array<Record<string, unknown>>>((resolve, reject) => {
      const value = database.transaction(store).objectStore(store).getAll();
      value.onsuccess = () => resolve(value.result as Array<Record<string, unknown>>);
      value.onerror = () => reject(value.error);
    });
    const [products, invoices, syncQueue] = await Promise.all([read("inventoryItems"), read("invoices"), read("syncQueue")]);
    database.close();
    return { products, invoices, syncQueue };
  });
}

type MockInvoiceLine = {
  id?: number;
  product_id: number | null;
  product_name: string;
  quantity: number;
  unit: string;
  pack_size: number | null;
  base_quantity: number;
  unit_price: number | null;
  line_total: number | null;
  before_quantity: number;
  after_quantity: number;
  returned_base_quantity?: number;
};
type MockReturnLine = {
  id: number;
  invoice_line_id?: number;
  product_id: number;
  product_name: string;
  quantity: number;
  before_quantity: number;
  after_quantity: number;
  delta: number;
};
type MockInvoiceReturn = {
  id: number;
  invoice_id: number;
  operation_id: string;
  document_code: string;
  kind: "partial" | "full";
  status: "applied";
  reason: string;
  note: string | null;
  actor_user_id: number;
  actor_membership_id: number | null;
  client_occurred_at: string | null;
  created_at: string | null;
  lines: MockReturnLine[];
};
type MockInvoice = {
  id: number;
  invoice_type: "purchase" | "sale";
  title: string;
  counterparty?: string | null;
  counterparty_id?: number | null;
  status: string;
  inventory_effect?: string;
  total_amount: number | null;
  invoice_date?: string | null;
  invoice_number?: string | null;
  document_code?: string | null;
  actor_user_id: number;
  actor_membership_id: number | null;
  post_operation_id: string;
  cancel_operation_id?: string | null;
  posted_at: string;
  cancelled_at?: string | null;
  lines: MockInvoiceLine[];
  returns?: MockInvoiceReturn[];
};
type MockSyncOperation = {
  operation_id: string;
  entity: string;
  entity_id: number;
  operation: string;
  payload?: Record<string, unknown>;
};
type MockSyncResult = {
  operation_id: string;
  status: "applied" | "conflict" | "fatal_error";
  entity_id: number;
  record: unknown;
  error: string | null;
};

/** Mirrors the backend projection for legacy invoices stored before explicit inventory effects existed. */
function normalizeMockInvoice(raw: unknown): MockInvoice {
  const source = JSON.parse(JSON.stringify(raw)) as MockInvoice;
  const legacyCancelled = source.status === "cancelled" && !source.inventory_effect;
  const lines = (source.lines ?? []).map((line) => ({
    ...line,
    returned_base_quantity: typeof line.returned_base_quantity === "number"
      ? line.returned_base_quantity
      : legacyCancelled ? line.base_quantity : 0,
  }));
  let inventoryEffect = source.inventory_effect;
  if (!inventoryEffect) {
    if (["draft", "archived", "proforma", "conflict", "rejected"].includes(source.status)) inventoryEffect = "not_applied";
    else {
      const total = lines.reduce((sum, line) => sum + line.base_quantity, 0);
      const returned = lines.reduce((sum, line) => sum + (line.returned_base_quantity ?? 0), 0);
      inventoryEffect = returned <= 0 ? "applied" : returned >= total ? "fully_reversed" : "partially_reversed";
    }
  }
  return { ...source, inventory_effect: inventoryEffect, lines, returns: Array.isArray(source.returns) ? source.returns : [] };
}

function parseMockOperations(body: string): MockSyncOperation[] {
  const start = body.indexOf('{"operations"');
  const end = start >= 0 ? body.indexOf("\n--", start) : -1;
  if (start >= 0) {
    try {
      const parsed = JSON.parse(body.slice(start, end > start ? end : undefined).trim()) as { operations?: MockSyncOperation[] };
      if (Array.isArray(parsed.operations) && parsed.operations.length) return parsed.operations;
    } catch { /* fall back to the legacy single-operation extraction */ }
  }
  const operationId = /"operation_id":"([^"]+)/.exec(body)?.[1] ?? "mock-operation";
  return [{ operation_id: operationId, entity: "unknown", entity_id: 1, operation: "UPDATE", payload: {} }];
}

function applyMockOperation(states: MockInvoice[], stock: Map<number, number>, operation: MockSyncOperation): MockSyncResult {
  const base = { operation_id: operation.operation_id, entity_id: operation.entity_id };
  if (operation.entity !== "invoice") return { ...base, status: "applied", record: null, error: null };
  const payload = operation.payload ?? {};
  const invoiceIndex = states.findIndex((item) => item.id === operation.entity_id);
  const invoice = invoiceIndex >= 0 ? states[invoiceIndex] : undefined;
  if (operation.operation === "CREATE") {
    if (invoice) return { ...base, status: "applied", record: { invoice, products: [], return: null }, error: null };
    const invoiceType: "purchase" | "sale" = payload.invoice_type === "purchase" ? "purchase" : "sale";
    const rawLines = Array.isArray(payload.lines) ? payload.lines : [];
    const lines: MockInvoiceLine[] = rawLines.map((rawLine, index) => {
      const line = (rawLine ?? {}) as Record<string, unknown>;
      const productId = typeof line.product_id === "number" ? line.product_id : null;
      const quantity = typeof line.quantity === "number" ? line.quantity : 0;
      const packSize = typeof line.pack_size === "number" ? line.pack_size : null;
      const unitPrice = typeof line.unit_price === "number" ? line.unit_price : 0;
      const baseQuantity = quantity * (packSize ?? 1);
      const before = productId != null ? stock.get(productId) ?? 0 : 0;
      const after = before + (invoiceType === "purchase" ? baseQuantity : -baseQuantity);
      if (productId != null) stock.set(productId, after);
      return {
        id: operation.entity_id * 10 + index,
        product_id: productId,
        product_name: typeof line.product_name === "string" && line.product_name.trim() ? line.product_name.trim() : `#${productId ?? 0}`,
        quantity,
        unit: line.unit === "pack" ? "بسته" : "عدد",
        pack_size: packSize,
        base_quantity: baseQuantity,
        unit_price: unitPrice,
        line_total: quantity * unitPrice,
        before_quantity: before,
        after_quantity: after,
        returned_base_quantity: 0,
      };
    });
    const created: MockInvoice = {
      id: operation.entity_id,
      invoice_type: invoiceType,
      title: typeof payload.title === "string" ? payload.title : "",
      counterparty_id: typeof payload.counterparty_id === "number" ? payload.counterparty_id : null,
      counterparty: typeof payload.counterparty === "string" ? payload.counterparty : null,
      status: "posted",
      inventory_effect: "applied",
      total_amount: lines.reduce((sum, line) => sum + (line.line_total ?? 0), 0),
      invoice_date: typeof payload.invoice_date === "string" ? payload.invoice_date : null,
      invoice_number: typeof payload.invoice_number === "string" ? payload.invoice_number : null,
      document_code: typeof payload.document_code === "string" ? payload.document_code : null,
      actor_user_id: owner.id,
      actor_membership_id: owner.membership_id,
      post_operation_id: operation.operation_id,
      cancel_operation_id: null,
      posted_at: now,
      cancelled_at: null,
      lines,
      returns: [],
    };
    states.push(created);
    return { ...base, status: "applied", record: { invoice: created, products: [], return: null }, error: null };
  }
  if (operation.operation !== "UPDATE") return { ...base, status: "fatal_error", record: null, error: "INVOICE_OPERATION_INVALID" };
  const mode = payload.action === "return" ? "return" : payload.action === "cancel" ? "cancel" : null;
  if (!mode) return { ...base, status: "fatal_error", record: null, error: "INVOICE_OPERATION_INVALID" };
  if (!invoice) return { ...base, status: "fatal_error", record: null, error: "INVOICE_NOT_FOUND" };
  const returns = invoice.returns ?? [];
  const existing = returns.find((item) => item.operation_id === operation.operation_id);
  if (existing) return { ...base, status: "applied", record: { invoice, products: [], return: existing }, error: null };

  const reason = typeof payload.reason === "string" && payload.reason.trim()
    ? payload.reason.trim()
    : mode === "cancel" ? "لغو کامل فاکتور" : "";
  if (!reason) return { ...base, status: "fatal_error", record: null, error: "INVOICE_RETURN_REASON_REQUIRED" };
  const note = typeof payload.note === "string" && payload.note.trim() ? payload.note.trim() : null;

  if (invoice.status === "cancelled" || invoice.inventory_effect === "fully_reversed") {
    if (mode === "cancel") return { ...base, status: "applied", record: { invoice, products: [], return: null }, error: null };
    return { ...base, status: "conflict", record: null, error: "INVOICE_RETURN_QUANTITY_EXCEEDED" };
  }

  const requested = new Map<number, number>();
  if (mode === "cancel") {
    for (const line of invoice.lines) {
      if (line.product_id == null) continue;
      const remaining = Math.max(0, line.base_quantity - (line.returned_base_quantity ?? 0));
      if (remaining > 0) requested.set(line.product_id, remaining);
    }
  } else {
    const items = Array.isArray(payload.items) ? payload.items : [];
    if (!items.length) return { ...base, status: "fatal_error", record: null, error: "INVOICE_RETURN_ITEMS_INVALID" };
    for (const rawItem of items) {
      const item = (rawItem ?? {}) as Record<string, unknown>;
      const productId = item.product_id;
      const quantity = item.base_quantity;
      if (typeof productId !== "number" || !Number.isInteger(productId)
        || typeof quantity !== "number" || !Number.isInteger(quantity) || quantity <= 0
        || requested.has(productId)) {
        return { ...base, status: "fatal_error", record: null, error: "INVOICE_RETURN_ITEMS_INVALID" };
      }
      requested.set(productId, quantity);
    }
  }
  for (const [productId, quantity] of requested) {
    const line = invoice.lines.find((item) => item.product_id === productId);
    if (!line) return { ...base, status: "fatal_error", record: null, error: "INVOICE_RETURN_ITEMS_INVALID" };
    if (quantity > line.base_quantity - (line.returned_base_quantity ?? 0)) {
      return { ...base, status: "conflict", record: null, error: "INVOICE_RETURN_QUANTITY_EXCEEDED" };
    }
  }
  const isFull = invoice.lines.every((line) => (line.returned_base_quantity ?? 0)
    + (line.product_id != null ? requested.get(line.product_id) ?? 0 : 0) === line.base_quantity);
  const returnLines: MockReturnLine[] = [...requested.entries()].sort((first, second) => first[0] - second[0]).map(([productId, quantity], index) => {
    const line = invoice.lines.find((item) => item.product_id === productId)!;
    const before = stock.get(productId) ?? 0;
    const delta = invoice.invoice_type === "purchase" ? -quantity : quantity;
    stock.set(productId, before + delta);
    return {
      id: invoice.id * 100 + returns.length * 10 + index,
      invoice_line_id: line.id,
      product_id: productId,
      product_name: line.product_name,
      quantity,
      before_quantity: before,
      after_quantity: before + delta,
      delta,
    };
  });
  const document: MockInvoiceReturn = {
    id: invoice.id * 100 + returns.length + 1,
    invoice_id: invoice.id,
    operation_id: operation.operation_id,
    document_code: `RTN-${invoice.id}-${returns.length + 1}`,
    kind: isFull ? "full" : "partial",
    status: "applied",
    reason,
    note,
    actor_user_id: owner.id,
    actor_membership_id: owner.membership_id,
    client_occurred_at: now,
    created_at: now,
    lines: returnLines,
  };
  const updatedLines = invoice.lines.map((line) => {
    const quantity = line.product_id != null ? requested.get(line.product_id) ?? 0 : 0;
    return quantity ? { ...line, returned_base_quantity: (line.returned_base_quantity ?? 0) + quantity } : line;
  });
  const next: MockInvoice = {
    ...invoice,
    lines: updatedLines,
    returns: [...returns, document],
    inventory_effect: isFull ? "fully_reversed" : "partially_reversed",
    status: isFull ? "cancelled" : "posted",
    cancel_operation_id: isFull ? operation.operation_id : invoice.cancel_operation_id ?? null,
    cancelled_at: isFull ? now : invoice.cancelled_at ?? null,
  };
  states[invoiceIndex] = next;
  return { ...base, status: "applied", record: { invoice: next, products: [], return: document }, error: null };
}

async function seed(page: Page, serverInvoices: unknown[] = [], paid = true, productLabel = "کالای تست", withSecondProduct = false, firstPackSize: number | null = null, localInvoices: unknown[] = []) {
  await page.addInitScript(({ user, captured, hasInvoiceAccess }) => {
    localStorage.setItem("access_token", JSON.stringify("invoice-layout-token"));
    localStorage.setItem("inventory-last-user", JSON.stringify(user));
    localStorage.setItem(`inventory-entitlement-v2:${user.id}:${user.store_id}`, JSON.stringify({
      user_id: user.id, store_id: user.store_id, plan: "free", label: "Synthetic invoices",
      status: "active", account_status: "active", started_at: null, expires_at: null,
      server_time: captured, synced_at: captured, verified_at: captured,
      captured_at_ms: Date.now(), last_observed_at_ms: Date.now(),
      capabilities: { "inventory.read": true, "inventory.write": true, "barcode.lookup": true, "sync": true, "invoices.purchase": hasInvoiceAccess, "invoices.sale": hasInvoiceAccess },
      limits: { inventory_items: null },
    }));
  }, { user: owner, captured: now, hasInvoiceAccess: paid });
  const invoiceStates = serverInvoices.map(normalizeMockInvoice);
  const mockStock = new Map<number, number>([[501, 5], [502, 4]]);
  await page.route(url => url.pathname.startsWith("/api/"), async (route) => {
    const path = new URL(route.request().url()).pathname;
    if (path === "/api/health") return json(route, { status: "ok", database: "connected" });
    if (path === "/api/auth/me") return json(route, owner);
    if (path === "/api/plans/current") return json(route, {
      user_id: owner.id, store_id: owner.store_id, plan: "free", label: "Synthetic invoices",
      status: "active", account_status: "active", started_at: null, expires_at: null,
      server_time: now, synced_at: now,
      capabilities: { "inventory.read": true, "inventory.write": true, "barcode.lookup": true, "sync": true, "invoices.purchase": paid, "invoices.sale": paid }, limits: { inventory_items: null },
    });
    if (path === "/api/sync/changes") return json(route, { cursor: 0, changes: [] });
    if (path === "/api/invoices") return json(route, invoiceStates);
    if (path === "/api/counterparties") return json(route, [{ id: 41, kind: "person", name: "مشتری مصنوعی", phone: "09120000041", address: null, created_at: now, updated_at: now }]);
    if (path === "/api/sync/barcodes") return json(route, { items: [{
      id: 801, store_id: owner.store_id, product_id: 501, value: "6260000501", source: "manufacturer",
      symbology: "unknown", meaning: "unit", scan_quantity: 1, is_active: true, is_default: true,
      created_at: now, updated_at: now,
    }] });
    if (path === "/api/sync/batch") {
      const body = (await route.request().postDataBuffer())?.toString("utf8") ?? "";
      const results = parseMockOperations(body).map((operation) => applyMockOperation(invoiceStates, mockStock, operation));
      return json(route, { results, cursor: 0 });
    }
    return json(route, { detail: "Not Found" }, 404);
  });
  const invoicesLoaded = page.waitForResponse((response) =>
    new URL(response.url()).pathname === "/api/invoices" && response.status() === 200,
  );
  await page.goto("/tools/invoices");
  await (await invoicesLoaded).finished();
  await expect.poll(() => storedInvoiceCount(page)).toBe(serverInvoices.length);
  await page.evaluate(async ({ user, captured, productLabel, withSecondProduct, firstPackSize, localInvoices }) => {
    const request = indexedDB.open("tanzim-db-v2");
    const database = await new Promise<IDBDatabase>((resolve, reject) => { request.onsuccess = () => resolve(request.result); request.onerror = () => reject(request.error); });
    await new Promise<void>((resolve, reject) => {
      const transaction = database.transaction(["inventoryItems", "barcodes", "syncMetadata"], "readwrite");
      transaction.objectStore("inventoryItems").put({
        local_key: `${user.id}:${user.store_id}:501`, local_user_id: user.id, local_store_id: user.store_id,
        id: 501, catalog_product_id: 701, is_catalog_backed: false, category_id: null, label_ids: [], version: 1,
        quantity: 5, price: 900, sale_price: 900, purchase_price: 600, price_missing: false,
        custom_label: productLabel, note: null, low_stock_threshold: 1, low_stock_alert: true,
        is_hidden: false, image_url: null, deleted_at: null, status: "in_stock", created_at: captured, updated_at: captured,
        catalog_product: { id: 701, industry_id: 1, name: productLabel, description: null, brand: null, image_url: null, is_packaged: firstPackSize != null, pack_size: firstPackSize, created_at: captured },
      });
      if (withSecondProduct) {
        transaction.objectStore("inventoryItems").put({
          local_key: `${user.id}:${user.store_id}:502`, local_user_id: user.id, local_store_id: user.store_id,
          id: 502, catalog_product_id: 702, is_catalog_backed: false, category_id: null, label_ids: [], version: 1,
          quantity: 4, price: 1500, sale_price: 1500, purchase_price: 1000, price_missing: false,
          custom_label: "روغن تست", note: null, low_stock_threshold: 1, low_stock_alert: true,
          is_hidden: false, image_url: null, deleted_at: null, status: "in_stock", created_at: captured, updated_at: captured,
          catalog_product: { id: 702, industry_id: 1, name: "روغن تست", description: null, brand: null, image_url: null, is_packaged: false, pack_size: null, created_at: captured },
        });
      }
      transaction.objectStore("barcodes").put({
        local_key: `${user.id}:${user.store_id}:801`, local_user_id: user.id, local_store_id: user.store_id,
        store_id: user.store_id, id: 801, product_id: 501, value: "6260000501", source: "manufacturer",
        symbology: "unknown", meaning: "unit", scan_quantity: 1, is_active: true, is_default: true,
        created_at: captured, updated_at: captured,
      });
      transaction.objectStore("syncMetadata").put({
        key: `${user.id}:${user.store_id}:product-sync-initialized`, value: 1, updatedAt: Date.now(),
      });
      transaction.objectStore("syncMetadata").put({
        key: `${user.id}:${user.store_id}:product-sync-cursor`, value: 0, updatedAt: Date.now(),
      });
      transaction.oncomplete = () => resolve(); transaction.onerror = () => reject(transaction.error);
    });
    if (localInvoices.length) {
      await new Promise<void>((resolve, reject) => {
        const transaction = database.transaction("invoices", "readwrite");
        const store = transaction.objectStore("invoices");
        for (const invoice of localInvoices) {
          const value = invoice as { id: number };
          store.put({ ...value, local_key: `${user.id}:${user.store_id}:${value.id}`, local_user_id: user.id, local_store_id: user.store_id });
        }
        transaction.oncomplete = () => resolve(); transaction.onerror = () => reject(transaction.error);
      });
    }
    database.close();
  }, { user: owner, captured: now, productLabel, withSecondProduct, firstPackSize, localInvoices });
  await page.reload();
}

test("downgraded Free account keeps historical read-only evidence without paid actions", async ({ page }) => {
  await seed(page, [{
    id: 211, invoice_type: "sale", title: "فاکتور تاریخی", counterparty: null,
    status: "posted", total_amount: 100, actor_user_id: owner.id,
    actor_membership_id: owner.membership_id, post_operation_id: "historical-211",
    posted_at: now, lines: [{ product_id: 501, product_name: "کالای تاریخی", quantity: 1,
      unit: "عدد", pack_size: null, base_quantity: 1, unit_price: 100,
      line_total: 100, before_quantity: 2, after_quantity: 1 }],
  }], false);
  await expect(page.getByRole("heading", { name: "فاکتورهای تاریخی" })).toBeVisible();
  await expect(page.getByText("فاکتور تاریخی")).toBeVisible();
  await expect(page.getByRole("tab", { name: "ایجاد و ثبت فاکتور" })).toBeDisabled();
  await expect(page.getByRole("button", { name: "بررسی و ثبت نهایی" })).toHaveCount(0);
  await expect(page.getByRole("button", { name: "دریافت PDF" })).toHaveCount(0);
  await expect(page.getByRole("button", { name: "مدیریت مرجوعی و لغو" })).toHaveCount(0);
  await expect(page.getByRole("button", { name: "اصلاح فاکتور" })).toHaveCount(0);
  await expect(page.locator(".invoice-history-effect")).toHaveText("اثر موجودی: اعمال‌شده");
  expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(1);
});

test("invoice editor keeps the mobile card layout without horizontal overflow", async ({ page }) => {
  await page.setViewportSize({ width: 661, height: 941 });
  await seed(page);
  await page.evaluate(() => localStorage.setItem("inventory-appearance", "dark"));
  await page.reload();
  await expect(page.getByRole("button", { name: "ویرایش" })).toHaveAttribute("aria-pressed", "true");
  await expect(page.locator(".invoice-simple-empty")).toBeVisible();
  await expect(page.locator(".invoice-simple-empty").getByRole("button", { name: "افزودن محصول" })).toBeVisible();
  await expect(page.locator(".invoice-products-toolbar")).toBeVisible();
  await expect(page.getByRole("button", { name: "اسکن بارکد با دوربین" })).toContainText("اسکن بارکد");
  await expect(page.getByRole("button", { name: /اسکن عکس فاکتور/ })).toBeVisible();
  const toolbarActionStyles = await page.locator(".invoice-table-actions .rt-Button").evaluateAll((buttons) => buttons.map((button) => ({
    color: getComputedStyle(button).color,
    background: getComputedStyle(button).backgroundColor,
    border: getComputedStyle(button).borderColor,
  })));
  expect(toolbarActionStyles).toHaveLength(2);
  expect(toolbarActionStyles[0]).not.toEqual(toolbarActionStyles[1]);
  expect(toolbarActionStyles.every((style) => style.background !== "rgba(0, 0, 0, 0)" && style.border !== "rgba(0, 0, 0, 0)")).toBe(true);
  await page.getByRole("button", { name: "ویرایش" }).click();
  await expect(page.getByRole("button", { name: "نمایش ساده" })).toHaveAttribute("aria-pressed", "false");
  await expect(page.getByRole("button", { name: "اسکنر فعال" })).toBeHidden();
  await expect(page.getByRole("button", { name: "اسکن بارکد با دوربین" })).toBeVisible();
  await page.locator(".invoice-products-empty").getByRole("button", { name: "افزودن محصول" }).click();
  const mobilePicker = await page.getByRole("dialog", { name: "انتخاب محصولات" }).boundingBox();
  expect(mobilePicker).not.toBeNull();
  expect(mobilePicker!.width).toBeGreaterThanOrEqual(640);
  expect(mobilePicker!.height).toBeGreaterThanOrEqual(910);
  await page.getByRole("button", { name: "لغو", exact: true }).click();
  await page.locator(".invoice-products-empty").getByRole("button", { name: "افزودن محصول" }).click();
  await page.getByRole("option", { name: /کالای تست/ }).click();
  await page.getByRole("button", { name: "تأیید ۱ محصول" }).click();
  await page.evaluate(() => window.scrollTo(0, 0));
  const firstLine = page.locator("[data-invoice-line='0']");
  const summary = page.locator(".invoice-summary-card");
  await expect(firstLine).toBeVisible();
  await expect(summary).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(1);
  const geometry = await page.evaluate(() => {
    const products = document.querySelector<HTMLElement>(".invoice-products-panel")!;
    const summary = document.querySelector<HTMLElement>(".invoice-summary-card")!;
    const quantity = products.querySelector<HTMLElement>(".invoice-line-quantity")!;
    const unit = products.querySelector<HTMLElement>(".invoice-line-unit")!;
    const price = products.querySelector<HTMLElement>(".invoice-line-price")!;
    return { productsBottom: products.getBoundingClientRect().bottom, summaryTop: summary.getBoundingClientRect().top, quantityTop: quantity.getBoundingClientRect().top, unitTop: unit.getBoundingClientRect().top, priceTop: price.getBoundingClientRect().top };
  });
  expect(geometry.summaryTop).toBeGreaterThanOrEqual(geometry.productsBottom);
  expect(geometry.unitTop).toBeGreaterThan(geometry.quantityTop);
  expect(geometry.priceTop).toBeGreaterThan(geometry.unitTop);
  for (const width of [661, 355]) {
    await page.setViewportSize({ width, height: 941 });
    const totals = await summary.locator("dl").boundingBox();
    const submit = await summary.getByRole("button", { name: "بررسی و ثبت نهایی" }).boundingBox();
    expect(totals).not.toBeNull();
    expect(submit!.y).toBeGreaterThanOrEqual(totals!.y + totals!.height);
    expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(1);
    const stackedCard = await firstLine.evaluate((line) => {
      const box = (selector: string) => line.querySelector<HTMLElement>(selector)!.getBoundingClientRect();
      const media = box(".invoice-line-media");
      const index = box(".invoice-line-index");
      const product = box(".invoice-line-product");
      const description = box(".invoice-scan-review input");
      const priceInput = box(".invoice-price-control input");
      const total = box(".invoice-line-total");
      const remove = box(".invoice-line-delete");
      const toggle = box(".invoice-line-collapse");
      return {
        mediaMatchesFieldsWidth: Math.abs(media.width - product.width) <= 1 && Math.abs(media.left - product.left) <= 1 && Math.abs(media.right - product.right) <= 1,
        mediaCompactHeight: media.height <= 72 && media.height < media.width / 3,
        mediaAboveAllFields: media.bottom <= product.top + 1 && media.bottom <= box(".invoice-line-quantity-group").top + 1,
        indexBadgeOnImageTopRight: index.width < media.width / 3 && index.top >= media.top && index.bottom <= media.bottom
          && index.right <= media.right + 1 && media.right - index.right <= 16 && media.right - index.left < media.width / 2,
        collapseToggleOnImageTopLeft: toggle.width >= 26 && Math.abs(toggle.width - toggle.height) <= 1
          && toggle.top >= media.top && toggle.top - media.top <= 16 && toggle.left >= media.left && toggle.left - media.left <= 16
          && toggle.right < index.left + 1,
        descriptionFieldTaller: description.height >= 76 && description.height >= priceInput.height + 24,
        deleteFullWidthAtBottom: remove.top >= total.bottom - 1 && remove.bottom > total.bottom
          && Math.abs(remove.width - product.width) <= 1 && Math.abs(remove.left - product.left) <= 1 && remove.height >= 40,
      };
    });
    expect(stackedCard).toEqual({
      mediaMatchesFieldsWidth: true,
      mediaCompactHeight: true,
      mediaAboveAllFields: true,
      indexBadgeOnImageTopRight: true,
      collapseToggleOnImageTopLeft: true,
      descriptionFieldTaller: true,
      deleteFullWidthAtBottom: true,
    });
  }
  await page.getByLabel("تعداد ردیف 1").fill("2");
  await page.getByLabel("قیمت ردیف 1").fill("1225000");
  await page.getByRole("button", { name: "نمایش ساده" }).click();
  await expect(page.getByRole("button", { name: "ویرایش" })).toHaveAttribute("aria-pressed", "true");
  await expect(page.locator(".invoice-line")).toHaveCount(0);
  await expect(page.locator(".invoice-products-toolbar")).toBeVisible();
  await expect(page.locator(".invoice-simple-add").getByRole("button", { name: "افزودن محصول" })).toBeVisible();
  const simpleRow = page.locator(".invoice-simple-row[data-simple-line='0']");
  await expect(simpleRow).toBeVisible();
  const simpleCells = await simpleRow.evaluate((row) => Array.from(row.children).map((cell) => (cell.textContent ?? "").trim()));
  const asciiDigits = (value: string) => value.replace(/[۰-۹]/g, (digit) => String("۰۱۲۳۴۵۶۷۸۹".indexOf(digit))).replace(/٬/g, ",");
  expect(simpleCells).toHaveLength(4);
  expect(simpleCells[0]).toBe("کالای تست");
  expect(asciiDigits(simpleCells[1])).toMatch(/^2\s/);
  expect(asciiDigits(simpleCells[2])).toMatch(/^1,225,000\s/);
  expect(asciiDigits(simpleCells[3])).toMatch(/^2,450,000\s/);
  expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(1);
  await page.getByRole("button", { name: "ویرایش" }).click();
  await expect(firstLine).toBeVisible();
  await expect(page.getByLabel("قیمت ردیف 1")).toHaveValue("1,225,000");
  const expandedMobileHeight = await firstLine.evaluate((line) => line.getBoundingClientRect().height);
  await page.getByRole("button", { name: "کوچک‌کردن کارت ردیف 1" }).click();
  await expect(firstLine).toHaveAttribute("data-collapsed", "true");
  await expect(page.getByLabel("قیمت ردیف 1")).toHaveCount(0);
  await expect(firstLine.locator(".invoice-line-collapsed-name")).toHaveText("کالای تست");
  const collapsedMobile = await firstLine.evaluate((line) => {
    const box = line.getBoundingClientRect();
    const total = line.querySelector<HTMLElement>(".invoice-line-collapsed-total")!.getBoundingClientRect();
    const toggle = line.querySelector<HTMLElement>(".invoice-line-collapse")!.getBoundingClientRect();
    return {
      height: box.height,
      totalInside: total.width > 0 && total.left >= box.left && total.right <= box.right + 1,
      toggleInside: toggle.left >= box.left && toggle.right <= box.right + 1,
      totalText: line.querySelector<HTMLElement>(".invoice-line-collapsed-total")!.textContent ?? "",
    };
  });
  expect(collapsedMobile.height).toBeLessThan(expandedMobileHeight * 0.3);
  expect(collapsedMobile.totalInside).toBe(true);
  expect(collapsedMobile.toggleInside).toBe(true);
  expect(collapsedMobile.totalText.replace(/[۰-۹]/g, (digit) => String("۰۱۲۳۴۵۶۷۸۹".indexOf(digit))).replace(/٬/g, ",")).toMatch(/^2,450,000\s/);
  expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(1);
  await expect(page.getByRole("button", { name: "بزرگ‌کردن کارت ردیف 1" })).toHaveAttribute("aria-expanded", "false");
  await page.getByRole("button", { name: "بزرگ‌کردن کارت ردیف 1" }).click();
  await expect(page.getByLabel("قیمت ردیف 1")).toHaveValue("1,225,000");
  await expect(page.getByRole("button", { name: "کوچک‌کردن کارت ردیف 1" })).toHaveAttribute("aria-expanded", "true");
  expect(Math.abs((await firstLine.evaluate((line) => line.getBoundingClientRect().height)) - expandedMobileHeight)).toBeLessThanOrEqual(1);
  await page.getByLabel("قیمت ردیف 1").fill("900");
  const title = page.getByLabel("عنوان فاکتور");
  await title.fill("پیش‌نویس آزمایشی");
  await page.getByRole("tab", { name: "فاکتورهای ثبت‌شده" }).click();
  await expect(summary).toBeHidden();
  await expect(page.getByRole("heading", { name: "تاریخچه فاکتورها" })).toBeVisible();
  await page.getByRole("tab", { name: "ایجاد و ثبت فاکتور" }).click();
  await expect(title).toHaveValue("پیش‌نویس آزمایشی");
  await expect(page.getByRole("heading", { name: "تاریخچه فاکتورها" })).toBeHidden();
});

test("mobile invoice date picker is centered with full-width input and touch targets", async ({ page }) => {
  await page.setViewportSize({ width: 360, height: 740 });
  await seed(page);
  await page.locator("#invoice-date").click();
  const layout = await page.evaluate(() => {
    const picker = document.querySelector<HTMLElement>(".date-picker-popover")!.getBoundingClientRect();
    const field = document.querySelector<HTMLElement>(".invoice-date-field")!.getBoundingClientRect();
    const inputRoot = document.querySelector<HTMLElement>(".invoice-date-field .rt-TextFieldRoot")!.getBoundingClientRect();
    const trigger = document.querySelector<HTMLElement>(".date-picker-trigger-slot .rt-IconButton")!.getBoundingClientRect();
    const day = document.querySelector<HTMLElement>(".date-picker-day")!.getBoundingClientRect();
    return {
      horizontalCenterDelta: Math.abs(picker.left + picker.width / 2 - window.innerWidth / 2),
      verticalCenterDelta: Math.abs(picker.top + picker.height / 2 - window.innerHeight / 2),
      fieldWidthRatio: inputRoot.width / field.width,
      triggerWidth: trigger.width,
      triggerHeight: trigger.height,
      dayHeight: day.height,
      noHorizontalOverflow: document.documentElement.scrollWidth <= document.documentElement.clientWidth + 1,
    };
  });
  expect(layout.horizontalCenterDelta).toBeLessThanOrEqual(2);
  expect(layout.verticalCenterDelta).toBeLessThanOrEqual(2);
  expect(layout.fieldWidthRatio).toBeGreaterThanOrEqual(0.95);
  expect(layout.triggerWidth).toBeGreaterThanOrEqual(44);
  expect(layout.triggerHeight).toBeGreaterThanOrEqual(44);
  expect(layout.dayHeight).toBeGreaterThanOrEqual(40);
  expect(layout.noHorizontalOverflow).toBe(true);
});

test("invoice basics keeps the counterparty add button clear of the invoice date at wide layouts", async ({ page }) => {
  await page.setViewportSize({ width: 1384, height: 900 });
  await seed(page);
  await expect(page.locator(".invoice-counterparty-field .rt-Button")).toBeVisible();
  for (const width of [1384, 1199, 1100]) {
    await page.setViewportSize({ width, height: 900 });
    const layout = await page.evaluate(() => {
      const box = (selector: string) => document.querySelector<HTMLElement>(selector)!.getBoundingClientRect();
      const customer = box(".invoice-counterparty-field");
      const add = box(".invoice-counterparty-field .rt-Button");
      const date = box(".invoice-date-field");
      const pill = document.querySelector<HTMLElement>(".invoice-doc-code")!;
      return {
        addInsideCustomer: add.left >= customer.left - 1 && add.right <= customer.right + 1,
        addClearOfDate: add.left >= date.right - 1,
        docCodeFits: pill.scrollWidth <= pill.clientWidth,
        noOverflow: document.documentElement.scrollWidth - document.documentElement.clientWidth <= 1,
      };
    });
    expect(layout).toEqual({ addInsideCustomer: true, addClearOfDate: true, docCodeFits: true, noOverflow: true });
  }
});

test("invoice editor defaults to simple view and keeps add-product available in empty and populated states", async ({ page }, testInfo) => {
  const mobile = testInfo.project.name.includes("mobile");
  await page.setViewportSize({ width: mobile ? 390 : 1384, height: mobile ? 844 : 900 });
  await seed(page, [], true, "کالای تست", true);
  await expect(page.getByRole("button", { name: "ویرایش" })).toHaveAttribute("aria-pressed", "true");
  await expect(page.locator(".invoice-products-toolbar")).toBeVisible();
  await expect(page.locator(".invoice-line")).toHaveCount(0);
  const emptySimple = page.locator(".invoice-simple-empty");
  await expect(emptySimple).toBeVisible();
  await expect(emptySimple.getByRole("button", { name: "افزودن محصول" })).toBeEnabled();
  await emptySimple.getByRole("button", { name: "افزودن محصول" }).click();
  await page.getByRole("option", { name: /کالای تست/ }).click();
  await page.getByRole("button", { name: "تأیید ۱ محصول" }).click();
  await expect(page.locator(".invoice-simple-row[data-simple-line='0']")).toContainText("کالای تست");
  await expect(page.locator(".invoice-line")).toHaveCount(0);
  await expect(page.locator(".invoice-products-toolbar")).toBeVisible();
  await expect(page.locator(".invoice-count-desktop")).toContainText("۱ قلم کالا");
  const simpleAdd = page.locator(".invoice-simple-add").getByRole("button", { name: "افزودن محصول" });
  await expect(simpleAdd).toBeVisible();
  await expect(simpleAdd).toBeEnabled();
  await simpleAdd.click();
  await page.getByRole("option", { name: /روغن تست/ }).click();
  await page.getByRole("button", { name: "تأیید ۱ محصول" }).click();
  await expect(page.locator(".invoice-simple-row[data-simple-line='1']")).toContainText("روغن تست");
  await expect(page.locator(".invoice-simple-row[data-simple-line='0']")).toContainText("کالای تست");
  await expect(simpleAdd).toBeDisabled();
  await expect(page.getByRole("button", { name: "ویرایش" })).toHaveAttribute("aria-pressed", "true");
  await expect(page.locator(".invoice-line")).toHaveCount(0);
  await expect(page.locator(".invoice-products-toolbar")).toBeVisible();
  await expect(page.locator(".invoice-count-desktop")).toContainText("۲ قلم کالا");
  expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(1);
  expect(await page.locator(".invoice-simple-add").evaluate((element) => {
    const panel = element.closest(".invoice-products-panel")!.getBoundingClientRect();
    const action = element.getBoundingClientRect();
    const button = element.querySelector("button")!.getBoundingClientRect();
    return {
      insidePanel: button.left >= panel.left - 1 && button.right <= panel.right + 1,
      fullWidth: Math.abs(button.width - action.width) <= 1,
    };
  })).toEqual({ insidePanel: true, fullWidth: true });
  await page.getByRole("button", { name: "ویرایش" }).click();
  await expect(page.locator("[data-invoice-line]")).toHaveCount(2);
  await expect(page.getByRole("button", { name: "محصول ردیف 1", exact: true })).toContainText("کالای تست");
  await expect(page.getByRole("button", { name: "محصول ردیف 2", exact: true })).toContainText("روغن تست");
  await page.getByRole("button", { name: "نمایش ساده" }).click();
  await expect(page.locator(".invoice-simple-row[data-simple-line]")).toHaveCount(2);
  await expect(page.locator(".invoice-simple-add").getByRole("button", { name: "افزودن محصول" })).toBeVisible();
});

test("product image dialog follows light theme and shows the full product name without clipping", async ({ page }, testInfo) => {
  const longName = "باتری ۱۱ فوق‌العاده حرفه‌ای مدل جدید با بسته‌بندی ویژه و گارانتی طولانی برای آزمایش نمایش کامل نام محصول در مدال";
  const mobile = testInfo.project.name.includes("mobile");
  await page.setViewportSize({ width: mobile ? 390 : 1384, height: mobile ? 844 : 900 });
  await seed(page, [], true, longName);
  await page.evaluate(() => localStorage.setItem("inventory-appearance", "light"));
  await page.reload();
  await page.locator(".invoice-products-empty").getByRole("button", { name: "افزودن محصول" }).click();
  await page.getByRole("option").first().click();
  await page.getByRole("button", { name: "تأیید ۱ محصول" }).click();
  await expect(page.locator(".invoice-simple-row[data-simple-line='0']")).toBeVisible();
  await page.getByRole("button", { name: "ویرایش" }).click();
  await expect(page.locator("[data-invoice-line='0']")).toBeVisible();
  await page.locator(".invoice-line-media").first().click();
  const dialog = page.locator(".app-image-dialog");
  await expect(dialog).toBeVisible();
  await expect(dialog.getByRole("heading")).toContainText(longName);
  const lightDialog = await dialog.evaluate((element) => {
    const title = element.querySelector<HTMLElement>(".app-image-dialog-title-copy .rt-Heading")!;
    const header = element.querySelector<HTMLElement>(".app-image-dialog-header")!;
    const close = element.querySelector<HTMLElement>(".app-image-dialog-close")!;
    const dialogBox = element.getBoundingClientRect();
    const titleBox = title.getBoundingClientRect();
    const headerBox = header.getBoundingClientRect();
    const closeBox = close.getBoundingClientRect();
    const titleStyle = getComputedStyle(title);
    const probe = document.createElement("div");
    probe.style.backgroundColor = "var(--app-surface-raised)";
    element.appendChild(probe);
    const expectedBackground = getComputedStyle(probe).backgroundColor;
    probe.remove();
    return {
      backgroundMatchesTheme: getComputedStyle(element).backgroundColor === expectedBackground,
      lightBackground: getComputedStyle(element).backgroundColor === "rgb(255, 252, 255)",
      titleOverflowVisible: titleStyle.overflow === "visible",
      titleWraps: titleStyle.whiteSpace === "normal",
      titleNotClipped: title.scrollWidth <= title.clientWidth + 1 && title.scrollHeight <= title.clientHeight + 1,
      titleHeightValid: titleBox.height >= parseFloat(titleStyle.lineHeight) - 1,
      titleLineCount: Math.round(titleBox.height / parseFloat(titleStyle.lineHeight)),
      titleInsideHeader: titleBox.left >= headerBox.left - 1 && titleBox.right <= headerBox.right + 1 && titleBox.top >= headerBox.top - 1 && titleBox.bottom <= headerBox.bottom + 1,
      closeInsideDialog: closeBox.left >= dialogBox.left && closeBox.right <= dialogBox.right && closeBox.top >= dialogBox.top && closeBox.bottom <= dialogBox.bottom,
      dialogInsideViewport: dialogBox.left >= 0 && dialogBox.right <= window.innerWidth + 1 && dialogBox.top >= 0 && dialogBox.bottom <= window.innerHeight + 1,
      noHorizontalOverflow: element.scrollWidth <= element.clientWidth + 1 && document.documentElement.scrollWidth - document.documentElement.clientWidth <= 1,
    };
  });
  expect(lightDialog).toMatchObject({
    backgroundMatchesTheme: true,
    lightBackground: true,
    titleOverflowVisible: true,
    titleWraps: true,
    titleNotClipped: true,
    titleHeightValid: true,
    titleInsideHeader: true,
    closeInsideDialog: true,
    dialogInsideViewport: true,
    noHorizontalOverflow: true,
  });
  expect(lightDialog.titleLineCount).toBeGreaterThanOrEqual(mobile ? 2 : 1);
  await page.setViewportSize({ width: 390, height: 480 });
  await page.waitForTimeout(150);
  const shortViewport = await dialog.evaluate((element) => {
    const box = element.getBoundingClientRect();
    return {
      fitsViewport: box.top >= 0 && box.bottom <= window.innerHeight + 1,
      scrollable: getComputedStyle(element).overflowY === "auto",
      noHorizontalOverflow: element.scrollWidth <= element.clientWidth + 1,
    };
  });
  expect(shortViewport).toEqual({ fitsViewport: true, scrollable: true, noHorizontalOverflow: true });
});

test("invoice history follows the redesigned responsive card hierarchy", async ({ page }, testInfo) => {
  const mobile = testInfo.project.name.includes("mobile");
  await page.setViewportSize(mobile ? { width: 355, height: 750 } : { width: 1667, height: 869 });
  await seed(page, [
    { id: 701, invoice_type: "purchase", title: "سیستم سپهر", counterparty: "فروشگاه سپهر", status: "posted", total_amount: 13, actor_user_id: owner.id, actor_membership_id: owner.membership_id, post_operation_id: "history-701", posted_at: now, lines: [{ id: 1701, product_id: 501, product_name: "کالای تست", quantity: 3, unit: "عدد", pack_size: null, base_quantity: 3, unit_price: 13, line_total: 39, before_quantity: 2, after_quantity: 5, returned_base_quantity: 0 }] },
    { id: 702, invoice_type: "sale", title: "پیکسل", counterparty: "علی رضایی", status: "posted", total_amount: 210000, actor_user_id: owner.id, actor_membership_id: owner.membership_id, post_operation_id: "history-702", posted_at: now, lines: [{ id: 1702, product_id: 501, product_name: "کالای تست", quantity: 2, unit: "عدد", pack_size: null, base_quantity: 2, unit_price: 105000, line_total: 210000, before_quantity: 5, after_quantity: 3, returned_base_quantity: 0 }] },
  ]);
  await page.evaluate(() => localStorage.setItem("inventory-appearance", "dark"));
  await page.reload();
  await page.getByRole("tab", { name: "فاکتورهای ثبت‌شده" }).click();
  const history = page.locator(".invoice-history");
  await history.scrollIntoViewIfNeeded();
  await expect(history.getByRole("heading", { name: "تاریخچه فاکتورها" })).toBeVisible();
  await expect(history.locator(".invoice-history-card")).toHaveCount(2);
  await expect(history.getByText("تأییدشده", { exact: true })).toHaveCount(2);
  await expect(history.getByRole("button", { name: "دریافت PDF" }).first()).toBeVisible();
  await expect(history.getByRole("button", { name: "برگشت اقلام / لغو فاکتور" })).toHaveCount(0);
  await expect(history.locator(".invoice-history-manage")).toHaveCount(2);
  await expect(history.locator(".invoice-history-manage").first()).toContainText("مدیریت مرجوعی و لغو");
  await expect(history.locator(".invoice-history-effect")).toHaveCount(2);
  await expect(history.locator(".invoice-history-effect").first()).toHaveText("اثر موجودی: اعمال‌شده");
  await expect(history.locator(".invoice-history-card").first().getByRole("button", { name: "اصلاح فاکتور" })).toBeVisible();
  await expect(history.locator(".invoice-history-card [class*='trash']")).toHaveCount(0);
  const firstHistoryCard = history.locator(".invoice-history-card").first();
  await firstHistoryCard.scrollIntoViewIfNeeded();
  const actionRow = await firstHistoryCard.evaluate((card) => {
    const actions = card.querySelector<HTMLElement>(".invoice-history-actions")!;
    const link = card.querySelector<HTMLElement>(".invoice-history-link")!;
    const correct = card.querySelector<HTMLElement>(".invoice-history-correct")!;
    const area = actions.getBoundingClientRect();
    const linkBox = link.getBoundingClientRect();
    const correctBox = correct.getBoundingClientRect();
    return {
      pair: actions.dataset.linkPair,
      sameRow: Math.abs(linkBox.top - correctBox.top) <= 2 && linkBox.bottom > correctBox.top && correctBox.bottom > linkBox.top,
      insideActions: [linkBox, correctBox].every((box) => box.left >= area.left - 1 && box.right <= area.right + 1),
      noCardOverflow: card.scrollWidth <= card.clientWidth + 1,
      noRowOverflow: linkBox.width >= 80 && correctBox.width >= 80,
    };
  });
  expect(actionRow).toEqual({ pair: "true", sameRow: true, insideActions: true, noCardOverflow: true, noRowOverflow: true });
  await page.screenshot({ path: `test-results/invoice-history-actions-${testInfo.project.name}.png` });
  const sepehrCard = history.locator(".invoice-history-card", { hasText: "سیستم سپهر" });
  await sepehrCard.locator(".invoice-history-manage").click();
  const returnDialog = page.locator(".invoice-return-dialog");
  await expect(page.getByRole("dialog", { name: "مدیریت مرجوعی و لغو فاکتور" })).toBeVisible();
  await expect(returnDialog.locator(".invoice-return-title")).toBeFocused();
  await expect(returnDialog.locator(".invoice-return-summary")).toContainText("سیستم سپهر");
  await expect(returnDialog.locator(".invoice-return-summary .invoice-return-effect")).toHaveText("اثر موجودی: اعمال‌شده");
  await expect(returnDialog.locator("[data-choice='return']")).toContainText("مرجوعی تعدادی از اقلام");
  await expect(returnDialog.locator("[data-choice='cancel']")).toContainText("لغو کامل فاکتور");
  await expect(returnDialog.locator(".invoice-return-empty")).toContainText("هنوز سند مرجوعی یا لغوی");
  await returnDialog.locator("[data-choice='return']").click();
  await expect(page.getByRole("dialog", { name: "مرجوعی تعدادی از اقلام" })).toBeVisible();
  const headers = await returnDialog.locator(".invoice-return-table thead th").allTextContents();
  expect(headers.map((text) => text.trim())).toEqual(["نام کالا", "تعداد اصلی", "قبلاً مرجوع‌شده", "قابل مرجوع", "مرجوعی این مرحله"]);
  await expect(returnDialog.locator(".invoice-return-table tbody tr")).toHaveCount(1);
  await expect(returnDialog.locator(".invoice-return-stepper input").first()).toHaveValue("0");
  await expect(returnDialog.getByRole("button", { name: "ادامه و تأیید" })).toBeDisabled();
  await expect(returnDialog.getByRole("button", { name: "انتخاب همه مقادیر باقی‌مانده" })).toBeVisible();
  await expect(returnDialog.getByLabel("دلیل مرجوعی یا لغو")).toBeVisible();
  await returnDialog.getByRole("button", { name: "بازگشت" }).click();
  await returnDialog.getByRole("button", { name: "بستن", exact: true }).click();
  await expect(page.getByRole("dialog", { name: "مدیریت مرجوعی و لغو فاکتور" })).not.toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(1);
  const cards = await history.locator(".invoice-history-card").evaluateAll((items) => items.map((item) => item.getBoundingClientRect()));
  expect(cards[1].top).toBeGreaterThanOrEqual(cards[0].bottom);
});

test("invoice partial return follows the guided flow and updates stock and history atomically", async ({ page }, testInfo) => {
  const mobile = testInfo.project.name.includes("mobile");
  await page.setViewportSize(mobile ? { width: 390, height: 844 } : { width: 1384, height: 900 });
  await seed(page, [{
    id: 711, invoice_type: "sale", title: "فاکتور فروش تست", counterparty: "مشتری تست", status: "posted",
    inventory_effect: "applied", total_amount: 5400, actor_user_id: owner.id, actor_membership_id: owner.membership_id,
    post_operation_id: "sale-711", posted_at: now,
    lines: [
      { id: 7111, product_id: 501, product_name: "کالای تست", quantity: 3, unit: "عدد", pack_size: null, base_quantity: 3, unit_price: 900, line_total: 2700, before_quantity: 8, after_quantity: 5, returned_base_quantity: 0 },
      { id: 7112, product_id: 502, product_name: "روغن تست", quantity: 2, unit: "عدد", pack_size: null, base_quantity: 2, unit_price: 1350, line_total: 2700, before_quantity: 6, after_quantity: 4, returned_base_quantity: 0 },
    ],
  }], true, "کالای تست", true);
  await page.evaluate(() => localStorage.setItem("inventory-appearance", "dark"));
  await page.reload();
  await page.getByRole("tab", { name: "فاکتورهای ثبت‌شده" }).click();
  const card = page.locator(".invoice-history-card", { hasText: "فاکتور فروش تست" });
  await expect(card).toBeVisible();
  await expect(card.locator(".invoice-history-effect")).toHaveText("اثر موجودی: اعمال‌شده");
  await card.locator(".invoice-history-manage").click();
  const dialog = page.locator(".invoice-return-dialog");
  await expect(page.getByRole("dialog", { name: "مدیریت مرجوعی و لغو فاکتور" })).toBeVisible();
  const closeButtonLayout = (below: number) => dialog.evaluate((element, minWidth) => {
    const footer = element.querySelector<HTMLElement>(".invoice-return-footer-actions")!;
    const button = element.querySelector<HTMLElement>(".invoice-return-close-action")!;
    const footerBox = footer.getBoundingClientRect();
    const buttonBox = button.getBoundingClientRect();
    const style = getComputedStyle(button);
    const rgb = style.backgroundColor.match(/\d+(?:\.\d+)?/g)?.map(Number) ?? [0, 0, 0];
    return {
      centered: Math.abs((buttonBox.left + buttonBox.right) / 2 - (footerBox.left + footerBox.right) / 2) <= 2,
      wideEnough: buttonBox.width >= minWidth,
      redTone: rgb[0] > rgb[1] && rgb[0] > rgb[2],
      insideFooter: buttonBox.left >= footerBox.left - 1 && buttonBox.right <= footerBox.right + 1,
      minTarget: buttonBox.height >= 44 && buttonBox.width >= 44,
    };
  }, below);
  const mobileLayout = testInfo.project.name.includes("mobile");
  expect(await closeButtonLayout(mobileLayout ? 300 : 180)).toEqual({ centered: true, wideEnough: true, redTone: true, insideFooter: true, minTarget: true });
  await page.screenshot({ path: `test-results/invoice-return-summary-${testInfo.project.name}.png` });
  await dialog.locator("[data-choice='return']").click();
  await expect(page.getByRole("dialog", { name: "مرجوعی تعدادی از اقلام" })).toBeVisible();
  const line501 = dialog.locator(".invoice-return-table tbody tr[data-product-id='501']");
  const line502 = dialog.locator(".invoice-return-table tbody tr[data-product-id='502']");
  const input501 = dialog.getByLabel("مرجوعی این مرحله کالای تست");
  const input502 = dialog.getByLabel("مرجوعی این مرحله روغن تست");
  const next = dialog.locator(".invoice-return-next");
  await expect(line501).toBeVisible();
  await expect(line502).toBeVisible();
  await expect(input501).toHaveValue("0");
  await expect(input502).toHaveValue("0");
  await expect(next).toBeDisabled();
  await input501.press("ArrowUp");
  await expect(input501).toHaveValue("1");
  await input501.press("ArrowDown");
  await expect(input501).toHaveValue("0");
  await input501.fill("9");
  await expect(line501).toHaveAttribute("data-invalid", "true");
  await expect(line501.getByRole("alert")).toHaveText("حداکثر ۳ عدد قابل مرجوع است.");
  await expect(next).toBeDisabled();
  await input501.fill("0");
  await expect(line501.locator(".invoice-return-field-error")).toHaveCount(0);
  await dialog.getByRole("button", { name: "انتخاب همه مقادیر باقی‌مانده" }).click();
  await expect(input501).toHaveValue("3");
  await expect(input502).toHaveValue("2");
  await input501.click();
  expect(await input501.evaluate((input) => {
    const field = input as HTMLInputElement;
    return { selected: field.selectionStart === 0 && field.selectionEnd === field.value.length, cursor: getComputedStyle(field).cursor };
  })).toEqual({ selected: true, cursor: "text" });
  await page.keyboard.type("2");
  await expect(input501).toHaveValue("2");
  await dialog.getByRole("button", { name: "کاهش مرجوعی روغن تست" }).click();
  await dialog.getByRole("button", { name: "کاهش مرجوعی روغن تست" }).click();
  await expect(input502).toHaveValue("0");
  await expect(next).toBeDisabled();
  await dialog.getByLabel("دلیل مرجوعی یا لغو").fill("کالای معیوب");
  await dialog.getByLabel("یادداشت مرجوعی").fill("هماهنگی با مشتری");
  await expect(next).toBeEnabled();
  const layout = await dialog.evaluate((element) => {
    const box = element.getBoundingClientRect();
    const body = element.querySelector<HTMLElement>(".invoice-return-body")!;
    const tableWrap = element.querySelector<HTMLElement>(".invoice-return-table-wrap")!;
    const controls = Array.from(element.querySelectorAll<HTMLElement>(".invoice-return-stepper button, .invoice-return-stepper input, .invoice-return-select-all, .invoice-return-next"));
    const numberInputs = Array.from(element.querySelectorAll<HTMLElement>(".invoice-return-stepper input"));
    return {
      insideViewport: box.left >= -1 && box.right <= window.innerWidth + 1 && box.top >= -1 && box.bottom <= window.innerHeight + 1,
      dialogNoOverflow: element.scrollWidth <= element.clientWidth + 1,
      bodyNoOverflow: body.scrollWidth <= body.clientWidth + 1,
      tableNoOverflow: tableWrap.scrollWidth <= tableWrap.clientWidth + 1,
      tableNoVerticalClip: tableWrap.scrollHeight <= tableWrap.clientHeight + 1,
      documentNoOverflow: document.documentElement.scrollWidth - document.documentElement.clientWidth <= 1,
      minHeight: Math.min(...controls.map((control) => control.getBoundingClientRect().height)),
      minWidth: Math.min(...controls.map((control) => control.getBoundingClientRect().width)),
      inputMinWidth: Math.min(...numberInputs.map((input) => input.getBoundingClientRect().width)),
    };
  });
  expect(layout.insideViewport).toBe(true);
  expect(layout.dialogNoOverflow).toBe(true);
  expect(layout.bodyNoOverflow).toBe(true);
  expect(layout.tableNoOverflow).toBe(true);
  expect(layout.tableNoVerticalClip).toBe(true);
  expect(layout.documentNoOverflow).toBe(true);
  expect(layout.minHeight).toBeGreaterThanOrEqual(43.5);
  expect(layout.minWidth).toBeGreaterThanOrEqual(43.5);
  expect(layout.inputMinWidth).toBeGreaterThanOrEqual(80);
  await dialog.locator(".invoice-return-body").evaluate((element) => { element.scrollTop = 0; });
  await page.screenshot({ path: `test-results/invoice-return-partial-${testInfo.project.name}.png` });
  await next.click();
  await expect(page.getByRole("dialog", { name: "تأیید نهایی" })).toBeVisible();
  const kind = dialog.locator(".invoice-return-confirm-kind");
  await expect(kind).toContainText("مرجوعی جزئی");
  await expect(kind).toContainText("جزئی");
  await expect(kind).toContainText("افزایش موجودی");
  const confirmRow = dialog.locator(".invoice-return-confirm-row", { hasText: "کالای تست" });
  await expect(confirmRow).toBeVisible();
  await expect(confirmRow).toContainText("۲ عدد پایه");
  await expect(confirmRow).toContainText("۵ → ۷");
  await expect(confirmRow).toContainText("افزایش موجودی (۲)");
  const confirmCta = dialog.getByRole("button", { name: "تأیید مرجوعی ۱ قلم" });
  await expect(confirmCta).toBeEnabled();
  await page.screenshot({ path: `test-results/invoice-return-confirm-${testInfo.project.name}.png` });
  await confirmCta.click();
  const result = dialog.locator(".invoice-return-result");
  await expect(result).toContainText("سند مرجوعی با موفقیت ثبت شد", { timeout: 10000 });
  await expect(result).toHaveAttribute("data-status", "applied");
  await expect(result).toContainText("RTN-۷۱۱-۱");
  await expect(result).toContainText("نوع: مرجوعی جزئی · وضعیت: ثبت‌شده");
  expect(await closeButtonLayout(mobileLayout ? 300 : 180)).toEqual({ centered: true, wideEnough: true, redTone: true, insideFooter: true, minTarget: true });
  await page.screenshot({ path: `test-results/invoice-return-result-${testInfo.project.name}.png` });
  await dialog.getByRole("button", { name: "بستن", exact: true }).click();
  await expect(dialog).not.toBeVisible();
  await expect(card.locator(".invoice-history-effect")).toHaveText("اثر موجودی: مرجوعی جزئی");
  await expect(card.locator(".invoice-history-returns")).toContainText("۱ سند مرجوعی");
  await expect(card.locator(".invoice-history-returns")).not.toContainText("در انتظار");
  await expect(card.locator(".invoice-history-pending")).toHaveCount(0);
  const state = await localState(page);
  expect(state.products.find((item) => item.id === 501)).toMatchObject({ quantity: 7 });
  expect(state.products.find((item) => item.id === 502)).toMatchObject({ quantity: 4 });
  expect(state.invoices).toHaveLength(1);
  const stored = state.invoices[0] as { status: string; inventory_effect: string; lines: Array<{ product_id: number; returned_base_quantity?: number; base_quantity: number }>; returns: Array<Record<string, unknown>> };
  expect(stored).toMatchObject({ status: "accepted", inventory_effect: "partially_reversed" });
  expect(stored.lines.find((line) => line.product_id === 501)).toMatchObject({ returned_base_quantity: 2, base_quantity: 3 });
  expect(stored.lines.find((line) => line.product_id === 502)).toMatchObject({ returned_base_quantity: 0, base_quantity: 2 });
  expect(stored.returns).toHaveLength(1);
  expect(stored.returns[0]).toMatchObject({
    kind: "partial", status: "applied", reason: "کالای معیوب", note: "هماهنگی با مشتری", document_code: "RTN-711-1",
    actor_user_id: owner.id, actor_membership_id: owner.membership_id,
    lines: [expect.objectContaining({ product_id: 501, product_name: "کالای تست", quantity: 2, before_quantity: 5, after_quantity: 7, delta: 2 })],
  });
  expect(state.syncQueue).toHaveLength(0);

  await card.locator(".invoice-history-manage").click();
  await expect(dialog).toBeVisible();
  const historyItems = dialog.locator(".invoice-return-history-item");
  await expect(historyItems).toHaveCount(1);
  await expect(historyItems.first()).toContainText("RTN-۷۱۱-۱");
  await expect(historyItems.first()).toContainText("مرجوعی جزئی");
  await expect(historyItems.first()).toContainText("ثبت‌شده");
  await expect(historyItems.first()).toContainText("کالای معیوب");
  await expect(historyItems.first()).toContainText("هماهنگی با مشتری");
  await expect(dialog.locator(".invoice-return-summary-meta > div", { hasText: "قابل مرجوع" }).locator("dd")).toHaveText("۲ قلم");
  await dialog.locator("[data-choice='return']").click();
  await expect(page.getByRole("dialog", { name: "مرجوعی تعدادی از اقلام" })).toBeVisible();
  await expect(line501.locator("td[data-label='قبلاً مرجوع‌شده']")).toHaveText("۲ عدد پایه");
  await expect(line501.locator("td[data-label='قابل مرجوع']")).toHaveText("۱ عدد پایه");
  const plus501 = dialog.getByRole("button", { name: "افزایش مرجوعی کالای تست" });
  await expect(input501).toHaveValue("0");
  await plus501.click();
  await expect(input501).toHaveValue("1");
  await expect(plus501).toBeDisabled();
  await dialog.getByRole("button", { name: "بازگشت" }).click();
  await dialog.getByRole("button", { name: "بستن", exact: true }).click();
  await expect(dialog).not.toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(1);
});

test("full cancellation, local void and correction preview follow immutable return documents", async ({ page }, testInfo) => {
  const mobile = testInfo.project.name.includes("mobile");
  await page.setViewportSize(mobile ? { width: 390, height: 844 } : { width: 1384, height: 900 });
  const priorReturn = {
    id: 71201, invoice_id: 712, operation_id: "return-712-1", document_code: "RTN-712-1",
    kind: "partial", status: "applied", reason: "مرجوعی قبلی", note: null,
    actor_user_id: owner.id, actor_membership_id: owner.membership_id,
    client_occurred_at: now, created_at: now,
    lines: [{ id: 712011, invoice_line_id: 7121, product_id: 501, product_name: "کالای تست", quantity: 3, before_quantity: 2, after_quantity: 5, delta: 3 }],
  };
  await seed(page, [{
    id: 712, invoice_type: "sale", title: "فاکتور نیمه‌مرجوع", counterparty: "مشتری تست", status: "posted",
    inventory_effect: "partially_reversed", total_amount: 5700, actor_user_id: owner.id, actor_membership_id: owner.membership_id,
    post_operation_id: "sale-712", posted_at: now,
    lines: [
      { id: 7121, product_id: 501, product_name: "کالای تست", quantity: 3, unit: "عدد", pack_size: null, base_quantity: 3, unit_price: 900, line_total: 2700, before_quantity: 2, after_quantity: 5, returned_base_quantity: 3 },
      { id: 7122, product_id: 502, product_name: "روغن تست", quantity: 2, unit: "عدد", pack_size: null, base_quantity: 2, unit_price: 1500, line_total: 3000, before_quantity: 5, after_quantity: 3, returned_base_quantity: 1 },
    ],
    returns: [priorReturn],
  }], true, "کالای تست", true, null, [{
    id: 713, invoice_type: "sale", title: "فاکتور بایگانی محلی", counterparty: null, status: "archived",
    inventory_effect: "not_applied", total_amount: 900, actor_user_id: owner.id, actor_membership_id: owner.membership_id,
    post_operation_id: "local-713", posted_at: new Date(Date.now() - 60000).toISOString(),
    invoice_date: "2026-12-21", invoice_number: "1405-ف-0713", document_code: "1405-ف-0713",
    lines: [{ id: 7131, product_id: 501, product_name: "کالای تست", quantity: 1, unit: "عدد", pack_size: null, base_quantity: 1, unit_price: 900, line_total: 900, before_quantity: 5, after_quantity: 5, returned_base_quantity: 0 }],
    returns: [],
  }]);
  await page.evaluate(() => localStorage.setItem("inventory-appearance", "dark"));
  await page.reload();
  await page.getByRole("tab", { name: "فاکتورهای ثبت‌شده" }).click();
  const card712 = page.locator(".invoice-history-card", { hasText: "فاکتور نیمه‌مرجوع" });
  const card713 = page.locator(".invoice-history-card", { hasText: "فاکتور بایگانی محلی" });
  await expect(card712).toBeVisible();
  await expect(card713).toBeVisible();
  await expect(card712.locator(".invoice-history-effect")).toHaveText("اثر موجودی: مرجوعی جزئی");
  await expect(card712.locator(".invoice-history-returns")).toContainText("۱ سند مرجوعی");
  await expect(card713.locator(".invoice-history-effect")).toHaveText("اثر موجودی: اعمال‌نشده");
  await expect(card713.locator(".invoice-history-correct")).toHaveCount(0);
  await expect(card712.locator(".invoice-history-correct")).toContainText("اصلاح فاکتور");
  await card712.locator(".invoice-history-correct").click();
  const correctionDialog = page.getByRole("dialog", { name: "اصلاح فاکتور با سند مرجوعی" });
  await expect(correctionDialog).toBeVisible();
  await expect(correctionDialog.locator(".invoice-return-alert-info")).toContainText("فاکتور اصلی تغییر نمی‌کند");
  await expect(correctionDialog).toContainText("فاکتور اعمال‌شده تغییرناپذیر است");
  await correctionDialog.getByRole("button", { name: "بستن", exact: true }).click();
  await expect(correctionDialog).not.toBeVisible();

  await card712.locator(".invoice-history-manage").click();
  const dialog = page.locator(".invoice-return-dialog");
  await expect(page.getByRole("dialog", { name: "مدیریت مرجوعی و لغو فاکتور" })).toBeVisible();
  await expect(dialog.locator(".invoice-return-history-item")).toHaveCount(1);
  await expect(dialog.locator(".invoice-return-history-item").first()).toContainText("RTN-۷۱۲-۱");
  await expect(dialog.locator(".invoice-return-history-item").first()).toContainText("مرجوعی قبلی");
  await expect(dialog.locator(".invoice-return-summary-meta > div", { hasText: "اسناد ثبت‌شده" }).locator("dd")).toHaveText("۱ سند");
  await dialog.locator("[data-choice='return']").click();
  await expect(page.getByRole("dialog", { name: "مرجوعی تعدادی از اقلام" })).toBeVisible();
  const row501 = dialog.locator(".invoice-return-table tbody tr[data-product-id='501']");
  const row502 = dialog.locator(".invoice-return-table tbody tr[data-product-id='502']");
  await expect(row501).toHaveAttribute("data-complete", "true");
  await expect(row501).toContainText("کامل مرجوع شده");
  await expect(row501.locator("input, button")).toHaveCount(0);
  await expect(row501.locator(".invoice-return-row-done")).toHaveText("۰ عدد");
  const input502 = dialog.getByLabel("مرجوعی این مرحله روغن تست");
  await expect(row502).not.toHaveAttribute("data-complete", "true");
  await expect(input502).toHaveValue("0");
  await dialog.getByRole("button", { name: "انتخاب همه مقادیر باقی‌مانده" }).click();
  await expect(input502).toHaveValue("1");
  await dialog.getByRole("button", { name: "بازگشت" }).click();
  await expect(page.getByRole("dialog", { name: "مدیریت مرجوعی و لغو فاکتور" })).toBeVisible();
  await dialog.locator("[data-choice='cancel']").click();
  await expect(page.getByRole("dialog", { name: "لغو کامل فاکتور" })).toBeVisible();
  const cancelSummary = dialog.locator(".invoice-return-cancel-summary");
  await expect(cancelSummary).toContainText("روغن تست");
  await expect(cancelSummary).toContainText("۱ عدد پایه · افزایش موجودی");
  await expect(cancelSummary).not.toContainText("کالای تست");
  const next = dialog.locator(".invoice-return-next");
  await expect(next).toBeDisabled();
  await dialog.getByLabel("دلیل مرجوعی یا لغو").fill("ثبت اشتباه فاکتور");
  await expect(next).toBeEnabled();
  await next.click();
  await expect(page.getByRole("dialog", { name: "تأیید نهایی" })).toBeVisible();
  const kind = dialog.locator(".invoice-return-confirm-kind");
  await expect(kind).toContainText("لغو کامل فاکتور");
  await expect(kind).toContainText("کامل");
  await expect(kind).toContainText("افزایش موجودی");
  const confirmRows = dialog.locator(".invoice-return-confirm-row");
  await expect(confirmRows).toHaveCount(1);
  const confirm502 = confirmRows.first();
  await expect(confirm502).toContainText("روغن تست");
  await expect(confirm502).toContainText("۱ عدد پایه");
  await expect(confirm502).toContainText("۴ → ۵");
  await expect(confirm502).toContainText("افزایش موجودی (۱)");
  await expect(dialog.locator(".invoice-return-alert-warning")).toContainText("این عملیات همه مقادیر باقی‌مانده را برمی‌گرداند");
  const cta = dialog.getByRole("button", { name: "تأیید لغو کامل فاکتور" });
  await expect(cta).toBeEnabled();
  await cta.click();
  const result = dialog.locator(".invoice-return-result");
  await expect(result).toContainText("سند مرجوعی با موفقیت ثبت شد", { timeout: 10000 });
  await expect(result).toHaveAttribute("data-status", "applied");
  await expect(result).toContainText("RTN-۷۱۲-۲");
  await expect(result).toContainText("نوع: لغو کامل · وضعیت: ثبت‌شده");
  await expect(dialog.locator(".invoice-return-summary-meta > div", { hasText: "اقلام برگشتی" }).locator("dd")).toHaveText("روغن تست × ۱");
  await expect(dialog.locator(".invoice-return-summary-meta > div", { hasText: "اثر جدید موجودی فاکتور" }).locator("dd")).toHaveText("اثر موجودی: کاملاً برگشت‌خورده");
  await dialog.getByRole("button", { name: "بستن", exact: true }).click();
  await expect(dialog).not.toBeVisible();
  await expect(card712.locator(".invoice-history-effect")).toHaveText("اثر موجودی: کاملاً برگشت‌خورده");
  await expect(card712.locator(".invoice-history-returns")).toContainText("۲ سند مرجوعی");
  await expect(card712.locator(".invoice-history-returns")).not.toContainText("در انتظار");
  await expect(card712.locator(".invoice-history-correct")).toContainText("ساخت فاکتور اصلاحی");
  let state = await localState(page);
  expect(state.products.find((item) => item.id === 501)).toMatchObject({ quantity: 5 });
  expect(state.products.find((item) => item.id === 502)).toMatchObject({ quantity: 5 });
  expect(state.syncQueue).toHaveLength(0);
  const invoice712 = state.invoices.find((item) => item.id === 712) as { status: string; inventory_effect: string; lines: Array<{ product_id: number; returned_base_quantity?: number; base_quantity: number }>; returns: Array<Record<string, unknown>> };
  expect(invoice712).toMatchObject({ status: "cancelled", inventory_effect: "fully_reversed" });
  expect(invoice712.lines.find((line) => line.product_id === 501)).toMatchObject({ returned_base_quantity: 3, base_quantity: 3 });
  expect(invoice712.lines.find((line) => line.product_id === 502)).toMatchObject({ returned_base_quantity: 2, base_quantity: 2 });
  expect(invoice712.returns).toHaveLength(2);
  expect(invoice712.returns.map((item) => `${item.document_code}:${item.kind}:${item.status}`)).toEqual(["RTN-712-1:partial:applied", "RTN-712-2:full:applied"]);
  expect(invoice712.returns[1]).toMatchObject({
    reason: "ثبت اشتباه فاکتور", note: null, actor_user_id: owner.id, actor_membership_id: owner.membership_id,
    lines: [expect.objectContaining({ product_id: 502, product_name: "روغن تست", quantity: 1, before_quantity: 4, after_quantity: 5, delta: 1 })],
  });

  await card712.locator(".invoice-history-manage").click();
  await expect(dialog).toBeVisible();
  await expect(dialog.locator(".invoice-return-note-done")).toContainText("همه اقلام این فاکتور مرجوع شده‌اند و مقدار باقی‌مانده‌ای وجود ندارد.");
  await expect(dialog.locator("[data-choice]")).toHaveCount(0);
  await expect(dialog.locator(".invoice-return-history-item")).toHaveCount(2);
  await expect(dialog.locator(".invoice-return-history-item").nth(1)).toContainText("RTN-۷۱۲-۲");
  await expect(dialog.locator(".invoice-return-history-item").nth(1)).toContainText("لغو کامل");
  await dialog.getByRole("button", { name: "بستن", exact: true }).click();
  await expect(dialog).not.toBeVisible();

  await card713.locator(".invoice-history-manage").click();
  await expect(dialog).toBeVisible();
  await expect(dialog.locator(".invoice-return-summary .invoice-return-effect")).toHaveText("اثر موجودی: اعمال‌نشده");
  await expect(dialog.locator(".invoice-return-note")).toContainText("این فاکتور هرگز روی موجودی اعمال نشده است");
  await expect(dialog.locator("[data-choice]")).toHaveCount(1);
  await expect(dialog.locator("[data-choice='return']")).toHaveCount(0);
  await dialog.locator("[data-choice='cancel']").click();
  await expect(page.getByRole("dialog", { name: "لغو کامل فاکتور" })).toBeVisible();
  await expect(dialog.locator(".invoice-return-note")).toContainText("موجودی هیچ کالایی تغییر نمی‌کند");
  await expect(dialog.locator(".invoice-return-cancel-summary")).toHaveCount(0);
  await expect(next).toBeDisabled();
  await dialog.getByLabel("دلیل مرجوعی یا لغو").fill("انصراف محلی");
  await expect(next).toBeEnabled();
  await next.click();
  await expect(page.getByRole("dialog", { name: "تأیید نهایی" })).toBeVisible();
  await expect(kind).toContainText("لغو محلی کامل فاکتور");
  await expect(kind).toContainText("بدون تغییر موجودی");
  await expect(confirmRows).toHaveCount(1);
  const localRow = confirmRows.first();
  await expect(localRow).toContainText("کالای تست");
  await expect(localRow).toContainText("بدون تغییر موجودی");
  await expect(localRow).not.toContainText("→");
  const localCta = dialog.getByRole("button", { name: "تأیید لغو محلی فاکتور" });
  await expect(localCta).toBeEnabled();
  await localCta.click();
  await expect(result).toContainText("فاکتور به‌صورت محلی لغو شد");
  await expect(result).toHaveAttribute("data-status", "applied");
  await expect(result).toContainText("VOID-۷۱۳-۱");
  await expect(result).toContainText("نوع: باطل‌سازی محلی · وضعیت: ثبت‌شده");
  await expect(dialog.locator(".invoice-return-summary-meta > div", { hasText: "اثر جدید موجودی فاکتور" }).locator("dd")).toHaveText("اثر موجودی: اعمال‌نشده");
  await expect(dialog.locator(".invoice-return-summary-meta > div", { hasText: "روش ثبت" }).locator("dd")).toHaveText("لغو محلی بدون اثر موجودی");
  await dialog.getByRole("button", { name: "بستن", exact: true }).click();
  await expect(dialog).not.toBeVisible();
  await expect(card713.locator(".invoice-history-effect")).toHaveText("اثر موجودی: اعمال‌نشده");
  await expect(card713.locator(".invoice-history-returns")).toContainText("۱ سند مرجوعی");
  await expect(card713.locator(".invoice-history-returns")).not.toContainText("در انتظار");
  state = await localState(page);
  expect(state.products.find((item) => item.id === 501)).toMatchObject({ quantity: 5 });
  expect(state.products.find((item) => item.id === 502)).toMatchObject({ quantity: 5 });
  expect(state.syncQueue).toHaveLength(0);
  const invoice713 = state.invoices.find((item) => item.id === 713) as { status: string; inventory_effect: string; returns: Array<Record<string, unknown>> };
  expect(invoice713).toMatchObject({ status: "cancelled", inventory_effect: "not_applied" });
  expect(invoice713.returns).toHaveLength(1);
  expect(invoice713.returns[0]).toMatchObject({
    kind: "void", status: "applied", document_code: "VOID-713-1", reason: "انصراف محلی",
    actor_user_id: owner.id, actor_membership_id: owner.membership_id,
  });
  await card712.locator(".invoice-history-correct").click();
  await expect(page.getByLabel("عنوان فاکتور")).toHaveValue("فاکتور نیمه‌مرجوع - اصلاحی");
  await expect(page.getByRole("tab", { name: "ایجاد و ثبت فاکتور" })).toHaveAttribute("aria-selected", "true");
  const afterCorrection = await localState(page);
  expect(afterCorrection.invoices).toHaveLength(2);
  expect(afterCorrection.invoices.find((item) => item.id === 712)).toMatchObject({ status: "cancelled", inventory_effect: "fully_reversed" });
  expect((afterCorrection.invoices.find((item) => item.id === 712) as { returns: unknown[] }).returns).toHaveLength(2);
  expect(afterCorrection.syncQueue).toHaveLength(0);
  expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(1);
});

test("offline partial return queues locally and reconciles after reconnecting", async ({ page, context }, testInfo) => {
  const mobile = testInfo.project.name.includes("mobile");
  await page.setViewportSize(mobile ? { width: 390, height: 844 } : { width: 1384, height: 900 });
  await seed(page, [{
    id: 714, invoice_type: "sale", title: "فاکتور آفلاین", counterparty: "مشتری آفلاین", status: "posted",
    inventory_effect: "applied", total_amount: 1800, actor_user_id: owner.id, actor_membership_id: owner.membership_id,
    post_operation_id: "sale-714", posted_at: now,
    lines: [
      { id: 7141, product_id: 501, product_name: "کالای تست", quantity: 2, unit: "عدد", pack_size: null, base_quantity: 2, unit_price: 900, line_total: 1800, before_quantity: 7, after_quantity: 5, returned_base_quantity: 0 },
    ],
  }]);
  let offline = false;
  await page.route((url) => url.pathname === "/api/health", async (route) => {
    if (offline) return route.abort("internetdisconnected");
    return route.fallback();
  });
  await page.evaluate(() => localStorage.setItem("inventory-appearance", "dark"));
  await page.reload();
  await page.getByRole("tab", { name: "فاکتورهای ثبت‌شده" }).click();
  const card = page.locator(".invoice-history-card", { hasText: "فاکتور آفلاین" });
  await expect(card).toBeVisible();
  offline = true;
  await context.setOffline(true);
  await expect.poll(() => page.evaluate(() => navigator.onLine)).toBe(false);
  await card.locator(".invoice-history-manage").click();
  const dialog = page.locator(".invoice-return-dialog");
  await expect(page.getByRole("dialog", { name: "مدیریت مرجوعی و لغو فاکتور" })).toBeVisible();
  await dialog.locator("[data-choice='return']").click();
  await expect(page.getByRole("dialog", { name: "مرجوعی تعدادی از اقلام" })).toBeVisible();
  const input501 = dialog.getByLabel("مرجوعی این مرحله کالای تست");
  await expect(input501).toHaveValue("0");
  await dialog.getByRole("button", { name: "افزایش مرجوعی کالای تست" }).click();
  await expect(input501).toHaveValue("1");
  await dialog.getByLabel("دلیل مرجوعی یا لغو").fill("مرجوعی آفلاین");
  const next = dialog.locator(".invoice-return-next");
  await expect(next).toBeEnabled();
  await next.click();
  await expect(page.getByRole("dialog", { name: "تأیید نهایی" })).toBeVisible();
  const confirmRow = dialog.locator(".invoice-return-confirm-row").first();
  await expect(confirmRow).toContainText("کالای تست");
  await expect(confirmRow).toContainText("۵ → ۶");
  await expect(confirmRow).toContainText("افزایش موجودی (۱)");
  await expect(dialog.locator(".invoice-return-confirm-kind")).toContainText("مرجوعی جزئی");
  const offlineAlert = dialog.locator(".invoice-return-alert-info", { hasText: "اتصال اینترنت برقرار نیست" });
  await expect(offlineAlert).toContainText("سند در صف همگام‌سازی این دستگاه ذخیره می‌شود");
  const cta = dialog.getByRole("button", { name: "تأیید مرجوعی ۱ قلم" });
  await expect(cta).toBeEnabled();
  await cta.click();
  const result = dialog.locator(".invoice-return-result");
  await expect(result).toContainText("سند ثبت شد و در صف همگام‌سازی است");
  await expect(result).toHaveAttribute("data-status", "pending");
  await expect(result).toContainText("RTN-۷۱۴-۱");
  await expect(result).toContainText("نوع: مرجوعی جزئی · وضعیت: در انتظار همگام‌سازی");
  await expect(dialog.locator(".invoice-return-alert-info", { hasText: "سند در انتظار همگام‌سازی است" })).toContainText("اتصال اینترنت برقرار نیست");
  await expect(dialog.locator(".invoice-return-summary-meta > div", { hasText: "روش ثبت" }).locator("dd")).toHaveText("ذخیره محلی و ارسال خودکار پس از اتصال");
  await dialog.getByRole("button", { name: "بستن", exact: true }).click();
  await expect(dialog).not.toBeVisible();
  await expect(card.locator(".invoice-history-effect")).toHaveText("اثر موجودی: مرجوعی جزئی");
  await expect(card.locator(".invoice-history-pending")).toContainText("در انتظار تأیید سرور");
  await expect(card.locator(".invoice-history-returns")).toHaveAttribute("data-pending", "true");
  await expect(card.locator(".invoice-history-returns")).toContainText("در انتظار همگام‌سازی");
  let state = await localState(page);
  expect(state.products.find((item) => item.id === 501)).toMatchObject({ quantity: 6 });
  expect(state.syncQueue).toHaveLength(1);
  expect(state.syncQueue[0]).toMatchObject({
    entity: "invoice", entityId: 714, action: "UPDATE",
    payload: { action: "return", items: [{ product_id: 501, base_quantity: 1 }], reason: "مرجوعی آفلاین", note: null },
  });
  const pendingInvoice = state.invoices[0] as { status: string; inventory_effect: string; returns: Array<Record<string, unknown>> };
  expect(pendingInvoice).toMatchObject({ status: "accepted", inventory_effect: "partially_reversed" });
  expect(pendingInvoice.returns).toHaveLength(1);
  expect(pendingInvoice.returns[0]).toMatchObject({ status: "pending", kind: "partial", document_code: "RTN-714-1", reason: "مرجوعی آفلاین" });
  offline = false;
  await context.setOffline(false);
  await page.evaluate(() => window.dispatchEvent(new Event("online")));
  await expect(card.locator(".invoice-history-pending")).toHaveCount(0, { timeout: 15000 });
  await expect(card.locator(".invoice-history-effect")).toHaveText("اثر موجودی: مرجوعی جزئی");
  await expect(card.locator(".invoice-history-returns")).toContainText("۱ سند مرجوعی");
  await expect(card.locator(".invoice-history-returns")).not.toContainText("در انتظار");
  await expect(card.locator(".invoice-history-returns")).not.toHaveAttribute("data-pending", "true");
  await expect.poll(async () => (await localState(page)).syncQueue.length, { timeout: 15000 }).toBe(0);
  state = await localState(page);
  expect(state.products.find((item) => item.id === 501)).toMatchObject({ quantity: 6 });
  const syncedInvoice = state.invoices[0] as { status: string; inventory_effect: string; lines: Array<{ product_id: number; returned_base_quantity?: number; base_quantity: number }>; returns: Array<Record<string, unknown>> };
  expect(syncedInvoice).toMatchObject({ status: "accepted", inventory_effect: "partially_reversed" });
  expect(syncedInvoice.lines[0]).toMatchObject({ product_id: 501, returned_base_quantity: 1, base_quantity: 2 });
  expect(syncedInvoice.returns).toHaveLength(1);
  expect(syncedInvoice.returns[0]).toMatchObject({
    status: "applied", kind: "partial", document_code: "RTN-714-1", reason: "مرجوعی آفلاین",
    lines: [expect.objectContaining({ product_id: 501, quantity: 1, before_quantity: 5, after_quantity: 6, delta: 1 })],
  });
});

test("invoice form posts one atomic command and remains responsive", async ({ page }) => {
  await page.setViewportSize({ width: 1667, height: 869 });
  await seed(page);
  await page.evaluate(() => localStorage.setItem("inventory-appearance", "dark"));
  await page.reload();
  await expect(page.getByRole("heading", { name: "فاکتورها", exact: true, level: 1 })).toBeVisible();
  const saleMode = page.getByRole("button", { name: "فروش", exact: true });
  await expect(saleMode).toBeEnabled();
  await saleMode.click();
  await expect(page.locator(".invoice-count-desktop")).toContainText("۰ قلم کالا");
  await expect(page.locator("[data-invoice-line]")).toHaveCount(0);
  await expect(page.getByRole("button", { name: "ویرایش" })).toHaveAttribute("aria-pressed", "true");
  await expect(page.locator(".invoice-simple-empty").getByRole("button", { name: "افزودن محصول" })).toBeVisible();
  await page.getByRole("button", { name: "ویرایش" }).click();
  await expect(page.getByRole("button", { name: "نمایش ساده" })).toHaveAttribute("aria-pressed", "false");
  const scannerToggle = page.getByRole("button", { name: "اسکنر فعال" });
  await expect(scannerToggle).toBeVisible();
  await expect(page.getByLabel("کد بارکد")).toBeEnabled();
  await scannerToggle.click();
  await expect(page.getByRole("button", { name: "فعال‌کردن اسکنر" })).toHaveAttribute("aria-pressed", "false");
  await expect(page.getByLabel("کد بارکد")).toBeDisabled();
  await page.getByRole("button", { name: "فعال‌کردن اسکنر" }).click();
  await page.locator(".invoice-products-empty").getByRole("button", { name: "افزودن محصول" }).click();
  const desktopPicker = await page.getByRole("dialog", { name: "انتخاب محصولات" }).boundingBox();
  expect(desktopPicker).not.toBeNull();
  expect(desktopPicker!.width).toBeLessThan(800);
  expect(desktopPicker!.height).toBeLessThan(800);
  expect(Math.abs(desktopPicker!.x + desktopPicker!.width / 2 - 1667 / 2)).toBeLessThanOrEqual(10);
  await expect(page.getByRole("searchbox", { name: "جست‌وجوی محصول" })).not.toBeFocused();
  await page.getByRole("option", { name: /کالای تست/ }).click();
  await page.getByRole("button", { name: "تأیید ۱ محصول" }).click();
  await expect(page.getByRole("button", { name: "محصول ردیف 1", exact: true })).toContainText("کالای تست");
  await expect(page.getByLabel("قیمت ردیف 1")).toHaveValue("900");
  await page.getByLabel("قیمت ردیف 1").fill("1250000");
  await expect(page.getByLabel("قیمت ردیف 1")).toHaveValue("1,250,000");
  await page.getByLabel("قیمت ردیف 1").fill("900");
  await page.setViewportSize({ width: 1384, height: 768 });
  const productCardLayout = await page.locator("[data-invoice-line='0']").evaluate((line) => {
    const box = (selector: string) => line.querySelector<HTMLElement>(selector)!.getBoundingClientRect();
    const topRow = line.querySelector<HTMLElement>(".invoice-line-top")!;
    const bottomRow = line.querySelector<HTMLElement>(".invoice-line-bottom")!;
    const media = line.querySelector<HTMLElement>(".invoice-line-media")!;
    const index = box(".invoice-line-index");
    const product = box(".invoice-line-product");
    const quantity = box(".invoice-line-quantity");
    const unit = box(".invoice-line-unit");
    const price = box(".invoice-line-price");
    const mediaBox = box(".invoice-line-media");
    const descriptionBox = box(".invoice-scan-review");
    const total = box(".invoice-line-total");
    const divider = box(".invoice-line-divider");
    const remove = box(".invoice-line-delete");
    const rightOf = (first: DOMRect, second: DOMRect) => first.left >= second.right - 1;
    const centerY = (item: DOMRect) => item.top + item.height / 2;
    const topCenter = centerY(product);
    return {
      cardHeight: line.getBoundingClientRect().height,
      topAreas: getComputedStyle(topRow).gridTemplateAreas,
      bottomAreas: getComputedStyle(bottomRow).gridTemplateAreas,
      mediaDisplay: getComputedStyle(media).display,
      hasDragHandle: Boolean(line.querySelector(".invoice-line-handle")),
      mediaPlaceholderIcon: Boolean(line.querySelector(".invoice-line-media > svg")),
      indexLabel: line.querySelector(".invoice-line-index")?.textContent?.trim() ?? "",
      totalHasLabel: line.querySelector(".invoice-line-total")?.textContent?.includes("قیمت کل") ?? false,
      priceHasUnitLabel: line.querySelector(".invoice-line-price > span")?.textContent?.includes("قیمت هر واحد") ?? false,
      topRowSingleLine: [index, product, unit, price, mediaBox].every((item) => Math.abs(centerY(item) - topCenter) <= 6),
      bottomRowBelowTop: Math.min(descriptionBox.top, total.top, remove.top) >= Math.max(product.bottom, quantity.bottom, price.bottom) - 1,
      mediaInTopRowOnly: mediaBox.top <= product.top + 1 && mediaBox.bottom <= descriptionBox.top + 1,
      topRowOrder: rightOf(index, product) && rightOf(product, quantity) && rightOf(quantity, unit) && rightOf(unit, price) && rightOf(price, mediaBox),
      bottomRowOrder: rightOf(descriptionBox, total) && rightOf(total, divider) && rightOf(divider, remove),
      deleteAtBottomLeft: rightOf(total, remove) && remove.top >= product.bottom - 1,
    };
  });
  expect(productCardLayout.topAreas).not.toContain("handle");
  for (const area of ["index", "product", "quantity", "price", "media"]) expect(productCardLayout.topAreas).toContain(area);
  for (const area of ["description", "total", "delete"]) expect(productCardLayout.bottomAreas).toContain(area);
  expect(productCardLayout.indexLabel).toBe("ردیف ۱");
  expect(productCardLayout.totalHasLabel).toBe(true);
  expect(productCardLayout.priceHasUnitLabel).toBe(true);
  expect(productCardLayout.cardHeight).toBeLessThan(250);
  expect(productCardLayout).toMatchObject({
    mediaDisplay: "grid",
    hasDragHandle: false,
    mediaPlaceholderIcon: true,
    topRowSingleLine: true,
    bottomRowBelowTop: true,
    mediaInTopRowOnly: true,
    topRowOrder: true,
    bottomRowOrder: true,
    deleteAtBottomLeft: true,
  });
  const controlGeometry = await page.locator("[data-invoice-line='0']").evaluate((line) => {
    const box = (selector: string) => line.querySelector<HTMLElement>(selector)!.getBoundingClientRect();
    const quantity = box(".invoice-line-quantity");
    const stepper = box(".invoice-stepper");
    const unit = box(".invoice-line-unit");
    const unitInput = box(".invoice-line-unit select");
    const price = box(".invoice-line-price");
    const priceInput = box(".invoice-line-price input");
    const contained = (parent: DOMRect, child: DOMRect) => child.left >= parent.left - 1 && child.right <= parent.right + 1;
    const separated = (first: DOMRect, second: DOMRect) => first.right <= second.left + 1 || second.right <= first.left + 1;
    return {
      stepperContained: contained(quantity, stepper),
      unitContained: contained(unit, unitInput),
      priceContained: contained(price, priceInput),
      quantityUnitSeparated: separated(stepper, unitInput),
      unitPriceSeparated: separated(unitInput, priceInput),
    };
  });
  expect(controlGeometry).toEqual({ stepperContained: true, unitContained: true, priceContained: true, quantityUnitSeparated: true, unitPriceSeparated: true });
  const stepperGeometry = await page.getByRole("button", { name: "یک واحد بیشتر برای ردیف 1" }).evaluate((button) => {
    const input = button.parentElement?.querySelector("input");
    const icon = button.querySelector("svg");
    const buttonBox = button.getBoundingClientRect();
    const inputBox = input?.getBoundingClientRect();
    const iconBox = icon?.getBoundingClientRect();
    const controlBox = button.parentElement?.getBoundingClientRect();
    return {
      buttonWidth: buttonBox.width,
      buttonHeight: buttonBox.height,
      inputHeight: inputBox?.height ?? 0,
      controlHeight: controlBox?.height ?? 0,
      iconOffsetX: iconBox ? Math.abs((iconBox.left + iconBox.width / 2) - (buttonBox.left + buttonBox.width / 2)) : 99,
      iconOffsetY: iconBox ? Math.abs((iconBox.top + iconBox.height / 2) - (buttonBox.top + buttonBox.height / 2)) : 99,
    };
  });
  expect(stepperGeometry.buttonWidth).toBeGreaterThanOrEqual(24);
  expect(stepperGeometry.buttonHeight).toBeGreaterThanOrEqual(20);
  expect(Math.abs(stepperGeometry.controlHeight - stepperGeometry.inputHeight)).toBeLessThanOrEqual(1);
  expect(stepperGeometry.iconOffsetX).toBeLessThanOrEqual(1);
  expect(stepperGeometry.iconOffsetY).toBeLessThanOrEqual(1);
  await page.getByRole("button", { name: "نمایش ساده" }).click();
  await expect(page.locator(".invoice-simple-head")).toBeVisible();
  await expect(page.locator(".invoice-simple-add").getByRole("button", { name: "افزودن محصول" })).toBeVisible();
  await expect(page.locator(".invoice-products-toolbar")).toBeVisible();
  const simpleDesktop = await page.locator(".invoice-simple-row[data-simple-line='0']").evaluate((row) => {
    const boxes = Array.from(row.children).map((cell) => cell.getBoundingClientRect());
    const middle = (boxes[0].top + boxes[0].bottom) / 2;
    return {
      columns: boxes.length,
      descendingRtl: boxes.every((box, index) => index === 0 || box.right <= boxes[index - 1].right + 1),
      sameLine: boxes.every((box) => Math.abs((box.top + box.bottom) / 2 - middle) <= 3),
      fullCardHidden: document.querySelectorAll(".invoice-line").length === 0,
      toolbarVisible: Boolean(document.querySelector(".invoice-products-toolbar")),
    };
  });
  expect(simpleDesktop).toEqual({ columns: 4, descendingRtl: true, sameLine: true, fullCardHidden: true, toolbarVisible: true });
  await page.getByRole("button", { name: "ویرایش" }).click();
  const desktopLine = page.locator("[data-invoice-line='0']");
  await expect(desktopLine).toBeVisible();
  await expect(page.getByLabel("قیمت ردیف 1")).toHaveValue("900");
  const expandedDesktopHeight = await desktopLine.evaluate((line) => line.getBoundingClientRect().height);
  const desktopToggle = await page.getByRole("button", { name: "کوچک‌کردن کارت ردیف 1" }).evaluate((button) => {
    const buttonBox = button.getBoundingClientRect();
    const card = button.closest<HTMLElement>(".invoice-line")!.getBoundingClientRect();
    return { width: buttonBox.width, inside: buttonBox.left >= card.left && buttonBox.right <= card.right && buttonBox.top >= card.top && buttonBox.bottom <= card.bottom };
  });
  expect(desktopToggle.width).toBeGreaterThanOrEqual(30);
  expect(desktopToggle.inside).toBe(true);
  await page.getByRole("button", { name: "کوچک‌کردن کارت ردیف 1" }).click();
  await expect(desktopLine).toHaveAttribute("data-collapsed", "true");
  await expect(page.getByLabel("قیمت ردیف 1")).toHaveCount(0);
  await expect(desktopLine.locator(".invoice-line-collapsed-name")).toHaveText("کالای تست");
  const collapsedDesktop = await desktopLine.evaluate((line) => {
    const box = line.getBoundingClientRect();
    const row = line.querySelector<HTMLElement>(".invoice-line-collapsed")!;
    const total = line.querySelector<HTMLElement>(".invoice-line-collapsed-total")!.getBoundingClientRect();
    return {
      height: box.height,
      singleRow: row.getBoundingClientRect().height < 56,
      totalInside: total.width > 0 && total.left >= box.left && total.right <= box.right + 1,
    };
  });
  expect(collapsedDesktop.height).toBeLessThan(expandedDesktopHeight * 0.6);
  expect(collapsedDesktop.singleRow).toBe(true);
  expect(collapsedDesktop.totalInside).toBe(true);
  await expect(page.getByRole("button", { name: "بزرگ‌کردن کارت ردیف 1" })).toHaveAttribute("aria-expanded", "false");
  await page.getByRole("button", { name: "بزرگ‌کردن کارت ردیف 1" }).click();
  await expect(page.getByLabel("قیمت ردیف 1")).toHaveValue("900");
  await expect(page.getByRole("button", { name: "کوچک‌کردن کارت ردیف 1" })).toHaveAttribute("aria-expanded", "true");
  expect(Math.abs((await desktopLine.evaluate((line) => line.getBoundingClientRect().height)) - expandedDesktopHeight)).toBeLessThanOrEqual(1);
  await page.getByRole("button", { name: "نمایش تصویر کالای تست" }).click();
  await expect(page.getByRole("heading", { name: "تصویر کالای تست" })).toBeVisible();
  const previewGeometry = await page.locator(".app-image-dialog").evaluate((dialog) => {
    if (!(dialog instanceof HTMLElement)) throw new Error("Expected an HTML image dialog");
    const image = dialog.querySelector("img")!;
    const body = dialog.querySelector(".app-image-dialog-body")!;
    const frame = dialog.querySelector(".app-image-dialog-frame")!;
    const dialogBox = dialog.getBoundingClientRect();
    const imageBox = image.getBoundingClientRect();
    return {
      width: dialog.offsetWidth,
      height: dialog.offsetHeight,
      imageHeight: image.offsetHeight,
      viewportHeight: window.innerHeight,
      bodyPadding: parseFloat(getComputedStyle(body).paddingLeft),
      framePadding: parseFloat(getComputedStyle(frame).paddingLeft),
      hasHeader: Boolean(dialog.querySelector(".app-image-dialog-header")),
      hasVisibleTitle: Boolean(dialog.querySelector(".rt-Heading")?.textContent?.includes("تصویر")),
      imageHorizontalInset: Math.min(imageBox.left - dialogBox.left, dialogBox.right - imageBox.right),
      imageBottomInset: dialogBox.bottom - imageBox.bottom,
    };
  });
  expect(previewGeometry.width).toBeGreaterThan(previewGeometry.height);
  expect(Math.abs(previewGeometry.imageHeight - previewGeometry.viewportHeight * 0.7)).toBeLessThanOrEqual(1);
  expect(previewGeometry).toMatchObject({ hasHeader: true, hasVisibleTitle: true });
  expect(previewGeometry.bodyPadding).toBeGreaterThanOrEqual(13);
  expect(previewGeometry.framePadding).toBeGreaterThanOrEqual(5);
  expect(previewGeometry.imageHorizontalInset).toBeGreaterThanOrEqual(15);
  expect(previewGeometry.imageBottomInset).toBeGreaterThanOrEqual(15);
  await page.getByRole("button", { name: "بستن تصویر" }).click();
  await page.getByLabel("تعداد ردیف 1").fill("1");
  const increaseBox = await page.getByRole("button", { name: "یک واحد بیشتر برای ردیف 1" }).boundingBox();
  expect(increaseBox).not.toBeNull();
  await page.mouse.move(increaseBox!.x + increaseBox!.width / 2, increaseBox!.y + increaseBox!.height / 2);
  await page.mouse.down();
  await page.waitForTimeout(700);
  await page.mouse.up();
  await expect.poll(async () => Number(await page.getByLabel("تعداد ردیف 1").inputValue())).toBeGreaterThan(2);
  await page.setViewportSize({ width: 390, height: 844 });
  const mobileCardLayout = await page.locator("[data-invoice-line='0']").evaluate((line) => {
    const card = line.getBoundingClientRect();
    const selectors = [".invoice-line-product", ".invoice-line-quantity-group", ".invoice-line-price", ".invoice-scan-review", ".invoice-line-total"];
    const fields = selectors.map((selector) => line.querySelector<HTMLElement>(selector)!.getBoundingClientRect());
    return {
      fieldsAreFullWidth: fields.every((field) => field.width >= card.width - 30),
      fieldsAreStacked: fields.every((field, index) => index === 0 || field.top >= fields[index - 1].bottom - 1),
    };
  });
  expect(mobileCardLayout).toEqual({ fieldsAreFullWidth: true, fieldsAreStacked: true });
  await page.locator("[data-invoice-line='0']").screenshot({ path: "test-results/invoice-card-grid-mobile-final.png" });
  expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(1);
  await page.getByLabel("عنوان فاکتور").fill("فروش آزمایشی");
  await page.getByLabel("تعداد ردیف 1").fill("2");
  await expect(page.getByLabel("قیمت ردیف 1")).toHaveValue("900");
  await page.getByRole("button", { name: "بررسی و ثبت نهایی" }).click();
  await expect(page.getByRole("heading", { name: "تأیید ثبت فاکتور" })).toBeVisible();
  const confirmDialog = page.getByRole("alertdialog", { name: "تأیید ثبت فاکتور" });
  await expect(confirmDialog.getByText("جمع کل فاکتور")).toBeVisible();
  await expect(confirmDialog.getByText("تعداد ردیف‌ها")).toBeVisible();
  await expect(confirmDialog.getByText("اثر موجودی")).toBeVisible();
  await expect(confirmDialog).not.toContainText("کالای تست");
  const confirmLayout = await confirmDialog.evaluate((dialog) => {
    const box = dialog.getBoundingClientRect();
    const labels = [...dialog.querySelectorAll<HTMLElement>(".invoice-confirm-stat dt, .invoice-confirm-meta dt")];
    return {
      fitsViewport: box.left >= -1 && box.right <= window.innerWidth + 1,
      labelsStayOnOneLine: labels.every((label) => label.getBoundingClientRect().height <= parseFloat(getComputedStyle(label).lineHeight) * 1.5),
      noHorizontalOverflow: dialog.scrollWidth <= dialog.clientWidth + 1,
    };
  });
  expect(confirmLayout).toEqual({ fitsViewport: true, labelsStayOnOneLine: true, noHorizontalOverflow: true });
  await confirmDialog.screenshot({ path: "test-results/invoice-confirm-summary-mobile.png" });
  await page.getByRole("button", { name: "تأیید و ثبت" }).click();
  await expect(page.getByRole("heading", { name: "فاکتور ثبت شد" })).toBeVisible();
  const successDialog = page.getByRole("dialog", { name: "فاکتور ثبت شد" });
  const successActionStyles = await successDialog.locator(".invoice-success-action").evaluateAll((buttons) => buttons.map((button) => ({
    color: getComputedStyle(button).color,
    background: getComputedStyle(button).backgroundColor,
  })));
  expect(new Set(successActionStyles.map((style) => style.color)).size).toBeGreaterThanOrEqual(4);
  expect(successActionStyles.every((style) => style.background !== "rgba(0, 0, 0, 0)")).toBe(true);
  const closeStyle = await successDialog.getByRole("button", { name: "بستن" }).evaluate((button) => ({
    width: button.getBoundingClientRect().width,
    color: getComputedStyle(button).color,
    background: getComputedStyle(button).backgroundColor,
    border: getComputedStyle(button).borderColor,
  }));
  expect(closeStyle.width).toBeGreaterThanOrEqual(136);
  expect(closeStyle.color).toMatch(/rgb\((?:1\d\d|2\d\d),/);
  expect(closeStyle.background).not.toBe("rgba(0, 0, 0, 0)");
  expect(closeStyle.border).not.toBe("rgba(0, 0, 0, 0)");
  const state = await page.evaluate(async () => {
    const request = indexedDB.open("tanzim-db-v2");
    const database = await new Promise<IDBDatabase>((resolve, reject) => { request.onsuccess = () => resolve(request.result); request.onerror = () => reject(request.error); });
    const read = (store: string) => new Promise<unknown[]>((resolve, reject) => { const tx = database.transaction(store); const value = tx.objectStore(store).getAll(); value.onsuccess = () => resolve(value.result); value.onerror = () => reject(value.error); });
    const [products, invoices] = await Promise.all([read("inventoryItems"), read("invoices")]); database.close();
    return { products, invoices };
  });
  expect(state.products).toEqual(expect.arrayContaining([expect.objectContaining({ id: 501, quantity: 3, sale_price: 900, purchase_price: 600 })]));
  expect(state.invoices).toHaveLength(1);
  expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(1);
});

test("hardware scan selects without changing stock and exports a real offline Persian PDF", async ({ page, context }) => {
  await seed(page);
  await page.getByRole("button", { name: "ویرایش" }).click();
  await expect(page.getByLabel("کد بارکد")).toBeVisible();
  await expect(page.locator("#invoice-date")).toHaveValue(/^[۰-۹]{4}\/[۰-۹]{2}\/[۰-۹]{2}$/);
  await page.locator("#invoice-date").fill("۱۴۰۴/۱۲/۲۹");
  const before = await page.evaluate(async () => {
    const database = await new Promise<IDBDatabase>((resolve, reject) => { const request = indexedDB.open("tanzim-db-v2"); request.onsuccess = () => resolve(request.result); request.onerror = () => reject(request.error); });
    const count = (store: string) => new Promise<number>((resolve, reject) => { const request = database.transaction(store).objectStore(store).count(); request.onsuccess = () => resolve(request.result); request.onerror = () => reject(request.error); });
    const values = await Promise.all([count("inventoryMovements"), count("invoices"), count("syncQueue")]); database.close(); return values;
  });
  await page.getByLabel("کد بارکد").fill("6260000501");
  await page.getByLabel("کد بارکد").press("Enter");
  await expect(page.getByRole("button", { name: "محصول ردیف 1", exact: true })).toContainText("کالای تست");
  await expect(page.getByLabel("قیمت ردیف 1")).toHaveValue("900");
  await page.getByLabel("کد بارکد").fill("6260000501");
  await page.getByLabel("کد بارکد").press("Enter");
  await expect(page.getByLabel("تعداد ردیف 1")).toHaveValue("2");
  const afterScan = await page.evaluate(async () => {
    const database = await new Promise<IDBDatabase>((resolve, reject) => { const request = indexedDB.open("tanzim-db-v2"); request.onsuccess = () => resolve(request.result); request.onerror = () => reject(request.error); });
    const count = (store: string) => new Promise<number>((resolve, reject) => { const request = database.transaction(store).objectStore(store).count(); request.onsuccess = () => resolve(request.result); request.onerror = () => reject(request.error); });
    const values = await Promise.all([count("inventoryMovements"), count("invoices"), count("syncQueue")]); database.close(); return values;
  });
  expect(afterScan).toEqual(before);
  await page.getByLabel("عنوان فاکتور").fill("فروش بارکدی");
  await page.getByRole("button", { name: "بررسی و ثبت نهایی" }).click();
  await page.getByRole("button", { name: "تأیید و ثبت" }).click();
  await expect(page.getByRole("heading", { name: "فاکتور ثبت شد" })).toBeVisible();
  const savedInvoice = await page.evaluate(async () => {
    const database = await new Promise<IDBDatabase>((resolve, reject) => { const request = indexedDB.open("tanzim-db-v2"); request.onsuccess = () => resolve(request.result); request.onerror = () => reject(request.error); });
    const rows = await new Promise<Array<{ invoice_date?: string; invoice_number?: string }>>((resolve, reject) => { const request = database.transaction("invoices").objectStore("invoices").getAll(); request.onsuccess = () => resolve(request.result); request.onerror = () => reject(request.error); });
    database.close(); return rows;
  });
  expect(savedInvoice).toEqual([expect.objectContaining({ invoice_date: "2026-03-20", invoice_number: "1404-ف-0001" })]);
  await context.setOffline(true);
  const downloadPromise = page.waitForEvent("download");
  await page.getByRole("button", { name: "PDF", exact: true }).click();
  await page.getByRole("button",{name:"ذخیره PDF"}).click();
  const download = await downloadPromise;
  expect(download.suggestedFilename()).toMatch(/^invoice-.*\.pdf$/);
  const path = await download.path();
  const bytes = await import("node:fs/promises").then((fs) => fs.readFile(path!));
  expect(bytes.subarray(0, 8).toString()).toBe("%PDF-1.4");
  expect(bytes.toString("latin1").match(/\/Type \/Page\b/g)?.length).toBeGreaterThanOrEqual(1);
  await page.getByRole("button", { name: "ارسال PDF", exact: true }).click();
  await page.getByRole("button",{name:"ادامه ارسال"}).click();
  await expect(page.getByRole("heading", { name: "فاکتور ثبت شد" })).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(1);
});

test("cancelled purchase snapshot produces a multipage PDF without current product data", async ({ page, context }) => {
  const lines = Array.from({ length: 44 }, (_, index) => ({ id: index + 1, product_id: 9000 + index, product_name: `نام تاریخی بسیار بلند کالای خریداری‌شده ردیف ${index + 1} که دیگر در فهرست جاری وجود ندارد`, quantity: index + 1, unit: "عدد", pack_size: null, base_quantity: index + 1, unit_price: 1234567, line_total: (index + 1) * 1234567, before_quantity: 0, after_quantity: index + 1 }));
  await seed(page, [{ id: 999, invoice_type: "purchase", title: "خرید چندصفحه‌ای باطل‌شده", counterparty: "تأمین‌کننده تاریخی", status: "cancelled", total_amount: lines.reduce((sum, line) => sum + line.line_total, 0), actor_user_id: owner.id, actor_membership_id: owner.membership_id, post_operation_id: "snapshot-reference", cancel_operation_id: "cancel-reference", posted_at: now, cancelled_at: now, lines }]);
  await page.getByRole("tab", { name: "فاکتورهای ثبت‌شده" }).click();
  await expect(page.getByText("خرید چندصفحه‌ای باطل‌شده", { exact: true })).toBeVisible(); await context.setOffline(true);
  const card = page.getByText("خرید چندصفحه‌ای باطل‌شده", { exact: true }).locator("xpath=ancestor::*[contains(@class,'invoice-history-card')]");
  const downloadPromise = page.waitForEvent("download"); await card.getByRole("button", { name: "دریافت PDF" }).click();
  await page.getByRole("button",{name:"ذخیره PDF"}).click();
  const path = await (await downloadPromise).path(); const bytes = await import("node:fs/promises").then((fs) => fs.readFile(path!));
  expect(bytes.toString("latin1").match(/\/Type \/Page\b/g)?.length).toBeGreaterThan(1);
});

test("dashboard reports only confirmed invoice snapshots and states coverage", async ({ page }) => {
  await seed(page, [
    { id: 301, invoice_type: "purchase", title: "خرید قطعی", counterparty: null, status: "posted", total_amount: 0, actor_user_id: owner.id, actor_membership_id: owner.membership_id, post_operation_id: "purchase-301", posted_at: now, lines: [] },
    { id: 302, invoice_type: "sale", title: "فروش قطعی", counterparty: null, status: "posted", total_amount: 1250, actor_user_id: owner.id, actor_membership_id: owner.membership_id, post_operation_id: "sale-302", posted_at: now, lines: [] },
    { id: 303, invoice_type: "sale", title: "فروش باطل", counterparty: null, status: "cancelled", total_amount: 9000, actor_user_id: owner.id, actor_membership_id: owner.membership_id, post_operation_id: "sale-303", posted_at: now, cancelled_at: now, lines: [] },
  ]);
  await page.goto("/dashboard/reports");

  await expect(page.getByRole("heading", { name: "گزارش خرید و فروش", level: 1 })).toBeVisible();
  await expect(page.getByText(/پوشش کامل آخرین بار/)).toBeVisible();
  const sevenDays = page.getByRole("heading", { name: "۷ روز اخیر", level: 2 }).locator("xpath=ancestor::section");
  await expect(sevenDays.getByText("۰ تومان", { exact: true })).toBeVisible();
  await expect(sevenDays.getByText("۱٬۲۵۰ تومان", { exact: true })).toBeVisible();
  await expect(sevenDays.getByText("۹٬۰۰۰ تومان", { exact: true })).not.toBeVisible();
  await expect(page.getByText(/وجه وصول‌شده نیست/)).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(1);

  for (const [appearance, size] of [["light", "compact"], ["dark", "large"]] as const) {
    await page.evaluate(({ appearance, size }) => {
      localStorage.setItem("inventory-appearance", appearance);
      localStorage.setItem("inventory-display-size", size);
    }, { appearance, size });
    await page.reload();
    await expect(page.locator("html")).toHaveAttribute("data-appearance", appearance);
    await expect(page.locator("html")).toHaveAttribute("data-display-size", size);
    await expect(page.getByRole("heading", { name: "گزارش خرید و فروش", level: 1 })).toBeVisible();
    await page.getByRole("heading", { name: "۳۰ روز اخیر", level: 2 }).scrollIntoViewIfNeeded();
    expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(1);
  }
});

test("receipt review creates an unknown purchase item once and only posts quantity after conversion", async ({ page }) => {
  await seed(page);
  await page.getByRole("button", { name: "ویرایش" }).click();
  await page.route("**/api/invoices/ocr", route => json(route, { invoice_no: "42", lines: [
    { name_raw: "قطعه جدید", quantity: 3, unit_price: 25, matched_product_id: null },
  ] }));
  await page.getByRole("button", { name: "خرید", exact: true }).click();
  await page.getByRole("button", { name: "اسکن فاکتور یا رسید" }).click();
  await page.getByLabel("عکس فاکتور").setInputFiles({ name: "receipt.png", mimeType: "image/png", buffer: Buffer.from("synthetic") });
  await page.getByRole("button", { name: "ارسال و خواندن" }).click();
  await page.getByRole("button", { name: "افزودن ردیف‌های انتخاب‌شده" }).click();
  await expect(page.getByLabel("قیمت ردیف 1")).toHaveValue("25");
  await page.getByRole("button", { name: "بایگانی محلی بدون تغییر موجودی" }).click();
  await expect(page.getByRole("heading", { name: "فاکتور روی دستگاه بایگانی شد" })).toBeVisible();
  await page.getByRole("button", { name: "بستن", exact: true }).click();
  await page.getByRole("button", { name: "بازبینی برای اعمال موجودی" }).click();
  await page.getByRole("button", { name: "تأیید ساخت کالا با موجودی صفر" }).click();
  await expect(page.getByRole("button", { name: "محصول ردیف 1", exact: true })).not.toContainText("انتخاب محصول");
  await page.getByRole("button", { name: "بررسی و ثبت نهایی" }).click();
  await page.getByRole("button", { name: "تأیید و ثبت" }).click();
  await expect(page.getByRole("heading", { name: "فاکتور ثبت شد" })).toBeVisible();
  expect(await storedInvoiceCount(page)).toBe(1);
});

test("quick actions survive navigation and the device PIN protects a reopened session", async ({ page }) => {
  await seed(page);
  await page.getByRole("button", { name: "عملیات سریع" }).click();
  await expect(page.getByRole("button", { name: "ثبت محصول", exact: true })).toBeVisible();
  await page.getByRole("button", { name: "بستن", exact: true }).click();
  await page.getByRole("link", { name: "محصولات" }).last().click();
  await expect(page.getByRole("textbox", { name: "جستجوی محصول" })).toBeVisible();
  await page.getByRole("button", { name: "عملیات سریع" }).click();
  await page.getByRole("button", { name: "ثبت فاکتور", exact: true }).click();
  await expect(page).toHaveURL(/tools\/invoices/);
  await page.goto("/setting/security");
  await page.getByLabel("رمز شش‌رقمی", {exact: true}).fill("123456");
  await page.getByLabel("تکرار رمز", {exact: true}).fill("123456");
  await page.getByRole("button", {name: "ذخیرهٔ رمز دستگاه"}).click();
  await expect(page.getByRole("dialog")).toBeVisible();
  await page.reload();
  await page.getByLabel("رمز دستگاه", {exact: true}).fill("123456");
  await page.getByRole("button", {name: "ورود به برنامه"}).click();
  await expect(page.getByRole("dialog")).not.toBeVisible();
});

test("invoice form shows field-level validation for required and invalid values with focus and warnings", async ({ page }, testInfo) => {
  const mobile = testInfo.project.name.includes("mobile");
  await page.setViewportSize({ width: mobile ? 390 : 1384, height: mobile ? 844 : 900 });
  await seed(page, [], true, "کالای تست", true);

  const submit = page.getByRole("button", { name: "بررسی و ثبت نهایی" });
  const title = page.locator("#invoice-title");
  const validationNote = page.locator("#invoice-validation-summary");
  const normalTitleBorder = await title.evaluate((element) => getComputedStyle(element).borderColor);
  const card = page.locator("[data-invoice-line='0']");
  const expectMessagesInsideCard = async () => {
    const layout = await card.evaluate((line) => {
      const cardBox = line.getBoundingClientRect();
      return {
        messages: Array.from(line.querySelectorAll<HTMLElement>(".field-message")).map((message) => {
          const box = message.getBoundingClientRect();
          return {
            inside: box.left >= cardBox.left - 1 && box.right <= cardBox.right + 1 && box.bottom <= cardBox.bottom + 1,
            fits: message.scrollWidth <= message.clientWidth + 1,
          };
        }),
        pageOverflow: document.documentElement.scrollWidth - document.documentElement.clientWidth,
      };
    });
    expect(layout.messages.length).toBeGreaterThan(0);
    expect(layout.messages.every((message) => message.inside && message.fits)).toBe(true);
    expect(layout.pageOverflow).toBeLessThanOrEqual(1);
  };

  // Submitting the empty form marks the title invalid, focuses it and never opens the review dialog.
  await submit.click();
  await expect(title).toHaveAttribute("aria-invalid", "true");
  await expect(title).toHaveAttribute("aria-describedby", "invoice-title-error");
  await expect(title).toBeFocused();
  const titleError = page.locator("#invoice-title-error");
  await expect(titleError).toBeVisible();
  await expect(titleError).toHaveText("عنوان فاکتور را وارد کنید.");
  await expect(titleError).toHaveAttribute("role", "alert");
  await expect(titleError).toHaveAttribute("data-error-notice", "true");
  expect(await title.evaluate((element) => getComputedStyle(element).borderColor)).not.toBe(normalTitleBorder);
  await expect(validationNote).toBeVisible();
  await expect(validationNote).toContainText("۲ مورد برای اصلاح لازم است");
  await expect(validationNote).toContainText("عنوان فاکتور");
  await expect(page.getByRole("heading", { name: "تأیید ثبت فاکتور" })).toHaveCount(0);

  // Typing a title clears the field error and leaves only the empty-lines issue.
  await title.fill("فروش آزمایشی");
  await expect(title).not.toHaveAttribute("aria-invalid", "true");
  await expect(titleError).toHaveCount(0);
  await expect(validationNote).toContainText("۱ مورد برای اصلاح لازم است");
  await expect(validationNote).toContainText("ردیف‌های فاکتور");

  // Submitting with no lines focuses the add-product action.
  await submit.click();
  const addFirst = page.locator("#invoice-add-first-product");
  await expect(addFirst).toBeFocused();
  await expect(validationNote).toContainText("حداقل یک ردیف کالا به فاکتور اضافه کنید.");

  await addFirst.click();
  await page.getByRole("option", { name: /کالای تست/ }).click();
  await page.getByRole("button", { name: "تأیید ۱ محصول" }).click();
  await expect(page.locator(".invoice-simple-row[data-simple-line='0']")).toContainText("کالای تست");
  await expect(validationNote).toHaveCount(0);

  // The edit view shows inline errors for touched invalid line fields.
  await page.getByRole("button", { name: "ویرایش" }).click();
  const quantity = page.locator("#invoice-line-0-quantity");
  const price = page.locator("#invoice-line-0-price");
  await expect(quantity).toHaveValue("1");
  await expect(price).toHaveValue("900");
  await quantity.fill("0");
  await quantity.blur();
  await expect(quantity).toHaveAttribute("aria-invalid", "true");
  const quantityError = page.locator("#invoice-line-0-quantity-error");
  await expect(quantityError).toHaveText("تعداد باید عدد صحیح مثبت باشد.");
  await expect(quantityError).toHaveAttribute("role", "alert");
  await expect(card).toHaveAttribute("data-invalid", "true");
  await expectMessagesInsideCard();
  await quantity.fill("2");
  await expect(quantity).not.toHaveAttribute("aria-invalid", "true");
  await expect(quantityError).toHaveCount(0);
  await expect(card).not.toHaveAttribute("data-invalid", "true");

  // Price errors turn into non-blocking amber warnings (zero price, then below cost).
  await price.fill("");
  await price.blur();
  await expect(price).toHaveAttribute("aria-invalid", "true");
  await expect(page.locator("#invoice-line-0-price-error")).toHaveText("قیمت هر واحد را وارد کنید.");
  await price.fill("900");
  const normalPriceBorder = await price.evaluate((element) => getComputedStyle(element).borderColor);
  await price.fill("0");
  await expect(price).not.toHaveAttribute("aria-invalid", "true");
  await expect(page.locator("#invoice-line-0-price-error")).toHaveCount(0);
  const priceWarning = page.locator("#invoice-line-0-price-warning");
  await expect(priceWarning).toHaveText("قیمت این ردیف صفر است.");
  await expect(priceWarning).toHaveAttribute("data-variant", "warning");
  await expect(priceWarning).toHaveAttribute("data-warning-notice", "true");
  await expect(priceWarning).toHaveAttribute("role", "status");
  await expect(price).toHaveAttribute("data-field-warning", "true");
  await price.fill("500");
  await expect(priceWarning).toHaveText("قیمت فروش کمتر از قیمت خرید است");
  expect(await price.evaluate((element) => getComputedStyle(element).borderColor)).not.toBe(normalPriceBorder);
  await expectMessagesInsideCard();

  // A sale quantity above current stock is a warning, not a blocking error.
  await price.fill("900");
  await expect(priceWarning).toHaveCount(0);
  await expect(price).not.toHaveAttribute("data-field-warning", "true");
  await quantity.fill("6");
  const stockWarning = page.locator("#invoice-line-0-quantity-warning");
  await expect(stockWarning).toBeVisible();
  await expect(stockWarning).toContainText("موجودی کالا کافی نیست");
  await expect(quantity).toHaveAttribute("data-field-warning", "true");
  await expect(quantity).not.toHaveAttribute("aria-invalid", "true");
  await quantity.fill("2");
  await expect(stockWarning).toHaveCount(0);

  // The Jalali date field reports invalid and empty values with its own message.
  const date = page.locator("#invoice-date");
  await date.fill("۱۴۰۳/۱۳/۰۱");
  await expect(date).toHaveAttribute("aria-invalid", "true");
  const dateError = page.locator("#invoice-date-error");
  await expect(dateError).toHaveText("تاریخ را به شکل ۱۴۰۳/۱۲/۰۱ وارد کنید.");
  await date.fill("");
  await expect(dateError).toHaveText("تاریخ فاکتور را وارد کنید.");
  await date.fill("۱۴۰۴/۱۲/۲۹");
  await expect(date).not.toHaveAttribute("aria-invalid", "true");
  await expect(dateError).toHaveCount(0);

  // Submitting from the simple view with an invalid line switches to edit and focuses the first invalid field.
  await price.fill("");
  await page.getByRole("button", { name: "نمایش ساده" }).click();
  await expect(page.getByRole("button", { name: "ویرایش" })).toHaveAttribute("aria-pressed", "true");
  await expect(card).toHaveCount(0);
  await submit.click();
  await expect(page.locator("#invoice-line-0-price")).toBeVisible();
  await expect(price).toHaveAttribute("aria-invalid", "true");
  await expect(price).toBeFocused();
  await expect(page.locator("#invoice-line-0-price-error")).toBeVisible();
  await expect(validationNote).toContainText("ردیف ۱ · قیمت هر واحد");
  await price.fill("900");
  await expect(validationNote).toHaveCount(0);

  // A valid form still opens the confirmation dialog and posts.
  await submit.click();
  await expect(page.getByRole("heading", { name: "تأیید ثبت فاکتور" })).toBeVisible();
  await expect(page.getByRole("button", { name: "تأیید و ثبت" })).toBeEnabled();
  await page.getByRole("button", { name: "تأیید و ثبت" }).click();
  await expect(page.getByRole("heading", { name: "فاکتور ثبت شد" })).toBeVisible();
  await expect(page.getByRole("heading", { name: "تأیید ثبت فاکتور" })).toHaveCount(0);
});

test("invoice draft and archive actions surface validation errors instead of outputting", async ({ page }) => {
  await page.setViewportSize({ width: 1384, height: 900 });
  await seed(page, [], true, "کالای تست", false);

  let downloads = 0;
  page.on("download", () => { downloads += 1; });
  const title = page.locator("#invoice-title");
  const validationNote = page.locator("#invoice-validation-summary");

  // The PDF draft action is available in the summary card on every screen size.
  await page.getByRole("button", { name: "دانلود PDF" }).click();
  await expect(title).toHaveAttribute("aria-invalid", "true");
  await expect(title).toBeFocused();
  await expect(page.locator("#invoice-title-error")).toBeVisible();
  await expect(validationNote).toBeVisible();
  await expect(validationNote).toContainText("۲ مورد برای اصلاح لازم است");
  await expect(page.locator(".invoice-editor")).toBeVisible();
  await page.waitForTimeout(250);
  expect(downloads).toBe(0);

  await title.fill("بایگانی آزمایشی");
  await page.getByRole("button", { name: "بایگانی محلی بدون تغییر موجودی" }).click();
  await expect(page.locator("#invoice-add-first-product")).toBeFocused();
  await expect(page.locator("#invoice-title-error")).toHaveCount(0);
  await expect(validationNote).toContainText("۱ مورد برای اصلاح لازم است");
  await expect(validationNote).toContainText("حداقل یک ردیف کالا به فاکتور اضافه کنید.");
  await expect(page.getByRole("heading", { name: "فاکتور ثبت شد" })).toHaveCount(0);
  await expect(page.getByRole("heading", { name: "فاکتور روی دستگاه بایگانی شد" })).toHaveCount(0);
  expect(downloads).toBe(0);
});

test("switching an invoice line from unit to pack scales the price and line total", async ({ page }) => {
  await page.setViewportSize({ width: 1366, height: 900 });
  await seed(page, [], true, "کالای بسته‌ای", false, 6);
  await page.getByRole("button", { name: "ویرایش" }).click();
  await page.locator(".invoice-products-empty").getByRole("button", { name: "افزودن محصول" }).click();
  await page.getByRole("option", { name: /کالای بسته‌ای/ }).click();
  await page.getByRole("button", { name: "تأیید ۱ محصول" }).click();
  const line = page.locator("[data-invoice-line='0']");
  const totalText = async () => ((await line.locator(".invoice-line-total strong").textContent()) ?? "")
    .replace(/[۰-۹]/g, (digit) => String("۰۱۲۳۴۵۶۷۸۹".indexOf(digit)))
    .replace(/[٬,]/g, ",");
  await expect(page.getByLabel("قیمت ردیف 1")).toHaveValue("900");
  expect(await totalText()).toMatch(/^900\s/);

  await page.locator("#invoice-line-0-unit").click();
  await page.getByRole("option", { name: "بسته", exact: true }).click();
  await expect(page.getByLabel("قیمت ردیف 1")).toHaveValue("5,400");
  expect(await totalText()).toMatch(/^5,400\s/);

  await page.getByLabel("تعداد ردیف 1").fill("2");
  expect(await totalText()).toMatch(/^10,800\s/);

  await page.locator("#invoice-line-0-unit").click();
  await page.getByRole("option", { name: "عدد", exact: true }).click();
  await expect(page.getByLabel("قیمت ردیف 1")).toHaveValue("900");
  expect(await totalText()).toMatch(/^1,800\s/);
});

test("custom A5 invoice preview and physical dimensions", async ({ page }, testInfo) => {
  const mobile = testInfo.project.name.includes("mobile");
  await page.setViewportSize(mobile ? { width: 355, height: 750 } : { width: 1667, height: 869 });
  await seed(page, [
    { id: 701, invoice_type: "purchase", title: "سیستم سپهر", counterparty: "فروشگاه سپهر", status: "posted", total_amount: 13, actor_user_id: owner.id, actor_membership_id: owner.membership_id, post_operation_id: "history-701", posted_at: now, lines: [{ id: 1701, product_id: 501, product_name: "کالای تست", quantity: 3, unit: "عدد", pack_size: null, base_quantity: 3, unit_price: 13, line_total: 39, before_quantity: 2, after_quantity: 5, returned_base_quantity: 0 }] },
    { id: 702, invoice_type: "sale", title: "پیکسل", counterparty: "علی رضایی", status: "posted", total_amount: 210000, actor_user_id: owner.id, actor_membership_id: owner.membership_id, post_operation_id: "history-702", posted_at: now, lines: [{ id: 1702, product_id: 501, product_name: "کالای تست", quantity: 2, unit: "عدد", pack_size: null, base_quantity: 2, unit_price: 105000, line_total: 210000, before_quantity: 5, after_quantity: 3, returned_base_quantity: 0 }] },
  ]);

  await page.getByRole("tab", { name: "فاکتورهای ثبت‌شده" }).click();
  await page.getByRole("button",{name:"دریافت PDF"}).first().click();
  await page.getByRole("button",{name:"A5 عمودی با اعداد درشت"}).click();
  await expect(page.getByAltText("پیش‌نمایش صفحه اول")).toBeVisible();
  await page.getByRole("button",{name:"ذخیره تنظیمات"}).click();
  await expect(page.getByRole("button",{name:/ذخیره شد/})).toBeDisabled();
  await page.reload();
  await page.getByRole("tab",{name:"فاکتورهای ثبت‌شده"}).click();
  await page.getByRole("button",{name:"دریافت PDF"}).last().click();
  await expect(page.getByRole("radio",{name:"A5",exact:true})).toBeChecked();
  await expect(page.getByText("۱۹۰٪",{exact:true})).toBeVisible();
  await page.screenshot({path:testInfo.outputPath("preview.png")});
  const download = page.waitForEvent("download");
  await page.getByRole("button",{name:"ذخیره PDF"}).click();
  const file=await download;
  const path=await file.path(); const bytes=await import("node:fs/promises").then(fs=>fs.readFile(path!));
  expect(bytes.toString("latin1")).toContain("/MediaBox [0 0 419.53 595.28]");
  await file.saveAs(testInfo.outputPath("sample.pdf"));
  await page.getByRole("button",{name:"دریافت PDF"}).first().click();
  await page.getByRole("radio",{name:"افقی",exact:true}).click();
  const landscape = page.waitForEvent("download");
  await page.getByRole("button",{name:"ذخیره PDF"}).click();
  const landscapePath = await (await landscape).path();
  const wide = await import("node:fs/promises").then(fs=>fs.readFile(landscapePath!));
  expect(wide.toString("latin1")).toContain("/MediaBox [0 0 595.28 419.53]");
});
