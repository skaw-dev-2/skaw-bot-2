import { randomUUID } from 'node:crypto';
import {
  ActionRowBuilder, ButtonBuilder, ButtonStyle, EmbedBuilder, MessageFlags,
  ModalBuilder, PermissionFlagsBits, StringSelectMenuBuilder, TextInputBuilder,
  TextInputStyle,
} from 'discord.js';
import { InteractionHelper } from '../utils/interactionHelper.js';
import { successEmbed, warningEmbed, infoEmbed } from '../utils/embeds.js';
import { logger, startupLog, shutdownLog } from '../utils/logger.js';

const SESSION_TTL_MS = 30 * 60 * 1000;
const SCHEDULER_INTERVAL_MS = 15 * 1000;
const BATCH_SIZE = 2;
const BATCH_PAUSE_MS = 700;
const DEFAULT_COLOR = '#1A9EF3';
const MAX_SCHEDULE_DAYS = 90;
const MAX_CAMPAIGNS_PER_GUILD = 100;
const SNOWFLAKE_RE = /^\d{17,20}$/;
const sessions = new Map();
const activeSchedulerClients = new WeakSet();
const schedulerHandles = new WeakMap();
const activeCampaignRuns = new Set();

function assertPersistentStorage(client) {
  if (!client?.db) throw new Error('Mass DM database is unavailable.');
  if (client.db.isDegraded?.()) throw new Error('Mass DM requires persistent PostgreSQL storage. The database is currently in temporary memory mode.');
  if (typeof client.db.isAvailable === 'function' && !client.db.isAvailable()) throw new Error('Mass DM persistent database is unavailable.');
}

function parseStoredValue(value, fallback) {
  if (typeof value === 'string') {
    try { return JSON.parse(value); } catch { return fallback; }
  }
  return value ?? fallback;
}

export function getMassDmSubscribersKey(guildId) {
  return 'guild:' + guildId + ':massdm:subscribers';
}

export function getMassDmCampaignsKey(guildId) {
  return 'guild:' + guildId + ':massdm:campaigns';
}

export async function getMassDmSubscribers(client, guildId) {
  assertPersistentStorage(client);
  const raw = await client.db.get(getMassDmSubscribersKey(guildId), []);
  const values = parseStoredValue(raw, []);
  if (!Array.isArray(values)) return [];
  return [...new Set(values.map(value => String(value)).filter(value => SNOWFLAKE_RE.test(value)))];
}

export async function saveMassDmSubscribers(client, guildId, subscribers) {
  assertPersistentStorage(client);
  const normalized = [...new Set((Array.isArray(subscribers) ? subscribers : []).map(String).filter(value => SNOWFLAKE_RE.test(value)))];
  const result = await client.db.set(getMassDmSubscribersKey(guildId), normalized);
  if (result === false) throw new Error('PostgreSQL rejected the subscriber list update.');
  return normalized;
}

export async function setMassDmSubscription(client, guildId, userId, subscribed) {
  if (!SNOWFLAKE_RE.test(String(userId))) throw new Error('Invalid Discord user ID.');
  const current = await getMassDmSubscribers(client, guildId);
  const next = subscribed ? [...new Set([...current, String(userId)])] : current.filter(id => id !== String(userId));
  await saveMassDmSubscribers(client, guildId, next);
  return { subscribed: next.includes(String(userId)), count: next.length };
}

export async function getGuildMassDmCampaigns(client, guildId) {
  assertPersistentStorage(client);
  const raw = await client.db.get(getMassDmCampaignsKey(guildId), []);
  const values = parseStoredValue(raw, []);
  return Array.isArray(values) ? values.filter(item => item && typeof item.id === 'string') : [];
}

export async function saveGuildMassDmCampaigns(client, guildId, campaigns) {
  assertPersistentStorage(client);
  const normalized = Array.isArray(campaigns) ? campaigns.slice(-MAX_CAMPAIGNS_PER_GUILD) : [];
  const result = await client.db.set(getMassDmCampaignsKey(guildId), normalized);
  if (result === false) throw new Error('PostgreSQL rejected the Mass DM campaign update.');
  return normalized;
}

