import { SlashCommandBuilder, PermissionFlagsBits } from 'discord.js';
import { handleMassDmCommand } from '../../services/massDmService.js';

export default {
  data: new SlashCommandBuilder()
    .setName('massdm')
    .setDescription('Create and schedule opt-in SKAW Group DM campaigns')
    .setDefaultMemberPermissions(PermissionFlagsBits.ManageGuild)
    .addSubcommand(subcommand => subcommand.setName('create').setDescription('Create a Text or Embed DM campaign and choose when to send it.'))
    .addSubcommand(subcommand => subcommand.setName('subscription-panel').setDescription('Publish a member opt-in panel for SKAW DM Updates.'))
    .addSubcommand(subcommand => subcommand.setName('subscribers').setDescription('View how many members opted in to SKAW DM Updates.'))
    .addSubcommand(subcommand => subcommand.setName('list').setDescription('View recent Mass DM campaigns and delivery results.'))
    .addSubcommand(subcommand => subcommand.setName('cancel')
      .setDescription('Cancel a campaign before its scheduled send starts.')
      .addStringOption(option => option.setName('id').setDescription('Campaign ID from /massdm list.').setRequired(true))),
  category: 'moderation',
  abuseProtection: { maxAttempts: 3, windowMs: 60_000 },
  async execute(interaction, _config, client) {
    return handleMassDmCommand(interaction, client);
  },
};
