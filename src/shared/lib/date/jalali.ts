import { isValidJalaaliDate, toGregorian, toJalaali } from "jalaali-js";

const latinDigits = "0123456789";
const persianDigits = "۰۱۲۳۴۵۶۷۸۹";
const arabicDigits = "٠١٢٣٤٥٦٧٨٩";
const dateOnlyPattern = /^(\d{4})\/(\d{2})\/(\d{2})$/;

export function normalizeDateDigits(value: string) {
  return [...value].map((character) => {
    const persian = persianDigits.indexOf(character);
    if (persian >= 0) return latinDigits[persian];
    const arabic = arabicDigits.indexOf(character);
    return arabic >= 0 ? latinDigits[arabic] : character;
  }).join("");
}

function parts(value: Date, timeZone: string) {
  const formatter = new Intl.DateTimeFormat("fa-IR-u-ca-persian-nu-latn", {
    timeZone, year: "numeric", month: "2-digit", day: "2-digit",
  });
  const values = Object.fromEntries(formatter.formatToParts(value).map((part) => [part.type, part.value]));
  return { year: Number(values.year), month: Number(values.month), day: Number(values.day) };
}

function faDigits(value: string) {
  return value.replace(/\d/g, (digit) => persianDigits[Number(digit)]);
}

export function formatJalaliDate(value: Date | string | number, timeZone = "Asia/Tehran") {
  const date = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(date.getTime())) return "—";
  const result = parts(date, timeZone);
  return faDigits(`${result.year.toString().padStart(4, "0")}/${result.month.toString().padStart(2, "0")}/${result.day.toString().padStart(2, "0")}`);
}

export function formatJalaliDateTime(value: Date | string | number, timeZone = "Asia/Tehran") {
  const date = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(date.getTime())) return "—";
  const time = new Intl.DateTimeFormat("fa-IR-u-nu-latn", { timeZone, hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).format(date);
  return `${formatJalaliDate(date, timeZone)} ${faDigits(time)}`;
}

export function parseJalaliDate(value: string): string | null {
  const normalized = normalizeDateDigits(value.trim());
  const match = dateOnlyPattern.exec(normalized);
  if (!match) return null;
  const target = { year: Number(match[1]), month: Number(match[2]), day: Number(match[3]) };
  if (target.year < 1200 || target.year > 1700 || !isValidJalaaliDate(target.year, target.month, target.day)) return null;
  const gregorian = toGregorian(target.year, target.month, target.day);
  return `${gregorian.gy.toString().padStart(4, "0")}-${gregorian.gm.toString().padStart(2, "0")}-${gregorian.gd.toString().padStart(2, "0")}`;
}

export function parseGregorianDate(value: string): string | null {
  const normalized = normalizeDateDigits(value.trim());
  const match = dateOnlyPattern.exec(normalized);
  if (!match) return null;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const date = new Date(Date.UTC(year, month - 1, day));
  if (year < 1900 || year > 2200 || date.getUTCFullYear() !== year || date.getUTCMonth() !== month - 1 || date.getUTCDate() !== day) return null;
  return `${match[1]}-${match[2]}-${match[3]}`;
}

export function gregorianToJalaliInput(isoDate: string): string | null {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(isoDate);
  if (!match) return null;
  const jalali = toJalaali(Number(match[1]), Number(match[2]), Number(match[3]));
  return faDigits(`${jalali.jy.toString().padStart(4, "0")}/${jalali.jm.toString().padStart(2, "0")}/${jalali.jd.toString().padStart(2, "0")}`);
}

export function formatGregorianDateOnly(isoDate: string): string {
  return /^\d{4}-\d{2}-\d{2}$/.test(isoDate) ? isoDate.replaceAll("-", "/") : "—";
}

export function formatJalaliDateOnly(isoDate: string) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(isoDate)) return "—";
  return formatJalaliDate(`${isoDate}T12:00:00.000Z`, "UTC");
}
/** Inclusive UTC bounds for human-entered dates in the current Tehran civil time. */
export function tehranDateRange(dateFrom: string | null, dateTo: string | null) {
  const from = dateFrom ? parseJalaliDate(dateFrom) : null;
  const to = dateTo ? parseJalaliDate(dateTo) : null;
  const start = from ? new Date(`${from}T00:00:00+03:30`).toISOString() : undefined;
  const end = to ? new Date(new Date(`${to}T00:00:00+03:30`).getTime() + 86_400_000 - 1).toISOString() : undefined;
  return { start, end };
}

export function parseJalaliDateTime(dateValue: string, timeValue: string) {
  const isoDate = parseJalaliDate(dateValue);
  const normalizedTime = normalizeDateDigits(timeValue.trim());
  const match = /^(\d{2}):(\d{2})$/.exec(normalizedTime);
  if (!isoDate || !match) return null;
  const hour = Number(match[1]);
  const minute = Number(match[2]);
  if (hour > 23 || minute > 59) return null;
  return new Date(`${isoDate}T${match[1]}:${match[2]}:00+03:30`).toISOString();
}
