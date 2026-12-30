import test from 'node:test';
import assert from 'node:assert/strict';
import dmCommand from '../commands/Moderation/dm.js';
import { buildDmPayload, normalizeDmEmbedColor } from '../services/dmFormService.js';

test('the /dm slash command now opens a form without inline user/message options', () => {
  assert.equal(dmCommand.data.name, 'dm');
  assert.equal(dmCommand.data.options.length, 0);
});

test('normalizes valid embed HEX colors and falls back to SKAW blue', () => {
  assert.equal(normalizeDmEmbedColor('#1a9ef3'), '#1A9EF3');
  assert.equal(normalizeDmEmbedColor('0168d5'), '#0168D5');
  assert.equal(normalizeDmEmbedColor(''), '#1A9EF3');
});

test('rejects invalid embed colors', () => {
  assert.throws(() => normalizeDmEmbedColor('blue'), /6-digit HEX/);
  assert.throws(() => normalizeDmEmbedColor('#fff'), /6-digit HEX/);
});

test('builds a normal text DM without an embed and disables mentions', () => {
  const payload = buildDmPayload({
    session: { type: 'text', message: 'Hello team', anonymous: false },
    senderTag: 'Staff#0001',
    loggerId: 'interaction-123',
  });
  assert.equal(payload.content, 'Message from Staff#0001\n\nHello team\n\nYou cannot reply to this message. | Logger ID: interaction-123');
  assert.equal(payload.embeds, undefined);
  assert.deepEqual(payload.allowedMentions, { parse: [] });
});

test('builds an anonymous embed DM with custom title, description, color and footer', () => {
  const payload = buildDmPayload({
    session: { type: 'embed', message: 'Important information', title: 'SKAW Group Notice', color: '#0168D5', anonymous: true },
    senderTag: 'Staff#0001',
    loggerId: 'interaction-456',
  });
  assert.equal(payload.embeds.length, 1);
  assert.equal(payload.embeds[0].data.author.name, 'Message from the Staff Team');
  assert.equal(payload.embeds[0].data.title, 'SKAW Group Notice');
  assert.equal(payload.embeds[0].data.description, 'Important information');
  assert.equal(payload.embeds[0].data.color, 0x0168D5);
  assert.match(payload.embeds[0].data.footer.text, /Logger ID: interaction-456/);
  assert.deepEqual(payload.allowedMentions, { parse: [] });
});

test('uses the staff team identity when anonymous is enabled', () => {
  const payload = buildDmPayload({
    session: { type: 'text', message: 'Please review this notice.', anonymous: true },
    senderTag: 'PrivateStaff#0001',
    loggerId: 'interaction-789',
  });
  assert.match(payload.content, /^Message from the Staff Team/);
  assert.doesNotMatch(payload.content, /PrivateStaff/);
});

test('rejects empty messages and text payloads exceeding Discord limits', () => {
  assert.throws(() => buildDmPayload({
    session: { type: 'text', message: '   ', anonymous: false },
    senderTag: 'Staff#0001',
    loggerId: 'interaction-1',
  }), /cannot be empty/);
  assert.throws(() => buildDmPayload({
    session: { type: 'text', message: '*'.repeat(1100), anonymous: false },
    senderTag: 'Staff#0001',
    loggerId: 'interaction-2',
  }), /too long/);
});
