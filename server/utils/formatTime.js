const IST_TIME_ZONE = "Asia/Kolkata";
const HAS_TZ_REGEX = /(Z|[+-]\d{2}:?\d{2})$/i;
const NAIVE_TS_REGEX =
    /^(\d{4})-(\d{2})-(\d{2})(?:[ T](\d{2}):(\d{2})(?::(\d{2})(?:\.(\d+))?)?)?$/;

/**
 * Parse a Date, epoch ms, or timestamp string safely without forcing UTC ('Z')
 * onto naive TIMESTAMP WITHOUT TIME ZONE strings.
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
        const d = new Date(str);
        return Number.isNaN(d.getTime()) ? null : d;
    }

    const naive = str.match(NAIVE_TS_REGEX);
    if (naive) {
        const year = Number(naive[1]);
        const month = Number(naive[2]) - 1;
        const day = Number(naive[3]);
        const hour = Number(naive[4] ?? 0);
        const minute = Number(naive[5] ?? 0);
        const second = Number(naive[6] ?? 0);
        const ms = naive[7] ? Number(naive[7].slice(0, 3).padEnd(3, "0")) : 0;
        const localDate = new Date(year, month, day, hour, minute, second, ms);
        return Number.isNaN(localDate.getTime()) ? null : localDate;
    }

    const fallback = new Date(str);
    return Number.isNaN(fallback.getTime()) ? null : fallback;
};

/**
 * Format a timestamp in Asia/Kolkata (IST) for logs, API responses, and audit trails.
 */
export const formatIST = (rawDate, options = {}) => {
    const parsed = parseTimestamp(rawDate);
    if (!parsed) return null;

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
};
