import {
    SlashCommandBuilder,
    PermissionFlagsBits,
    LabelBuilder,
    ModalBuilder,
    TextInputBuilder,
    TextInputStyle,
    ChannelSelectMenuBuilder,
    ChannelType,
} from 'discord.js';
import { SkawGroupError, ErrorTypes } from '../../utils/errorHandler.js';
import { botConfig } from '../../config/bot.js';

const GIVEAWAY_MIN_WINNERS = botConfig.giveaways?.minimumWinners ?? 1;
const GIVEAWAY_MAX_WINNERS = botConfig.giveaways?.maximumWinners ?? 10;

function textLabel(label, description, input) {
    return new LabelBuilder()
        .setLabel(label)
        .setDescription(description)
        .setTextInputComponent(input);
}

export default {
    data: new SlashCommandBuilder()
        .setName('gcreate')
        .setDescription('Open the form to create a new giveaway.')
        .setDefaultMemberPermissions(PermissionFlagsBits.ManageGuild),

    async execute(interaction) {
        if (!interaction.inGuild()) {
            throw new SkawGroupError(
                'Giveaway command used outside guild',
                ErrorTypes.VALIDATION,
                'This command can only be used in a server.',
                { userId: interaction.user.id }
            );
        }

        const permissions = interaction.memberPermissions || interaction.member?.permissions;
        if (!permissions?.has?.(PermissionFlagsBits.ManageGuild)) {
            throw new SkawGroupError(
                'User lacks ManageGuild permission',
                ErrorTypes.PERMISSION,
                "You need the 'Manage Server' permission to start a giveaway.",
                { userId: interaction.user.id, guildId: interaction.guildId }
            );
        }

        const channelSelect = new ChannelSelectMenuBuilder()
            .setCustomId('giveaway_channel')
            .setPlaceholder('Select the giveaway destination channel')
            .setChannelTypes(ChannelType.GuildText, ChannelType.GuildAnnouncement)
            .setMinValues(1)
            .setMaxValues(1)
            .setRequired(true);

        if (
            interaction.channelId &&
            [ChannelType.GuildText, ChannelType.GuildAnnouncement].includes(interaction.channel?.type)
        ) {
            channelSelect.setDefaultChannels(interaction.channelId);
        }

        const prizeInput = new TextInputBuilder()
            .setCustomId('giveaway_prize')
            .setPlaceholder('Example: 50K OOC, Exclusive Item, Cash Prize')
            .setStyle(TextInputStyle.Short)
            .setMinLength(1)
            .setMaxLength(256)
            .setRequired(true);

        const descriptionInput = new TextInputBuilder()
            .setCustomId('giveaway_description')
            .setPlaceholder('Write giveaway details, requirements, rules, or other information...')
            .setStyle(TextInputStyle.Paragraph)
            .setMaxLength(3500)
            .setRequired(false);

        const durationInput = new TextInputBuilder()
            .setCustomId('giveaway_duration')
            .setPlaceholder('Example: 30m, 1h, 5d')
            .setStyle(TextInputStyle.Short)
            .setMaxLength(16)
            .setRequired(true);

        const winnersInput = new TextInputBuilder()
            .setCustomId('giveaway_winners')
            .setPlaceholder('Enter the number of winners')
            .setStyle(TextInputStyle.Short)
            .setMinLength(String(GIVEAWAY_MIN_WINNERS).length)
            .setMaxLength(String(GIVEAWAY_MAX_WINNERS).length)
            .setValue(String(GIVEAWAY_MIN_WINNERS))
            .setRequired(true);

        const modal = new ModalBuilder()
            .setCustomId('giveaway_create')
            .setTitle('Create New Giveaway')
            .addLabelComponents(
                new LabelBuilder()
                    .setLabel('Destination Channel')
                    .setDescription('Choose where the giveaway will be published.')
                    .setChannelSelectMenuComponent(channelSelect),
                textLabel('Prize', 'The prize or title displayed at the top of the giveaway.', prizeInput),
                textLabel('Duration', 'Use seconds, minutes, hours, or days. Example: 30m or 2d.', durationInput),
                textLabel(
                    'Number of Winners',
                    'Choose between ' + GIVEAWAY_MIN_WINNERS + ' and ' + GIVEAWAY_MAX_WINNERS + ' winners.',
                    winnersInput
                ),
                textLabel(
                    'Description',
                    'Optional. Add giveaway details, conditions, or rules (up to 3500 characters).',
                    descriptionInput
                )
            );

        await interaction.showModal(modal);
    },
};
