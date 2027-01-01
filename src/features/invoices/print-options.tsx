import "./print-options.css";
import { useState, useEffect } from "react";
import {
  Dialog,
  Flex,
  Button,
  Text,
  Slider,
  SegmentedControl,
} from "@radix-ui/themes";
import { buildInvoiceDocument } from "./invoice-document";
import {
  renderInvoicePages,
  standard,
  dimensions,
  type Layout,
} from "./invoice-template-pdf";
import type { Invoice } from "./types";

import { assertSyncAccountCurrent } from "@/shared/lib/infrastructure/sync/sync-account-context";
import { toast } from "sonner";

function savedLayout(key: string): Layout | undefined {
  try {
    const data = JSON.parse(localStorage.getItem(key) ?? "null");
    if (
      !data ||
      !["A4", "A5"].includes(data.paper) ||
      typeof data.wide !== "boolean" ||
      ![0, 90, 180, 270].includes(data.rotation)
    )
      return;
    const result = {
      ...standard,
      paper: data.paper,
      wide: data.wide,
      rotation: data.rotation,
    };
    for (const field of [
      "title",
      "info",
      "columns",
      "font",
      "digits",
      "footer",
    ] as const) {
      const value = data[field];
      if (
        !Number.isInteger(value) ||
        value < 85 ||
        value > maxSize(field) ||
        value % 5 !== 0
      )
        return;
      result[field] = value;
    }
    return result;
  } catch {
    return;
  }
}
const maxSize = (key: string) =>
  key === "font" || key === "digits" ? 230 : 175;
