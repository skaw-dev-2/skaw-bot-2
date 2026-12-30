import {
  ActionRowBuilder, ButtonBuilder, ButtonStyle, EmbedBuilder, ModalBuilder,
  PermissionFlagsBits, MessageFlags, StringSelectMenuBuilder, TextInputBuilder,
  TextInputStyle, UserSelectMenuBuilder,
} from 'discord.js';
import { successEmbed, warningEmbed } from '../utils/embeds.js';
import { logEvent } from '../utils/moderation.js';
import { logger } from '../utils/logger.js';
import { InteractionHelper } from '../utils/interactionHelper.js';

const SESSION_TTL_MS = 20 * 60 * 1000;
const DEFAULT_EMBED_COLOR = '#1A9EF3';
const sessions = new Map();

export function normalizeDmEmbedColor(value = '') {
  const input = String(value || '').trim();
  if (!input) return DEFAULT_EMBED_COLOR;
  const normalized = input.startsWith('#') ? input : `#${input}`;
  if (!/^#[0-9a-f]{6}$/i.test(normalized)) {
    throw new Error('Embed color must be a 6-digit HEX value, for example #1A9EF3.');
  }
  return normalized.toUpperCase();
}

export function normalizeDmAssetUrl(value = '', fieldName = 'Image URL') {
  const input = String(value || '').trim();
  if (!input) return undefined;

  let parsed;
  try {
    parsed = new URL(input);
  } catch {
    throw new Error(fieldName + ' must be a valid public HTTP or HTTPS URL.');
  }

  if (!['http:', 'https:'].includes(parsed.protocol)) {
    throw new Error(fieldName + ' must use HTTP or HTTPS.');
  }

  return input;
}

const DM_PREFERENCES_KEY_PREFIX = 'guild:';

export function getDmPreferencesKey(guildId, userId) {
  return DM_PREFERENCES_KEY_PREFIX + guildId + ':dm_preferences:' + userId;
}

export function normalizeDmPreferences(value = {}) {
  const source = value && typeof value === 'object' && !Array.isArray(value) ? value : {};
  const type = source.type === 'embed' ? 'embed' : 'text';
  let color = DEFAULT_EMBED_COLOR;
  let imageUrl = '';
  let thumbnailUrl = '';

  try {
    color = normalizeDmEmbedColor(source.color || DEFAULT_EMBED_COLOR);
  } catch {
    color = DEFAULT_EMBED_COLOR;
  }

  try {
    imageUrl = normalizeDmAssetUrl(source.imageUrl || '', 'Image URL') || '';
  } catch {
    imageUrl = '';
  }

  try {
    thumbnailUrl = normalizeDmAssetUrl(source.thumbnailUrl || '', 'Thumbnail URL') || '';
  } catch {
    thumbnailUrl = '';
  }

  return {
    type,
    anonymous: source.anonymous === true,
    title: String(source.title || '').trim().slice(0, 256),
    color,
    imageUrl,
    thumbnailUrl,
  };
}

export async function loadDmPreferences(client, guildId, userId) {
  const defaults = normalizeDmPreferences();
  if (!client?.db || typeof client.db.get !== 'function') return defaults;

  try {
    const stored = await client.db.get(getDmPreferencesKey(guildId, userId), {});
    let parsed = stored;
    if (typeof stored === 'string') {
      try {
        parsed = JSON.parse(stored);
      } catch {
        parsed = {};
      }
    }
    return normalizeDmPreferences(parsed);
  } catch (error) {
    logger.warn('Failed to load saved DM preferences:', {
      error: error?.message || error,
      guildId,
      userId,
    });
    return defaults;
  }
}

export async function saveDmPreferences(client, guildId, userId, settings) {
  if (!client?.db || typeof client.db.set !== 'function') return false;

  // Explicit allow-list: never store the message body, recipient, or active form/session data.
  const preferences = normalizeDmPreferences(settings);

  try {
    const result = await client.db.set(getDmPreferencesKey(guildId, userId), preferences);
    if (result === false) throw new Error('Database rejected the DM preferences update.');
    return true;
  } catch (error) {
    logger.warn('Failed to save DM preferences:', {
      error: error?.message || error,
      guildId,
      userId,
    });
    return false;
  }
}

async function persistSessionPreferences(client, session) {
  return saveDmPreferences(client, session.guildId, session.ownerId, session);
}

