import { logger } from '../utils/logger.js';

function getBlacklistPrefix(guildId) {
    return `temp:giveaway:blacklist:${guildId}:`;
}

function getBlacklistKey(guildId, userId) {
    return `${getBlacklistPrefix(guildId)}${userId}`;
}

function requireDatabase(client) {
    if (!client?.db || typeof client.db.get !== 'function'
        || typeof client.db.set !== 'function'
        || typeof client.db.list !== 'function'
        || typeof client.db.delete !== 'function') {
        throw new Error('Persistent database is not available for giveaway blacklist operations.');
    }
    return client.db;
}

export async function listGiveawayBlacklist(client, guildId) {
    const db = requireDatabase(client);
    const keys = await db.list(getBlacklistPrefix(guildId));
    if (!Array.isArray(keys)) {
        throw new Error('Could not read giveaway blacklist keys from the database.');
    }

    const records = await Promise.all(keys.map(key => db.get(key, null)));
    return records
        .filter(record => record && record.userId)
        .map(record => ({
            userId: String(record.userId),
            addedBy: record.addedBy ? String(record.addedBy) : null,
            addedAt: record.addedAt || null,
            reason: record.reason || 'No reason provided',
        }))
        .sort((a, b) => String(b.addedAt || '').localeCompare(String(a.addedAt || '')));
}

export async function getGiveawayBlacklistIds(client, guildId) {
    const records = await listGiveawayBlacklist(client, guildId);
    return [...new Set(records.map(record => record.userId))];
}

export async function addGiveawayBlacklistUser(client, guildId, userId, addedBy, reason = null) {
    const db = requireDatabase(client);
    const normalizedUserId = String(userId || '').trim();
    if (!/^\d{5,25}$/.test(normalizedUserId)) {
        throw new Error('A valid Discord user ID is required.');
    }

    const key = getBlacklistKey(guildId, normalizedUserId);
    const existing = await db.get(key, null);
    if (existing) return { added: false, entry: existing };

    const entry = {
        userId: normalizedUserId,
        addedBy: String(addedBy),
        addedAt: new Date().toISOString(),
        reason: String(reason || '').trim().slice(0, 200) || 'No reason provided',
    };
    const saved = await db.set(key, entry);
    if (!saved) throw new Error('Failed to save giveaway blacklist entry.');

    const verified = await db.get(key, null);
    if (!verified || String(verified.userId) !== normalizedUserId) {
        throw new Error('Giveaway blacklist entry could not be verified after saving.');
    }

    logger.info(`Giveaway blacklist: added user ${normalizedUserId} in guild ${guildId} by ${addedBy}`);
    return { added: true, entry: verified };
}

export async function removeGiveawayBlacklistUser(client, guildId, userId, removedBy) {
    const db = requireDatabase(client);
    const normalizedUserId = String(userId || '').trim();
    if (!/^\d{5,25}$/.test(normalizedUserId)) {
        throw new Error('A valid Discord user ID is required.');
    }

    const key = getBlacklistKey(guildId, normalizedUserId);
    const existing = await db.get(key, null);
    if (!existing) return { removed: false, entry: null };

    const deleted = await db.delete(key);
    if (!deleted) throw new Error('Failed to remove giveaway blacklist entry.');

    const remaining = await db.get(key, null);
    if (remaining !== null && remaining !== undefined) {
        throw new Error('Giveaway blacklist removal could not be verified.');
    }

    logger.info(`Giveaway blacklist: removed user ${normalizedUserId} in guild ${guildId} by ${removedBy}`);
    return { removed: true, entry: existing };
}
