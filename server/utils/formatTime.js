const HAS_TZ_REGEX = /(Z|(?:\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?)[+-]\d{2}(?::?\d{2})?)$/i;
const NAIVE_TS_REGEX =
    /^(\d{4})-(\d{2})-(\d{2})(?:[ T](\d{2}):(\d{2})(?::(\d{2})(?:\.(\d+))?)?)?$/;

const normalizeTzString = (str) => {
    let normalized = str.replace(/^(\d{4}-\d{2}-\d{2})\s+/, "$1T");
    normalized = normalized.replace(/([+-]\d{2})$/, "$1:00");
    normalized = normalized.replace(/([+-]\d{2})(\d{2})$/, "$1:$2");
    return normalized;
};

/**
 * Parse a Date, epoch ms, or timestamp string cleanly:
 * - Explicit offset/UTC strings ('-08', '-08:00', '+05:30', 'Z') preserve exact UTC instant.
 * - Timezone-naive SQL/ISO date-time strings ('YYYY-MM-DD HH:MM:SS') are treated unambiguously as UTC.
 * - Date-only calendar strings ('YYYY-MM-DD') parse at local midnight.
 */
export const parseTimestamp = (rawDate) => {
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
            const localDate = new Date(year, month, day, 0, 0, 0, 0);
            return Number.isNaN(localDate.getTime()) ? null : localDate;
        }
        const hour = Number(naive[4]);
        const minute = Number(naive[5] ?? 0);
        const second = Number(naive[6] ?? 0);
        const ms = naive[7] ? Number(naive[7].slice(0, 3).padEnd(3, "0")) : 0;
        const utcDate = new Date(Date.UTC(year, month, day, hour, minute, second, ms));
        return Number.isNaN(utcDate.getTime()) ? null : utcDate;
    }

    const fallback = new Date(str);
    return Number.isNaN(fallback.getTime()) ? null : fallback;
};

/**
 * Format a timestamp dynamically in the server's active OS timezone (or custom timeZone override).
 */
export const formatServerDateTime = (rawDate, options = {}) => {
    const parsed = parseTimestamp(rawDate);
    if (!parsed) return null;

    return new Intl.DateTimeFormat(undefined, {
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
    formatServerDateTime(rawDate, { timeZone: "Asia/Kolkata", ...options });
