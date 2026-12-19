const ones = ["", "یک", "دو", "سه", "چهار", "پنج", "شش", "هفت", "هشت", "نه"];
const teens = ["ده", "یازده", "دوازده", "سیزده", "چهارده", "پانزده", "شانزده", "هفده", "هجده", "نوزده"];
const tens = ["", "", "بیست", "سی", "چهل", "پنجاه", "شصت", "هفتاد", "هشتاد", "نود"];
const hundreds = ["", "صد", "دویست", "سیصد", "چهارصد", "پانصد", "ششصد", "هفتصد", "هشتصد", "نهصد"];
const scales = ["", "هزار", "میلیون", "میلیارد", "هزار میلیارد", "میلیون میلیارد"];

function underThousandToWords(value: number) {
  const parts: string[] = [];
  const hundred = Math.floor(value / 100);
  const remainder = value % 100;
  if (hundred) parts.push(hundreds[hundred]);
  if (remainder >= 10 && remainder < 20) {
    parts.push(teens[remainder - 10]);
  } else {
    const ten = Math.floor(remainder / 10);
    const one = remainder % 10;
    if (ten) parts.push(tens[ten]);
    if (one) parts.push(ones[one]);
  }
  return parts.join(" و ");
}

/**
 * Converts a non-negative safe integer to its Persian written form.
 * Amounts are grouped in threes so very large invoices stay readable.
 */
export function numberToPersianWords(value: number): string {
  if (!Number.isSafeInteger(value)) throw new Error("NUMBER_NOT_SAFE_INTEGER");
  if (value === 0) return "صفر";
  if (value < 0) return `منفی ${numberToPersianWords(-value)}`;
  const groups: number[] = [];
  let remaining = value;
  while (remaining > 0) {
    groups.push(remaining % 1000);
    remaining = Math.floor(remaining / 1000);
  }
  const parts: string[] = [];
  for (let index = groups.length - 1; index >= 0; index -= 1) {
    const group = groups[index];
    if (!group) continue;
    const scale = scales[index] ?? "";
    const words = underThousandToWords(group);
    parts.push(scale ? `${words} ${scale}` : words);
  }
  return parts.join(" و ");
}

export function amountInPersianWords(value: number, currencyLabel = "تومان") {
  return `${numberToPersianWords(value)} ${currencyLabel}`;
}
