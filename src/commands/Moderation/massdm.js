import { SlashCommandBuilder, PermissionFlagsBits } from 'discord.js';
import { handleMassDmCommand } from '../../services/massDmService.js';

export default {
  data: new SlashCommandBuilder()
    .setName('massdm')
    .setDescription('Open the SKAW Group Mass DM control panel')
    .setDefaultMemberPermissions(PermissionFlagsBits.ManageGuild),
  category: 'moderation',
  abuseProtection: { maxAttempts: 5, windowMs: 60_000 },
  async execute(interaction, _config, client) {
    return handleMassDmCommand(interaction, client);
  },
};
