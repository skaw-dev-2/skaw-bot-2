// giveawayService.js

import { EmbedBuilder, ActionRowBuilder, ButtonBuilder, ButtonStyle, MessageFlags } from 'discord.js';
import { logger } from '../utils/logger.js';
import { SkawGroupError, ErrorTypes } from '../utils/errorHandler.js';
import { getColor, botConfig } from '../config/bot.js';
import { getEndedGiveaways, markGiveawayEnded } from '../utils/database.js';
import { getGiveawayEndTimeMs } from '../utils/giveawayTime.js';
import { checkRateLimit, getRateLimitStatus } from '../utils/rateLimiter.js';
import { logEvent, EVENT_TYPES } from './loggingService.js';
import { getGiveawayBlacklistIds } from './giveawayBlacklistService.js';

const GIVEAWAY_CONFIG = botConfig.giveaways || {};
const GIVEAWAY_INTERACTION_COOLDOWN = 1000;

function getGiveawayInteractionKey(userId, giveawayId) {
    return `giveaway:${userId}:${giveawayId}`;
}

export function parseDuration(durationString) {
    if (!durationString || typeof durationString !== 'string') {
        throw new SkawGroupError(
            'Invalid duration format provided',
            ErrorTypes.VALIDATION,
            'Please provide a valid duration (e.g., 1h, 30m, 5d, 10s).',
            { durationString }
        );
    }

    const regex = /^(\d+)([hmds])$/i;
    const match = durationString.trim().match(regex);

    if (!match) {
        throw new SkawGroupError(
            `Invalid duration format: ${durationString}`,
            ErrorTypes.VALIDATION,
            'Invalid duration format. Use: 1h, 30m, 5d, 10s (min: 10s, max: 30d)',
            { input: durationString }
        );
    }

    const amount = parseInt(match[1], 10);
    const unit = match[2].toLowerCase();

    if (amount <= 0 || amount > 999) {
        throw new SkawGroupError(
            `Duration amount out of range: ${amount}`,
            ErrorTypes.VALIDATION,
            'Duration amount must be between 1 and 999.',
            { amount, unit }
        );
    }

    let ms = 0;
    switch (unit) {
        case 's':
            ms = amount * 1000;
            break;
        case 'm':
            ms = amount * 60 * 1000;
            break;
        case 'h':
            ms = amount * 60 * 60 * 1000;
            break;
        case 'd':
            ms = amount * 24 * 60 * 60 * 1000;
            break;
        default:
            throw new SkawGroupError(
                `Unknown duration unit: ${unit}`,
                ErrorTypes.VALIDATION,
                'Please use s (seconds), m (minutes), h (hours), or d (days).',
                { unit }
            );
    }

    const maxDuration = GIVEAWAY_CONFIG.maximumDuration ?? 30 * 24 * 60 * 60 * 1000;
    if (ms > maxDuration) {
        throw new SkawGroupError(
            `Duration exceeds maximum: ${ms}ms > ${maxDuration}ms`,
            ErrorTypes.VALIDATION,
            `Maximum duration is ${Math.floor(maxDuration / (24 * 60 * 60 * 1000))} days.`,
            { requestedMs: ms, maxMs: maxDuration }
        );
    }

    const minDuration = GIVEAWAY_CONFIG.minimumDuration ?? 10 * 1000;
    if (ms < minDuration) {
        throw new SkawGroupError(
            `Duration below minimum: ${ms}ms < ${minDuration}ms`,
            ErrorTypes.VALIDATION,
            `Minimum duration is ${Math.ceil(minDuration / 1000)} seconds.`,
            { requestedMs: ms, minMs: minDuration }
        );
    }

    return ms;
}

export function validatePrize(prize) {
    if (!prize || typeof prize !== 'string') {
        throw new SkawGroupError(
            'Prize must be a non-empty string',
            ErrorTypes.VALIDATION,
            'Please provide a valid prize description.',
            { prize }
        );
    }

    const trimmed = prize.trim();
    if (trimmed.length === 0 || trimmed.length > 256) {
        throw new SkawGroupError(
            `Prize length out of range: ${trimmed.length}`,
            ErrorTypes.VALIDATION,
            'Prize must be between 1 and 256 characters.',
            { length: trimmed.length }
        );
    }

    return trimmed;
}

