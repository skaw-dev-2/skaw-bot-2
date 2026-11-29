/**
 * Giveaway deadlines are stored in JSON as Unix milliseconds. Older records may
 * contain numeric strings or ISO timestamps, so normalize all supported shapes.
 */
export function parseGiveawayTimestamp(value) {
    if (value instanceof Date) {
        const timestamp = value.getTime();
        return Number.isFinite(timestamp) ? timestamp : null;
    }

    if (typeof value === 'number' && Number.isFinite(value) && value > 0) {
        return value < 100_000_000_000 ? value * 1000 : value;
    }

    if (typeof value !== 'string' || !value.trim()) {
        return null;
    }

    const normalized = value.trim();
    if (/^[0-9]+$/.test(normalized)) {
        const numericValue = Number(normalized);
        if (!Number.isFinite(numericValue) || numericValue <= 0) return null;
        return numericValue < 100_000_000_000 ? numericValue * 1000 : numericValue;
    }

    const parsed = Date.parse(normalized);
    return Number.isFinite(parsed) ? parsed : null;
}

/**
 * The latest valid saved deadline is authoritative. Taking the latest of the
 * duplicate JSON fields prevents a stale/incorrect field or DB column from
 * ending a giveaway earlier than the configured end time.
 */
export function getGiveawayEndTimeMs(giveaway, fallbackTimestamp = null) {
    let data = giveaway;

    if (typeof data === 'string') {
        try {
            data = JSON.parse(data);
        } catch {
            data = null;
        }
    }

    const savedDeadlines = [
        parseGiveawayTimestamp(data?.endsAt),
        parseGiveawayTimestamp(data?.endTime),
    ].filter(value => value !== null);

    if (savedDeadlines.length > 0) {
        return Math.max(...savedDeadlines);
    }

    // Database ends_at is only a compatibility fallback for legacy records
    // that do not contain a deadline in their JSON payload.
    return parseGiveawayTimestamp(fallbackTimestamp);
}

export function isGiveawayExpired(giveaway, now = Date.now(), fallbackTimestamp = null) {
    const deadline = getGiveawayEndTimeMs(giveaway, fallbackTimestamp);
    return deadline !== null && now >= deadline;
}
