import { CameraIcon, FileTextIcon, UploadIcon } from "@radix-ui/react-icons";
import { Box, Card, Flex, Select, Tabs, Text } from "@radix-ui/themes";
import { Link } from "@tanstack/react-router";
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
        <Card mb="4">
          <Flex align="center" justify="between" gap="3" wrap="wrap">
            <Text size="2">برای وارد کردن اطلاعات از سایر برنامه‌ها با پشتیبانی تنظیم ارتباط برقرار کنید.</Text>
            <Text size="2" weight="bold" color="violet" asChild>
              <Link to="/setting/support" className="underline underline-offset-4">تماس با پشتیبانی</Link>
            </Text>
          </Flex>
        </Card>
        <Importer embedded />
      </Tabs.Content>
      <Tabs.Content value="camera" forceMount hidden={method !== "camera"} className="import-method-content"><ProductOcrImport /></Tabs.Content>
    </Tabs.Root>
  </Box>;
}