const fa = (n: number) => n.toLocaleString("fa-IR");
export function PrintOptions({
  invoice,
  action,
  initial,
  close,
  apply,
}: {
  invoice: Invoice;
  action: "print" | "share" | "download";
  initial?: Layout;
  close: () => void;
  apply: (value: Layout) => void;
}) {
  const storageKey = `tanzim:invoice-layout:v1:${invoice.local_user_id}:${invoice.local_store_id}`;
  const [layout, set] = useState(
    () => savedLayout(storageKey) ?? initial ?? standard,
  );
  const [saved, markSaved] = useState<Layout>();
  function saveLayout() {
    if (!invoice.local_user_id || !invoice.local_store_id) return;
    try {
      assertSyncAccountCurrent({
        actorUserId: invoice.local_user_id,
        storeId: invoice.local_store_id,
      });
      localStorage.setItem(storageKey, JSON.stringify(layout));
      markSaved(layout);
      toast.success("ظاهر فاکتور برای دفعات بعد در این مرورگر ذخیره شد.");
    } catch {
      toast.error(
        "ذخیره تنظیمات انجام نشد. حساب فعال و مجوز ذخیره در مرورگر را بررسی کنید.",
      );
    }
  }
  const [image, show] = useState("");
  const [failed, fail] = useState(false);
  useEffect(() => {
    let active = true;
    fail(false);
    const timer = setTimeout(async () => {
      try {
        const [page] = await renderInvoicePages(
          buildInvoiceDocument(invoice),
          layout,
          0,
        );
        if (active) show(page.toDataURL());
      } catch {
        if (active) fail(true);
      }
    }, 90);
    return () => {
      active = false;
      clearTimeout(timer);
    };
  }, [invoice, layout]);
  return (
    <Dialog.Root
      open
      onOpenChange={(open) => {
        if (!open) close();
      }}
    >
      <Dialog.Content
        dir="rtl"
        className="invoice-layout-dialog"
        maxWidth="760px"
      >
        <Dialog.Title>تنظیم ظاهر فاکتور</Dialog.Title>
        <Dialog.Description size="2" color="gray">
          برای استفاده در فاکتورهای بعدی این فروشگاه، تنظیمات را در همین مرورگر
          ذخیره کنید.
        </Dialog.Description>
        <div className="invoice-layout-body">
          <Flex gap="5" wrap="wrap" align="center">
            <Flex direction="column" gap="2" style={{ flex: "1 1 240px" }}>
              <Button
                variant="soft"
                onClick={() =>
                  set({
                    rotation: layout.rotation,
                    paper: "A5",
                    wide: false,
                    font: 155,
                    digits: 190,
                    title: 125,
                    info: 140,
                    columns: 140,
                    footer: 135,
                  })
                }
              >
                A5 عمودی با اعداد درشت
              </Button>
              <Text size="2" weight="medium">
                کاغذ ·{" "}
                <bdi dir="ltr">{dimensions(layout).map(fa).join(" × ")}</bdi>{" "}
                میلی‌متر
              </Text>
              <SegmentedControl.Root
                value={layout.paper}
                onValueChange={(paper) =>
                  set({ ...layout, paper: paper === "A5" ? "A5" : "A4" })
                }
              >
                <SegmentedControl.Item value="A4">A4</SegmentedControl.Item>
                <SegmentedControl.Item value="A5">A5</SegmentedControl.Item>
              </SegmentedControl.Root>
              <SegmentedControl.Root
                value={layout.wide ? "wide" : "tall"}
                onValueChange={(v) => set({ ...layout, wide: v === "wide" })}
              >
                <SegmentedControl.Item value="tall">
                  عمودی
                </SegmentedControl.Item>
                <SegmentedControl.Item value="wide">افقی</SegmentedControl.Item>
              </SegmentedControl.Root>
              <Text size="2" weight="medium">
                چرخش برگه برای چاپگر · ساعت‌گرد
              </Text>
              <SegmentedControl.Root
                aria-label="چرخش برگه"
                value={String(layout.rotation)}
                onValueChange={(v) =>
                  set({ ...layout, rotation: Number(v) as Layout["rotation"] })
                }
              >
                {([0, 90, 180, 270] as const).map((deg) => (
                  <SegmentedControl.Item key={deg} value={String(deg)}>
                    {deg ? fa(deg) + "°" : "۰°"}
                  </SegmentedControl.Item>
                ))}
              </SegmentedControl.Root>
              {(
                [
                  "title",
                  "info",
                  "columns",
                  "font",
                  "digits",
                  "footer",
                ] as const
              ).map((key) => {
                const label = {
                  title: "عنوان فاکتور",
                  info: "مشخصات سربرگ",
                  columns: "عنوان ستون‌ها",
                  font: "شرح کالا",
                  digits: "تعداد و مبالغ",
                  footer: "جمع کل، امضاها و پانوشت",
                }[key];
                return (
                  <Flex key={key} direction="column" gap="3" py="1">
                    <Flex justify="between">
                      <Text size="2">{label}</Text>
                      <Text weight="bold" size="2">
                        {fa(layout[key])}٪
                      </Text>
                    </Flex>
                    <Slider
                      dir="ltr"
                      aria-label={label}
                      min={85}
                      max={maxSize(key)}
                      step={5}
                      value={[layout[key]]}
                      onValueChange={([v]) => set({ ...layout, [key]: v })}
                    />
                  </Flex>
                );
              })}
              <Text size="1" color="gray">
                متن‌های طولانی برای جا شدن در خانه کوچک می‌شوند.
              </Text>
              <Button variant="ghost" onClick={() => set(standard)}>
                بازگشت به پیش‌فرض
              </Button>
            </Flex>
            <Flex
              direction="column"
              align="center"
              gap="2"
              p="3"
              style={{
                flex: "1 1 265px",
                background: "var(--gray-3)",
                borderRadius: 14,
                minWidth: 0,
              }}
            >
              {failed ? (
                "پیش‌نمایش آماده نشد"
              ) : image ? (
                <img
                  alt="پیش‌نمایش صفحه اول"
                  src={image}
                  style={{
                    maxHeight: "48vh",
                    maxWidth: "100%",
                    boxShadow: "0 3px 12px #0002",
                  }}
                />
              ) : (
                "در حال آماده‌سازی…"
              )}
              <Text size="1" color="gray">
                پیش‌نمایش صفحه اول
              </Text>
            </Flex>
          </Flex>
        </div>
        <Flex
          gap="2"
          wrap="wrap"
          justify="end"
          className="invoice-layout-actions"
        >
          <Button
            type="button"
            variant="solid"
            style={{ marginInlineEnd: "auto" }}
            disabled={!invoice.local_user_id || !invoice.local_store_id || saved === layout}
            onClick={saveLayout}
          >
            {saved === layout ? "ذخیره شد ✓" : "ذخیره تنظیمات"}
          </Button>
          <Button color="gray" variant="soft" onClick={close}>
            انصراف
          </Button>
          <Button onClick={() => apply(layout)}>
            {
              {
                print: "ادامه چاپ",
                share: "ادامه ارسال",
                download: "ذخیره PDF",
              }[action]
            }
          </Button>
        </Flex>
      </Dialog.Content>
    </Dialog.Root>
  );
}
