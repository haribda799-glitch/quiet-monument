import type { RelicCore, RelicManifest } from '@quiet-monument/crypto-core';

const textEncoder = new TextEncoder();

export const DAYS_IN_MONTH = [31, 29, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31] as const;

const MONTH_LABELS = [
  'January',
  'February',
  'March',
  'April',
  'May',
  'June',
  'July',
  'August',
  'September',
  'October',
  'November',
  'December',
] as const;

const MONTH_NAME_TO_NUMBER: Readonly<Record<string, number>> = {
  // English (full + standard abbreviations)
  january: 1,
  jan: 1,
  february: 2,
  feb: 2,
  march: 3,
  mar: 3,
  april: 4,
  apr: 4,
  may: 5,
  june: 6,
  jun: 6,
  july: 7,
  jul: 7,
  august: 8,
  aug: 8,
  september: 9,
  sep: 9,
  sept: 9,
  october: 10,
  oct: 10,
  november: 11,
  nov: 11,
  december: 12,
  dec: 12,
  // Russian (nominative, genitive, prepositional, abbreviations)
  январь: 1,
  января: 1,
  январе: 1,
  янв: 1,
  февраль: 2,
  февраля: 2,
  феврале: 2,
  фев: 2,
  февр: 2,
  март: 3,
  марта: 3,
  марте: 3,
  мар: 3,
  апрель: 4,
  апреля: 4,
  апреле: 4,
  апр: 4,
  май: 5,
  мая: 5,
  мае: 5,
  июнь: 6,
  июня: 6,
  июне: 6,
  июн: 6,
  июль: 7,
  июля: 7,
  июле: 7,
  июл: 7,
  август: 8,
  августа: 8,
  августе: 8,
  авг: 8,
  сентябрь: 9,
  сентября: 9,
  сентябре: 9,
  сен: 9,
  сент: 9,
  октябрь: 10,
  октября: 10,
  октябре: 10,
  окт: 10,
  ноябрь: 11,
  ноября: 11,
  ноябре: 11,
  ноя: 11,
  нояб: 11,
  декабрь: 12,
  декабря: 12,
  декабре: 12,
  дек: 12,
};

/**
 * Returns the maximum valid calendar day (`29`, `30`, or `31`) for a 1-indexed month (`1..12`).
 * February allows `29` so leap-day birthdays and anniversaries are supported.
 * Returns `31` when no valid month is selected yet.
 */
export function getMaxDaysInMonth(month: number | string): number {
  const num =
    typeof month === 'number'
      ? month
      : (() => {
          const digits = month.trim().replace(/\D/g, '');
          return digits.length > 0 ? Number(digits) : NaN;
        })();

  if (!Number.isInteger(num) || num < 1 || num > 12) {
    return 31;
  }
  return DAYS_IN_MONTH[num - 1] ?? 31;
}

/**
 * Clamps user-edited month/day strings to the selected month's actual day range
 * (e.g. Feb max 29, Apr/Jun/Sep/Nov max 30, others max 31) so invalid dates like
 * `Feb 30` or `Apr 31` cannot be saved.
 */
export function clampStructuredMonthDay(
  monthInput: string,
  dayInput: string,
): { month: string; day: string; clamped: boolean; maxDay: number } {
  const monthDigits = monthInput.replace(/\D/g, '').slice(0, 2);
  const monthNum = monthDigits.length > 0 ? Number(monthDigits) : NaN;
  const cleanMonth =
    Number.isInteger(monthNum) && monthNum >= 1 && monthNum <= 12
      ? String(monthNum).padStart(2, '0')
      : '';

  const maxDay = getMaxDaysInMonth(cleanMonth);
  const rawDay = dayInput.replace(/\D/g, '').slice(0, 2);

  if (rawDay.length === 0) {
    return { month: cleanMonth, day: '', clamped: false, maxDay };
  }
  if (rawDay === '00') {
    return { month: cleanMonth, day: '01', clamped: true, maxDay };
  }

  const dayNum = Number(rawDay);
  if (dayNum > maxDay) {
    return {
      month: cleanMonth,
      day: String(maxDay).padStart(2, '0'),
      clamped: true,
      maxDay,
    };
  }

  return { month: cleanMonth, day: rawDay, clamped: false, maxDay };
}

export type StructuredMonthDayValidation =
  | { status: 'empty' }
  | { status: 'incomplete'; message: string }
  | { status: 'invalid'; message: string }
  | { status: 'valid'; month: string; day: string; mmdd: string };

