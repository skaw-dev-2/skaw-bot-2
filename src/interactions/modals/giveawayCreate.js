import {
    ChannelType,
    MessageFlags,
    PermissionFlagsBits,
} from 'discord.js';
import { errorEmbed, successEmbed } from '../../utils/embeds.js';
import { logger } from '../../utils/logger.js';
import { TitanBotError, ErrorTypes } from '../../utils/errorHandler.js';
import { saveGiveaway } from '../../utils/giveaways.js';
import {
    parseDuration,
    validatePrize,
    validateWinnerCount,
    validateGiveawayDescription,
    createGiveawayEmbed,
    createGiveawayButtons,
} from '../../services/giveawayService.js';
import { logEvent, EVENT_TYPES } from '../../services/loggingService.js';
import { InteractionHelper } from '../../utils/interactionHelper.js';

function getModalText(interaction, customId) {
    return interaction.fields.getTextInputValue(customId) || '';
}

export default {
    name: 'giveaway_create',

    async execute(interaction, client) {
        if (!interaction.inGuild()) {
            throw new TitanBotError(
                'Giveaway modal submitted outside guild',
                ErrorTypes.VALIDATION,
                'This form can only be submitted inside a server.',
                { userId: interaction.user.id }
            );
        }

        const memberPermissions = interaction.memberPermissions || interaction.member?.permissions;
        if (!memberPermissions?.has?.(PermissionFlagsBits.ManageGuild)) {
            throw new TitanBotError(
                'User lacks ManageGuild permission during giveaway creation',
                ErrorTypes.PERMISSION,
                "You need the 'Manage Server' permission to create a giveaway.",
                { userId: interaction.user.id, guildId: interaction.guildId }
            );
        }

        await InteractionHelper.safeDefer(interaction, { flags: MessageFlags.Ephemeral });

        const selectedChannels = interaction.fields.getSelectedChannels(
            'giveaway_channel',
            true,
            [ChannelType.GuildText, ChannelType.GuildAnnouncement]
        );
        const targetChannel = selectedChannels?.first();

        if (!targetChannel || !targetChannel.isTextBased() || targetChannel.guildId !== interaction.guildId) {
            throw new TitanBotError(
                'Invalid giveaway destination channel',
                ErrorTypes.VALIDATION,
                'Please select a valid text or announcement channel from this server.',
                { guildId: interaction.guildId, channelId: targetChannel?.id }
            );
        }

        const botMember = interaction.guild.members.me || await interaction.guild.members.fetchMe();
        const channelPermissions = targetChannel.permissionsFor(botMember);
        const requiredPermissions = [
            PermissionFlagsBits.ViewChannel,
            PermissionFlagsBits.SendMessages,
            PermissionFlagsBits.EmbedLinks,
        ];
        const missingPermissions = requiredPermissions.filter(
            permission => !channelPermissions?.has(permission)
        );

        if (missingPermissions.length > 0) {
            throw new TitanBotError(
                'Bot lacks permissions in giveaway destination channel',
                ErrorTypes.PERMISSION,
                'I need View Channel, Send Messages, and Embed Links permissions in the selected channel.',
                { channelId: targetChannel.id, missingPermissions }
            );
        }

        const prize = validatePrize(getModalText(interaction, 'giveaway_prize'));
        const description = validateGiveawayDescription(
            getModalText(interaction, 'giveaway_description')
        );
        const durationString = getModalText(interaction, 'giveaway_duration').trim();
        const winnerCountInput = getModalText(interaction, 'giveaway_winners').trim();

        if (!/^\d+$/.test(winnerCountInput)) {
            throw new TitanBotError(
                'Invalid giveaway winner count input',
                ErrorTypes.VALIDATION,
                'Number of winners must be a whole number.',
                { winnerCountInput }
            );
        }

        const winnerCount = Number.parseInt(winnerCountInput, 10);
        const durationMs = parseDuration(durationString);
        validateWinnerCount(winnerCount);

        logger.info(
            'Giveaway creation submitted by ' + interaction.user.tag + ' in guild ' + interaction.guildId
        );

        const endTime = Date.now() + durationMs;
        const giveawayData = {
            messageId: 'placeholder',
            channelId: targetChannel.id,
            guildId: interaction.guildId,
            prize,
            description,
            hostId: interaction.user.id,
            endTime,
            endsAt: endTime,
            winnerCount,
            fixedWinners: [],
            participants: [],
            isEnded: false,
            ended: false,
            createdAt: new Date().toISOString(),
        };

        const embed = createGiveawayEmbed(giveawayData, 'active');
        const row = createGiveawayButtons(false);

        const giveawayMessage = await targetChannel.send({
            content: '🎉 **NEW GIVEAWAY** 🎉',
            embeds: [embed],
            components: [row],
        });

        giveawayData.messageId = giveawayMessage.id;
        const saved = await saveGiveaway(client, interaction.guildId, giveawayData);

        if (!saved) {
            logger.warn('Failed to save giveaway to database: ' + giveawayMessage.id);
        }

        try {
            await logEvent({
                client,
                guildId: interaction.guildId,
                eventType: EVENT_TYPES.GIVEAWAY_CREATE,
                data: {
                    description: 'Giveaway created: ' + prize,
                    channelId: targetChannel.id,
                    userId: interaction.user.id,
                    fields: [
                        { name: 'Prize', value: prize, inline: true },
                        { name: 'Winners', value: String(winnerCount), inline: true },
                        { name: 'Duration', value: durationString, inline: true },
                        { name: 'Channel', value: targetChannel.toString(), inline: true },
                    ],
                },
            });
        } catch (logError) {
            logger.debug('Error logging giveaway creation event:', logError);
        }

        logger.info(
            'Giveaway created successfully: ' + giveawayMessage.id + ' in ' + targetChannel.name
        );

        await InteractionHelper.safeReply(interaction, {
            embeds: [
                successEmbed(
                    'Giveaway Started! 🎉',
                    'A new giveaway for **' + prize + '** has been started in ' +
                    targetChannel.toString() + ' and will end in **' + durationString + '**.'
                ),
            ],
            flags: MessageFlags.Ephemeral,
        });
    },
};
