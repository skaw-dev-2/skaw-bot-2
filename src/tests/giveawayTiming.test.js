import test from 'node:test';
import assert from 'node:assert/strict';

import {
    getGiveawayEndTimeMs,
    isGiveawayExpired,
    parseGiveawayTimestamp,
} from '../utils/giveawayTime.js';
import { canUserEndGiveaway } from '../services/giveawayService.js';

test('normalizes giveaway deadline values stored in milliseconds and numeric strings', () => {
    assert.equal(parseGiveawayTimestamp(1795712665224), 1795712665224);
    assert.equal(parseGiveawayTimestamp('1795712665224'), 1795712665224);
});

test('normalizes legacy Unix-second values and ISO timestamps', () => {
    assert.equal(parseGiveawayTimestamp(1795712665), 1795712665000);
    assert.equal(parseGiveawayTimestamp('2026-11-29T12:00:00.000Z'), Date.parse('2026-11-29T12:00:00.000Z'));
});

test('uses the latest valid saved deadline so a stale field cannot end a giveaway early', () => {
    const giveaway = {
        endsAt: 2_000_000_000_000,
        endTime: 2_000_000_600_000,
    };

    assert.equal(getGiveawayEndTimeMs(giveaway), 2_000_000_600_000);
    assert.equal(isGiveawayExpired(giveaway, 2_000_000_300_000), false);
    assert.equal(isGiveawayExpired(giveaway, 2_000_000_600_000), true);
});

test('uses the database timestamp only as a fallback for older records without JSON deadlines', () => {
    const fallback = new Date('2026-11-29T12:00:00.000Z');
    assert.equal(getGiveawayEndTimeMs({}, fallback), fallback.getTime());
    assert.equal(isGiveawayExpired({}, fallback.getTime() - 1, fallback), false);
    assert.equal(isGiveawayExpired({}, fallback.getTime(), fallback), true);
});

test('does not expire a giveaway with no valid deadline', () => {
    assert.equal(getGiveawayEndTimeMs({ endsAt: 'not-a-date', endTime: null }), null);
    assert.equal(isGiveawayExpired({ endsAt: 'not-a-date', endTime: null }), false);
});

test('only the original giveaway host can manually end it with the button', () => {
    const giveaway = { hostId: 'creator-1' };

    assert.equal(canUserEndGiveaway(giveaway, 'creator-1'), true);
    assert.equal(canUserEndGiveaway(giveaway, 'another-user'), false);
    assert.equal(canUserEndGiveaway(giveaway, null), false);
    assert.equal(canUserEndGiveaway({}, 'creator-1'), false);
});
