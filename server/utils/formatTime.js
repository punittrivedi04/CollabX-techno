const HAS_TZ_REGEX = /(Z|(?:\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?)[+-]\d{2}(?::?\d{2})?)$/i;
const NAIVE_TS_REGEX =
    /^(\d{4})-(\d{2})-(\d{2})(?:[ T](\d{2}):(\d{2})(?::(\d{2})(?:\.(\d+))?)?)?$/;

const IST_OFFSET_MS = 330 * 60 * 1000;
export const APP_TIMEZONE = "Asia/Kolkata";

const normalizeTzString = (str) => {
    let normalized = str.replace(/^(\d{4}-\d{2}-\d{2})\s+/, "$1T");
    normalized = normalized.replace(/([+-]\d{2})$/, "$1:00");
    normalized = normalized.replace(/([+-]\d{2})(\d{2})$/, "$1:$2");
    return normalized;
};

/**
 * Parse a Date, epoch ms, or timestamp string cleanly without double-shifting:
 * - Explicit offset/UTC strings ('-08', '-08:00', '+05:30', '+00', 'Z') preserve exact UTC instant.
 * - Timezone-naive SQL/ISO date-time strings ('YYYY-MM-DD HH:MM:SS') use naiveTimeZone ('UTC' by default,
 *   or 'Asia/Kolkata' when converting legacy IST-stored naive database columns).
 * - Date-only calendar strings ('YYYY-MM-DD') map to IST midnight so calendar dates never drift.
 */
export const parseTimestamp = (rawDate, naiveTimeZone = "UTC") => {
    if (rawDate === null || rawDate === undefined || rawDate === "") return null;
    if (rawDate instanceof Date) {
        return Number.isNaN(rawDate.getTime()) ? null : rawDate;
    }
    if (typeof rawDate === "number") {
        const d = new Date(rawDate);
        return Number.isNaN(d.getTime()) ? null : d;
    }

    const str = String(rawDate).trim();
    if (!str) return null;

    if (HAS_TZ_REGEX.test(str) || /GMT|UTC/i.test(str)) {
        const d = new Date(normalizeTzString(str));
        return Number.isNaN(d.getTime()) ? null : d;
    }

    const naive = str.match(NAIVE_TS_REGEX);
    if (naive) {
        const year = Number(naive[1]);
        const month = Number(naive[2]) - 1;
        const day = Number(naive[3]);
        if (naive[4] === undefined) {
            const istMidnight = new Date(Date.UTC(year, month, day, 0, 0, 0, 0) - IST_OFFSET_MS);
            return Number.isNaN(istMidnight.getTime()) ? null : istMidnight;
        }
        const hour = Number(naive[4]);
        const minute = Number(naive[5] ?? 0);
        const second = Number(naive[6] ?? 0);
        const ms = naive[7] ? Number(naive[7].slice(0, 3).padEnd(3, "0")) : 0;
        const utcMs = Date.UTC(year, month, day, hour, minute, second, ms);
        const isIstNaive = /kolkata|calcutta|ist|\+05:30/i.test(String(naiveTimeZone || ""));
        const parsed = new Date(isIstNaive ? utcMs - IST_OFFSET_MS : utcMs);
        return Number.isNaN(parsed.getTime()) ? null : parsed;
    }

    const fallback = new Date(str);
    return Number.isNaN(fallback.getTime()) ? null : fallback;
};

export const toUtcIsoTimestamp = (rawDate, naiveTimeZone = "UTC") => {
    const parsed = parseTimestamp(rawDate, naiveTimeZone);
    return parsed ? parsed.toISOString() : null;
};

/**
 * Format a timestamp in the server's active runtime timezone (or custom timeZone override).
 */
export const formatServerDateTime = (rawDate, options = {}) => {
    const parsed = parseTimestamp(rawDate);
    if (!parsed) return null;

    return new Intl.DateTimeFormat("en-IN", {
        day: "2-digit",
        month: "short",
        year: "numeric",
        hour: "2-digit",
        minute: "2-digit",
        second: "2-digit",
        hour12: true,
        ...options,
    }).format(parsed);
};

export const formatIST = (rawDate, options = {}) =>
    formatServerDateTime(rawDate, { timeZone: APP_TIMEZONE, ...options });
