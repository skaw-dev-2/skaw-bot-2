import { SlashCommandBuilder, PermissionFlagsBits, MessageFlags } from 'discord.js';
import { errorEmbed, successEmbed } from '../../utils/embeds.js';
import { logger } from '../../utils/logger.js';
import { getGuildGiveaways, saveGiveaway } from '../../utils/giveaways.js';
import { getGiveawayBlacklistIds } from '../../services/giveawayBlacklistService.js';
import { InteractionHelper } from '../../utils/interactionHelper.js';

function getGiveawayByMessageId(giveaways, messageId) {
    return giveaways.find(giveaway => String(giveaway.messageId) === String(messageId));
}

function getFixedWinnerIds(giveaway) {
    return Array.isArray(giveaway?.fixedWinners)
        ? [...new Set(giveaway.fixedWinners.map(String).filter(Boolean))]
        : [];
}

export default {
    data: new SlashCommandBuilder()
        .setName('gfixed')
        .setDescription('Manage guaranteed winners for a specific giveaway.')
        .addSubcommand(subcommand =>
            subcommand
                .setName('add')
                .setDescription('Add a guaranteed winner to a giveaway.')
                .addStringOption(option =>
                    option.setName('messageid')
                        .setDescription('Message ID of the giveaway post.')
                        .setRequired(true)
                )
                .addUserOption(option =>
                    option.setName('user')
                        .setDescription('User to guarantee as a winner.')
                        .setRequired(true)
                )
        )
        .addSubcommand(subcommand =>
            subcommand
                .setName('remove')
                .setDescription('Remove a guaranteed winner from a giveaway.')
                .addStringOption(option =>
                    option.setName('messageid')
                        .setDescription('Message ID of the giveaway post.')
                        .setRequired(true)
                )
                .addUserOption(option =>
                    option.setName('user')
                        .setDescription('User to remove from the fixed winners list.')
                        .setRequired(true)
                )
        )
        .addSubcommand(subcommand =>
            subcommand
                .setName('list')
                .setDescription('Show guaranteed winners configured for a giveaway.')
                .addStringOption(option =>
                    option.setName('messageid')
                        .setDescription('Message ID of the giveaway post.')
                        .setRequired(true)
                )
        )
        .setDefaultMemberPermissions(PermissionFlagsBits.ManageGuild),

    async execute(interaction) {
        if (!interaction.inGuild()) {
            return InteractionHelper.safeReply(interaction, {
                embeds: [errorEmbed('Server Only', 'This command can only be used inside a server.')],
                flags: MessageFlags.Ephemeral,
            });
        }

        if (!interaction.member.permissions.has(PermissionFlagsBits.ManageGuild)) {
            return InteractionHelper.safeReply(interaction, {
                embeds: [errorEmbed('Permission Denied', "You need the 'Manage Server' permission to manage fixed giveaway winners.")],
                flags: MessageFlags.Ephemeral,
            });
        }

        const subcommand = interaction.options.getSubcommand();
        const messageId = interaction.options.getString('messageid', true);

        if (!/^\\d+$/.test(messageId)) {
            return InteractionHelper.safeReply(interaction, {
                embeds: [errorEmbed('Invalid Message ID', 'Please provide a valid giveaway message ID.')],
                flags: MessageFlags.Ephemeral,
            });
        }

        try {
            const giveaways = await getGuildGiveaways(interaction.client, interaction.guildId);
            const giveaway = getGiveawayByMessageId(giveaways, messageId);
            if (!giveaway) {
                return InteractionHelper.safeReply(interaction, {
                    embeds: [errorEmbed('Giveaway Not Found', 'No giveaway with that message ID was found in this server.')],
                    flags: MessageFlags.Ephemeral,
                });
            }

            const fixedWinners = getFixedWinnerIds(giveaway);

            if (subcommand === 'add') {
                if (giveaway.ended === true || giveaway.isEnded === true) {
                    return InteractionHelper.safeReply(interaction, {
                        embeds: [errorEmbed('Giveaway Already Ended', 'Fixed winners can only be changed before the giveaway ends.')],
                        flags: MessageFlags.Ephemeral,
                    });
                }

                const user = interaction.options.getUser('user', true);
                const blacklistedIds = await getGiveawayBlacklistIds(interaction.client, interaction.guildId);
                if (blacklistedIds.includes(user.id)) {
                    return InteractionHelper.safeReply(interaction, {
                        embeds: [errorEmbed('User Is Blacklisted', 'Remove this user from the giveaway blacklist before setting them as a fixed winner.')],
                        flags: MessageFlags.Ephemeral,
                    });
                }

                if (fixedWinners.includes(user.id)) {
                    return InteractionHelper.safeReply(interaction, {
                        embeds: [errorEmbed('Already Fixed', `${user} is already configured as a fixed winner for this giveaway.`)],
                        flags: MessageFlags.Ephemeral,
                    });
                }

                const winnerLimit = Number.isInteger(giveaway.winnerCount) ? giveaway.winnerCount : 1;
                if (fixedWinners.length >= winnerLimit) {
                    return InteractionHelper.safeReply(interaction, {
                        embeds: [errorEmbed('Fixed Winner Limit Reached', `This giveaway is configured for ${winnerLimit} winner(s). Remove a fixed winner or increase the winner count before adding another.`)],
                        flags: MessageFlags.Ephemeral,
                    });
                }

                giveaway.fixedWinners = [...fixedWinners, user.id];
                const saved = await saveGiveaway(interaction.client, interaction.guildId, giveaway);
                const verified = (await getGuildGiveaways(interaction.client, interaction.guildId))
                    .find(item => String(item.messageId) === String(messageId));
                if (!saved || !getFixedWinnerIds(verified).includes(user.id)) {
                    throw new Error('Fixed winner could not be persisted to PostgreSQL.');
                }

                return InteractionHelper.safeReply(interaction, {
                    embeds: [successEmbed(
                        'Fixed Winner Saved',
                        `${user} is now guaranteed to be selected when this giveaway is drawn, even if they have not pressed Join. The configured list has been verified in the database.`
                    )],
                    flags: MessageFlags.Ephemeral,
                });
            }

            if (subcommand === 'remove') {
                const user = interaction.options.getUser('user', true);
                if (!fixedWinners.includes(user.id)) {
                    return InteractionHelper.safeReply(interaction, {
                        embeds: [errorEmbed('Not A Fixed Winner', `${user} is not in this giveaway's fixed winners list.`)],
                        flags: MessageFlags.Ephemeral,
                    });
                }

                giveaway.fixedWinners = fixedWinners.filter(id => id !== user.id);
                const saved = await saveGiveaway(interaction.client, interaction.guildId, giveaway);
                const verified = (await getGuildGiveaways(interaction.client, interaction.guildId))
                    .find(item => String(item.messageId) === String(messageId));
                if (!saved || getFixedWinnerIds(verified).includes(user.id)) {
                    throw new Error('Fixed winner removal could not be verified in PostgreSQL.');
                }

                return InteractionHelper.safeReply(interaction, {
                    embeds: [successEmbed('Fixed Winner Removed', `${user} has been removed from this giveaway's fixed winners list.`)],
                    flags: MessageFlags.Ephemeral,
                });
            }

            if (subcommand === 'list') {
                const lines = fixedWinners.length > 0
                    ? fixedWinners.map((id, index) => `${index + 1}. <@${id}>`)
                    : ['No fixed winners have been configured.'];
                return InteractionHelper.safeReply(interaction, {
                    embeds: [successEmbed(
                        `Fixed Winners (${fixedWinners.length}/${giveaway.winnerCount || 1})`,
                        `Giveaway: **${giveaway.prize || 'Unknown prize'}**\n\n${lines.join('\n')}\n\nFixed winners do not need to press Join. Blacklisted users are still excluded.`
                    )],
                    flags: MessageFlags.Ephemeral,
                });
            }

            return InteractionHelper.safeReply(interaction, {
                embeds: [errorEmbed('Unknown Action', 'Please choose add, remove, or list.')],
                flags: MessageFlags.Ephemeral,
            });
        } catch (error) {
            logger.error('Fixed winner command failed:', error);
            return InteractionHelper.safeReply(interaction, {
                embeds: [errorEmbed('Fixed Winner Error', 'The fixed winners list could not be saved. Check the database connection and try again.')],
                flags: MessageFlags.Ephemeral,
            });
        }
    },
};
