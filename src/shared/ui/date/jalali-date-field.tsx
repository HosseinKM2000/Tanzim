import { IconButton, Popover, TextField } from "@radix-ui/themes";
import { ChevronLeft, ChevronRight, CalendarDays } from "lucide-react";
import { jalaaliMonthLength, toGregorian, toJalaali } from "jalaali-js";
import { formatGregorianDateOnly, gregorianToJalaliInput, parseGregorianDate, parseJalaliDate } from "@/shared/lib/date/jalali";
import { FieldMessage } from "@/shared/ui/form/field/field-message";
import { useMemo, useState, type ReactNode } from "react";

type Props = {
  id: string;
  label: ReactNode;
  value: string;
  onChange: (value: string) => void;
  onBlur?: () => void;
  error?: string | null;
  warning?: string | null;
  required?: boolean;
  icon?: ReactNode;
};

type CalendarMode = "jalali" | "gregorian";
type CalendarMonth = { year: number; month: number };

const weekDays = ["ش", "ی", "د", "س", "چ", "پ", "ج"];
const jalaliMonths = ["فروردین", "اردیبهشت", "خرداد", "تیر", "مرداد", "شهریور", "مهر", "آبان", "آذر", "دی", "بهمن", "اسفند"];
const gregorianMonths = ["ژانویه", "فوریه", "مارس", "آوریل", "مه", "ژوئن", "ژوئیه", "اوت", "سپتامبر", "اکتبر", "نوامبر", "دسامبر"];

function pad(value: number) { return value.toString().padStart(2, "0"); }
function isoFromParts(year: number, month: number, day: number) { return `${year.toString().padStart(4, "0")}-${pad(month)}-${pad(day)}`; }
function currentMonth(mode: CalendarMode, iso: string | null): CalendarMonth {
  const today = new Date();
  const source = iso ? new Date(`${iso}T12:00:00Z`) : today;
  if (mode === "gregorian") return { year: source.getUTCFullYear(), month: source.getUTCMonth() + 1 };
  const result = toJalaali(source.getUTCFullYear(), source.getUTCMonth() + 1, source.getUTCDate());
  return { year: result.jy, month: result.jm };
}
function monthDays(mode: CalendarMode, view: CalendarMonth) {
  if (mode === "jalali") return jalaaliMonthLength(view.year, view.month);
  return new Date(Date.UTC(view.year, view.month, 0)).getUTCDate();
}
function dayIso(mode: CalendarMode, view: CalendarMonth, day: number) {
  if (mode === "gregorian") return isoFromParts(view.year, view.month, day);
  const result = toGregorian(view.year, view.month, day);
  return isoFromParts(result.gy, result.gm, result.gd);
}

