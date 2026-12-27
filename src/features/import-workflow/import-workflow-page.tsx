import { ArrowLeftIcon, CameraIcon, FileTextIcon, UploadIcon } from "@radix-ui/react-icons";
import { Box, Button, Flex, Heading, Select, Tabs, Text } from "@radix-ui/themes";
import { Link } from "@tanstack/react-router";
import { Headphones } from "lucide-react";
import { useState } from "react";
import { PageGuide } from "@/features/app/layout/page-guide";
import { ExcelImport } from "@/features/app/inventory/components/excel-import";
import { ProductOcrImport } from "./product-ocr-import";
import "./import-workflow.css";

type ImportMethod = "excel" | "camera";

const FILE_FORMATS = {
  xlsx: { label: "اکسل (.xlsx)", Importer: ExcelImport },
} as const;

export function ImportWorkflowPage({ method, onMethodChange }: { method: ImportMethod; onMethodChange: (method: ImportMethod) => void }) {
  const [fileFormat, setFileFormat] = useState<keyof typeof FILE_FORMATS>("xlsx");
  const { Importer } = FILE_FORMATS[fileFormat];
  return <Box dir="rtl" className="space-y-6 import-workflow-page">
    <PageGuide section="ابزارها" sectionTo="/tools" title="ورودی" description="محصولات را به‌صورت گروهی از فایل یا با اسکن دوربین وارد کنید." icon={UploadIcon} helpTopic="files" />
    <Tabs.Root value={method} onValueChange={(value) => onMethodChange(value === "camera" ? "camera" : "excel")} dir="rtl">
      <Tabs.List className="import-methods" aria-label="روش ورود محصولات" data-spotlight-id="import-methods">
        <Tabs.Trigger value="excel"><FileTextIcon aria-hidden="true" /> فایل</Tabs.Trigger>
        <Tabs.Trigger value="camera"><CameraIcon aria-hidden="true" /> اسکن با دوربین</Tabs.Trigger>
      </Tabs.List>
      <Tabs.Content value="excel" forceMount hidden={method !== "excel"} className="import-method-content">
        <Flex align="center" gap="3" mb="4">
          <Text id="import-file-format-label" size="2" weight="medium">نوع فایل</Text>
          <Select.Root dir="rtl" value={fileFormat} onValueChange={(value) => {
            if (Object.hasOwn(FILE_FORMATS, value)) setFileFormat(value as keyof typeof FILE_FORMATS);
          }}>
            <Select.Trigger aria-labelledby="import-file-format-label" />
            <Select.Content>
              {Object.entries(FILE_FORMATS).map(([format, config]) => (
                <Select.Item key={format} value={format}>{config.label}</Select.Item>
              ))}
            </Select.Content>
          </Select.Root>
        </Flex>
        <section className="import-support" aria-labelledby="import-support-title">
          <span className="import-support__icon" aria-hidden="true"><Headphones size={24} /></span>
          <div className="import-support__copy">
            <Heading as="h2" id="import-support-title" size="4">انتقال اطلاعات از نرم‌افزارهای دیگر</Heading>
            <Text as="p" size="2">اگر اطلاعاتتان در برنامهٔ دیگری است، برای انتقال آن از پشتیبانی تنظیم کمک بگیرید.</Text>
          </div>
          <Button asChild size="3" color="violet" variant="solid" className="import-support__action">
            <Link to="/setting/support">تماس با پشتیبانی <ArrowLeftIcon aria-hidden="true" /></Link>
          </Button>
        </section>
        <Importer embedded />
      </Tabs.Content>
      <Tabs.Content value="camera" forceMount hidden={method !== "camera"} className="import-method-content"><ProductOcrImport /></Tabs.Content>
    </Tabs.Root>
  </Box>;
}
