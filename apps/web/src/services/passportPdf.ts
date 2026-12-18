import { PDFDocument, StandardFonts, rgb, type PDFPage } from 'pdf-lib';
import {
  buildQrMatrix,
  formatRecoveryKeyGroups,
  type QrMatrix,
} from './passportFormat.js';

export {
  buildQrMatrix,
  formatRecoveryKeyGroups,
  maskRecoveryKey,
  type QrMatrix,
} from './passportFormat.js';

export interface PassportPdfInput {
  fullName: string;
  datesDisplay: string;
  archiveNumber: string;
  edition: number;
  sealedAtIso: string;
  familyPassUrl: string;
  dekBase58: string;
  contentHash: string;
  primaryUri: string;
  mirrorUri: string;
  networkLabel: string;
}

const CYRILLIC_TRANSLIT: Record<string, string> = {
  А: 'A', Б: 'B', В: 'V', Г: 'G', Д: 'D', Е: 'E', Ё: 'Yo', Ж: 'Zh', З: 'Z',
  И: 'I', Й: 'Y', К: 'K', Л: 'L', М: 'M', Н: 'N', О: 'O', П: 'P', Р: 'R',
  С: 'S', Т: 'T', У: 'U', Ф: 'F', Х: 'Kh', Ц: 'Ts', Ч: 'Ch', Ш: 'Sh', Щ: 'Shch',
  Ъ: '', Ы: 'Y', Ь: '', Э: 'E', Ю: 'Yu', Я: 'Ya',
  а: 'a', б: 'b', в: 'v', г: 'g', д: 'd', е: 'e', ё: 'yo', ж: 'zh', з: 'z',
  и: 'i', й: 'y', к: 'k', л: 'l', м: 'm', н: 'n', о: 'o', п: 'p', р: 'r',
  с: 's', т: 't', у: 'u', ф: 'f', х: 'kh', ц: 'ts', ч: 'ch', ш: 'sh', щ: 'shch',
  ъ: '', ы: 'y', ь: '', э: 'e', ю: 'yu', я: 'ya',
  І: 'I', і: 'i', Ї: 'Yi', ї: 'yi', Є: 'Ye', є: 'ye', Ґ: 'G', ґ: 'g',
};

/**
 * Ensures any string passed directly to `pdf-lib` WinAnsi standard fonts never throws.
 * Preserves printable ASCII and common Latin-1/punctuation, transliterates Cyrillic cleanly,
 * and replaces remaining non-WinAnsi characters safely.
 */
export function toWinAnsiSafeText(input: string): string {
  let out = '';
  for (const ch of input) {
    const code = ch.codePointAt(0) ?? 0;
    if (code >= 0x20 && code <= 0x7e) {
      out += ch;
      continue;
    }
    const mapped = CYRILLIC_TRANSLIT[ch];
    if (mapped !== undefined) {
      out += mapped;
      continue;
    }
    if (ch === '—' || ch === '–') {
      out += '-';
    } else if (ch === '·' || ch === '•') {
      out += '.';
    } else if (ch === '«' || ch === '»' || ch === '“' || ch === '”') {
      out += '"';
    } else if (ch === '’' || ch === '‘') {
      out += "'";
    } else if (code >= 0xa0 && code <= 0xff) {
      out += ch;
    } else {
      const normalized = ch.normalize('NFKD').replace(/[\u0300-\u036f]/g, '');
      if (normalized.length > 0 && /^[\x20-\x7e]+$/.test(normalized)) {
        out += normalized;
      } else {
        out += '?';
      }
    }
  }
  return out;
}

function hasNonAsciiChars(text: string): boolean {
  return /[^\x20-\x7e]/.test(text);
}

/**
 * Rasterizes arbitrary Unicode/Cyrillic text onto a 4x high-DPI transparent canvas PNG
 * when running in a browser DOM so Cyrillic names print with full typographic fidelity.
 */
