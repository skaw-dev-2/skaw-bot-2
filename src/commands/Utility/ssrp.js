import { PermissionFlagsBits, SlashCommandBuilder } from 'discord.js';
import { openSsrpPanel } from '../../services/ssrpService.js';

export default {
    data: new SlashCommandBuilder()
        .setName('ssrp')
        .setDescription('Buka pusat pengelolaan SSRP Mechanic Division SKAW.')
        .setDMPermission(false)
        .setDefaultMemberPermissions(PermissionFlagsBits.SendMessages),
    category: 'Utility',
    async execute(interaction, guildConfig, explicitClient) {
        return openSsrpPanel(interaction, explicitClient || interaction.client);
    },
};
