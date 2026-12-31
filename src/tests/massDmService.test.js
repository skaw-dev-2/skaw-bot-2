import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildMassDmPayload,
  formatMassDmDateTime,
  getMassDmSubscribersKey,
  getMassDmCampaignsKey,
  normalizeMassDmColor,
  normalizeMassDmUrl,
  parseMassDmScheduleAt,
  saveMassDmSubscribers,
  getMassDmSubscribers,
  setMassDmSubscription,
  summarizeMassDmDeliveries,
} from '../services/massDmService.js';
import massDmCommand from '../commands/Moderation/massdm.js';

test('registers one /massdm command that opens a single control panel without subcommands', () => {
  assert.equal(massDmCommand.data.name, 'massdm');
  assert.equal(massDmCommand.data.options.length, 0);
});

test('uses separate persistent keys for subscribers and campaign records per guild', () => {
  assert.equal(getMassDmSubscribersKey('guild-a'), 'guild:guild-a:massdm:subscribers');
  assert.equal(getMassDmCampaignsKey('guild-a'), 'guild:guild-a:massdm:campaigns');
  assert.notEqual(getMassDmSubscribersKey('guild-a'), getMassDmSubscribersKey('guild-b'));
});

test('normalizes colors and rejects invalid colors', () => {
  assert.equal(normalizeMassDmColor('#1a9ef3'), '#1A9EF3');
  assert.equal(normalizeMassDmColor('0168d5'), '#0168D5');
  assert.throws(() => normalizeMassDmColor('blue'), /6-digit HEX/);
});

test('validates public HTTP and HTTPS image URLs', () => {
  const url = 'https://cdn.discordapp.com/attachments/123/456/image.png?ex=abc';
  assert.equal(normalizeMassDmUrl(url), url);
  assert.equal(normalizeMassDmUrl(''), '');
  assert.throws(() => normalizeMassDmUrl('javascript:alert(1)'), /HTTP or HTTPS/);
  assert.throws(() => normalizeMassDmUrl('not-a-url'), /valid public HTTP or HTTPS URL/);
});

test('builds identical anonymous Text payloads and preserves Markdown, emoji and links', () => {
  const campaign = { type: 'text', message: ':sparkles: **SKAW GROUP**\n[Open website](https://example.com)', anonymous: true, creatorTag: 'Staff#0001' };
  const first = buildMassDmPayload(campaign);
  const second = buildMassDmPayload(campaign);
  assert.deepEqual(first, second);
  assert.equal(first.content, campaign.message);
  assert.deepEqual(first.allowedMentions, { parse: [] });
});

test('includes staff identity only when anonymity is disabled', () => {
  const payload = buildMassDmPayload({ type: 'text', message: 'Important notice', anonymous: false, creatorTag: 'Staff#0001' });
  assert.equal(payload.content, 'Message from Staff#0001\n\nImportant notice');
});

test('builds Embed payloads with optional image and thumbnail without internal footer leakage', () => {
  const imageUrl = 'https://cdn.example.com/banner.png';
  const thumbnailUrl = 'https://cdn.example.com/logo.png';
  const payload = buildMassDmPayload({
    type: 'embed', message: ':sparkles: **Announcement**', title: 'SKAW Group',
    color: '#0168D5', imageUrl, thumbnailUrl, anonymous: true,
  });
  assert.equal(payload.embeds[0].title, 'SKAW Group');
  assert.equal(payload.embeds[0].description, ':sparkles: **Announcement**');
  assert.equal(payload.embeds[0].color, 0x0168D5);
  assert.equal(payload.embeds[0].image.url, imageUrl);
  assert.equal(payload.embeds[0].thumbnail.url, thumbnailUrl);
  assert.equal(payload.embeds[0].author, undefined);
  assert.equal(payload.embeds[0].footer, undefined);
});

test('parses a Jakarta-local scheduled time into the correct UTC timestamp', () => {
  const now = Date.UTC(2026, 11, 30, 0, 0);
  assert.equal(parseMassDmScheduleAt('2027-01-01 19:30', now), Date.UTC(2027, 0, 1, 12, 30));
});

test('rejects malformed, impossible, too-soon and too-distant schedule times', () => {
  const now = Date.UTC(2026, 11, 30, 0, 0);
  assert.throws(() => parseMassDmScheduleAt('01-01-2027 19:30', now), /YYYY-MM-DD HH:mm/);
  assert.throws(() => parseMassDmScheduleAt('2027-02-30 19:30', now), /invalid/);
  assert.throws(() => parseMassDmScheduleAt('2026-12-30 07:00', now), /at least 1 minute/);
  assert.throws(() => parseMassDmScheduleAt('2027-06-30 19:30', now), /90 days/);
});

test('formats schedule dates in Asia/Jakarta', () => {
  assert.match(formatMassDmDateTime(Date.UTC(2027, 0, 1, 12, 30)), /1 Januari 2027/);
  assert.match(formatMassDmDateTime(Date.UTC(2027, 0, 1, 12, 30)), /19\.30 WIB/);
});

test('opt-in subscriptions persist, deduplicate, and allow unsubscribe', async () => {
  const store = new Map();
  const client = {
    db: {
      isDegraded: () => false,
      isAvailable: () => true,
      async get(key, fallback = []) { return structuredClone(store.has(key) ? store.get(key) : fallback); },
      async set(key, value) { store.set(key, structuredClone(value)); return true; },
    },
  };
  await saveMassDmSubscribers(client, 'guild-a', ['12345678901234567', '12345678901234567', 'not-a-snowflake']);
  assert.deepEqual(await getMassDmSubscribers(client, 'guild-a'), ['12345678901234567']);
  const added = await setMassDmSubscription(client, 'guild-a', '22345678901234567', true);
  assert.equal(added.subscribed, true);
  assert.equal(added.count, 2);
  const removed = await setMassDmSubscription(client, 'guild-a', '12345678901234567', false);
  assert.equal(removed.subscribed, false);
  assert.deepEqual(await getMassDmSubscribers(client, 'guild-a'), ['22345678901234567']);
});

test('delivery summary counts pending, sent, failed, skipped, and uncertain separately', () => {
  const summary = summarizeMassDmDeliveries({ deliveries: {
    a: { status: 'pending' }, b: { status: 'sent' }, c: { status: 'failed' },
    d: { status: 'skipped' }, e: { status: 'uncertain' },
  } });
  assert.deepEqual(summary, { total: 5, pending: 1, attempting: 0, sent: 1, failed: 1, skipped: 1, uncertain: 1 });
});


test('massdm single panel includes campaign and audience management actions', async () => {
  const { readFile } = await import('node:fs/promises');
  const serviceSource = await readFile(new URL('../services/massDmService.js', import.meta.url), 'utf8');
  for (const action of [
    'skaw_massdm_publish',
    'skaw_massdm_refresh',
    'skaw_massdm_history',
    'skaw_massdm_cancel_campaign',
  ]) {
    assert.ok(serviceSource.includes(action), 'Missing panel action: ' + action);
  }
});

test('massdm slash command contains no subcommand options', () => {
  assert.equal(massDmCommand.data.toJSON().options?.length || 0, 0);
});