async function rasterizeUnicodeBlockToPng(lines: Array<{
  text: string;
  fontCss: string;
  color: string;
  yOffsetPx: number;
}>, widthPt: number, heightPt: number): Promise<Uint8Array | null> {
  if (typeof document === 'undefined') {
    return null;
  }
  try {
    const scale = 4; // 288 DPI crisp print output
    const canvas = document.createElement('canvas');
    canvas.width = Math.round(widthPt * scale);
    canvas.height = Math.round(heightPt * scale);
    const ctx = canvas.getContext('2d');
    if (ctx === null) {
      return null;
    }
    ctx.scale(scale, scale);
    ctx.textBaseline = 'top';

    for (const line of lines) {
      ctx.font = line.fontCss;
      ctx.fillStyle = line.color;
      ctx.fillText(line.text, 0, line.yOffsetPx, widthPt);
    }

    const blob = await new Promise<Blob | null>((resolve) =>
      canvas.toBlob((b) => resolve(b), 'image/png'),
    );
    if (blob === null) {
      return null;
    }
    return new Uint8Array(await blob.arrayBuffer());
  } catch {
    return null;
  }
}

function wrapTextToLines(text: string, maxChars: number): string[] {
  const words = text.split(/\s+/).filter((w) => w.length > 0);
  const lines: string[] = [];
  let current = '';

  for (const word of words) {
    if (current.length === 0) {
      current = word;
    } else if (current.length + 1 + word.length <= maxChars) {
      current += ` ${word}`;
    } else {
      lines.push(current);
      current = word;
    }
  }
  if (current.length > 0) {
    lines.push(current);
  }
  return lines;
}

function wrapFixedWidth(text: string, maxChars: number): string[] {
  const lines: string[] = [];
  for (let i = 0; i < text.length; i += maxChars) {
    lines.push(text.slice(i, i + maxChars));
  }
  return lines;
}

function drawQrOnPdfPage(
  page: PDFPage,
  matrix: QrMatrix,
  x: number,
  y: number,
  sizePt: number,
): void {
  const modulePt = sizePt / matrix.size;
  page.drawRectangle({
    x: x - 8,
    y: y - 8,
    width: sizePt + 16,
    height: sizePt + 16,
    color: rgb(1, 1, 1),
    borderColor: rgb(0.886, 0.867, 0.824),
    borderWidth: 1,
  });

  for (let r = 0; r < matrix.size; r += 1) {
    const row = matrix.rows[r];
    if (row === undefined) continue;
    for (let c = 0; c < matrix.size; c += 1) {
      if (row[c]) {
        page.drawRectangle({
          x: x + c * modulePt,
          y: y + sizePt - (r + 1) * modulePt,
          width: modulePt + 0.12,
          height: modulePt + 0.12,
          color: rgb(0.118, 0.114, 0.106),
        });
      }
    }
  }
}

/**
 * Generates a print-ready A4 Portrait Family Relic Passport PDF (`595.28 x 841.89 pt`)
 * in the "Sunlit Archival Herbarium" editorial palette with scannable QR code,
 * grouped Recovery Key, SHA-256 verification fingerprint, and offline opening guide.
 */