export function buildDmPayload({ session, senderTag }) {
  // Preserve Discord markdown, emoji, links, code blocks and line breaks exactly as entered.
  const message = String(session.message || '').trim();
  if (!message) throw new Error('Message cannot be empty.');

  if (session.type === 'embed') {
    if (message.length > 4096) {
      throw new Error('The embed description is too long. Please shorten it.');
    }

    const color = normalizeDmEmbedColor(session.color);
    const title = String(session.title || '').trim().slice(0, 256);
    const imageUrl = normalizeDmAssetUrl(session.imageUrl, 'Image URL');
    const thumbnailUrl = normalizeDmAssetUrl(session.thumbnailUrl, 'Thumbnail URL');

    // Use a plain Discord API embed object here. The shared EmbedBuilder helper
    // sanitizes emoji/spacing globally, which must not alter a staff-authored DM.
    const embed = {
      color: Number.parseInt(color.slice(1), 16),
      description: message,
    };

    if (title) embed.title = title;
    if (!session.anonymous && senderTag) {
      embed.author = { name: ('Message from ' + senderTag).slice(0, 256) };
    }
    if (imageUrl) embed.image = { url: imageUrl };
    if (thumbnailUrl) embed.thumbnail = { url: thumbnailUrl };

    return { embeds: [embed], allowedMentions: { parse: [] } };
  }

  if (session.type !== 'text') throw new Error('Unknown DM message format.');

  const content = session.anonymous || !senderTag
    ? message
    : 'Message from ' + senderTag + '\n\n' + message;

  if (content.length > 2000) {
    throw new Error('This text is too long after formatting. Please shorten the message and try again.');
  }

  // Discord renders markdown and generates previews for supported public URLs.
  // Mention parsing stays disabled to prevent accidental @everyone/user/role pings.
  return { content, allowedMentions: { parse: [] } };
}

function buildPanelEmbed(session) {
  const recipient = session.targetUserId
    ? `<@${session.targetUserId}> (\`${session.targetUserLabel}\`)`
    : 'Not selected';
  const format = session.type === 'embed' ? 'Embed Message' : 'Text Message';
  const identity = session.anonymous ? 'Anonymous · Staff Team' : `Show staff identity · ${session.senderTag}`;

  return new EmbedBuilder()
    .setColor(DEFAULT_EMBED_COLOR)
    .setTitle('SKAW GROUP | Direct Message')
    .setDescription('Configure the message below. The recipient will only receive it after you review the preview and confirm sending.')
    .addFields(
      { name: 'Recipient', value: recipient, inline: true },
      { name: 'Message Format', value: format, inline: true },
      { name: 'Sender Identity', value: identity, inline: false },
    )
    .setFooter({ text: 'Staff tool · Only you can see this form' });
}

function buildPanelComponents(sessionId, session) {
  const userRow = new ActionRowBuilder().addComponents(
    new UserSelectMenuBuilder()
      .setCustomId(`skaw_dm_user:${sessionId}`)
      .setPlaceholder('Select a member to receive the DM')
      .setMinValues(1)
      .setMaxValues(1),
  );
  const typeRow = new ActionRowBuilder().addComponents(
    new StringSelectMenuBuilder()
      .setCustomId(`skaw_dm_type:${sessionId}`)
      .setPlaceholder('Choose message format')
      .addOptions(
        { label: 'Text Message', description: 'Send a normal Discord text message', value: 'text', default: session.type === 'text' },
        { label: 'Embed Message', description: 'Send a formatted embed with title, description and color', value: 'embed', default: session.type === 'embed' },
      ),
  );
  const actionRow = new ActionRowBuilder().addComponents(
    new ButtonBuilder()
      .setCustomId(`skaw_dm_compose:${sessionId}`)
      .setLabel('Compose Message')
      .setStyle(ButtonStyle.Primary)
      .setDisabled(!session.targetUserId),
    new ButtonBuilder()
      .setCustomId(`skaw_dm_toggle:${sessionId}`)
      .setLabel(session.anonymous ? 'Anonymous: ON' : 'Anonymous: OFF')
      .setStyle(session.anonymous ? ButtonStyle.Success : ButtonStyle.Secondary),
    new ButtonBuilder()
      .setCustomId(`skaw_dm_cancel:${sessionId}`)
      .setLabel('Cancel')
      .setStyle(ButtonStyle.Danger),
  );
  return [userRow, typeRow, actionRow];
}

function buildPanelPayload(sessionId, session) {
  return { embeds: [buildPanelEmbed(session)], components: buildPanelComponents(sessionId, session) };
}