export function validateWinnerCount(winnerCount) {
    const minimumWinners = GIVEAWAY_CONFIG.minimumWinners ?? 1;
    const maximumWinners = GIVEAWAY_CONFIG.maximumWinners ?? 10;

    if (!Number.isInteger(winnerCount) || winnerCount < minimumWinners || winnerCount > maximumWinners) {
        throw new SkawGroupError(
            `Invalid winner count: ${winnerCount}`,
            ErrorTypes.VALIDATION,
            `Winner count must be between ${minimumWinners} and ${maximumWinners}.`,
            { winnerCount, minimumWinners, maximumWinners }
        );
    }
}

/**
 * Parse and validate the number of winners requested in the giveaway reroll modal.
 */
export function parseRerollWinnerCount(value) {
    const normalized = typeof value === 'string' ? value.trim() : '';

    if (!/^\d+$/.test(normalized)) {
        throw new SkawGroupError(
            'Invalid reroll winner count input',
            ErrorTypes.VALIDATION,
            'Please enter a whole number for the number of new winners.',
            { value }
        );
    }

    const winnerCount = Number.parseInt(normalized, 10);
    validateWinnerCount(winnerCount);
    return winnerCount;
}

export function canUserEndGiveaway(giveaway, userId) {
    return Boolean(
        giveaway?.hostId &&
        userId &&
        String(giveaway.hostId) === String(userId)
    );
}

export function validateGiveawayDescription(description) {
    const trimmed = typeof description === 'string' ? description.trim() : '';
    if (trimmed.length > 3500) {
        throw new SkawGroupError(
            'Giveaway description exceeds the modal limit',
            ErrorTypes.VALIDATION,
            'Giveaway description must be 3500 characters or fewer.',
            { length: trimmed.length, maximumLength: 3500 }
        );
    }
    return trimmed;
}

export function formatGiveawayEmbedDescription(description = '', status = 'active') {
    const customDescription = typeof description === 'string' ? description.trim() : '';
    const instruction = status === 'ended' || status === 'reroll'
        ? 'This giveaway has ended.'
        : 'Click the button below to enter!';

    if (!customDescription) return instruction;

    const separator = '\n\n';
    const availableLength = Math.max(0, 4096 - instruction.length - separator.length);
    return customDescription.slice(0, availableLength) + separator + instruction;
}

export function createGiveawayEmbed(giveaway, status, winners = []) {
    try {
        const statusEmoji = status === 'ended' ? '🎉' : status === 'reroll' ? '🔄' : '🎉';
        const isEnded = status === 'ended' || status === 'reroll';
        const color = isEnded ? getColor('giveaway.ended') : getColor('giveaway.active');
        
        const embed = new EmbedBuilder()
            .setTitle(`${statusEmoji} ${giveaway.prize}`)
            .setDescription(formatGiveawayEmbedDescription(giveaway.description, status))
            .setColor(color)
            .addFields(
                { name: '👤 Hosted by', value: `<@${giveaway.hostId}>`, inline: true },
                { name: '🏆 Winners', value: giveaway.winnerCount.toString(), inline: true },
                { name: '👥 Entries', value: giveaway.participants?.length?.toString() || '0', inline: true }
            );

        if (isEnded) {
            const winnerDisplay = winners.length > 0 
                ? winners.map(id => `<@${id}>`).join(', ')
                : 'No valid entries';
            embed.addFields({ name: '🎯 Winners', value: winnerDisplay, inline: false });
        } else {
            const endTime = getGiveawayEndTimeMs(giveaway);
            embed.addFields({
                name: '⏰ Ends',
                value: endTime ? `<t:${Math.floor(endTime / 1000)}:R>` : 'Not scheduled',
                inline: false
            });
        }

        embed.setTimestamp();
        
        return embed;
    } catch (error) {
        logger.error('Error creating giveaway embed:', error);
        throw new SkawGroupError(
            'Failed to create giveaway embed',
            ErrorTypes.UNKNOWN,
            'An internal error occurred while formatting the giveaway.',
            { error: error.message }
        );
    }
}

