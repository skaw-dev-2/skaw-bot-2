import { MessageFlags, PermissionFlagsBits } from 'discord.js';
import { successEmbed } from '../../utils/embeds.js';
import { logger } from '../../utils/logger.js';
import {
    SkawGroupError,
    ErrorTypes,
    handleInteractionError,
} from '../../utils/errorHandler.js';
import { getGuildGiveaways, saveGiveaway } from '../../utils/giveaways.js';
import {
    createGiveawayEmbed,
    createGiveawayButtons,
    parseRerollWinnerCount,
    selectRerollWinners,
} from '../../services/giveawayService.js';
import { getGiveawayBlacklistIds } from '../../services/giveawayBlacklistService.js';
import { logEvent, EVENT_TYPES } from '../../services/loggingService.js';
import { InteractionHelper } from '../../utils/interactionHelper.js';
import { Mutex } from '../../utils/mutex.js';

export default {
    name: 'giveaway_reroll',

    async execute(interaction, client, args = []) {
        try {
            if (!interaction.inGuild()) {
                throw new SkawGroupError(
                    'Giveaway reroll modal submitted outside guild',
                    ErrorTypes.VALIDATION,
                    'This form can only be submitted inside a server.',
                    { userId: interaction.user.id }
                );
            }

            const memberPermissions = interaction.memberPermissions || interaction.member?.permissions;
            if (!memberPermissions?.has?.(PermissionFlagsBits.ManageGuild)) {
                throw new SkawGroupError(
                    'User lacks ManageGuild permission during giveaway reroll',
                    ErrorTypes.PERMISSION,
                    "You need the 'Manage Server' permission to reroll a giveaway.",
                    { userId: interaction.user.id, guildId: interaction.guildId }
                );
            }

            const messageId = args[0];
            if (!messageId || !/^\d+$/.test(messageId)) {
                throw new SkawGroupError(
                    'Invalid giveaway message ID for reroll modal',
                    ErrorTypes.VALIDATION,
                    'This giveaway reference is invalid. Please click the Reroll button again.',
                    { messageId }
                );
            }

            const rerollWinnerCount = parseRerollWinnerCount(
                interaction.fields.getTextInputValue('giveaway_reroll_winners')
            );

            const acknowledged = await InteractionHelper.safeDefer(interaction, {
                flags: MessageFlags.Ephemeral,
            });
            if (!acknowledged) return;

            await Mutex.runExclusive(`giveaway:${messageId}`, async () => {
                const guildGiveaways = await getGuildGiveaways(client, interaction.guildId);
                const giveaway = guildGiveaways.find(g => g.messageId === messageId);

                if (!giveaway) {
                    throw new SkawGroupError(
                        'Giveaway not found in database',
                        ErrorTypes.VALIDATION,
                        'This giveaway is no longer available.',
                        { messageId, guildId: interaction.guildId }
                    );
                }

                if (!giveaway.ended && !giveaway.isEnded) {
                    throw new SkawGroupError(
                        'Giveaway still active',
                        ErrorTypes.VALIDATION,
                        'This giveaway has not ended yet. Please end it first.',
                        { messageId }
                    );
                }

                const participants = Array.isArray(giveaway.participants)
                    ? giveaway.participants
                    : [];
                if (participants.length === 0) {
                    throw new SkawGroupError(
                        'No participants to reroll',
                        ErrorTypes.VALIDATION,
                        'There are no entries to reroll from.',
                        { messageId }
                    );
                }

                const previousWinnerHistory = Array.isArray(giveaway.rerollWinnerHistory)
                    ? giveaway.rerollWinnerHistory.map(String)
                    : [];
                const previousWinnerIds = [...new Set([
                    ...previousWinnerHistory,
                    ...(Array.isArray(giveaway.winnerIds) ? giveaway.winnerIds.map(String) : [])
                ])];
                const blacklistedUserIds = await getGiveawayBlacklistIds(client, interaction.guildId);
                const newWinners = selectRerollWinners(
                    participants,
                    rerollWinnerCount,
                    previousWinnerIds,
                    giveaway.rerollWinners,
                    blacklistedUserIds
                );

                const originalWinnerCount = Number.isInteger(giveaway.originalWinnerCount)
                    ? giveaway.originalWinnerCount
                    : (Number.isInteger(giveaway.winnerCount) ? giveaway.winnerCount : rerollWinnerCount);

                giveaway.originalWinnerCount = originalWinnerCount;
                giveaway.winnerCount = rerollWinnerCount;
                giveaway.rerollWinnerCount = rerollWinnerCount;
                giveaway.rerollWinnerHistory = previousWinnerIds;
                giveaway.winnerIds = newWinners;
                giveaway.rerolledAt = new Date().toISOString();
                giveaway.rerolledBy = interaction.user.id;

                await saveGiveaway(client, interaction.guildId, giveaway);

                let giveawayMessage = interaction.message?.id === messageId
                    ? interaction.message
                    : null;

                if (!giveawayMessage && giveaway.channelId) {
                    const channel = await client.channels.fetch(giveaway.channelId).catch(fetchError => {
                        logger.warn(`Could not fetch giveaway channel ${giveaway.channelId} for reroll:`, fetchError.message);
                        return null;
                    });

                    if (channel?.isTextBased?.() && channel.messages?.fetch) {
                        giveawayMessage = await channel.messages.fetch(messageId).catch(fetchError => {
                            logger.warn(`Could not fetch giveaway message ${messageId} for reroll:`, fetchError.message);
                            return null;
                        });
                    }
                }

                let messageUpdated = false;
                if (giveawayMessage) {
                    try {
                        await giveawayMessage.edit({
                            content: '🔄 **GIVEAWAY REROLLED** 🔄',
                            embeds: [createGiveawayEmbed(giveaway, 'reroll', newWinners)],
                            components: [createGiveawayButtons(true)],
                        });
                        messageUpdated = true;
                    } catch (editError) {
                        logger.warn(`Could not update giveaway message ${messageId} after reroll:`, editError.message);
                    }
                }

                try {
                    await logEvent({
                        client,
                        guildId: interaction.guildId,
                        eventType: EVENT_TYPES.GIVEAWAY_REROLL,
                        data: {
                            description: `Giveaway rerolled with ${newWinners.length} new winner(s)`,
                            channelId: giveaway.channelId || interaction.channelId,
                            userId: interaction.user.id,
                            fields: [
                                {
                                    name: '🎁 Prize',
                                    value: giveaway.prize || 'Mystery Prize!',
                                    inline: true,
                                },
                                {
                                    name: '🏆 New Winners',
                                    value: newWinners.map(id => `<@${id}>`).join(', '),
                                    inline: false,
                                },
                                {
                                    name: '🔢 Reroll Winner Count',
                                    value: String(newWinners.length),
                                    inline: true,
                                },
                                {
                                    name: '👥 Total Entries',
                                    value: String(participants.length),
                                    inline: true,
                                },
                            ],
                        },
                    });
                } catch (logError) {
                    logger.debug('Error logging giveaway reroll event:', logError);
                }

                const resultDescription = messageUpdated
                    ? `Successfully selected **${newWinners.length}** new winner(s) and updated the giveaway message.`
                    : `Successfully selected **${newWinners.length}** new winner(s) and saved the result, but the original giveaway message could not be updated.`;

                await InteractionHelper.safeReply(interaction, {
                    embeds: [successEmbed('Giveaway Rerolled ✅', resultDescription)],
                    flags: MessageFlags.Ephemeral,
                });
            });
        } catch (error) {
            logger.error('Error processing giveaway reroll modal:', error);
            await handleInteractionError(interaction, error, {
                type: 'modal',
                customId: interaction.customId,
                handler: 'giveaway',
            });
        }
    },
};
