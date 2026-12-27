import { z } from "zod";
import { MAX_PRODUCT_QUANTITY, PRODUCT_QUANTITY_LIMIT_MESSAGE } from "../domain/inventory-quantity";
import {
  MAX_PRODUCT_NAME_LENGTH,
  MAX_PRODUCT_NOTE_LENGTH,
  MAX_PRODUCT_PRICE,
  productNameError,
} from "../domain/product-validation";
import { formatMoney } from "@/shared/lib/money/money";

const catalogProductSchema = z.object({
  id: z.number(),

  industry_id: z.number(),

  name: z.string(),

  description: z.string().nullable(),

  brand: z.string().nullable(),

  image_url: z.string().nullable(),

  is_packaged: z.boolean(),

  pack_size: z.number().int("تعداد هر بسته باید عدد صحیح باشد").positive("تعداد هر بسته باید حداقل یک باشد").nullable(),

  created_at: z.string(),
}).superRefine((value, context) => {
  if (value.is_packaged && value.pack_size == null) {
    context.addIssue({
      code: "custom",
      path: ["pack_size"],
      message: "تعداد واحد در هر بسته الزامی است",
    });
  }
});

export const productSchema = z.object({
  id: z.number(),

  catalog_product_id: z.number(),

  is_catalog_backed: z.boolean(),

  category_id: z.number().nullable(),

  label_ids: z.array(z.number().int()),

  quantity: z.coerce.number()
    .int("موجودی محصول باید یک عدد صحیح باشد")
    .min(0, "موجودی محصول نمی‌تواند منفی باشد")
    .max(MAX_PRODUCT_QUANTITY, PRODUCT_QUANTITY_LIMIT_MESSAGE),

  price: z.coerce.number({ error: "قیمت نامعتبر است" }).min(0, "قیمت نامعتبر است").superRefine((val, ctx) => {
    if (val > MAX_PRODUCT_PRICE) {
      ctx.addIssue({ code: "custom", message: `قیمت نمی‌تواند بیشتر از ${formatMoney(MAX_PRODUCT_PRICE)} باشد` });
    }
  }),

  sale_price: z.number({ error: "قیمت فروش باید عدد صحیح و نامنفی باشد" }).int("قیمت فروش باید عدد صحیح باشد").min(0, "قیمت فروش نمی‌تواند منفی باشد").nullable().superRefine((val, ctx) => {
    if (val != null && val > MAX_PRODUCT_PRICE) {
      ctx.addIssue({ code: "custom", message: `قیمت فروش نمی‌تواند بیشتر از ${formatMoney(MAX_PRODUCT_PRICE)} باشد` });
    }
  }),

  purchase_price: z.number({ error: "قیمت خرید باید عدد صحیح و نامنفی باشد" }).int("قیمت خرید باید عدد صحیح باشد").min(0, "قیمت خرید نمی‌تواند منفی باشد").nullable().superRefine((val, ctx) => {
    if (val != null && val > MAX_PRODUCT_PRICE) {
      ctx.addIssue({ code: "custom", message: `قیمت خرید نمی‌تواند بیشتر از ${formatMoney(MAX_PRODUCT_PRICE)} باشد` });
    }
  }),

  custom_label: z.string().max(MAX_PRODUCT_NAME_LENGTH, `نام محصول نباید بیشتر از ${MAX_PRODUCT_NAME_LENGTH.toLocaleString("fa-IR")} کاراکتر باشد`).nullable(),

  image_url: z.string().nullable(),

  note: z.string().max(MAX_PRODUCT_NOTE_LENGTH, `یادداشت نباید بیشتر از ${MAX_PRODUCT_NOTE_LENGTH.toLocaleString("fa-IR")} کاراکتر باشد`).nullable(),

  low_stock_threshold: z.coerce.number()
    .int("آستانه هشدار موجودی باید عدد صحیح باشد")
    .min(0, "آستانه هشدار موجودی نمی‌تواند منفی باشد")
    .max(MAX_PRODUCT_QUANTITY, PRODUCT_QUANTITY_LIMIT_MESSAGE),

  low_stock_alert: z.boolean(),

  is_hidden: z.boolean(),

  deleted_at: z.string().nullable(),

  status: z.enum(["in_stock", "low_stock", "out_of_stock"]),

  created_at: z.string(),

  updated_at: z.string(),

  catalog_product: catalogProductSchema,

  image: z.instanceof(File).nullable().optional(),

  remove_image: z.boolean().optional(),
}).superRefine((value, context) => {
  if (!value.is_catalog_backed) {
    const candidate = value.custom_label?.trim() || value.catalog_product?.name?.trim() || "";
    const error = productNameError(candidate, { required: true, label: "نام محصول" });
    if (error) {
      context.addIssue({
        code: "custom",
        path: ["custom_label"],
        message: error,
      });
    }
  } else if (value.custom_label != null) {
    const error = productNameError(value.custom_label, { required: false, label: "لیبل سفارشی" });
    if (error) {
      context.addIssue({
        code: "custom",
        path: ["custom_label"],
        message: error,
      });
    }
  }
});

export type ProductFormValues = z.infer<typeof productSchema>;