export function createGiveawayButtons(ended = false) {
    try {
        const row = new ActionRowBuilder();

        if (ended) {
            row.addComponents(
                new ButtonBuilder()
                    .setCustomId('giveaway_reroll')
                    .setLabel('🎲 Reroll')
                    .setStyle(ButtonStyle.Secondary)
                    .setDisabled(false),
                new ButtonBuilder()
                    .setCustomId('giveaway_view')
                    .setLabel('👁️ View Winners')
                    .setStyle(ButtonStyle.Primary)
                    .setDisabled(false)
            );
        } else {
            row.addComponents(
                new ButtonBuilder()
                    .setCustomId('giveaway_join')
                    .setLabel('🎉 Join')
                    .setStyle(ButtonStyle.Primary)
                    .setDisabled(false),
                new ButtonBuilder()
                    .setCustomId('giveaway_end')
                    .setLabel('🛑 End')
                    .setStyle(ButtonStyle.Danger)
                    .setDisabled(false)
            );
        }

        return row;
    } catch (error) {
        logger.error('Error creating giveaway buttons:', error);
        throw new SkawGroupError(
            'Failed to create giveaway buttons',
            ErrorTypes.UNKNOWN,
            'An internal error occurred while creating interactive buttons.',
            { error: error.message }
        );
    }
}

export function selectWinners(participants, winnerCount, fixedWinners = [], blacklistedUsers = []) {
    const participantList = Array.isArray(participants) ? participants : [];
    const uniqueParticipants = [...new Set(participantList.map(String).filter(Boolean))];
    const blacklistedIds = new Set(
        Array.isArray(blacklistedUsers) ? blacklistedUsers.map(String) : []
    );
    const uniqueFixedWinners = Array.isArray(fixedWinners)
        ? [...new Set(fixedWinners.map(String).filter(Boolean))]
        : [];
    const eligibleFixedWinners = uniqueFixedWinners
        .filter(userId => !blacklistedIds.has(userId))
        .slice(0, winnerCount);
    const fixedWinnerIds = new Set(eligibleFixedWinners);
    const eligibleParticipants = uniqueParticipants.filter(
        userId => !blacklistedIds.has(userId) && !fixedWinnerIds.has(userId)
    );

    if (!Number.isInteger(winnerCount) || winnerCount < 1) {
        throw new SkawGroupError(
            'Invalid winner count for selection',
            ErrorTypes.VALIDATION,
            'Winner count must be at least 1.',
            { winnerCount }
        );
    }

    const availableWinnerCount = eligibleFixedWinners.length + eligibleParticipants.length;
    if (availableWinnerCount === 0) {
        return [];
    }

    const requested = Math.min(winnerCount, availableWinnerCount);

    try {
        // Configured fixed winners are selected first, even if they did not press Join.
        // Blacklisted IDs are never eligible, including fixed winners.
        const validFixedWinners = eligibleFixedWinners.slice(0, requested);
        const randomPool = eligibleParticipants;

        const randomWinnerCount = requested - validFixedWinners.length;
        const shuffled = [...randomPool];

        for (let i = shuffled.length - 1; i > 0; i--) {
            const j = Math.floor(Math.random() * (i + 1));
            [shuffled[i], shuffled[j]] = [shuffled[j], shuffled[i]];
        }

        const randomWinners = shuffled.slice(0, randomWinnerCount);
        return [...validFixedWinners, ...randomWinners];
    } catch (error) {
        logger.error('Error selecting winners:', error);
        throw new SkawGroupError(
            'Failed to select winners',
            ErrorTypes.UNKNOWN,
            'An error occurred while selecting winners.',
            { error: error.message, participantCount: participants.length }
        );
    }
}

/**
 * Selects a configurable number of new giveaway winners.
 * Previous winners are excluded so a reroll cannot select the same people again.
 */