function buildComposeModal(sessionId, session) {
  const modal = new ModalBuilder()
    .setCustomId('skaw_dm_modal:' + sessionId + ':' + (session.version || 0))
    .setTitle(session.type === 'embed' ? 'Compose Embed DM' : 'Compose Text DM');

  if (session.type === 'embed') {
    const titleInput = new TextInputBuilder()
      .setCustomId('dm_title')
      .setLabel('Embed title (optional)')
      .setStyle(TextInputStyle.Short)
      .setRequired(false)
      .setMaxLength(256)
      .setPlaceholder('Leave blank for no title');
    if (session.title) titleInput.setValue(session.title);

    const messageInput = new TextInputBuilder()
      .setCustomId('dm_message')
      .setLabel('Message / description')
      .setStyle(TextInputStyle.Paragraph)
      .setRequired(true)
      .setMinLength(1)
      .setMaxLength(4000)
      .setPlaceholder('Markdown, emoji and links are supported');
    if (session.message) messageInput.setValue(session.message);

    const colorInput = new TextInputBuilder()
      .setCustomId('dm_color')
      .setLabel('Embed color (HEX)')
      .setStyle(TextInputStyle.Short)
      .setRequired(false)
      .setMaxLength(7)
      .setValue(session.color || DEFAULT_EMBED_COLOR)
      .setPlaceholder('#1A9EF3');

    const imageInput = new TextInputBuilder()
      .setCustomId('dm_image_url')
      .setLabel('Image URL (optional)')
      .setStyle(TextInputStyle.Short)
      .setRequired(false)
      .setMaxLength(1000)
      .setPlaceholder('https://example.com/image.png');
    if (session.imageUrl) imageInput.setValue(session.imageUrl);

    const thumbnailInput = new TextInputBuilder()
      .setCustomId('dm_thumbnail_url')
      .setLabel('Thumbnail URL (optional)')
      .setStyle(TextInputStyle.Short)
      .setRequired(false)
      .setMaxLength(1000)
      .setPlaceholder('https://example.com/thumbnail.png');
    if (session.thumbnailUrl) thumbnailInput.setValue(session.thumbnailUrl);

    // Discord modals allow up to five action rows; all five inputs fit.
    modal.addComponents(
      new ActionRowBuilder().addComponents(titleInput),
      new ActionRowBuilder().addComponents(messageInput),
      new ActionRowBuilder().addComponents(colorInput),
      new ActionRowBuilder().addComponents(imageInput),
      new ActionRowBuilder().addComponents(thumbnailInput),
    );
  } else {
    const messageInput = new TextInputBuilder()
      .setCustomId('dm_message')
      .setLabel('Message')
      .setStyle(TextInputStyle.Paragraph)
      .setRequired(true)
      .setMinLength(1)
      .setMaxLength(1800)
      .setPlaceholder('Markdown, emoji and links are supported');
    if (session.message) messageInput.setValue(session.message);
    modal.addComponents(new ActionRowBuilder().addComponents(messageInput));
  }

  return modal;
}

function buildPreviewPayload(sessionId, session) {
  const payload = buildDmPayload({
    session,
    senderTag: session.senderTag,
  });

  return {
    ...payload,
    components: [
      new ActionRowBuilder().addComponents(
        new ButtonBuilder()
          .setCustomId('skaw_dm_send:' + sessionId + ':' + (session.version || 0))
          .setLabel('Confirm & Send DM')
          .setStyle(ButtonStyle.Success),
        new ButtonBuilder()
          .setCustomId('skaw_dm_edit:' + sessionId + ':' + (session.version || 0))
          .setLabel('Edit Message')
          .setStyle(ButtonStyle.Secondary),
        new ButtonBuilder()
          .setCustomId('skaw_dm_preview_cancel:' + sessionId + ':' + (session.version || 0))
          .setLabel('Cancel')
          .setStyle(ButtonStyle.Danger),
      ),
    ],
  };
}

async function sendEphemeralNotice(interaction, message) {
  return InteractionHelper.safeReply(interaction, { content: message, flags: MessageFlags.Ephemeral });
}

function hasDmPermission(interaction) {
  const permissions = interaction.memberPermissions || interaction.member?.permissions;
  return Boolean(interaction.inGuild?.() && permissions?.has?.(PermissionFlagsBits.ModerateMembers));
}

function getSessionId(interaction) {
  return interaction.customId?.split(':')[1] || '';
}

function getActiveSession(interaction) {
  const session = sessions.get(getSessionId(interaction));
  if (!session) return null;
  if (Date.now() - session.createdAt > SESSION_TTL_MS) {
    sessions.delete(getSessionId(interaction));
    return null;
  }
  if (session.ownerId !== interaction.user.id || session.guildId !== interaction.guildId) return null;
  return session;
}

async function updatePanel(interaction, sessionId, session) {
  return interaction.update(buildPanelPayload(sessionId, session));
}

