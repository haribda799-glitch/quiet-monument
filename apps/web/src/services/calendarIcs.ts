import type { RelicCore, RelicManifest } from '@quiet-monument/crypto-core';

const textEncoder = new TextEncoder();

export function hasRemembranceDates(
  core: Pick<RelicCore, 'birth_mmdd' | 'death_mmdd'>,
): boolean {
  return Boolean(core.birth_mmdd || core.death_mmdd);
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
  const match = /^(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/.exec(mmdd);
  if (match === null) {
    return null;
  }

  const month = Number(match[1]);
  const day = Number(match[2]);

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
 * for `birth_mmdd` and/or `death_mmdd`. Returns `null` if neither date is defined.
 */
export function generateRemembranceIcs(
  manifest: Pick<RelicManifest, 'core' | 'relic_meta'>,
  options: { referenceDate?: Date; relicId?: string } = {},
): string | null {
  const { core, relic_meta } = manifest;
  if (!hasRemembranceDates(core)) {
    return null;
  }

  const now = options.referenceDate ?? new Date();
  const dtStamp = formatUtcStamp(now);
  const referenceYear = now.getUTCFullYear();
  const uidBase = sanitizeUidPart(options.relicId ?? `ed-${relic_meta.edition}`);

  const lines: string[] = [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    'PRODID:-//Quiet Monument//Sunlit Archival Herbarium//EN',
    'CALSCALE:GREGORIAN',
    'METHOD:PUBLISH',
  ];

  const pushEvent = (kind: 'birth' | 'death', mmdd: string, summary: string, description: string) => {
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
      `DESCRIPTION:${escapeIcsText(description)}`,
      'TRANSP:TRANSPARENT',
      'END:VEVENT',
    ];
    for (const rawLine of eventLines) {
      lines.push(foldIcsLine(rawLine));
    }
  };

  if (core.birth_mmdd !== undefined) {
    pushEvent(
      'birth',
      core.birth_mmdd,
      `Birthday Remembrance — ${core.full_name}`,
      `Annual remembrance of ${core.full_name} (${core.birth_date_display} — ${core.death_date_display}).`,
    );
  }

  if (core.death_mmdd !== undefined) {
    pushEvent(
      'death',
      core.death_mmdd,
      `Anniversary Remembrance — ${core.full_name}`,
      `Annual remembrance of ${core.full_name} (${core.birth_date_display} — ${core.death_date_display}).`,
    );
  }

  lines.push('END:VCALENDAR');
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