export function selectRerollWinners(
    participants,
    winnerCount,
    previousWinnerIds = [],
    fixedWinners = [],
    blacklistedUsers = []
) {
    validateWinnerCount(winnerCount);

    const uniqueParticipants = Array.isArray(participants)
        ? [...new Set(participants.map(String).filter(Boolean))]
        : [];
    const previousWinners = new Set(
        Array.isArray(previousWinnerIds)
            ? previousWinnerIds.map(String).filter(Boolean)
            : []
    );
    const blacklistedIds = new Set(
        Array.isArray(blacklistedUsers) ? blacklistedUsers.map(String) : []
    );
    const fixedCandidates = Array.isArray(fixedWinners)
        ? [...new Set(fixedWinners.map(String).filter(Boolean))]
            .filter(userId => !previousWinners.has(userId) && !blacklistedIds.has(userId))
        : [];
    const eligibleParticipants = uniqueParticipants.filter(
        userId => !previousWinners.has(userId) && !blacklistedIds.has(userId)
    );
    const candidatePool = [...new Set([...eligibleParticipants, ...fixedCandidates])];

    if (candidatePool.length < winnerCount) {
        throw new SkawGroupError(
            'Insufficient eligible participants for giveaway reroll',
            ErrorTypes.VALIDATION,
            `Only ${candidatePool.length} eligible participant(s) remain after excluding previous winners and blacklisted users. You requested ${winnerCount} new winner(s).`,
            {
                participantCount: uniqueParticipants.length,
                eligibleParticipantCount: candidatePool.length,
                winnersRequested: winnerCount,
                blacklistedParticipantCount: uniqueParticipants.filter(id => blacklistedIds.has(id)).length,
            }
        );
    }

    return selectWinners(candidatePool, winnerCount, fixedCandidates, blacklistedUsers);
}

export function isUserRateLimited(userId, giveawayId) {
    const status = getRateLimitStatus(
        getGiveawayInteractionKey(userId, giveawayId),
        GIVEAWAY_INTERACTION_COOLDOWN,
    );
    return status.attempts >= 1 && status.remaining > 0;
}

export async function recordUserInteraction(userId, giveawayId) {
    await checkRateLimit(
        getGiveawayInteractionKey(userId, giveawayId),
        1,
        GIVEAWAY_INTERACTION_COOLDOWN,
    );
}

export async function endGiveaway(client, giveaway, guildId, endedBy) {
    try {
        if (!giveaway) {
            throw new SkawGroupError(
                'Giveaway object is null or undefined',
                ErrorTypes.VALIDATION,
                'Cannot end a non-existent giveaway.',
                { giveaway }
            );
        }

        if (giveaway.ended === true || giveaway.isEnded === true) {
            throw new SkawGroupError(
                `Giveaway ${giveaway.messageId} is already ended`,
                ErrorTypes.VALIDATION,
                'This giveaway has already ended.',
                { giveawayId: giveaway.messageId, status: 'already_ended' }
            );
        }

        const participants = giveaway.participants || [];
        // Fail closed if the persistent blacklist cannot be read.
        const blacklistedUserIds = await getGiveawayBlacklistIds(client, guildId);
        const winners = selectWinners(
            participants,
            giveaway.winnerCount || 1,
            giveaway.fixedWinners,
            blacklistedUserIds
        );

        const updatedGiveaway = {
            ...giveaway,
            ended: true,
            isEnded: true,
            winnerIds: winners,
            endedAt: new Date().toISOString(),
            endedBy: endedBy,
            participantCount: participants.length
        };

        logger.info(`Ending giveaway ${giveaway.messageId}: selected ${winners.length} winners from ${participants.length} entries`);

        return {
            giveaway: updatedGiveaway,
            winners: winners,
            participantCount: participants.length
        };
    } catch (error) {
        if (error instanceof SkawGroupError) {
            logger.debug(`Giveaway end validation error: ${error.message}`, error.context || {});
            throw error;
        }
        logger.error('Error ending giveaway:', error);
        throw new SkawGroupError(
            'Failed to end giveaway',
            ErrorTypes.UNKNOWN,
            'An error occurred while ending the giveaway.',
            { error: error.message, giveawayId: giveaway?.messageId }
        );
    }
}