export function normalizeMassDmColor(value = '') {
  const input = String(value || '').trim();
  if (!input) return DEFAULT_COLOR;
  const normalized = input.startsWith('#') ? input : '#' + input;
  if (!/^#[0-9a-f]{6}$/i.test(normalized)) throw new Error('Embed color must be a 6-digit HEX value, for example #1A9EF3.');
  return normalized.toUpperCase();
}

export function normalizeMassDmUrl(value = '', label = 'Image URL') {
  const input = String(value || '').trim();
  if (!input) return '';
  let parsed;
  try { parsed = new URL(input); } catch { throw new Error(label + ' must be a valid public HTTP or HTTPS URL.'); }
  if (!['http:', 'https:'].includes(parsed.protocol)) throw new Error(label + ' must use HTTP or HTTPS.');
  return input;
}

export function buildMassDmPayload(campaign) {
  const message = String(campaign.message || '').trim();
  if (!message) throw new Error('Message cannot be empty.');

  if (campaign.type === 'embed') {
    if (message.length > 4096) throw new Error('Embed description exceeds Discord’s 4,096-character limit.');
    const embed = {
      color: Number.parseInt(normalizeMassDmColor(campaign.color).slice(1), 16),
      description: message,
    };
    const title = String(campaign.title || '').trim().slice(0, 256);
    const imageUrl = normalizeMassDmUrl(campaign.imageUrl, 'Image URL');
    const thumbnailUrl = normalizeMassDmUrl(campaign.thumbnailUrl, 'Thumbnail URL');
    if (title) embed.title = title;
    if (!campaign.anonymous && campaign.creatorTag) embed.author = { name: ('Message from ' + campaign.creatorTag).slice(0, 256) };
    if (imageUrl) embed.image = { url: imageUrl };
    if (thumbnailUrl) embed.thumbnail = { url: thumbnailUrl };
    return { embeds: [embed], allowedMentions: { parse: [] } };
  }

  if (campaign.type !== 'text') throw new Error('Unknown Mass DM message format.');
  const content = campaign.anonymous || !campaign.creatorTag ? message : 'Message from ' + campaign.creatorTag + '\n\n' + message;
  if (content.length > 2000) throw new Error('Text message exceeds Discord’s 2,000-character limit.');
  return { content, allowedMentions: { parse: [] } };
}

export function buildMassBroadcastPayload(campaign) {
  const payload = buildMassDmPayload(campaign);
  return {
    ...payload,
    content: payload.content ? '@everyone\n\n' + payload.content : '@everyone',
    allowedMentions: { parse: ['everyone'] },
  };
}

export function parseMassDmScheduleAt(value, now = Date.now()) {
  const match = String(value || '').trim().match(/^(\d{4})-(\d{2})-(\d{2})\s+(\d{2}):(\d{2})$/);
  if (!match) throw new Error('Use the format YYYY-MM-DD HH:mm in WIB (Asia/Jakarta).');
  const year = Number(match[1]), month = Number(match[2]), day = Number(match[3]);
  const hour = Number(match[4]), minute = Number(match[5]);
  const calendarDate = new Date(Date.UTC(year, month - 1, day, 12));
  if (month < 1 || month > 12 || day < 1 || calendarDate.getUTCFullYear() !== year ||
      calendarDate.getUTCMonth() !== month - 1 || calendarDate.getUTCDate() !== day ||
      hour < 0 || hour > 23 || minute < 0 || minute > 59) {
    throw new Error('The selected date or time is invalid.');
  }
  const scheduledAt = Date.UTC(year, month - 1, day, hour - 7, minute);
  if (scheduledAt <= now + 60 * 1000) throw new Error('Choose a schedule time at least 1 minute in the future.');
  if (scheduledAt > now + MAX_SCHEDULE_DAYS * 24 * 60 * 60 * 1000) throw new Error('Mass DM schedules can be created up to 90 days ahead.');
  return scheduledAt;
}

export function formatMassDmDateTime(timestamp) {
  if (!Number.isFinite(Number(timestamp))) return 'Not scheduled';
  return new Intl.DateTimeFormat('id-ID', {
    timeZone: 'Asia/Jakarta', dateStyle: 'long', timeStyle: 'short',
  }).format(new Date(Number(timestamp))) + ' WIB';
}

export function summarizeMassDmDeliveries(campaign) {
  const deliveries = campaign?.deliveries && typeof campaign.deliveries === 'object' ? Object.values(campaign.deliveries) : [];
  return {
    total: deliveries.length,
    pending: deliveries.filter(item => item?.status === 'pending').length,
    attempting: deliveries.filter(item => item?.status === 'attempting').length,
    sent: deliveries.filter(item => item?.status === 'sent').length,
    failed: deliveries.filter(item => item?.status === 'failed').length,
    skipped: deliveries.filter(item => item?.status === 'skipped').length,
    uncertain: deliveries.filter(item => item?.status === 'uncertain').length,
  };
}

function buildOptInPanelEmbed() {
  return new EmbedBuilder()
    .setColor(0x1A9EF3)
    .setTitle('SKAW GROUP | DM Updates')
    .setDescription(
      'Subscribe to receive selected SKAW Group information and announcements through Direct Messages.\n\n' +
      'Choose **Subscribe** to opt in, or **Unsubscribe** to stop receiving campaign DMs at any time.',
    )
    .setFooter({ text: 'Only members who subscribe will be included in scheduled DM campaigns.' });
}

function buildOptInPanelComponents(guildId) {
  return [new ActionRowBuilder().addComponents(
    new ButtonBuilder().setCustomId('skaw_massdm_subscribe:' + guildId).setLabel('Subscribe to DM Updates').setStyle(ButtonStyle.Success),
    new ButtonBuilder().setCustomId('skaw_massdm_unsubscribe:' + guildId).setLabel('Unsubscribe').setStyle(ButtonStyle.Secondary),
  )];
}

function buildFormEmbed(session) {
  return new EmbedBuilder()
    .setColor(0x1A9EF3)
    .setTitle('SKAW GROUP | Mass Broadcast')
    .setDescription(
      'Compose one Text or Embed announcement and publish it to the channel where you opened /massdm. ' +
      'The broadcast includes an @everyone notification. Campaign History tracks whether the channel message was published or failed; it cannot confirm individual members have read it.',
    )
    .addFields(
      { name: 'Destination channel', value: '<#' + session.targetChannelId + '>', inline: true },
      { name: 'Message format', value: session.type === 'embed' ? 'Embed Message' : 'Text Message', inline: true },
      { name: 'Sender identity', value: session.anonymous ? 'Anonymous' : 'Show staff identity', inline: false },
    )
    .setFooter({ text: 'Review the preview and confirm before publishing.' });
}

function buildFormPayload(sessionId, session) {
  return {
    embeds: [buildFormEmbed(session)],
    components: [
      new ActionRowBuilder().addComponents(
        new StringSelectMenuBuilder()
          .setCustomId('skaw_massdm_type:' + sessionId)
          .setPlaceholder('Choose message format')
          .addOptions(
            { label: 'Text Message', description: 'Normal Discord text with Markdown and link previews', value: 'text', default: session.type === 'text' },
            { label: 'Embed Message', description: 'Embed with title, description, color and images', value: 'embed', default: session.type === 'embed' },
          ),
      ),
      new ActionRowBuilder().addComponents(
        new ButtonBuilder().setCustomId('skaw_massdm_compose:' + sessionId).setLabel('Compose Message').setStyle(ButtonStyle.Primary),
        new ButtonBuilder().setCustomId('skaw_massdm_toggle:' + sessionId).setLabel(session.anonymous ? 'Anonymous: ON' : 'Anonymous: OFF').setStyle(session.anonymous ? ButtonStyle.Success : ButtonStyle.Secondary),
        new ButtonBuilder().setCustomId('skaw_massdm_cancel:' + sessionId).setLabel('Close Panel').setStyle(ButtonStyle.Danger),
      ),
      new ActionRowBuilder().addComponents(
        new ButtonBuilder().setCustomId('skaw_massdm_history:' + sessionId).setLabel('Campaign History').setStyle(ButtonStyle.Secondary),
        new ButtonBuilder().setCustomId('skaw_massdm_cancel_campaign:' + sessionId + ':' + (session.version || 0)).setLabel('Cancel Scheduled').setStyle(ButtonStyle.Danger),
      ),
    ],
  };
}

function buildComposeModal(sessionId, session) {
  const modal = new ModalBuilder()
    .setCustomId('skaw_massdm_modal:' + sessionId + ':' + (session.version || 0))
    .setTitle(session.type === 'embed' ? 'Compose Mass DM Embed' : 'Compose Mass DM Text');

  const messageInput = new TextInputBuilder()
    .setCustomId('massdm_message')
    .setLabel(session.type === 'embed' ? 'Embed description' : 'Message')
    .setStyle(TextInputStyle.Paragraph)
    .setRequired(true)
    .setMinLength(1)
    .setMaxLength(session.type === 'embed' ? 4000 : 1800)
    .setPlaceholder('Markdown, emoji, links and line breaks are supported');
  if (session.message) messageInput.setValue(session.message);

  if (session.type === 'embed') {
    const titleInput = new TextInputBuilder()
      .setCustomId('massdm_title').setLabel('Embed title (optional)')
      .setStyle(TextInputStyle.Short).setRequired(false).setMaxLength(256).setPlaceholder('Leave blank for no title');
    if (session.title) titleInput.setValue(session.title);
    const colorInput = new TextInputBuilder()
      .setCustomId('massdm_color').setLabel('Embed color (HEX)')
      .setStyle(TextInputStyle.Short).setRequired(false).setMaxLength(7).setValue(session.color || DEFAULT_COLOR).setPlaceholder('#1A9EF3');
    const imageInput = new TextInputBuilder()
      .setCustomId('massdm_image').setLabel('Image URL (optional)')
      .setStyle(TextInputStyle.Short).setRequired(false).setMaxLength(1000).setPlaceholder('https://example.com/image.png');
    if (session.imageUrl) imageInput.setValue(session.imageUrl);
    const thumbnailInput = new TextInputBuilder()
      .setCustomId('massdm_thumbnail').setLabel('Thumbnail URL (optional)')
      .setStyle(TextInputStyle.Short).setRequired(false).setMaxLength(1000).setPlaceholder('https://example.com/thumbnail.png');
    if (session.thumbnailUrl) thumbnailInput.setValue(session.thumbnailUrl);
    modal.addComponents(
      new ActionRowBuilder().addComponents(messageInput),
      new ActionRowBuilder().addComponents(titleInput),
      new ActionRowBuilder().addComponents(colorInput),
      new ActionRowBuilder().addComponents(imageInput),
      new ActionRowBuilder().addComponents(thumbnailInput),
    );
  } else {
    modal.addComponents(new ActionRowBuilder().addComponents(messageInput));
  }
  return modal;
}

function buildScheduleModal(sessionId, session) {
  const input = new TextInputBuilder()
    .setCustomId('massdm_schedule_at')
    .setLabel('Schedule date and time (WIB)')
    .setStyle(TextInputStyle.Short).setRequired(true)
    .setMinLength(16).setMaxLength(16).setPlaceholder('2027-01-01 19:30');
  return new ModalBuilder()
    .setCustomId('skaw_massdm_schedule:' + sessionId + ':' + (session.version || 0))
    .setTitle('Schedule Mass Broadcast')
    .addComponents(new ActionRowBuilder().addComponents(input));
}

function buildCancelCampaignModal(sessionId, session) {
  const input = new TextInputBuilder()
    .setCustomId('massdm_campaign_id')
    .setLabel('Campaign ID to cancel')
    .setStyle(TextInputStyle.Short)
    .setRequired(true)
    .setMinLength(8)
    .setMaxLength(40)
    .setPlaceholder('mdm_xxxxxxxxxxxx');
  return new ModalBuilder()
    .setCustomId('skaw_massdm_cancel_campaign_modal:' + sessionId + ':' + (session.version || 0))
    .setTitle('Cancel Scheduled Campaign')
    .addComponents(new ActionRowBuilder().addComponents(input));
}

function buildPreviewPayload(sessionId, session) {
  const payload = buildMassBroadcastPayload(session);
  return {
    ...payload,
    components: [new ActionRowBuilder().addComponents(
      new ButtonBuilder().setCustomId('skaw_massdm_send:' + sessionId + ':' + (session.version || 0)).setLabel('Send Now').setStyle(ButtonStyle.Success),
      new ButtonBuilder().setCustomId('skaw_massdm_schedule_open:' + sessionId + ':' + (session.version || 0)).setLabel('Schedule').setStyle(ButtonStyle.Primary),
      new ButtonBuilder().setCustomId('skaw_massdm_edit:' + sessionId + ':' + (session.version || 0)).setLabel('Edit').setStyle(ButtonStyle.Secondary),
      new ButtonBuilder().setCustomId('skaw_massdm_preview_cancel:' + sessionId + ':' + (session.version || 0)).setLabel('Cancel').setStyle(ButtonStyle.Danger),
    )],
  };
}

function getSession(interaction) {
  const sessionId = interaction.customId?.split(':')[1] || '';
  const session = sessions.get(sessionId);
  if (!session) return null;
  if (Date.now() - session.createdAt > SESSION_TTL_MS) {
    sessions.delete(sessionId);
    return null;
  }
  if (session.ownerId !== interaction.user.id || session.guildId !== interaction.guildId) return null;
  return session;
}

async function sendEphemeral(interaction, content) {
  return InteractionHelper.safeReply(interaction, { content, flags: MessageFlags.Ephemeral });
}

async function saveCampaign(client, guildId, campaign) {
  const campaigns = await getGuildMassDmCampaigns(client, guildId);
  const index = campaigns.findIndex(item => item.id === campaign.id);
  if (index >= 0) campaigns[index] = campaign;
  else campaigns.push(campaign);
  await saveGuildMassDmCampaigns(client, guildId, campaigns);
}

function createCampaignRecord(session, scheduledAt) {
  return {
    id: 'mdm_' + randomUUID().replace(/-/g, '').slice(0, 12),
    guildId: session.guildId,
    createdAt: Date.now(),
    createdBy: session.ownerId,
    creatorTag: session.creatorTag,
    type: session.type,
    anonymous: session.anonymous === true,
    title: session.title || '',
    message: session.message,
    color: normalizeMassDmColor(session.color),
    imageUrl: normalizeMassDmUrl(session.imageUrl, 'Image URL'),
    thumbnailUrl: normalizeMassDmUrl(session.thumbnailUrl, 'Thumbnail URL'),
    deliveryMode: 'channel_broadcast',
    targetChannelId: session.targetChannelId,
    scheduledAt,
    status: 'scheduled',
    recipientIds: [],
    deliveries: {},
    completedAt: null,
  };
}

async function storeAndAcknowledgeCampaign(interaction, client, session, scheduledAt) {
  const campaign = createCampaignRecord(session, scheduledAt);
  await saveCampaign(client, session.guildId, campaign);
  sessions.delete(interaction.customId.split(':')[1]);
  const isScheduled = scheduledAt > Date.now() + 1000;
  await InteractionHelper.safeEditReply(interaction, {
    embeds: [successEmbed(
      isScheduled ? 'Mass Broadcast Scheduled' : 'Mass Broadcast Queued',
      'Campaign ID: ' + campaign.id + '\nSchedule: ' + formatMassDmDateTime(scheduledAt) +
      '\nDestination: <#' + session.targetChannelId + '>\nNotification: @everyone\n\nReopen /massdm and choose Campaign History to track publication status.',
    )],
    flags: MessageFlags.Ephemeral,
  });
  if (!isScheduled) processMassDmCampaigns(client).catch(error => logger.error('Immediate Mass Broadcast processing failed:', error));
}

function requireManageGuild(interaction) {
  if (!interaction.inGuild()) throw new Error('This command can only be used inside a server.');
  const permissions = interaction.memberPermissions || interaction.member?.permissions;
  if (!permissions?.has?.(PermissionFlagsBits.ManageGuild)) {
    throw new Error('You need the Manage Server permission to manage Mass DM campaigns.');
  }
}

export async function openMassDmForm(interaction, client) {
  const now = Date.now();
  for (const [id, existing] of sessions) if (now - existing.createdAt > SESSION_TTL_MS) sessions.delete(id);
  const deferred = await InteractionHelper.safeDefer(interaction, { flags: MessageFlags.Ephemeral });
  if (!deferred) return false;

  const sessionId = interaction.id;
  const session = {
    ownerId: interaction.user.id,
    creatorTag: interaction.user.tag || interaction.user.username,
    guildId: interaction.guildId,
    channelId: interaction.channelId,
    targetChannelId: interaction.channelId,
    deliveryMode: 'channel_broadcast',
    createdAt: now,
    type: 'text',
    anonymous: true,
    title: '',
    message: '',
    color: DEFAULT_COLOR,
    imageUrl: '',
    thumbnailUrl: '',
    version: 0,
    status: 'configuring',
  };
  sessions.set(sessionId, session);
  return InteractionHelper.safeEditReply(interaction, {
    ...buildFormPayload(sessionId, session),
    flags: MessageFlags.Ephemeral,
  });
}

export function isMassDmInteraction(interaction) {
  return Boolean(interaction?.customId?.startsWith('skaw_massdm_') && (
    interaction.isButton?.() || interaction.isStringSelectMenu?.() || interaction.isModalSubmit?.()
  ));
}

async function handleSubscriptionInteraction(interaction, client, action, guildId) {
  if (!interaction.inGuild() || interaction.guildId !== guildId) return sendEphemeral(interaction, 'This subscription panel belongs to a different server.');
  if (interaction.user.bot) return sendEphemeral(interaction, 'Bot accounts cannot subscribe to DM Updates.');
  try {
    await setMassDmSubscription(client, guildId, interaction.user.id, action === 'skaw_massdm_subscribe');
    return sendEphemeral(interaction, action === 'skaw_massdm_subscribe'
      ? 'You are subscribed to SKAW Group DM Updates. You can unsubscribe from the panel at any time.'
      : 'You have been unsubscribed from SKAW Group DM Updates. Future campaigns will skip your account.');
  } catch (error) {
    logger.error('Mass DM subscription update failed:', { error, guildId, userId: interaction.user.id });
    return sendEphemeral(interaction, 'Could not update your subscription right now. Please try again later.');
  }
}

async function handleFormButton(interaction, client, session, action) {
  const sessionId = interaction.customId.split(':')[1];
  if (session.status === 'ready' && ['skaw_massdm_type', 'skaw_massdm_toggle', 'skaw_massdm_compose'].includes(action)) {
    return sendEphemeral(interaction, 'A draft is already prepared. Use Edit on the preview or cancel it before changing settings.');
  }

  if (action === 'skaw_massdm_type') {
    const value = interaction.values?.[0];
    if (!['text', 'embed'].includes(value)) return sendEphemeral(interaction, 'Choose a valid message format.');
    session.type = value;
    return interaction.update(buildFormPayload(sessionId, session));
  }

  if (action === 'skaw_massdm_toggle') {
    session.anonymous = !session.anonymous;
    return interaction.update(buildFormPayload(sessionId, session));
  }

  if (action === 'skaw_massdm_compose' || action === 'skaw_massdm_edit') {
    return InteractionHelper.safeShowModal(interaction, buildComposeModal(sessionId, session));
  }

  if (action === 'skaw_massdm_refresh') {
    return interaction.update(buildFormPayload(sessionId, session));
  }

  if (action === 'skaw_massdm_publish') {
    try {
      const channel = await client.channels.fetch(session.channelId);
      if (!channel || channel.guildId !== session.guildId || !channel.isTextBased?.() || typeof channel.send !== 'function') {
        return sendEphemeral(interaction, 'The original channel is no longer available for publishing the Subscribe panel.');
      }
      await channel.send({
        embeds: [buildOptInPanelEmbed()],
        components: buildOptInPanelComponents(session.guildId),
      });
      return sendEphemeral(interaction, 'The SKAW DM Updates Subscribe panel has been published in <#' + channel.id + '>.');
    } catch (error) {
      logger.error('Mass DM opt-in panel publish failed:', { error, guildId: session.guildId, channelId: session.channelId });
      return sendEphemeral(interaction, 'Could not publish the Subscribe panel. Check the bot channel permissions and try again.');
    }
  }

  if (action === 'skaw_massdm_history') {
    const campaigns = await getGuildMassDmCampaigns(client, session.guildId);
    if (!campaigns.length) return sendEphemeral(interaction, 'No Mass DM campaigns have been created yet.');
    const lines = campaigns.slice(-10).reverse().map(campaign => {
      const stats = summarizeMassDmDeliveries(campaign);
      const destination = campaign.deliveryMode === 'channel_broadcast'
        ? 'Channel: <#' + campaign.targetChannelId + '>\nPublished: ' + stats.sent + ' · Failed: ' + stats.failed + ' · Uncertain: ' + stats.uncertain
        : 'Audience: ' + (campaign.recipientIds?.length || 'Not started') + ' · Sent: ' + stats.sent + ' · Failed: ' + stats.failed + ' · Skipped: ' + stats.skipped + ' · Uncertain: ' + stats.uncertain;
      return '**' + campaign.id + '** · ' + String(campaign.status || 'unknown').toUpperCase() +
        '\nSchedule: ' + formatMassDmDateTime(campaign.scheduledAt) +
        '\nFormat: ' + (campaign.type === 'embed' ? 'Embed' : 'Text') +
        '\n' + destination;
    });
    return sendEphemeral(interaction, lines.join('\n\n').slice(0, 1900));
  }

  if (action === 'skaw_massdm_cancel_campaign') {
    return InteractionHelper.safeShowModal(interaction, buildCancelCampaignModal(sessionId, session));
  }

  if (action === 'skaw_massdm_cancel' || action === 'skaw_massdm_preview_cancel') {
    sessions.delete(sessionId);
    return interaction.update({ content: 'Mass Broadcast form cancelled. No campaign was created.', embeds: [], components: [] });
  }

  if (action === 'skaw_massdm_send') {
    if (session.status !== 'ready') return sendEphemeral(interaction, 'Please finish and review the message before sending.');
    const deferred = await InteractionHelper.safeDefer(interaction, { flags: MessageFlags.Ephemeral });
    if (!deferred) return;
    try {
      await storeAndAcknowledgeCampaign(interaction, client, session, Date.now());
    } catch (error) {
      logger.error('Could not queue Mass DM campaign:', { error, guildId: session.guildId, creatorId: session.ownerId });
      await InteractionHelper.safeEditReply(interaction, { embeds: [warningEmbed('Mass DM Not Queued', error.message || 'Could not save the campaign.')], flags: MessageFlags.Ephemeral });
    }
    return;
  }

  if (action === 'skaw_massdm_schedule_open') {
    if (session.status !== 'ready') return sendEphemeral(interaction, 'Please finish and review the message before scheduling.');
    return InteractionHelper.safeShowModal(interaction, buildScheduleModal(sessionId, session));
  }
}

export async function handleMassDmInteraction(interaction, client) {
  const action = interaction.customId.split(':')[0];
  const parts = interaction.customId.split(':');
  if (action === 'skaw_massdm_subscribe' || action === 'skaw_massdm_unsubscribe') {
    return handleSubscriptionInteraction(interaction, client, action, parts[1] || '');
  }

  if (!interaction.inGuild()) return sendEphemeral(interaction, 'This feature can only be used inside a server.');
  try { requireManageGuild(interaction); } catch (error) { return sendEphemeral(interaction, error.message); }

  const session = getSession(interaction);
  if (!session) return sendEphemeral(interaction, 'This Mass DM panel has expired. Run /massdm again to open a new panel.');
  const sessionId = parts[1] || '';
  const versioned = new Set([
    'skaw_massdm_send', 'skaw_massdm_edit', 'skaw_massdm_schedule_open',
    'skaw_massdm_preview_cancel', 'skaw_massdm_modal', 'skaw_massdm_schedule',
    'skaw_massdm_cancel_campaign', 'skaw_massdm_cancel_campaign_modal',
  ]);
  if (versioned.has(action) && Number(parts[2]) !== (session.version || 0)) {
    return sendEphemeral(interaction, 'This preview is out of date. Open the latest Mass DM form again.');
  }

  if (interaction.isModalSubmit()) {
    if (action === 'skaw_massdm_modal') {
      const message = interaction.fields.getTextInputValue('massdm_message')?.trim() || '';
      if (!message) return sendEphemeral(interaction, 'Message cannot be empty.');
      const next = { ...session, message, version: (session.version || 0) + 1, status: 'ready' };
      if (session.type === 'embed') {
        next.title = interaction.fields.getTextInputValue('massdm_title')?.trim() || '';
        try {
          next.color = normalizeMassDmColor(interaction.fields.getTextInputValue('massdm_color') || '');
          next.imageUrl = normalizeMassDmUrl(interaction.fields.getTextInputValue('massdm_image') || '', 'Image URL');
          next.thumbnailUrl = normalizeMassDmUrl(interaction.fields.getTextInputValue('massdm_thumbnail') || '', 'Thumbnail URL');
        } catch (error) {
          return sendEphemeral(interaction, error.message);
        }
      }
      try {
        const preview = buildPreviewPayload(sessionId, next);
        Object.assign(session, next);
        return InteractionHelper.safeReply(interaction, { ...preview, flags: MessageFlags.Ephemeral });
      } catch (error) {
        return sendEphemeral(interaction, error.message);
      }
    }

    if (action === 'skaw_massdm_cancel_campaign_modal') {
      const campaignId = interaction.fields.getTextInputValue('massdm_campaign_id')?.trim() || '';
      const campaigns = await getGuildMassDmCampaigns(client, session.guildId);
      const campaign = campaigns.find(item => item.id === campaignId);
      if (!campaign) return sendEphemeral(interaction, 'Campaign not found. Check the ID in Campaign History.');
      if (campaign.status !== 'scheduled') {
        return sendEphemeral(interaction, 'Only a campaign that has not started can be cancelled. Current status: ' + String(campaign.status).toUpperCase() + '.');
      }
      campaign.status = 'cancelled';
      campaign.cancelledAt = Date.now();
      campaign.cancelledBy = interaction.user.id;
      await saveGuildMassDmCampaigns(client, session.guildId, campaigns);
      return sendEphemeral(interaction, 'Campaign ' + campaignId + ' has been cancelled. No DMs were sent.');
    }

    if (action === 'skaw_massdm_schedule') {
      if (session.status !== 'ready') return sendEphemeral(interaction, 'This draft is no longer ready to schedule.');
      let scheduledAt;
      try {
        scheduledAt = parseMassDmScheduleAt(interaction.fields.getTextInputValue('massdm_schedule_at'), Date.now());
      } catch (error) {
        return sendEphemeral(interaction, error.message);
      }
      const deferred = await InteractionHelper.safeDefer(interaction, { flags: MessageFlags.Ephemeral });
      if (!deferred) return;
      try {
        await storeAndAcknowledgeCampaign(interaction, client, session, scheduledAt);
      } catch (error) {
        logger.error('Could not schedule Mass DM campaign:', { error, guildId: session.guildId, creatorId: session.ownerId });
        await InteractionHelper.safeEditReply(interaction, { embeds: [warningEmbed('Mass DM Not Scheduled', error.message || 'Could not save the campaign.')], flags: MessageFlags.Ephemeral });
      }
      return;
    }
  }

  if (interaction.isButton() || interaction.isStringSelectMenu()) {
    return handleFormButton(interaction, client, session, action);
  }
}

export async function handleMassDmCommand(interaction, client) {
  requireManageGuild(interaction);
  return openMassDmForm(interaction, client);
}

async function persistCampaignState(client, guildId, campaign) {
  await saveCampaign(client, guildId, campaign);
}

async function processChannelBroadcastCampaign(client, guild, campaign) {
  const channelId = String(campaign.targetChannelId || '');
  const deliveryKey = channelId || 'missing-channel';

  if (campaign.status === 'scheduled' && Number(campaign.scheduledAt) <= Date.now()) {
    campaign.startedAt = Date.now();
    campaign.status = 'sending';
    campaign.deliveries = {
      [deliveryKey]: { status: 'attempting', attemptedAt: Date.now() },
    };
    await persistCampaignState(client, guild.id, campaign);

    try {
      if (!channelId) throw new Error('No destination channel was saved for this campaign.');
      const channel = await guild.channels.fetch(channelId);
      if (!channel || !channel.isTextBased?.() || typeof channel.send !== 'function') {
        throw new Error('The destination is not an available text or announcement channel.');
      }
      const botMember = guild.members.me || await guild.members.fetchMe();
      const permissions = channel.permissionsFor(botMember);
      if (!permissions?.has?.(PermissionFlagsBits.ViewChannel) ||
          !permissions?.has?.(PermissionFlagsBits.SendMessages) ||
          !permissions?.has?.(PermissionFlagsBits.MentionEveryone)) {
        throw new Error('The bot needs View Channel, Send Messages and Mention Everyone permissions in the destination channel.');
      }

      const message = await channel.send(buildMassBroadcastPayload(campaign));
      campaign.deliveries[deliveryKey] = {
        status: 'sent',
        messageId: message.id,
        messageUrl: message.url,
        completedAt: Date.now(),
      };
      campaign.publishedMessageId = message.id;
      campaign.publishedMessageUrl = message.url;
      campaign.status = 'completed';
    } catch (error) {
      campaign.deliveries[deliveryKey] = {
        status: 'failed',
        reason: String(error?.message || 'Channel broadcast failed').slice(0, 220),
        errorCode: error?.code || null,
        completedAt: Date.now(),
      };
      campaign.status = 'completed_with_issues';
    }

    campaign.completedAt = Date.now();
    campaign.summary = summarizeMassDmDeliveries(campaign);
    await persistCampaignState(client, guild.id, campaign);
    logger.info('Mass broadcast campaign completed:', {
      guildId: guild.id,
      campaignId: campaign.id,
      targetChannelId: channelId,
      ...campaign.summary,
    });
    return;
  }

  if (campaign.status === 'sending' && campaign.deliveries?.[deliveryKey]?.status === 'attempting') {
    campaign.deliveries[deliveryKey] = {
      status: 'uncertain',
      reason: 'Worker restarted while publishing; verify the channel before creating another campaign.',
      completedAt: Date.now(),
    };
    campaign.status = 'completed_with_issues';
    campaign.completedAt = Date.now();
    campaign.summary = summarizeMassDmDeliveries(campaign);
    await persistCampaignState(client, guild.id, campaign);
  }
}

async function processOneCampaign(client, guild, campaign) {
  const lockKey = guild.id + ':' + campaign.id;
  if (activeCampaignRuns.has(lockKey)) return;
  activeCampaignRuns.add(lockKey);

  try {
    if (campaign.deliveryMode === 'channel_broadcast') {
      await processChannelBroadcastCampaign(client, guild, campaign);
      return;
    }

    if (campaign.status === 'scheduled' && Number(campaign.scheduledAt) <= Date.now()) {
      const subscribers = await getMassDmSubscribers(client, guild.id);
      campaign.recipientIds = subscribers;
      campaign.deliveries = {};
      for (const userId of subscribers) campaign.deliveries[userId] = { status: 'pending' };
      campaign.startedAt = Date.now();
      campaign.status = 'sending';
      await persistCampaignState(client, guild.id, campaign);
      logger.info('Mass DM campaign started:', { guildId: guild.id, campaignId: campaign.id, optedInRecipients: subscribers.length });
    }

    if (campaign.status !== 'sending') return;

    // If the worker restarted during an in-flight request, do not retry it automatically.
    let recoveredAttempting = false;
    for (const [userId, delivery] of Object.entries(campaign.deliveries || {})) {
      if (delivery?.status === 'attempting') {
        campaign.deliveries[userId] = {
          ...delivery,
          status: 'uncertain',
          reason: 'Worker restarted during delivery; not retried to prevent a duplicate DM.',
          completedAt: Date.now(),
        };
        recoveredAttempting = true;
      }
    }
    if (recoveredAttempting) await persistCampaignState(client, guild.id, campaign);

    const payload = buildMassDmPayload(campaign);
    while (campaign.status === 'sending') {
      const pending = Object.entries(campaign.deliveries || {})
        .filter(([, delivery]) => delivery?.status === 'pending')
        .slice(0, BATCH_SIZE)
        .map(([userId]) => userId);
      if (!pending.length) break;

      const currentSubscribers = new Set(await getMassDmSubscribers(client, guild.id));
      const batch = pending.filter(userId => currentSubscribers.has(userId));
      for (const userId of pending) {
        if (!currentSubscribers.has(userId)) {
          campaign.deliveries[userId] = { status: 'skipped', reason: 'Member unsubscribed before delivery.', completedAt: Date.now() };
        }
      }
      for (const userId of batch) campaign.deliveries[userId] = { status: 'attempting', attemptedAt: Date.now() };
      await persistCampaignState(client, guild.id, campaign);

      const results = await Promise.all(batch.map(async userId => {
        try {
          const member = guild.members.cache.get(userId) || await guild.members.fetch(userId);
          if (!member || member.user?.bot) return { userId, status: 'skipped', reason: 'Member is no longer available or is a bot.' };
          await member.user.send(payload);
          return { userId, status: 'sent' };
        } catch (error) {
          return {
            userId,
            status: 'failed',
            reason: error?.code === 50007
              ? 'Recipient does not accept DMs from this server.'
              : String(error?.message || 'Discord delivery failed').slice(0, 180),
            errorCode: error?.code || null,
          };
        }
      }));

      for (const result of results) {
        campaign.deliveries[result.userId] = {
          status: result.status,
          ...(result.reason ? { reason: result.reason } : {}),
          ...(result.errorCode ? { errorCode: result.errorCode } : {}),
          completedAt: Date.now(),
        };
      }
      await persistCampaignState(client, guild.id, campaign);
      if (batch.length) await new Promise(resolve => setTimeout(resolve, BATCH_PAUSE_MS));
    }

    const stats = summarizeMassDmDeliveries(campaign);
    if (campaign.status === 'sending' && stats.pending === 0 && stats.attempting === 0) {
      campaign.status = stats.failed || stats.skipped || stats.uncertain ? 'completed_with_issues' : 'completed';
      campaign.completedAt = Date.now();
      campaign.summary = stats;
      await persistCampaignState(client, guild.id, campaign);
      logger.info('Mass DM campaign completed:', { guildId: guild.id, campaignId: campaign.id, ...stats });
    }
  } catch (error) {
    logger.error('Mass DM campaign processing failed:', { error, guildId: guild.id, campaignId: campaign.id });
  } finally {
    activeCampaignRuns.delete(lockKey);
  }
}

export async function processMassDmCampaigns(client) {
  if (!client?.db || activeSchedulerClients.has(client)) return;
  try { assertPersistentStorage(client); } catch (error) {
    logger.warn('Mass DM scheduler skipped: ' + error.message);
    return;
  }

  activeSchedulerClients.add(client);
  try {
    for (const guild of client.guilds.cache.values()) {
      let campaigns;
      try { campaigns = await getGuildMassDmCampaigns(client, guild.id); } catch (error) {
        logger.error('Could not load Mass DM campaigns for guild ' + guild.id + ':', error);
        continue;
      }
      for (const campaign of campaigns) {
        if ((campaign.status === 'scheduled' && Number(campaign.scheduledAt) <= Date.now()) || campaign.status === 'sending') {
          await processOneCampaign(client, guild, campaign);
        }
      }
    }
  } finally {
    activeSchedulerClients.delete(client);
  }
}

export function startMassDmScheduler(client, intervalMs = SCHEDULER_INTERVAL_MS) {
  if (!client || typeof client !== 'object') return false;
  if (schedulerHandles.get(client)?.timer) return true;
  const safeInterval = Number.isFinite(intervalMs) && intervalMs >= 5000 ? intervalMs : SCHEDULER_INTERVAL_MS;
  const tick = () => processMassDmCampaigns(client).catch(error => logger.error('Mass DM scheduler tick failed:', error));
  tick();
  const timer = setInterval(tick, safeInterval);
  if (typeof timer.unref === 'function') timer.unref();
  schedulerHandles.set(client, { timer, intervalMs: safeInterval });
  startupLog('Mass DM scheduler started (every ' + Math.round(safeInterval / 1000) + 's).');
  return true;
}

export function stopMassDmScheduler(client) {
  const state = client ? schedulerHandles.get(client) : null;
  if (!state?.timer) return false;
  clearInterval(state.timer);
  schedulerHandles.delete(client);
  shutdownLog('Mass DM scheduler stopped.');
  return true;
}