async function handlePanelInteraction(interaction, client, sessionId, session, action) {
  if (session.status === 'ready' && ['skaw_dm_user', 'skaw_dm_type', 'skaw_dm_toggle', 'skaw_dm_compose'].includes(action)) {
    return sendEphemeralNotice(interaction, 'A draft is already prepared. Use **Edit Message** on the preview or cancel it before changing the settings.');
  }

  if (action === 'skaw_dm_user') {
    const selectedUser = interaction.users?.first?.()
      || await client.users.fetch(interaction.values?.[0]).catch(() => null);
    if (!selectedUser) return sendEphemeralNotice(interaction, 'I could not resolve that Discord user. Please select them again.');
    if (selectedUser.bot) return sendEphemeralNotice(interaction, 'Bot accounts cannot receive staff DMs. Please select a member account.');
    session.targetUserId = selectedUser.id;
    session.targetUserLabel = (selectedUser.tag || selectedUser.username || selectedUser.id).slice(0, 80);
    return updatePanel(interaction, sessionId, session);
  }

  if (action === 'skaw_dm_type') {
    const selectedType = interaction.values?.[0];
    if (!['text', 'embed'].includes(selectedType)) return sendEphemeralNotice(interaction, 'Please choose a valid message format.');
    session.type = selectedType;
    const updated = await updatePanel(interaction, sessionId, session);
    await persistSessionPreferences(client, session);
    return updated;
  }

  if (action === 'skaw_dm_toggle') {
    session.anonymous = !session.anonymous;
    const updated = await updatePanel(interaction, sessionId, session);
    await persistSessionPreferences(client, session);
    return updated;
  }

  if (action === 'skaw_dm_compose' || action === 'skaw_dm_edit') {
    if (!session.targetUserId) return sendEphemeralNotice(interaction, 'Select a recipient before composing the message.');
    return InteractionHelper.safeShowModal(interaction, buildComposeModal(sessionId, session));
  }

  if (action === 'skaw_dm_cancel' || action === 'skaw_dm_preview_cancel') {
    sessions.delete(sessionId);
    return interaction.update({ content: 'DM form cancelled. No message was sent.', embeds: [], components: [] });
  }

  if (action === 'skaw_dm_send') {
    if (session.status === 'sending') return sendEphemeralNotice(interaction, 'This DM is already being sent. Please wait for the result.');
    if (session.status !== 'ready') return sendEphemeralNotice(interaction, 'Please finish and review the message form before sending.');
    session.status = 'sending';

    const deferSuccess = await InteractionHelper.safeDefer(interaction, { flags: MessageFlags.Ephemeral });
    if (!deferSuccess) {
      session.status = 'ready';
      return;
    }

    try {
      const targetUser = await client.users.fetch(session.targetUserId);
      if (!targetUser || targetUser.bot) throw new Error('The selected recipient is not a valid member account.');

      const payload = buildDmPayload({ session, senderTag: session.senderTag });
      await targetUser.send(payload);

      await logEvent({
        client,
        guildId: session.guildId,
        event: {
          action: 'DM Sent',
          target: `${targetUser.tag || targetUser.username} (${targetUser.id})`,
          executor: `${session.senderTag} (${session.ownerId})`,
          reason: `Format: ${session.type === 'embed' ? 'Embed' : 'Text'} | Anonymous: ${session.anonymous ? 'Yes' : 'No'}`,
          metadata: {
            userId: targetUser.id,
            moderatorId: session.ownerId,
            anonymous: session.anonymous,
            messageType: session.type,
            messageLength: String(session.message || '').length,
            ...(session.type === 'embed' ? { embedTitle: session.title || 'Default sender label' } : {}),
          },
        },
      });

      sessions.delete(sessionId);
      await InteractionHelper.safeEditReply(interaction, {
        embeds: [successEmbed('DM Sent', `Successfully sent a ${session.type === 'embed' ? 'formatted embed' : 'text message'} to ${targetUser.tag || targetUser.username}.`)],
        components: [],
        flags: MessageFlags.Ephemeral,
      });
    } catch (error) {
      session.status = 'ready';
      logger.error('DM form send failed:', {
        error,
        guildId: session.guildId,
        targetUserId: session.targetUserId,
        moderatorId: session.ownerId,
        messageType: session.type,
      });
      const message = error?.code === 50007
        ? `Could not send a DM to ${session.targetUserLabel}. They may have DMs disabled.`
        : `Failed to send DM: ${error.message || 'Unknown error'}`;
      await InteractionHelper.safeEditReply(interaction, {
        embeds: [warningEmbed('DM Not Sent', message)],
        components: buildPreviewPayload(sessionId, session).components,
        flags: MessageFlags.Ephemeral,
      });
    }
  }
}

