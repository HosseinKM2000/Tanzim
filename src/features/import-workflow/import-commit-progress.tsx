import { CheckCircledIcon, ExclamationTriangleIcon, UpdateIcon } from "@radix-ui/react-icons";
import { Progress, Text } from "@radix-ui/themes";

export type ImportCommitPhase = "idle" | "running" | "complete" | "error";

type ImportCommitProgressProps = {
  phase: ImportCommitPhase;
  done: number;
  total: number;
  message?: string;
};

export function ImportCommitProgress({ phase, done, total, message }: ImportCommitProgressProps) {
  const safeTotal = Math.max(0, total);
  const safeDone = Math.min(Math.max(0, done), safeTotal || done);
  const percent = safeTotal > 0 ? Math.round((safeDone / safeTotal) * 100) : 0;
  const visible = phase !== "idle";
  const title = phase === "complete"
    ? "افزودن محصولات کامل شد"
    : phase === "error"
      ? "افزودن محصولات متوقف شد"
      : "در حال افزودن محصولات";
  const Icon = phase === "complete" ? CheckCircledIcon : phase === "error" ? ExclamationTriangleIcon : UpdateIcon;

  return (
    <div className="import-commit-progress-slot" aria-hidden={!visible}>
      <div className="import-commit-progress" data-phase={phase} data-visible={visible}>
        <div className="import-commit-progress__heading">
          <span className="import-commit-progress__icon" aria-hidden="true"><Icon /></span>
          <div>
            <Text as="div" size="2" weight="bold">{title}</Text>
            <Text as="div" size="1" color="gray">
              {message ?? (safeTotal > 0
                ? `${safeDone.toLocaleString("fa-IR")} از ${safeTotal.toLocaleString("fa-IR")} محصول پردازش شده است`
                : "در حال آماده‌سازی اطلاعات…")}
            </Text>
          </div>
          {safeTotal > 0 ? <Text className="import-commit-progress__percent" size="2" weight="bold">{percent.toLocaleString("fa-IR")}٪</Text> : null}
        </div>
        <Progress
          className="import-commit-progress__line"
          value={percent}
          aria-label="پیشرفت افزودن محصولات"
          aria-valuetext={safeTotal > 0 ? `${safeDone} از ${safeTotal}` : "در حال آماده‌سازی"}
        />
      </div>
    </div>
  );
}
