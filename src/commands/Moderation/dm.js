import { SlashCommandBuilder, PermissionFlagsBits } from 'discord.js';
import { openDmForm } from '../../services/dmFormService.js';

export default {
  data: new SlashCommandBuilder()
    .setName('dm')
    .setDescription('Open the staff direct-message form')
    .setDefaultMemberPermissions(PermissionFlagsBits.ModerateMembers)
    .setDMPermission(false),
  category: 'moderation',
  abuseProtection: { maxAttempts: 5, windowMs: 60_000 },
  async execute(interaction, _config, client) {
    return openDmForm(interaction, client);
  },
};
