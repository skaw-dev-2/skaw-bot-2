import test from 'node:test';
import assert from 'node:assert/strict';

import blacklistCommand from '../commands/Giveaway/gblacklist.js';
import {
    addGiveawayBlacklistUser,
    removeGiveawayBlacklistUser,
    listGiveawayBlacklist,
    getGiveawayBlacklistIds,
} from '../services/giveawayBlacklistService.js';
import { selectRerollWinners, selectWinners } from '../services/giveawayService.js';

function createMemoryClient() {
    const values = new Map();
    const db = {
        async get(key, fallback = null) {
            return values.has(key) ? values.get(key) : fallback;
        },
        async set(key, value) {
            values.set(key, value);
            return true;
        },
        async delete(key) {
            return values.delete(key);
        },
        async list(prefix) {
            return [...values.keys()].filter(key => key.startsWith(prefix));
        },
    };
    return { client: { db }, values };
}

test('gblacklist command exposes add, remove and list subcommands', () => {
    const command = blacklistCommand.data.toJSON();
    assert.equal(command.name, 'gblacklist');
    assert.deepEqual(command.options.map(option => option.name), ['add', 'remove', 'list']);
    assert.ok(command.default_member_permissions);
});

test('blacklist records persist and are isolated by guild', async () => {
    const { client } = createMemoryClient();
    await addGiveawayBlacklistUser(client, 'guild-1', '123456789012345678', 'admin-1', 'Abuse');
    await addGiveawayBlacklistUser(client, 'guild-2', '123456789012345678', 'admin-2', 'Different server');

    const firstGuild = await listGiveawayBlacklist(client, 'guild-1');
    const secondGuild = await listGiveawayBlacklist(client, 'guild-2');

    assert.equal(firstGuild.length, 1);
    assert.equal(firstGuild[0].reason, 'Abuse');
    assert.equal(firstGuild[0].addedBy, 'admin-1');
    assert.equal(secondGuild.length, 1);
    assert.equal(secondGuild[0].reason, 'Different server');
});

test('duplicate add does not overwrite the original blacklist record', async () => {
    const { client } = createMemoryClient();
    const first = await addGiveawayBlacklistUser(client, 'guild-1', '123456789012345678', 'admin-1', 'Original');
    const duplicate = await addGiveawayBlacklistUser(client, 'guild-1', '123456789012345678', 'admin-2', 'Changed');

    assert.equal(first.added, true);
    assert.equal(duplicate.added, false);
    assert.equal(duplicate.entry.reason, 'Original');
});

test('remove only removes the selected user', async () => {
    const { client } = createMemoryClient();
    await addGiveawayBlacklistUser(client, 'guild-1', '123456789012345678', 'admin-1');
    await addGiveawayBlacklistUser(client, 'guild-1', '223456789012345678', 'admin-1');

    const removed = await removeGiveawayBlacklistUser(client, 'guild-1', '123456789012345678', 'admin-2');
    const remaining = await getGiveawayBlacklistIds(client, 'guild-1');

    assert.equal(removed.removed, true);
    assert.deepEqual(remaining, ['223456789012345678']);
});

test('blacklisted users remain entries but can never be selected as winners', () => {
    const winners = selectWinners(
        ['user-a', 'user-b', 'user-c', 'user-d'],
        3,
        ['user-a'],
        ['user-a', 'user-b']
    );

    assert.equal(winners.length, 2);
    assert.ok(!winners.includes('user-a'));
    assert.ok(!winners.includes('user-b'));
    assert.ok(winners.every(id => ['user-c', 'user-d'].includes(id)));
});

test('no winner is selected when every participant is blacklisted', () => {
    const winners = selectWinners(['user-a', 'user-b'], 1, [], ['user-a', 'user-b']);
    assert.deepEqual(winners, []);
});

test('reroll excludes both blacklisted users and previous winners', () => {
    const winners = selectRerollWinners(
        ['user-a', 'user-b', 'user-c', 'user-d'],
        2,
        ['user-a'],
        ['user-b'],
        ['user-b']
    );

    assert.deepEqual(new Set(winners), new Set(['user-c', 'user-d']));
});

test('reroll refuses to select when too few eligible participants remain', () => {
    assert.throws(
        () => selectRerollWinners(
            ['user-a', 'user-b', 'user-c'],
            2,
            ['user-a'],
            [],
            ['user-b', 'user-c']
        ),
        /eligible participant/
    );
});

test('fixed winners cannot bypass the blacklist', () => {
    const winners = selectRerollWinners(
        ['user-a', 'user-b', 'user-c'],
        1,
        [],
        ['user-a'],
        ['user-a']
    );
    assert.ok(!winners.includes('user-a'));
    assert.equal(winners.length, 1);
});