/**
 * Validates an independent `(month, day)` reminder pair:
 * - Both blank -> `empty` (allowed; exact date unknown or omitted).
 * - Only one filled -> `incomplete`.
 * - Out-of-range day for the month (e.g. Feb 30, Apr 31) -> `invalid`.
 * - Both valid -> canonical zero-padded `MM-DD`.
 */
export function validateStructuredMonthDay(
  monthInput: string,
  dayInput: string,
): StructuredMonthDayValidation {
  const cleanMonth = monthInput.trim();
  const cleanDay = dayInput.trim();

  if (cleanMonth.length === 0 && cleanDay.length === 0) {
    return { status: 'empty' };
  }
  if (cleanMonth.length === 0 || cleanDay.length === 0) {
    return {
      status: 'incomplete',
      message: 'Select both month and day, or leave both blank if the exact day is unknown.',
    };
  }

  if (!/^\d{1,2}$/.test(cleanMonth)) {
    return { status: 'invalid', message: 'Select a valid month (January–December).' };
  }
  const monthNum = Number(cleanMonth);
  if (monthNum < 1 || monthNum > 12) {
    return { status: 'invalid', message: 'Select a valid month (January–December).' };
  }

  const maxDay = getMaxDaysInMonth(monthNum);
  const monthLabel = MONTH_LABELS[monthNum - 1] ?? 'the selected month';
  if (!/^\d{1,2}$/.test(cleanDay)) {
    return {
      status: 'invalid',
      message: `Enter a valid day between 1 and ${maxDay} for ${monthLabel}.`,
    };
  }
  const dayNum = Number(cleanDay);
  if (dayNum < 1 || dayNum > maxDay) {
    return {
      status: 'invalid',
      message: `${monthLabel} has at most ${maxDay} days.`,
    };
  }

  const month = String(monthNum).padStart(2, '0');
  const day = String(dayNum).padStart(2, '0');
  return {
    status: 'valid',
    month,
    day,
    mmdd: `${month}-${day}`,
  };
}

/**
 * Normalizes a structured `MM-DD` (or `M-D` / `MM-D`) string if and only if both month
 * and calendar day are valid for that month. Rejects `02-30`, `04-31`, `05-`, and empty strings.
 */
export function normalizeValidMmDd(raw: string | undefined | null): string | null {
  if (typeof raw !== 'string') {
    return null;
  }
  const trimmed = raw.trim();
  if (trimmed.length === 0) {
    return null;
  }
  const match = /^(\d{1,2})-(\d{1,2})$/.exec(trimmed);
  if (match === null) {
    return null;
  }
  const validated = validateStructuredMonthDay(match[1]!, match[2]!);
  return validated.status === 'valid' ? validated.mmdd : null;
}

function buildValidSuggestion(
  monthNum: number,
  dayNum: number,
): { month: string; day: string; mmdd: string } | null {
  if (!Number.isInteger(monthNum) || monthNum < 1 || monthNum > 12) {
    return null;
  }
  const maxDay = getMaxDaysInMonth(monthNum);
  if (!Number.isInteger(dayNum) || dayNum < 1 || dayNum > maxDay) {
    return null;
  }
  const month = String(monthNum).padStart(2, '0');
  const day = String(dayNum).padStart(2, '0');
  return { month, day, mmdd: `${month}-${day}` };
}

/**
 * Non-destructive, best-effort UI pre-fill helper used ONLY when the Keeper toggles
 * the `.ics` reminder checkbox ON while a structured month/day slot is empty.
 *
 * Recognizes unambiguous ISO (`YYYY-MM-DD`), dotted (`DD.MM.YYYY`), and English/Russian
 * month-name dates (`18 октября 1936`, `25 января 2025`, `May 14, 1941`).
 * Never guesses ambiguous slash dates (`05/06/1941`) or year/season-only strings (`1936`, `весна 1942`).
 */
