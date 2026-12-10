export type ContactFields = { name?: string; phone?: string };

type ContactPicker = {
  select: (fields: ("name" | "tel")[], options: { multiple: false }) => Promise<{
    name?: string[];
    tel?: string[];
  }[]>;
};

export function getContactPicker() {
  const { contacts } = navigator as Navigator & { contacts?: ContactPicker };
  return window.isSecureContext && window.top === window && typeof contacts?.select === "function"
    ? contacts
    : undefined;
}

export function readContactCard(text: string): ContactFields | null {
  const unfolded = text.replace(/\r?\n[ \t]/g, "");
  const cards = [...unfolded.matchAll(/^BEGIN:VCARD\r?\n([\s\S]*?)^END:VCARD[ \t]*\r?$/gim)];
  if (cards.length !== 1) return null;

  const fields: ContactFields = {};
  for (const line of cards[0][1].split(/\r?\n/)) {
    const value = /^((?:[\w-]+\.)?)(FN|TEL)(?:;[^:]*)?:(.*)$/i.exec(line);
    if (!value) continue;
    const content = value[3].replace(/\\([nN,;\\])/g, (_, character: string) =>
      character.toLowerCase() === "n" ? " " : character).trim();
    if (value[2].toUpperCase() === "FN" && content) fields.name ??= content;
    if (value[2].toUpperCase() === "TEL" && content) fields.phone ??= content.replace(/^tel:/i, "");
  }
  return fields.name || fields.phone ? fields : null;
}
