import { useState } from "react";
import { CameraIcon, FileTextIcon, UploadIcon } from "@radix-ui/react-icons";
import { Box, Card, Text } from "@radix-ui/themes";
import { PageGuide } from "@/features/app/layout/page-guide";
import { Button } from "@/shared/ui/button/button";
import { ExcelImport } from "@/features/app/inventory/components/excel-import";
import { isMockOcrVisible } from "./mock-ocr-flags";
import { MockOcrImport } from "./mock-ocr-import";
import "./import-workflow.css";

export function ImportWorkflowPage() {
  const mockVisible = isMockOcrVisible();
  const [method, setMethod] = useState<"excel" | "camera">("excel");
  return <Box dir="rtl" className="space-y-6 import-workflow-page">
    <PageGuide section="ابزارها" sectionTo="/tools" title="ورودی" description="روش ورود اطلاعات را انتخاب کنید؛ فایل Excel بدون تغییر در دسترس است و اسکن دوربین فعلاً یک جریان آزمایشی و قابل‌جایگزینی است." icon={UploadIcon} helpTopic="files" />
    <div className="import-methods" role="tablist" aria-label="روش ورود اطلاعات">
      <Card className={method === "excel" ? "active" : ""}><FileTextIcon width="24" height="24" /><Box><Text weight="bold">فایل Excel</Text><Text as="div" size="2" color="gray">ورود گروهی از الگوی xlsx</Text></Box><Button variant={method === "excel" ? "solid" : "soft"} onClick={() => setMethod("excel")}>انتخاب</Button></Card>
      {mockVisible && <Card className={method === "camera" ? "active" : ""}><CameraIcon width="24" height="24" /><Box><Text weight="bold">اسکن با دوربین</Text><Text as="div" size="2" color="gray">Mock OCR؛ فقط محیط توسعه و QA</Text></Box><Button variant={method === "camera" ? "solid" : "soft"} onClick={() => setMethod("camera")}>انتخاب</Button></Card>}
    </div>
    {method === "excel" ? <ExcelImport embedded /> : <MockOcrImport />}
  </Box>;
}