export async function generatePassportPdf(input: PassportPdfInput): Promise<Uint8Array> {
  const pageWidth = 595.28;
  const pageHeight = 841.89;
  const margin = 46;
  const contentWidth = pageWidth - margin * 2;

  const pdfDoc = await PDFDocument.create();
  pdfDoc.setTitle(`Quiet Monument — Family Relic Passport — ${input.fullName}`);
  pdfDoc.setAuthor('Quiet Monument');
  pdfDoc.setSubject(`Archive No. ${input.archiveNumber} · Edition ${input.edition}`);
  pdfDoc.setCreator('Quiet Monument (Sunlit Archival Herbarium)');

  const page = pdfDoc.addPage([pageWidth, pageHeight]);

  const serifFont = await pdfDoc.embedFont(StandardFonts.TimesRoman);
  const sansFont = await pdfDoc.embedFont(StandardFonts.Helvetica);
  const monoFont = await pdfDoc.embedFont(StandardFonts.Courier);
  const monoBoldFont = await pdfDoc.embedFont(StandardFonts.CourierBold);

  const cottonBg = rgb(0.957, 0.945, 0.91); // #F4F1E8
  const sheetBg = rgb(0.98, 0.973, 0.953); // #FAF8F3
  const ink = rgb(0.118, 0.114, 0.106); // #1E1D1B
  const stone = rgb(0.42, 0.396, 0.365); // #6B655D
  const amberText = rgb(0.604, 0.357, 0.145); // #9A5B25
  const ruleColor = rgb(0.863, 0.839, 0.784); // #DCD6C8

  // Paper background & double archival passport frame
  page.drawRectangle({ x: 0, y: 0, width: pageWidth, height: pageHeight, color: cottonBg });
  page.drawRectangle({
    x: 24,
    y: 24,
    width: pageWidth - 48,
    height: pageHeight - 48,
    color: sheetBg,
    borderColor: ruleColor,
    borderWidth: 1,
  });
  page.drawRectangle({
    x: 30,
    y: 30,
    width: pageWidth - 60,
    height: pageHeight - 60,
    borderColor: rgb(0.886, 0.867, 0.824),
    borderWidth: 0.6,
  });

  let cursorY = pageHeight - 64;

  // Header
  page.drawText('QUIET MONUMENT  ·  FAMILY RELIC PASSPORT  ·  A4 PRINT EDITION', {
    x: margin,
    y: cursorY,
    size: 8.5,
    font: monoBoldFont,
    color: amberText,
  });
  cursorY -= 16;

  page.drawLine({
    start: { x: margin, y: cursorY },
    end: { x: pageWidth - margin, y: cursorY },
    thickness: 0.8,
    color: ruleColor,
  });
  cursorY -= 26;

  // Honoree Name + Dates (high-DPI Unicode canvas rasterization in browser; WinAnsi-safe fallback in Node)
  const needsUnicodeRaster =
    hasNonAsciiChars(input.fullName) || hasNonAsciiChars(input.datesDisplay);
  const blockWidthPt = contentWidth - 150;
  const blockHeightPt = 72;

  const unicodePng = needsUnicodeRaster
    ? await rasterizeUnicodeBlockToPng(
        [
          {
            text: input.fullName,
            fontCss: '400 24px "Cormorant Garamond", "Newsreader", Georgia, serif',
            color: '#1E1D1B',
            yOffsetPx: 2,
          },
          {
            text: input.datesDisplay,
            fontCss: '400 11px "JetBrains Mono", ui-monospace, monospace',
            color: '#6B655D',
            yOffsetPx: 36,
          },
        ],
        blockWidthPt,
        blockHeightPt,
      )
    : null;

  if (unicodePng !== null) {
    const embeddedPng = await pdfDoc.embedPng(unicodePng);
    page.drawImage(embeddedPng, {
      x: margin,
      y: cursorY - blockHeightPt + 14,
      width: blockWidthPt,
      height: blockHeightPt,
    });
  } else {
    page.drawText(toWinAnsiSafeText(input.fullName), {
      x: margin,
      y: cursorY - 12,
      size: 24,
      font: serifFont,
      color: ink,
      maxWidth: blockWidthPt,
    });
    page.drawText(toWinAnsiSafeText(input.datesDisplay), {
      x: margin,
      y: cursorY - 38,
      size: 10.5,
      font: monoFont,
      color: stone,
      maxWidth: blockWidthPt,
    });
  }

  // Metadata line under name/dates
  const sealedDateShort = input.sealedAtIso.slice(0, 10);
  page.drawText(
    `ARCHIVE NO. ${toWinAnsiSafeText(input.archiveNumber)}  ·  EDITION ${input.edition}  ·  SEALED ${sealedDateShort}`,
    {
      x: margin,
      y: cursorY - 62,
      size: 9,
      font: monoFont,
      color: stone,
    },
  );

  // QR code on top-right
  const qrSize = 114;
  const qrX = pageWidth - margin - qrSize;
  const qrY = cursorY - qrSize + 8;
  const qrMatrix = buildQrMatrix(input.familyPassUrl);
  drawQrOnPdfPage(page, qrMatrix, qrX, qrY, qrSize);
  page.drawText(`DEED #${toWinAnsiSafeText(input.archiveNumber)}`, {
    x: qrX + 26,
    y: qrY - 22,
    size: 8.5,
    font: monoFont,
    color: stone,
  });

  cursorY -= 142;

  page.drawLine({
    start: { x: margin, y: cursorY },
    end: { x: pageWidth - margin, y: cursorY },
    thickness: 0.8,
    color: ruleColor,
  });
  cursorY -= 24;

  // Recovery Key Section
  page.drawText('RECOVERY KEY (KEEP PRIVATE · EQUIVALENT TO YOUR HOUSE KEY)', {
    x: margin,
    y: cursorY,
    size: 8.5,
    font: monoBoldFont,
    color: amberText,
  });
  cursorY -= 18;

  const groupedKey = formatRecoveryKeyGroups(input.dekBase58);
  const keyLines = wrapTextToLines(groupedKey, 48);
  const keyBoxHeight = Math.max(44, keyLines.length * 16 + 20);
  page.drawRectangle({
    x: margin,
    y: cursorY - keyBoxHeight + 12,
    width: contentWidth,
    height: keyBoxHeight,
    color: cottonBg,
    borderColor: ruleColor,
    borderWidth: 0.8,
  });

  let keyLineY = cursorY - 6;
  for (const line of keyLines) {
    page.drawText(toWinAnsiSafeText(line), {
      x: margin + 12,
      y: keyLineY,
      size: 11,
      font: monoBoldFont,
      color: ink,
    });
    keyLineY -= 16;
  }
  cursorY -= keyBoxHeight + 18;

  // Family Pass Link
  page.drawText('PRIVATE FAMILY PASS LINK (KEY TRAVELS ONLY AFTER #k=)', {
    x: margin,
    y: cursorY,
    size: 8.5,
    font: monoBoldFont,
    color: stone,
  });
  cursorY -= 16;

  for (const line of wrapFixedWidth(input.familyPassUrl, 74)) {
    page.drawText(toWinAnsiSafeText(line), {
      x: margin,
      y: cursorY,
      size: 8.5,
      font: monoFont,
      color: ink,
    });
    cursorY -= 13;
  }
  cursorY -= 12;

  // Technical Verification & Storage Pointers
  page.drawLine({
    start: { x: margin, y: cursorY },
    end: { x: pageWidth - margin, y: cursorY },
    thickness: 0.8,
    color: ruleColor,
  });
  cursorY -= 22;

  page.drawText('ARCHIVE VERIFICATION FINGERPRINT & PERMANENT POINTERS', {
    x: margin,
    y: cursorY,
    size: 8.5,
    font: monoBoldFont,
    color: stone,
  });
  cursorY -= 18;

  const drawLabelValue = (label: string, value: string) => {
    page.drawText(label, {
      x: margin,
      y: cursorY,
      size: 8,
      font: monoBoldFont,
      color: stone,
    });
    cursorY -= 13;
    const wrapped = wrapFixedWidth(value, 76);
    for (const line of wrapped) {
      page.drawText(toWinAnsiSafeText(line), {
        x: margin,
        y: cursorY,
        size: 8.5,
        font: monoFont,
        color: ink,
      });
      cursorY -= 12;
    }
    cursorY -= 8;
  };

  drawLabelValue('REGISTRY RECORD', `Archive #${input.archiveNumber} · ${input.networkLabel}`);
  drawLabelValue('ARCHIVE VERIFICATION CHECKSUM (SHA-256)', input.contentHash);
  drawLabelValue('PRIMARY ARCHIVE POINTER (ARWEAVE)', input.primaryUri);
  drawLabelValue(
    'SECONDARY MIRROR POINTER (0G STORAGE)',
    input.mirrorUri.trim().length > 0 ? input.mirrorUri : 'Mirror pending / deferred',
  );

  cursorY -= 6;
  page.drawLine({
    start: { x: margin, y: cursorY },
    end: { x: pageWidth - margin, y: cursorY },
    thickness: 0.8,
    color: ruleColor,
  });
  cursorY -= 22;

  // Offline Opening Instructions (30-year preservation guide)
  page.drawText('HOW TO OPEN THIS RELIC OFFLINE IN FUTURE DECADES', {
    x: margin,
    y: cursorY,
    size: 8.5,
    font: monoBoldFont,
    color: amberText,
  });
  cursorY -= 18;

  const instructions = [
    '1. Store this printed passport alongside your family papers and a saved copy of the .relic.enc file and decoder.html.',
    '2. Open decoder.html directly from disk in any modern web browser (no internet connection, server, or account required).',
    '3. Select your .relic.enc file (or paste the Primary Archive Pointer above to fetch online), then enter the Recovery Key.',
    '4. Optionally enter the SHA-256 Verification Checksum above to confirm the archive is byte-for-byte intact, then export an unencrypted .zip backup.',
  ];

  for (const item of instructions) {
    const lines = wrapTextToLines(item, 86);
    for (const line of lines) {
      page.drawText(toWinAnsiSafeText(line), {
        x: margin,
        y: cursorY,
        size: 9.5,
        font: sansFont,
        color: ink,
      });
      cursorY -= 14;
    }
    cursorY -= 4;
  }

  page.drawText('QUIET MONUMENT  ·  OWN ONCE, KEEP FOREVER  ·  SUNLIT ARCHIVAL HERBARIUM', {
    x: margin,
    y: 44,
    size: 7.5,
    font: monoFont,
    color: stone,
  });

  return pdfDoc.save();
}
