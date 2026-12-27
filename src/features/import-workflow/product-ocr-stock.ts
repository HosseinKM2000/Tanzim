import { createProductInitialValues } from "@/features/app/inventory/form/product-form.initial";
import { assertProductQuantity } from "@/features/app/inventory/domain/inventory-quantity";
import { inventoryRepository } from "@/features/app/inventory/services/inventory.repository";
import { inventoryService } from "@/features/app/inventory/services/inventory-service";
import type { ProductInput } from "@/features/app/inventory/types";
import { accessState } from "@/shared/access/access-state";
import { assertSyncAccountCurrent, type SyncAccountContext } from "@/shared/lib/infrastructure/sync/sync-account-context";
import type { ReviewRow, StockDirection } from "./product-import-domain";

export type OcrStockOptions = { direction: StockDirection; updatePrices: boolean };

function requireImportAccess(scope: SyncAccountContext) {
  assertSyncAccountCurrent(scope);
  accessState.requireWrite();
  accessState.requireStorePermission("tools.import");
  accessState.requireCapability("import.xlsx");
  accessState.requireTool("import");
}

function deltaFor(row: ReviewRow, direction: StockDirection): number {
  return (row.quantityValue ?? 0) * (direction === "increase" ? 1 : -1);
}

function existingPriceChanges(row: ReviewRow, options: OcrStockOptions): ProductInput {
  return !options.updatePrices ? {} : {
    ...(row.salePriceValue != null ? { sale_price: row.salePriceValue } : {}),
    ...(row.purchasePriceValue != null ? { purchase_price: row.purchasePriceValue } : {}),
  };
}

export async function validateProductOcrStock(rows: ReviewRow[], options: OcrStockOptions, scope: SyncAccountContext) {
  requireImportAccess(scope);
  const products = await inventoryRepository.getAll();
  assertSyncAccountCurrent(scope);
  const byId = new Map(products.map(product => [product.id, product]));
  const newRows = rows.filter(row => row.state === "NEW");
  if (newRows.length) {
    accessState.requireStorePermission("products.create");
    if (options.direction === "decrease" && newRows.some(row => (row.quantityValue ?? 0) > 0)) {
      throw new Error("برای کاهش تعداد یک کالای جدید، ابتدا آن را با موجودی صفر ثبت کنید و سپس موجودی را اصلاح کنید.");
    }
    accessState.requireInventoryCapacity(products.length + newRows.length - 1);
  }
  for (const row of rows) {
    if (row.state === "INVALID" || row.state === "AMBIGUOUS") {
      throw new Error("ردیف‌های نیازمند اصلاح را بررسی کنید.");
    }
    const newProduct = row.state === "NEW";
    if (row.purchasePriceValue != null && (newProduct || options.updatePrices)) accessState.requireStorePermission("products.purchase_price.change");
    if (row.salePriceValue != null && (newProduct || options.updatePrices)) accessState.requireStorePermission("products.sale_price.change");
    if (newProduct) continue;
    const product = row.matchedProductId != null ? byId.get(row.matchedProductId) : undefined;
    if (!product || product.deleted_at) throw new Error(`«${row.name}» دیگر در موجودی در دسترس نیست.`);
    const delta = deltaFor(row, options.direction);
    if (delta) accessState.requireStorePermission("products.quantity.change");
    assertProductQuantity(product.quantity + delta);
  }
}

export async function applyProductOcrStock(row: ReviewRow, options: OcrStockOptions, scope: SyncAccountContext) {
  requireImportAccess(scope);
  if (row.state === "NEW") {
    const product = createProductInitialValues();
    await inventoryService.create({
      ...product, custom_label: row.name, quantity: row.quantityValue ?? 0,
      price: row.salePriceValue ?? 0, sale_price: row.salePriceValue, purchase_price: row.purchasePriceValue,
      price_missing: row.salePriceValue == null, catalog_product: { ...product.catalog_product, name: row.name },
    });
    return;
  }

  const product = row.matchedProductId != null ? await inventoryRepository.get(row.matchedProductId) : undefined;
  assertSyncAccountCurrent(scope);
  if (!product || product.deleted_at) throw new Error(`«${row.name}» دیگر در موجودی در دسترس نیست.`);
  const delta = deltaFor(row, options.direction);
  const changes = existingPriceChanges(row, options);
  if (delta) {
    const quantity = product.quantity + delta;
    assertProductQuantity(quantity);
    changes.quantity = quantity;
  }
  if (Object.keys(changes).length) await inventoryService.update(product.id, changes);
}
