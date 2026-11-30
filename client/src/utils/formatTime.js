const IST_TIME_ZONE = "Asia/Kolkata";
const HAS_TZ_REGEX = /(Z|[+-]\d{2}:?\d{2})$/i;
const NAIVE_TS_REGEX =
  /^(\d{4})-(\d{2})-(\d{2})(?:[ T](\d{2}):(\d{2})(?::(\d{2})(?:\.(\d+))?)?)?$/;

/**
 * Parse a timestamp safely without blindly appending 'Z' (UTC) onto naive
 * PostgreSQL TIMESTAMP WITHOUT TIME ZONE strings.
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

  // Strings with explicit offset ('Z', '+05:30', '-0400') or GMT/UTC preserve instant
  if (HAS_TZ_REGEX.test(trimmed) || /GMT|UTC/i.test(trimmed)) {
    const parsedTz = new Date(trimmed);
    return Number.isNaN(parsedTz.getTime()) ? null : parsedTz;
  }

  // Naive strings (e.g. '2026-11-30 11:59:58' or '2026-11-30T11:59:58') parse in local time
  const naiveMatch = trimmed.match(NAIVE_TS_REGEX);
  if (naiveMatch) {
    const year = Number(naiveMatch[1]);
    const month = Number(naiveMatch[2]) - 1;
    const day = Number(naiveMatch[3]);
    const hour = Number(naiveMatch[4] ?? 0);
    const minute = Number(naiveMatch[5] ?? 0);
    const second = Number(naiveMatch[6] ?? 0);
    const ms = naiveMatch[7]
      ? Number(naiveMatch[7].slice(0, 3).padEnd(3, "0"))
      : 0;
    const localDate = new Date(year, month, day, hour, minute, second, ms);
    return Number.isNaN(localDate.getTime()) ? null : localDate;
  }

  const fallback = new Date(trimmed);
  return Number.isNaN(fallback.getTime()) ? null : fallback;
}

/**
 * Format any supported timestamp cleanly in IST (Asia/Kolkata).
 */
export function formatIST(rawDate, options = {}) {
  const parsed = parseTimestamp(rawDate);
  if (!parsed) return "—";

  return new Intl.DateTimeFormat("en-IN", {
    timeZone: IST_TIME_ZONE,
    day: "2-digit",
    month: "2-digit",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hour12: true,
    ...options,
  }).format(parsed);
}

export function formatISTDate(rawDate, options = {}) {
  const parsed = parseTimestamp(rawDate);
  if (!parsed) return "—";

  return new Intl.DateTimeFormat("en-IN", {
    timeZone: IST_TIME_ZONE,
    day: "2-digit",
    month: "short",
    year: "numeric",
    ...options,
  }).format(parsed);
}

export function formatISTDateTime(rawDate, options = {}) {
  const parsed = parseTimestamp(rawDate);
  if (!parsed) return "—";

  return new Intl.DateTimeFormat("en-IN", {
    timeZone: IST_TIME_ZONE,
    day: "2-digit",
    month: "short",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    hour12: true,
    ...options,
  }).format(parsed);
}

export function formatISTTime(rawDate, options = {}) {
  const parsed = parseTimestamp(rawDate);
  if (!parsed) return "—";

  return new Intl.DateTimeFormat("en-IN", {
    timeZone: IST_TIME_ZONE,
    hour: "2-digit",
    minute: "2-digit",
    hour12: true,
    ...options,
  }).format(parsed);
}

export function formatRelativeIST(rawDate) {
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
