import test from 'node:test';
import assert from 'node:assert/strict';

import {
    formatGiveawayEmbedDescription,
    validateGiveawayDescription,
} from '../services/giveawayService.js';

test('giveaway description is trimmed before saving', () => {
    assert.equal(validateGiveawayDescription('  Giveaway rules here  '), 'Giveaway rules here');
});

test('empty giveaway description is allowed', () => {
    assert.equal(validateGiveawayDescription('   '), '');
    assert.equal(validateGiveawayDescription(undefined), '');
});

test('giveaway description cannot exceed the modal limit', () => {
    assert.throws(
        () => validateGiveawayDescription('x'.repeat(3501)),
        /Giveaway description exceeds the modal limit/
    );
});

test('active giveaway embed shows the custom description and entry instruction', () => {
    assert.equal(
        formatGiveawayEmbedDescription('Read the rules before joining.', 'active'),
        'Read the rules before joining.\n\nClick the button below to enter!'
    );
});

test('older giveaways without a saved description retain a useful instruction', () => {
    assert.equal(
        formatGiveawayEmbedDescription('', 'active'),
        'Click the button below to enter!'
    );
});

test('ended giveaway embeds keep the custom description and show ended status', () => {
    assert.equal(
        formatGiveawayEmbedDescription('Read the rules.', 'ended'),
        'Read the rules.\n\nThis giveaway has ended.'
    );
});

test('formatted giveaway description stays within Discord embed limits', () => {
    const result = formatGiveawayEmbedDescription('x'.repeat(5000), 'active');
    assert.ok(result.length <= 4096);
});