export async function checkGiveaways(client) {
  try {
    if (!client.db) {
      logger.warn('Database not available for giveaway check');
      return;
    }

    const endedGiveaways = await getEndedGiveaways(client);
    
    if (endedGiveaways.length === 0) {
      return;
    }

    logger.info(`Processing ${endedGiveaways.length} ended giveaways`);

    for (const giveawayRecord of endedGiveaways) {
      try {
        const { id: giveawayId, guild_id: guildId, message_id: messageId, data: giveawayData } = giveawayRecord;
        const giveaway = typeof giveawayData === 'string' ? JSON.parse(giveawayData) : giveawayData;

        const guild = client.guilds.cache.get(guildId);
        if (!guild) {
          logger.debug(`Guild ${guildId} not found, skipping giveaway ${messageId}`);
          continue;
        }

        const channel = await guild.channels.fetch(giveaway.channelId).catch(() => null);
        if (!channel) {
          logger.debug(`Channel ${giveaway.channelId} not found for giveaway ${messageId}`);
          continue;
        }

        const message = await channel.messages.fetch(messageId).catch(() => null);
        if (!message) {
          logger.debug(`Message ${messageId} not found for giveaway in channel ${giveaway.channelId}`);
          continue;
        }

        const participants = giveaway.participants || [];
        // Fail closed if the persistent blacklist cannot be read.
        const blacklistedUserIds = await getGiveawayBlacklistIds(client, guildId);
        const winners = selectWinners(
            participants,
            giveaway.winnerCount || 1,
            giveaway.fixedWinners,
            blacklistedUserIds
        );

        const winnerMentions = winners.length > 0
          ? winners.map(id => `<@${id}>`).join(', ')
          : 'No valid entries!';

        const endedEmbed = createGiveawayEmbed(giveaway, 'ended', winners);

        await message.edit({
          embeds: [endedEmbed],
          components: [createGiveawayButtons(true)]
        });

        giveaway.ended = true;
        giveaway.isEnded = true;
        giveaway.winnerIds = winners;
        giveaway.endedAt = new Date().toISOString();

        const markedSuccess = await markGiveawayEnded(client, giveawayId, giveaway);
        if (!markedSuccess) {
          logger.warn(`Failed to mark giveaway ${messageId} as ended in database`);
        }

        if (winners.length > 0) {
          const winnerAnnouncement = `🎉 Congratulations ${winnerMentions}! You won the **${giveaway.prize || 'giveaway'}**! Please contact <@${giveaway.hostId}> to claim your prize.`;
          const winnerPingMsg = await channel.send({ content: winnerAnnouncement });
          giveaway.winnerPingMessageId = winnerPingMsg.id;
          await markGiveawayEnded(client, giveawayId, giveaway);

          try {
            await logEvent({
              client,
              guildId,
              eventType: EVENT_TYPES.GIVEAWAY_WINNER,
              data: {
                description: `Giveaway ended with ${winners.length} winner(s)`,
                channelId: channel.id,
                fields: [
                  {
                    name: '🎁 Prize',
                    value: giveaway.prize || 'Mystery Prize!',
                    inline: true
                  },
                  {
                    name: '🏆 Winners',
                    value: winners.map(id => `<@${id}>`).join(', '),
                    inline: false
                  },
                  {
                    name: '👥 Entries',
                    value: participants.length.toString(),
                    inline: true
                  }
                ]
              }
            });
          } catch (error) {
            logger.debug('Error logging giveaway winner:', error);
          }
        } else {
          await channel.send({ content: `The giveaway for **${giveaway.prize}** has ended with no valid entries.` });
        }

        logger.info(`Ended giveaway ${messageId} in guild ${guildId}`);
      } catch (error) {
        logger.error(`Error processing giveaway:`, error);
      }
    }
  } catch (error) {
    logger.error('Error checking giveaways:', error);
  }
}
