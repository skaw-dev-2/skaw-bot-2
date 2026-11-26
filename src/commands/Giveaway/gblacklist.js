import { SlashCommandBuilder, PermissionFlagsBits, MessageFlags } from 'discord.js';
import { errorEmbed, successEmbed } from '../../utils/embeds.js';
import { logger } from '../../utils/logger.js';
import {
    addGiveawayBlacklistUser,
    removeGiveawayBlacklistUser,
    listGiveawayBlacklist,
} from '../../services/giveawayBlacklistService.js';
import { InteractionHelper } from '../../utils/interactionHelper.js';

const MAX_DISPLAYED_USERS = 20;

export default {
    data: new SlashCommandBuilder()
        .setName('gblacklist')
        .setDescription('Manage users who are not eligible to win giveaways.')
        .addSubcommand(subcommand =>
            subcommand
                .setName('add')
                .setDescription('Block a user from winning any giveaway in this server.')
                .addUserOption(option =>
                    option
                        .setName('user')
                        .setDescription('User who must not win giveaways.')
                        .setRequired(true)
                )
                .addStringOption(option =>
                    option
                        .setName('reason')
                        .setDescription('Optional reason for this blacklist entry.')
                        .setMaxLength(200)
                        .setRequired(false)
                )
        )
        .addSubcommand(subcommand =>
            subcommand
                .setName('remove')
                .setDescription('Allow a user to win future giveaways again.')
                .addUserOption(option =>
                    option
                        .setName('user')
                        .setDescription('User to remove from the giveaway blacklist.')
                        .setRequired(true)
                )
        )
        .addSubcommand(subcommand =>
            subcommand
                .setName('list')
                .setDescription('Show all users currently blocked from winning giveaways.')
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
                embeds: [errorEmbed('Permission Denied', "You need the 'Manage Server' permission to manage the giveaway blacklist.")],
                flags: MessageFlags.Ephemeral,
            });
        }

        const subcommand = interaction.options.getSubcommand();

        try {
            if (subcommand === 'add') {
                const user = interaction.options.getUser('user', true);
                const reason = interaction.options.getString('reason') || null;
                const result = await addGiveawayBlacklistUser(
                    interaction.client,
                    interaction.guildId,
                    user.id,
                    interaction.user.id,
                    reason
                );

                if (!result.added) {
                    return InteractionHelper.safeReply(interaction, {
                        embeds: [errorEmbed('Already Blacklisted', `${user} is already blocked from winning this server's giveaways.`)],
                        flags: MessageFlags.Ephemeral,
                    });
                }

                logger.info(`User ${user.tag || user.username} was added to the giveaway blacklist in guild ${interaction.guildId}`);
                return InteractionHelper.safeReply(interaction, {
                    embeds: [successEmbed(
                        'Giveaway Blacklist Updated',
                        `${user} has been added to the giveaway blacklist. They can still join giveaways, but cannot be selected as a winner.\n\n**Reason:** ${result.entry.reason}`
                    )],
                    flags: MessageFlags.Ephemeral,
                });
            }

            if (subcommand === 'remove') {
                const user = interaction.options.getUser('user', true);
                const result = await removeGiveawayBlacklistUser(
                    interaction.client,
                    interaction.guildId,
                    user.id,
                    interaction.user.id
                );

                if (!result.removed) {
                    return InteractionHelper.safeReply(interaction, {
                        embeds: [errorEmbed('Not Blacklisted', `${user} is not on this server's giveaway blacklist.`)],
                        flags: MessageFlags.Ephemeral,
                    });
                }

                return InteractionHelper.safeReply(interaction, {
                    embeds: [successEmbed(
                        'Giveaway Blacklist Updated',
                        `${user} has been removed from the giveaway blacklist and can win future giveaways again.`
                    )],
                    flags: MessageFlags.Ephemeral,
                });
            }

            if (subcommand === 'list') {
                const entries = await listGiveawayBlacklist(interaction.client, interaction.guildId);
                if (entries.length === 0) {
                    return InteractionHelper.safeReply(interaction, {
                        embeds: [successEmbed('Giveaway Blacklist', 'There are currently no blacklisted users in this server.')],
                        flags: MessageFlags.Ephemeral,
                    });
                }

                const displayed = entries.slice(0, MAX_DISPLAYED_USERS);
                const lines = displayed.map((entry, index) => {
                    const reason = String(entry.reason || 'No reason provided').replace(/[\r\n]+/g, ' ').slice(0, 80);
                    return `${index + 1}. <@${entry.userId}> — ${reason}`;
                });
                const remaining = entries.length - displayed.length;
                const suffix = remaining > 0 ? `\n\n…and ${remaining} more user(s).` : '';
                return InteractionHelper.safeReply(interaction, {
                    embeds: [successEmbed(
                        `Giveaway Blacklist (${entries.length})`,
                        `Users below cannot win any giveaway in this server.\n\n${lines.join('\n')}${suffix}`
                    )],
                    flags: MessageFlags.Ephemeral,
                });
            }

            return InteractionHelper.safeReply(interaction, {
                embeds: [errorEmbed('Unknown Action', 'Please choose add, remove, or list.')],
                flags: MessageFlags.Ephemeral,
            });
        } catch (error) {
            logger.error('Giveaway blacklist command failed:', error);
            return InteractionHelper.safeReply(interaction, {
                embeds: [errorEmbed('Giveaway Blacklist Error', 'The blacklist could not be updated. Please try again or check the bot database connection.')],
                flags: MessageFlags.Ephemeral,
            });
        }
    },
};