export function JalaliDateField({ id, label, value, onChange, onBlur, error, warning, required = false, icon }: Props) {
  const [calendarOpen, setCalendarOpen] = useState(false);
  const [mode, setMode] = useState<CalendarMode>("jalali");
  const selectedIso = parseJalaliDate(value);
  const [view, setView] = useState<CalendarMonth>(() => currentMonth("jalali", selectedIso));
  const [gregorianDraft, setGregorianDraft] = useState<string | null>(null);
  const displayedValue = mode === "jalali" ? value : gregorianDraft ?? (selectedIso ? formatGregorianDateOnly(selectedIso) : "");
  const parsedDisplayedValue = mode === "jalali" ? parseJalaliDate(displayedValue) : parseGregorianDate(displayedValue);
  const internalInvalid = displayedValue.trim().length > 0 && parsedDisplayedValue == null;
  const formatHint = mode === "jalali" ? "۱۴۰۳/۱۲/۰۱" : "2025/02/19";
  const message = error ?? (internalInvalid ? `تاریخ را به شکل ${formatHint} وارد کنید.` : null);
  const errorId = `${id}-error`;
  const warningId = `${id}-warning`;
  const describedBy = [message ? errorId : null, !message && warning ? warningId : null].filter(Boolean).join(" ") || undefined;
  const cells = useMemo(() => {
    const firstIso = dayIso(mode, view, 1);
    const firstWeekDay = (new Date(`${firstIso}T12:00:00Z`).getUTCDay() + 1) % 7;
    return [...Array(firstWeekDay).fill(null), ...Array.from({ length: monthDays(mode, view) }, (_, index) => index + 1)];
  }, [mode, view]);
  const todayIso = new Date().toLocaleDateString("en-CA", { timeZone: "Asia/Tehran" });
  const changeMonth = (amount: number) => setView((current) => {
    const zeroBased = current.year * 12 + current.month - 1 + amount;
    return { year: Math.floor(zeroBased / 12), month: zeroBased % 12 + 1 };
  });
  const changeMode = (next: CalendarMode) => {
    setMode(next);
    setGregorianDraft(null);
    setView(currentMonth(next, selectedIso));
  };
  const selectIso = (iso: string) => {
    const next = gregorianToJalaliInput(iso);
    if (next) {
      onChange(next);
      setGregorianDraft(mode === "gregorian" ? formatGregorianDateOnly(iso) : null);
    }
  };
  return (
    <label htmlFor={id} className="jalali-date-field">
      <span>
        {label}
        {required ? <b aria-hidden="true"> *</b> : null}
      </span>
      <TextField.Root
        id={id}
        dir="ltr"
        inputMode="numeric"
        autoComplete="off"
        placeholder={formatHint}
        value={displayedValue}
        required={required || undefined}
        aria-required={required || undefined}
        aria-invalid={message ? true : undefined}
        aria-describedby={describedBy}
        onClick={() => setCalendarOpen(true)}
        onBlur={onBlur}
        onChange={(event) => {
          const next = event.target.value;
          if (mode === "jalali") onChange(next);
          else {
            setGregorianDraft(next);
            const iso = parseGregorianDate(next);
            if (iso) selectIso(iso);
          }
        }}
      >
        <TextField.Slot side="right" className="jalali-date-slot date-picker-trigger-slot">
          <Popover.Root open={calendarOpen} onOpenChange={(open) => {
            setCalendarOpen(open);
            if (open) setView(currentMonth(mode, parseJalaliDate(value)));
          }}>
            <Popover.Trigger>
              <IconButton type="button" size="1" variant="ghost" aria-label="بازکردن تقویم">{icon ?? <CalendarDays aria-hidden="true" />}</IconButton>
            </Popover.Trigger>
            <Popover.Content className="date-picker-popover" dir="rtl" sideOffset={8} align="end">
              <div className="date-picker-mode" aria-label="نوع تقویم">
                <button type="button" data-active={mode === "jalali"} onClick={() => changeMode("jalali")}>شمسی</button>
                <button type="button" data-active={mode === "gregorian"} onClick={() => changeMode("gregorian")}>میلادی</button>
              </div>
              <div className="date-picker-heading">
                <IconButton type="button" size="1" variant="ghost" aria-label="ماه بعد" onClick={() => changeMonth(1)}><ChevronRight /></IconButton>
                <strong>{(mode === "jalali" ? jalaliMonths : gregorianMonths)[view.month - 1]} {view.year.toLocaleString("fa-IR", { useGrouping: false })}</strong>
                <IconButton type="button" size="1" variant="ghost" aria-label="ماه قبل" onClick={() => changeMonth(-1)}><ChevronLeft /></IconButton>
              </div>
              <div className="date-picker-grid" role="grid" aria-label="روزهای ماه">
                {weekDays.map((day) => <span className="date-picker-weekday" key={day} role="columnheader">{day}</span>)}
                {cells.map((day, index) => day == null ? <span key={`empty-${index}`} /> : (() => {
                  const iso = dayIso(mode, view, day);
                  return <Popover.Close key={iso}><button type="button" className="date-picker-day" data-selected={iso === selectedIso} data-today={iso === todayIso} aria-label={`${day} ${(mode === "jalali" ? jalaliMonths : gregorianMonths)[view.month - 1]}`} onClick={() => selectIso(iso)}>{day.toLocaleString("fa-IR")}</button></Popover.Close>;
                })())}
              </div>
              <Popover.Close><button type="button" className="date-picker-today" onClick={() => selectIso(todayIso)}>انتخاب امروز</button></Popover.Close>
            </Popover.Content>
          </Popover.Root>
        </TextField.Slot>
      </TextField.Root>
      <FieldMessage id={errorId} variant="error">{message}</FieldMessage>
      <FieldMessage id={warningId} variant="warning">{!message ? warning : null}</FieldMessage>
    </label>
  );
}
