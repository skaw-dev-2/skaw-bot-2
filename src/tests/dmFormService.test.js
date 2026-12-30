import test from 'node:test';
import assert from 'node:assert/strict';
import dmCommand from '../commands/Moderation/dm.js';
import {
  buildDmPayload,
  normalizeDmAssetUrl,
  normalizeDmEmbedColor,
  normalizeDmPreferences,
  getDmPreferencesKey,
  loadDmPreferences,
  saveDmPreferences,
} from '../services/dmFormService.js';

test('the /dm slash command opens a form without inline user/message options', () => {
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

test('validates optional image and thumbnail URLs without rewriting them', () => {
  const url = 'https://cdn.discordapp.com/attachments/123/456/photo.png?ex=abc';
  assert.equal(normalizeDmAssetUrl(url, 'Image URL'), url);
  assert.equal(normalizeDmAssetUrl(''), undefined);
  assert.throws(() => normalizeDmAssetUrl('javascript:alert(1)'), /HTTP or HTTPS/);
  assert.throws(() => normalizeDmAssetUrl('not-a-url'), /valid public HTTP or HTTPS URL/);
});

test('sends anonymous text exactly as written and preserves Discord markdown, emoji and links', () => {
  const message = ':christmas_tree: **MERRY CHRISTMAS!**\n\n[Open image](https://example.com/photo.png)';
  const payload = buildDmPayload({
    session: { type: 'text', message, anonymous: true },
    senderTag: 'PrivateStaff#0001',
  });

  assert.equal(payload.content, message);
  assert.match(payload.content, /\*\*MERRY CHRISTMAS!\*\*/);
  assert.match(payload.content, /\[Open image\]\(https:\/\/example\.com\/photo\.png\)/);
  assert.doesNotMatch(payload.content, /Message from the Staff Team|Logger ID|You cannot reply/);
  assert.deepEqual(payload.allowedMentions, { parse: [] });
});

test('shows the real staff identity only when anonymous mode is off', () => {
  const payload = buildDmPayload({
    session: { type: 'text', message: 'Hello', anonymous: false },
    senderTag: 'Staff#0001',
  });

  assert.equal(payload.content, 'Message from Staff#0001\n\nHello');
  assert.doesNotMatch(payload.content, /Message from the Staff Team/);
});

test('builds anonymous embeds without identity/footer and preserves markdown, emoji, links and image URLs', () => {
  const imageUrl = 'https://cdn.example.com/skaw.png?token=123';
  const thumbnailUrl = 'https://cdn.example.com/thumb.png';
  const message = ':sparkles: **Important information**\n[Read more](https://example.com)';
  const payload = buildDmPayload({
    session: {
      type: 'embed',
      message,
      title: 'SKAW Group Notice',
      color: '#0168D5',
      imageUrl,
      thumbnailUrl,
      anonymous: true,
    },
    senderTag: 'PrivateStaff#0001',
  });

  const embed = payload.embeds[0];
  assert.equal(embed.title, 'SKAW Group Notice');
  assert.equal(embed.description, message);
  assert.equal(embed.color, 0x0168D5);
  assert.equal(embed.image.url, imageUrl);
  assert.equal(embed.thumbnail.url, thumbnailUrl);
  assert.equal(embed.author, undefined);
  assert.equal(embed.footer, undefined);
  assert.doesNotMatch(JSON.stringify(embed), /Message from the Staff Team|Logger ID|You cannot reply/);
  assert.deepEqual(payload.allowedMentions, { parse: [] });
});

test('keeps actual sender identity for non-anonymous embed messages', () => {
  const payload = buildDmPayload({
    session: { type: 'embed', message: 'Hello', anonymous: false },
    senderTag: 'Staff#0001',
  });

  assert.equal(payload.embeds[0].author.name, 'Message from Staff#0001');
});

test('rejects empty messages and text messages exceeding Discord limits', () => {
  assert.throws(() => buildDmPayload({
    session: { type: 'text', message: '   ', anonymous: false },
    senderTag: 'Staff#0001',
  }), /cannot be empty/);
  assert.throws(() => buildDmPayload({
    session: { type: 'text', message: 'x'.repeat(2001), anonymous: true },
    senderTag: 'Staff#0001',
  }), /too long/);
});

test('rejects invalid embed image URLs', () => {
  assert.throws(() => buildDmPayload({
    session: { type: 'embed', message: 'Hello', imageUrl: 'file:///etc/passwd', anonymous: true },
    senderTag: 'Staff#0001',
  }), /HTTP or HTTPS/);
});


test('normalizes saved DM preferences and applies safe defaults to invalid fields', () => {
  assert.deepEqual(normalizeDmPreferences({
    type: 'embed',
    anonymous: true,
    title: 'SKAW Notice',
    color: '#0168d5',
    imageUrl: 'https://cdn.example.com/image.png',
    thumbnailUrl: 'https://cdn.example.com/thumb.png',
    message: 'must not be persisted',
    targetUserId: 'should-not-be-persisted',
  }), {
    type: 'embed',
    anonymous: true,
    title: 'SKAW Notice',
    color: '#0168D5',
    imageUrl: 'https://cdn.example.com/image.png',
    thumbnailUrl: 'https://cdn.example.com/thumb.png',
  });

  assert.deepEqual(normalizeDmPreferences({
    type: 'invalid',
    anonymous: 'true',
    color: 'not-a-color',
    imageUrl: 'javascript:alert(1)',
    thumbnailUrl: 'not-a-url',
  }), {
    type: 'text',
    anonymous: false,
    title: '',
    color: '#1A9EF3',
    imageUrl: '',
    thumbnailUrl: '',
  });
});

test('uses separate saved DM preferences for each staff member in each guild', () => {
  assert.equal(getDmPreferencesKey('guild-a', 'staff-a'), 'guild:guild-a:dm_preferences:staff-a');
  assert.notEqual(getDmPreferencesKey('guild-a', 'staff-a'), getDmPreferencesKey('guild-a', 'staff-b'));
  assert.notEqual(getDmPreferencesKey('guild-a', 'staff-a'), getDmPreferencesKey('guild-b', 'staff-a'));
});

test('persists and restores DM settings without saving message content or recipient', async () => {
  const store = new Map();
  const client = {
    db: {
      async get(key, fallback = {}) {
        return structuredClone(store.has(key) ? store.get(key) : fallback);
      },
      async set(key, value) {
        store.set(key, structuredClone(value));
        return true;
      },
    },
  };

  const session = {
    type: 'embed',
    anonymous: true,
    title: 'SKAW Group Notice',
    color: '#0168D5',
    imageUrl: 'https://cdn.example.com/image.png',
    thumbnailUrl: 'https://cdn.example.com/thumb.png',
    message: 'private draft content',
    targetUserId: 'target-user-id',
  };

  assert.equal(await saveDmPreferences(client, 'guild-1', 'staff-1', session), true);

  const key = getDmPreferencesKey('guild-1', 'staff-1');
  const stored = store.get(key);
  assert.deepEqual(stored, {
    type: 'embed',
    anonymous: true,
    title: 'SKAW Group Notice',
    color: '#0168D5',
    imageUrl: 'https://cdn.example.com/image.png',
    thumbnailUrl: 'https://cdn.example.com/thumb.png',
  });
  assert.equal('message' in stored, false);
  assert.equal('targetUserId' in stored, false);

  assert.deepEqual(await loadDmPreferences(client, 'guild-1', 'staff-1'), stored);
  assert.deepEqual(await loadDmPreferences(client, 'guild-1', 'staff-2'), {
    type: 'text',
    anonymous: false,
    title: '',
    color: '#1A9EF3',
    imageUrl: '',
    thumbnailUrl: '',
  });
});

test('falls back to defaults when the preferences database is unavailable', async () => {
  assert.deepEqual(await loadDmPreferences({}, 'guild-1', 'staff-1'), {
    type: 'text',
    anonymous: false,
    title: '',
    color: '#1A9EF3',
    imageUrl: '',
    thumbnailUrl: '',
  });
});
