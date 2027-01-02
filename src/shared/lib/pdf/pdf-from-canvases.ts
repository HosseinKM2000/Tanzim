function bytes(value: string): Uint8Array {
  return new TextEncoder().encode(value);
}

function concat(parts: Uint8Array[]): Uint8Array {
  const size = parts.reduce((sum, part) => sum + part.length, 0);
  const out = new Uint8Array(size);
  let offset = 0;
  for (const part of parts) {
    out.set(part, offset);
    offset += part.length;
  }
  return out;
}

export async function ensurePersianPdfFont(): Promise<void> {
  if (typeof window === "undefined") return;
  await window.document.fonts?.load("24px Vazirmatn").catch(() => undefined);
}

/**
 * Packages rendered A4 canvases (1240x1754) into a single multi-page PDF File.
 * Shared by invoice PDF and quick product catalog PDF exports.
 */
export function buildPdfFileFromCanvases(
  pages: HTMLCanvasElement[],
  fileName: string,
  pageWidth = 1240,
  pageHeight = 1754,
  points = "595 842",
): File {
  const objects: Uint8Array[] = [new Uint8Array(), bytes("<< /Type /Catalog /Pages 2 0 R >>")];
  const kids: string[] = [];

  pages.forEach((canvas, index) => {
    const imageId = 3 + index * 3;
    const contentId = imageId + 1;
    const pageId = imageId + 2;
    kids.push(`${pageId} 0 R`);

    const data = atob(canvas.toDataURL("image/jpeg", 0.9).split(",")[1]);
    const image = Uint8Array.from(data, (char) => char.charCodeAt(0));
    objects[imageId] = concat([
      bytes(
        `<< /Type /XObject /Subtype /Image /Width ${pageWidth} /Height ${pageHeight} /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length ${image.length} >>\nstream\n`,
      ),
      image,
      bytes("\nendstream"),
    ]);
    const command = bytes(`q ${points.split(" ")[0]} 0 0 ${points.split(" ")[1]} 0 0 cm /Im${index} Do Q`);
    objects[contentId] = concat([
      bytes(`<< /Length ${command.length} >>\nstream\n`),
      command,
      bytes("\nendstream"),
    ]);
    objects[pageId] = bytes(
      `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${points}] /Resources << /XObject << /Im${index} ${imageId} 0 R >> >> /Contents ${contentId} 0 R >>`,
    );
  });

  objects[2] = bytes(`<< /Type /Pages /Count ${pages.length} /Kids [${kids.join(" ")}] >>`);
  const output: Uint8Array[] = [bytes("%PDF-1.4\n%\xE2\xE3\xCF\xD3\n")];
  const offsets = [0];
  let offset = output[0].length;
  for (let id = 1; id < objects.length; id += 1) {
    offsets[id] = offset;
    const part = concat([bytes(`${id} 0 obj\n`), objects[id], bytes("\nendobj\n")]);
    output.push(part);
    offset += part.length;
  }
  const xref = offset;
  output.push(
    bytes(
      `xref\n0 ${objects.length}\n0000000000 65535 f \n${offsets
        .slice(1)
        .map((value) => `${String(value).padStart(10, "0")} 00000 n `)
        .join("\n")}\ntrailer\n<< /Size ${objects.length} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF`,
    ),
  );
  return new File([concat(output) as BlobPart], fileName, { type: "application/pdf" });
}
