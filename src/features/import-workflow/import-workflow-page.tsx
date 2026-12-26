import { CameraIcon, FileTextIcon, UploadIcon } from "@radix-ui/react-icons";
import { Box, Tabs } from "@radix-ui/themes";
import { PageGuide } from "@/features/app/layout/page-guide";
import { ExcelImport } from "@/features/app/inventory/components/excel-import";
import { ProductOcrImport } from "./product-ocr-import";
import "./import-workflow.css";

type ImportMethod = "excel" | "camera";

export function ImportWorkflowPage({ method, onMethodChange }: { method: ImportMethod; onMethodChange: (method: ImportMethod) => void }) {
  return <Box dir="rtl" className="space-y-6 import-workflow-page">
    <PageGuide section="ابزارها" sectionTo="/tools" title="ورودی" description="برای ورود گروهی محصولات، فایل اکسل یا تصویر را انتخاب کنید." icon={UploadIcon} helpTopic="files" />
    <Tabs.Root value={method} onValueChange={(value) => onMethodChange(value === "camera" ? "camera" : "excel")} dir="rtl">
      <Tabs.List className="import-methods" aria-label="روش ورود محصولات" data-spotlight-id="import-methods">
        <Tabs.Trigger value="excel"><FileTextIcon aria-hidden="true" /> فایل اکسل</Tabs.Trigger>
        <Tabs.Trigger value="camera"><CameraIcon aria-hidden="true" /> اسکن با دوربین</Tabs.Trigger>
      </Tabs.List>
      <Tabs.Content value="excel" forceMount hidden={method !== "excel"} className="import-method-content"><ExcelImport embedded /></Tabs.Content>
      <Tabs.Content value="camera" forceMount hidden={method !== "camera"} className="import-method-content"><ProductOcrImport /></Tabs.Content>
    </Tabs.Root>
  </Box>;
}
