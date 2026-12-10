import { Flex } from "@radix-ui/themes";
import { CheckCircledIcon, MixerHorizontalIcon, ReaderIcon, TrashIcon } from "@radix-ui/react-icons";

import { Button } from "@/shared/ui/button/button";

type Props = {
  selectedCount: number;
  allVisibleSelected: boolean;
  deleting?: boolean;
  onSelectAll: () => void;
  onEdit: () => void;
  onDelete: () => void;
  onPrint?: () => void;
};

export function BulkSelectionActions({
  selectedCount,
  allVisibleSelected,
  deleting = false,
  onSelectAll,
  onEdit,
  onDelete,
  onPrint,
}: Props) {
  const localizedCount = selectedCount.toLocaleString("fa-IR");

  return (
    <Flex
      gap="2"
      align="center"
      className="bulk-selection-actions fixed z-60"
      aria-label="عملیات گروهی محصولات"
    >
      <Button
        type="button"
        color="violet"
        variant="outline"
        aria-label="انتخاب همه محصولات نمایش‌داده‌شده"
        className="bulk-selection-button bulk-selection-button--select-all"
        disabled={allVisibleSelected}
        onClick={onSelectAll}
      >
        <CheckCircledIcon width="18" height="18" /><span>{allVisibleSelected ? "همه انتخاب شدند" : "انتخاب همه"}</span>
      </Button>
      {onPrint ? <Button
        type="button"
        color="green"
        variant="outline"
        aria-label={`چاپ لیبل ${localizedCount} محصول`}
        className="bulk-selection-button"
        onClick={onPrint}
      >
        <ReaderIcon width="18" height="18" /><span>چاپ لیبل</span>
      </Button> : null}
      <Button
        type="button"
        color="red"
        variant="soft"
        aria-label={`حذف گروهی ${localizedCount} محصول`}
        className="bulk-selection-button"
        loading={deleting}
        onClick={onDelete}
      >
        <TrashIcon width="18" height="18" /><span>حذف</span>
      </Button>
      <Button
        type="button"
        aria-label={`ویرایش گروهی ${localizedCount} محصول`}
        className="bulk-selection-button"
        onClick={onEdit}
      >
        <MixerHorizontalIcon width="18" height="18" /><span>ویرایش {localizedCount}</span>
      </Button>
    </Flex>
  );
}
