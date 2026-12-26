import "server-only";

const PAGE_LINES = 49;
const MAX_LINE_LENGTH = 88;

function wrapLine(value: string): string[] {
  const normalized = String(value)
    .normalize("NFKD")
    .replace(/[^\x20-\x7E]/g, " ")
    .replace(/[ \t]+/g, " ")
    .trim();

  if (!normalized) return [" "];

  const words = normalized.split(" ");
  const wrapped: string[] = [];
  let line = "";

  for (const wordValue of words) {
    let word = wordValue;
    while (word.length > MAX_LINE_LENGTH) {
      if (line) {
        wrapped.push(line);
        line = "";
      }
      wrapped.push(word.slice(0, MAX_LINE_LENGTH));
      word = word.slice(MAX_LINE_LENGTH);
    }

    if (!word) continue;
    const candidate = line ? line + " " + word : word;
    if (candidate.length > MAX_LINE_LENGTH) {
      if (line) wrapped.push(line);
      line = word;
    } else {
      line = candidate;
    }
  }

  if (line) wrapped.push(line);
  return wrapped.length ? wrapped : [" "];
}

function escapePdfText(value: string): string {
  return value.replace(/[\\()]/g, (character) => "\\" + character);
}

export function renderReceiptPdf(lines: string[]): Buffer {
  const wrappedLines = lines.flatMap(wrapLine);
  const pageCount = Math.max(1, Math.ceil(wrappedLines.length / PAGE_LINES));
  const pages = Array.from({ length: pageCount }, (_, index) =>
    wrappedLines.slice(index * PAGE_LINES, (index + 1) * PAGE_LINES),
  );

  const objects: string[] = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    "<< /Type /Pages /Kids [" +
      pages.map((_, index) => `${4 + index * 2} 0 R`).join(" ") +
      `] /Count ${pageCount} >>`,
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
  ];

  pages.forEach((pageLines, pageIndex) => {
    const pageObjectId = 4 + pageIndex * 2;
    const contentObjectId = pageObjectId + 1;
    const commands = pageLines.map((line, index) => {
      const fontSize = pageIndex === 0 && index === 0 ? 16 : 10;
      const y = 790 - index * 15;
      return `BT /F1 ${fontSize} Tf 48 ${y} Td (${escapePdfText(line)}) Tj ET`;
    });
    const footer = `BT /F1 8 Tf 480 28 Td (Page ${pageIndex + 1} of ${pageCount}) Tj ET`;
    const stream = [...commands, footer].join("\n");

    objects.push(
      `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Resources << /Font << /F1 3 0 R >> >> /Contents ${contentObjectId} 0 R >>`,
    );
    objects.push(
      `<< /Length ${Buffer.byteLength(stream, "ascii")} >>\nstream\n${stream}\nendstream`,
    );
  });

  let output = "%PDF-1.4\n";
  const offsets = [0];

  for (let index = 0; index < objects.length; index += 1) {
    offsets.push(Buffer.byteLength(output, "ascii"));
    output += `${index + 1} 0 obj\n${objects[index]}\nendobj\n`;
  }

  const xrefOffset = Buffer.byteLength(output, "ascii");
  output += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;

  for (const offset of offsets.slice(1)) {
    output += `${String(offset).padStart(10, "0")} 00000 n \n`;
  }

  output += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xrefOffset}\n%%EOF`;
  return Buffer.from(output, "ascii");
}
