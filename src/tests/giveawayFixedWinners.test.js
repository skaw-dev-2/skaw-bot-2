import test from 'node:test';
import assert from 'node:assert/strict';

import fixedCommand from '../commands/Giveaway/gfixed.js';
import { selectRerollWinners, selectWinners } from '../services/giveawayService.js';

test('gfixed command exposes add, remove and list subcommands', () => {
    const command = fixedCommand.data.toJSON();
    assert.equal(command.name, 'gfixed');
    assert.deepEqual(command.options.map(option => option.name), ['add', 'remove', 'list']);
    assert.ok(command.default_member_permissions);
});

test('fixed winners are selected even when they did not press Join', () => {
    const winners = selectWinners(
        ['entrant-1', 'entrant-2', 'entrant-3'],
        2,
        ['fixed-user-1']
    );

    assert.equal(winners.length, 2);
    assert.equal(winners[0], 'fixed-user-1');
    assert.ok(winners.some(id => id.startsWith('entrant-')));
});

test('all configured fixed winners are selected before random entrants', () => {
    const winners = selectWinners(
        ['entrant-1', 'entrant-2', 'entrant-3'],
        2,
        ['fixed-user-1', 'fixed-user-2']
    );

    assert.deepEqual(winners, ['fixed-user-1', 'fixed-user-2']);
});

test('blacklisted fixed winners are excluded and do not bypass blacklist', () => {
    const winners = selectWinners(
        ['entrant-1', 'entrant-2'],
        2,
        ['fixed-user-1', 'entrant-1'],
        ['fixed-user-1', 'entrant-1']
    );

    assert.deepEqual(winners, ['entrant-2']);
});

test('fixed winners are de-duplicated and capped at winner count', () => {
    const winners = selectWinners(
        ['entrant-1'],
        2,
        ['fixed-user-1', 'fixed-user-1', 'fixed-user-2', 'fixed-user-3']
    );

    assert.deepEqual(winners, ['fixed-user-1', 'fixed-user-2']);
});

test('reroll does not bring back previous winners even if listed as fixed reroll users', () => {
    const winners = selectRerollWinners(
        ['entrant-1', 'entrant-2', 'entrant-3'],
        2,
        ['fixed-user-1'],
        ['fixed-user-1', 'fixed-user-2']
    );

    assert.equal(winners.length, 2);
    assert.ok(!winners.includes('fixed-user-1'));
    assert.ok(winners.includes('fixed-user-2'));
});


test('fixed winners can be selected even when no one pressed Join', () => {
    const winners = selectWinners([], 2, ['fixed-user-1', 'fixed-user-2']);
    assert.deepEqual(winners, ['fixed-user-1', 'fixed-user-2']);
});