export function suggestMonthDayFromText(
  text: string,
): { month: string; day: string; mmdd: string } | null {
  if (typeof text !== 'string') {
    return null;
  }
  const cleaned = text.replace(/[\u200B-\u200F\uFEFF]/g, '').trim();
  if (cleaned.length === 0) {
    return null;
  }

  // 1. Unambiguous ISO YYYY-MM-DD or YYYY.MM.DD
  const isoMatch = /(?<!\d)(\d{4})[-.](\d{1,2})[-.](\d{1,2})(?!\d)/.exec(cleaned);
  if (isoMatch !== null) {
    return buildValidSuggestion(Number(isoMatch[2]), Number(isoMatch[3]));
  }

  // 2. Unambiguous European / Russian dotted DD.MM.YYYY (with optional trailing "г." / "года")
  const dottedMatch = /(?<!\d)(\d{1,2})\.(\d{1,2})\.(\d{4})(?!\d)/.exec(cleaned);
  if (dottedMatch !== null) {
    return buildValidSuggestion(Number(dottedMatch[2]), Number(dottedMatch[1]));
  }

  // 3a. Day + Named Month (e.g. "18 октября 1936", "25 января 2025", "14 May 1941", "3rd Nov 2018")
  const dayFirstRegex =
    /(?<![\p{N}])(\d{1,2})(?![\p{N}])(?:st|nd|rd|th|-?го|-?е)?\s+([\p{L}]+)\.?(?![\p{L}])/giu;
  for (const match of cleaned.matchAll(dayFirstRegex)) {
    const dayNum = Number(match[1]);
    const wordKey = (match[2] ?? '').toLowerCase().replace(/ё/g, 'е');
    const monthNum = MONTH_NAME_TO_NUMBER[wordKey];
    if (monthNum !== undefined) {
      return buildValidSuggestion(monthNum, dayNum);
    }
  }

  // 3b. Named Month + Day (e.g. "May 14, 1941", "Nov. 3, 2018", "Октябрь 18, 1936")
  // Negative lookahead (?![\p{N}]) prevents "May 1941" from matching "19" out of a 4-digit year.
  const monthFirstRegex =
    /(?<![\p{L}])([\p{L}]+)\.?\s+(\d{1,2})(?![\p{N}])(?:st|nd|rd|th)?/giu;
  for (const match of cleaned.matchAll(monthFirstRegex)) {
    const wordKey = (match[1] ?? '').toLowerCase().replace(/ё/g, 'е');
    const dayNum = Number(match[2]);
    const monthNum = MONTH_NAME_TO_NUMBER[wordKey];
    if (monthNum !== undefined) {
      return buildValidSuggestion(monthNum, dayNum);
    }
  }

  return null;
}

export function hasRemembranceDates(
  core: Pick<RelicCore, 'birth_mmdd' | 'death_mmdd'>,
): boolean {
  return (
    normalizeValidMmDd(core.birth_mmdd) !== null ||
    normalizeValidMmDd(core.death_mmdd) !== null
  );
}

function escapeIcsText(value: string): string {
  return value
    .replace(/\\/g, '\\\\')
    .replace(/\r\n|\r|\n/g, '\\n')
    .replace(/;/g, '\\;')
    .replace(/,/g, '\\,');
}

/**
 * Folds an iCalendar content line at <= 75 UTF-8 octets without splitting multi-byte characters.
 */
function foldIcsLine(line: string): string {
  if (textEncoder.encode(line).byteLength <= 75) {
    return line;
  }

  const lines: string[] = [];
  let current = '';
  let currentBytes = 0;
  let maxOctets = 75;

  for (const char of line) {
    const charBytes = textEncoder.encode(char).byteLength;
    if (currentBytes + charBytes > maxOctets && current.length > 0) {
      lines.push(current);
      current = ` ${char}`;
      currentBytes = 1 + charBytes;
      maxOctets = 75;
    } else {
      current += char;
      currentBytes += charBytes;
    }
  }

  if (current.length > 0) {
    lines.push(current);
  }
  return lines.join('\r\n');
}

function formatUtcStamp(date: Date): string {
  const y = date.getUTCFullYear();
  const m = String(date.getUTCMonth() + 1).padStart(2, '0');
  const d = String(date.getUTCDate()).padStart(2, '0');
  const hh = String(date.getUTCHours()).padStart(2, '0');
  const mm = String(date.getUTCMinutes()).padStart(2, '0');
  const ss = String(date.getUTCSeconds()).padStart(2, '0');
  return `${y}${m}${d}T${hh}${mm}${ss}Z`;
}

function resolveStartAndEndDates(
  mmdd: string,
  referenceYear: number,
): { dtStart: string; dtEnd: string } | null {
  const normalized = normalizeValidMmDd(mmdd);
  if (normalized === null) {
    return null;
  }

  const [monthPart, dayPart] = normalized.split('-');
  const month = Number(monthPart);
  const day = Number(dayPart);

  // If 02-29 is specified, anchor DTSTART on a leap year so the calendar date exists cleanly.
  let year = referenceYear;
  if (month === 2 && day === 29) {
    while (!((year % 4 === 0 && year % 100 !== 0) || year % 400 === 0)) {
      year += 1;
    }
  }

  const startUtc = new Date(Date.UTC(year, month - 1, day));
  const endUtc = new Date(Date.UTC(year, month - 1, day + 1));

  const formatDate = (dt: Date) =>
    `${dt.getUTCFullYear()}${String(dt.getUTCMonth() + 1).padStart(2, '0')}${String(
      dt.getUTCDate(),
    ).padStart(2, '0')}`;

  return {
    dtStart: formatDate(startUtc),
    dtEnd: formatDate(endUtc),
  };
}

