const HAS_TZ_REGEX = /(Z|(?:\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?)[+-]\d{2}(?::?\d{2})?)$/i;
const NAIVE_TS_REGEX =
  /^(\d{4})-(\d{2})-(\d{2})(?:[ T](\d{2}):(\d{2})(?::(\d{2})(?:\.(\d+))?)?)?$/;

const IST_OFFSET_MS = 330 * 60 * 1000;
export const APP_TIMEZONE = "Asia/Kolkata";

const normalizeTzString = (str) => {
  let normalized = str.replace(/^(\d{4}-\d{2}-\d{2})\s+/, "$1T");
  // Normalize short PostgreSQL TIMESTAMPTZ offsets like '-08' or '+0530' -> '-08:00' / '+05:30'
  normalized = normalized.replace(/([+-]\d{2})$/, "$1:00");
  normalized = normalized.replace(/([+-]\d{2})(\d{2})$/, "$1:$2");
  return normalized;
};

/**
 * Parse a timestamp cleanly into an exact instant without double-shifting:
 * - Explicit offset/UTC strings ('Z', '-08', '-08:00', '+05:30', 'GMT', 'UTC') preserve exact instant.
 * - Timezone-naive SQL/ISO date-time strings ('YYYY-MM-DD HH:MM:SS' or 'YYYY-MM-DDTHH:MM:SS')
 *   are treated unambiguously as UTC so every browser converts them accurately to IST (Asia/Kolkata).
 * - Date-only calendar strings ('YYYY-MM-DD') stay anchored to IST midnight to prevent calendar date drift.
 */
export function parseTimestamp(rawDate) {
  if (rawDate === null || rawDate === undefined || rawDate === "") return null;

  if (rawDate instanceof Date) {
    return Number.isNaN(rawDate.getTime()) ? null : rawDate;
  }

  if (typeof rawDate === "number") {
    const parsedNum = new Date(rawDate);
    return Number.isNaN(parsedNum.getTime()) ? null : parsedNum;
  }

  const trimmed = String(rawDate).trim();
  if (!trimmed) return null;

  // Strings with explicit offset ('Z', '-08', '-08:00', '+05:30', 'GMT', 'UTC') preserve exact instant
  if (HAS_TZ_REGEX.test(trimmed) || /GMT|UTC/i.test(trimmed)) {
    const parsedTz = new Date(normalizeTzString(trimmed));
    return Number.isNaN(parsedTz.getTime()) ? null : parsedTz;
  }

  // Naive SQL/ISO strings: date-time parses as UTC; date-only anchors at IST midnight
  const naiveMatch = trimmed.match(NAIVE_TS_REGEX);
  if (naiveMatch) {
    const year = Number(naiveMatch[1]);
    const month = Number(naiveMatch[2]) - 1;
    const day = Number(naiveMatch[3]);
    if (naiveMatch[4] === undefined) {
      const istDate = new Date(Date.UTC(year, month, day, 0, 0, 0, 0) - IST_OFFSET_MS);
      return Number.isNaN(istDate.getTime()) ? null : istDate;
    }
    const hour = Number(naiveMatch[4]);
    const minute = Number(naiveMatch[5] ?? 0);
    const second = Number(naiveMatch[6] ?? 0);
    const ms = naiveMatch[7]
      ? Number(naiveMatch[7].slice(0, 3).padEnd(3, "0"))
      : 0;
    const utcDate = new Date(Date.UTC(year, month, day, hour, minute, second, ms));
    return Number.isNaN(utcDate.getTime()) ? null : utcDate;
  }

  const fallback = new Date(trimmed);
  return Number.isNaN(fallback.getTime()) ? null : fallback;
}

/**
 * Format timestamp consistently in IST (Asia/Kolkata).
 */
export function formatLocalDateTime(rawDate, options = {}) {
  const parsed = parseTimestamp(rawDate);
  if (!parsed) return "—";

  return new Intl.DateTimeFormat("en-IN", {
    timeZone: APP_TIMEZONE,
    day: "2-digit",
    month: "short",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    hour12: true,
    ...options,
  }).format(parsed);
}

export function formatLocalDate(rawDate, options = {}) {
  const parsed = parseTimestamp(rawDate);
  if (!parsed) return "—";

  return new Intl.DateTimeFormat("en-IN", {
    timeZone: APP_TIMEZONE,
    day: "2-digit",
    month: "short",
    year: "numeric",
    ...options,
  }).format(parsed);
}

export function formatLocalTime(rawDate, options = {}) {
  const parsed = parseTimestamp(rawDate);
  if (!parsed) return "—";

  return new Intl.DateTimeFormat("en-IN", {
    timeZone: APP_TIMEZONE,
    hour: "2-digit",
    minute: "2-digit",
    hour12: true,
    ...options,
  }).format(parsed);
}

export function formatRelativeTimeLocal(rawDate) {
  const parsed = parseTimestamp(rawDate);
  if (!parsed) return "Just now";

  const diffMs = Date.now() - parsed.getTime();
  const seconds = Math.floor(Math.max(0, diffMs) / 1000);

  if (seconds < 45) return "Just now";
  const minutes = Math.floor(seconds / 60);
  if (minutes === 1) return "1 min ago";
  if (minutes < 60) return `${minutes} mins ago`;

  const hours = Math.floor(minutes / 60);
  if (hours === 1) return "1 hour ago";
  if (hours < 24) return `${hours} hours ago`;

  const days = Math.floor(hours / 24);
  if (days === 1) return "1 day ago";
  if (days < 30) return `${days} days ago`;

  const months = Math.floor(days / 30);
  if (months === 1) return "1 month ago";
  if (months < 12) return `${months} months ago`;

  const years = Math.floor(days / 365);
  if (years === 1) return "1 year ago";
  return `${years} years ago`;
}

// Backwards-compatible alias that also formats dynamically in the viewer's local timezone by default
export function formatIST(rawDate, options = {}) {
  return formatLocalDateTime(rawDate, {
    day: "2-digit",
    month: "2-digit",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hour12: true,
    ...options,
  });
}

export const formatISTDate = formatLocalDate;
export const formatISTDateTime = formatLocalDateTime;
export const formatISTTime = formatLocalTime;
export const formatRelativeIST = formatRelativeTimeLocal;