export async function openDmForm(interaction, client) {
  const now = Date.now();
  for (const [id, existing] of sessions) {
    if (now - existing.createdAt > SESSION_TTL_MS) sessions.delete(id);
  }

  const deferSuccess = await InteractionHelper.safeDefer(interaction, {
    flags: MessageFlags.Ephemeral,
  });
  if (!deferSuccess) return false;

  const preferences = await loadDmPreferences(client, interaction.guildId, interaction.user.id);
  const sessionId = interaction.id;
  const session = {
    ownerId: interaction.user.id,
    senderTag: interaction.user.tag || interaction.user.username,
    guildId: interaction.guildId,
    createdAt: now,
    targetUserId: null,
    targetUserLabel: null,
    type: preferences.type,
    anonymous: preferences.anonymous,
    title: preferences.title,
    message: '',
    color: preferences.color,
    imageUrl: preferences.imageUrl,
    thumbnailUrl: preferences.thumbnailUrl,
    version: 0,
    status: 'configuring',
  };
  sessions.set(sessionId, session);

  const sent = await InteractionHelper.safeEditReply(interaction, {
    ...buildPanelPayload(sessionId, session),
    flags: MessageFlags.Ephemeral,
  });
  if (!sent) sessions.delete(sessionId);
  return sent;
}

export function isDmFormInteraction(interaction) {
  return Boolean(
    interaction?.customId?.startsWith('skaw_dm_') &&
    (interaction.isButton?.() || interaction.isStringSelectMenu?.() || interaction.isUserSelectMenu?.() || interaction.isModalSubmit?.()),
  );
}

export async function handleDmFormInteraction(interaction, client) {
  if (!hasDmPermission(interaction)) {
    return sendEphemeralNotice(interaction, 'You need the Moderate Members permission to use this staff DM form.');
  }

  const sessionId = getSessionId(interaction);
  const action = interaction.customId.split(':')[0];
  const session = getActiveSession(interaction);
  if (!session) return sendEphemeralNotice(interaction, 'This DM form has expired. Run /dm again to open a new form.');

  const versionedActions = new Set(['skaw_dm_send', 'skaw_dm_edit', 'skaw_dm_preview_cancel']);
  if (versionedActions.has(action)) {
    const previewVersion = Number(interaction.customId.split(':')[2]);
    if (previewVersion !== (session.version || 0)) {
      return sendEphemeralNotice(interaction, 'This preview is out of date. Please use the latest DM preview.');
    }
  }

  if (interaction.isModalSubmit()) {
    if (action !== 'skaw_dm_modal') return sendEphemeralNotice(interaction, 'This form is not available.');
    const modalVersion = Number(interaction.customId.split(':')[2]);
    if (modalVersion !== (session.version || 0)) return sendEphemeralNotice(interaction, 'This form is out of date. Please open the latest draft again.');

    const nextMessage = interaction.fields.getTextInputValue('dm_message')?.trim() || '';
    if (!nextMessage) return sendEphemeralNotice(interaction, 'Message cannot be empty.');

    const nextSession = { ...session, message: nextMessage, version: (session.version || 0) + 1, status: 'ready' };
    if (session.type === 'embed') {
      nextSession.title = interaction.fields.getTextInputValue('dm_title')?.trim() || '';
      try {
        nextSession.color = normalizeDmEmbedColor(interaction.fields.getTextInputValue('dm_color') || '');
        nextSession.imageUrl = normalizeDmAssetUrl(interaction.fields.getTextInputValue('dm_image_url') || '', 'Image URL') || '';
        nextSession.thumbnailUrl = normalizeDmAssetUrl(interaction.fields.getTextInputValue('dm_thumbnail_url') || '', 'Thumbnail URL') || '';
      } catch (error) {
        return sendEphemeralNotice(interaction, error.message);
      }
    }

    try {
      const preview = buildPreviewPayload(sessionId, nextSession);
      Object.assign(session, nextSession);
      const previewSent = await InteractionHelper.safeReply(interaction, { ...preview, flags: MessageFlags.Ephemeral });
      await persistSessionPreferences(client, session);
      return previewSent;
    } catch (error) {
      return sendEphemeralNotice(interaction, error.message);
    }
  }

  if (interaction.isUserSelectMenu() || interaction.isStringSelectMenu() || interaction.isButton()) {
    return handlePanelInteraction(interaction, client, sessionId, session, action);
  }
}