function sanitizeUidPart(input: string): string {
  const ascii = input.replace(/[^a-zA-Z0-9_-]/g, '');
  return ascii.length > 0 ? ascii : 'monument';
}

/**
 * Generates an RFC 5545 `.ics` calendar file with yearly recurring all-day remembrance events
 * relying strictly on structured `birth_mmdd` and/or `death_mmdd` fields.
 * - Both valid -> 2 annual `VEVENT`s
 * - Only one valid -> 1 annual `VEVENT`
 * - Neither valid -> `null`
 */
export function generateRemembranceIcs(
  manifest: Pick<RelicManifest, 'core' | 'relic_meta'>,
  options: { referenceDate?: Date; relicId?: string } = {},
): string | null {
  const { core, relic_meta } = manifest;
  const validBirthMmDd = normalizeValidMmDd(core.birth_mmdd);
  const validDeathMmDd = normalizeValidMmDd(core.death_mmdd);

  if (validBirthMmDd === null && validDeathMmDd === null) {
    return null;
  }

  const now = options.referenceDate ?? new Date();
  const dtStamp = formatUtcStamp(now);
  const referenceYear = now.getUTCFullYear();
  const uidBase = sanitizeUidPart(options.relicId ?? `ed-${relic_meta.edition}`);

  const lifespanParts = [core.birth_date_display.trim(), core.death_date_display.trim()].filter(
    (part) => part.length > 0,
  );
  const descriptionText =
    lifespanParts.length > 0
      ? `Annual remembrance of ${core.full_name} (${lifespanParts.join(' — ')}).`
      : `Annual remembrance of ${core.full_name}.`;

  const eventBlocks: string[] = [];

  const pushEvent = (kind: 'birth' | 'death', mmdd: string, summary: string) => {
    const range = resolveStartAndEndDates(mmdd, referenceYear);
    if (range === null) {
      return;
    }

    const eventLines = [
      'BEGIN:VEVENT',
      `UID:qm-${uidBase}-${kind}@quietmonument.local`,
      `DTSTAMP:${dtStamp}`,
      `DTSTART;VALUE=DATE:${range.dtStart}`,
      `DTEND;VALUE=DATE:${range.dtEnd}`,
      'RRULE:FREQ=YEARLY',
      `SUMMARY:${escapeIcsText(summary)}`,
      `DESCRIPTION:${escapeIcsText(descriptionText)}`,
      'TRANSP:TRANSPARENT',
      'END:VEVENT',
    ];
    for (const rawLine of eventLines) {
      eventBlocks.push(foldIcsLine(rawLine));
    }
  };

  if (validBirthMmDd !== null) {
    pushEvent('birth', validBirthMmDd, `Birthday Remembrance — ${core.full_name}`);
  }

  if (validDeathMmDd !== null) {
    pushEvent('death', validDeathMmDd, `Anniversary Remembrance — ${core.full_name}`);
  }

  if (eventBlocks.length === 0) {
    return null;
  }

  const lines: string[] = [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    'PRODID:-//Quiet Monument//Sunlit Archival Herbarium//EN',
    'CALSCALE:GREGORIAN',
    'METHOD:PUBLISH',
    ...eventBlocks,
    'END:VCALENDAR',
  ];

  return `${lines.join('\r\n')}\r\n`;
}

/**
 * Generates and downloads an `.ics` file in the browser. Returns `true` if a file was emitted.
 */
export function downloadRemembranceIcs(
  manifest: Pick<RelicManifest, 'core' | 'relic_meta'>,
  options: { referenceDate?: Date; relicId?: string } = {},
): boolean {
  const icsContent = generateRemembranceIcs(manifest, options);
  if (icsContent === null || typeof document === 'undefined') {
    return false;
  }

  const blob = new Blob([icsContent], { type: 'text/calendar;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = `remembrance-dates-edition-${String(manifest.relic_meta.edition).padStart(3, '0')}.ics`;
  anchor.style.display = 'none';
  document.body.appendChild(anchor);
  anchor.click();
  document.body.removeChild(anchor);
  setTimeout(() => URL.revokeObjectURL(url), 1000);
  return true;
}
