import { EmbedBuilder, MessageFlags, PermissionFlagsBits, SlashCommandBuilder } from 'discord.js';
import {
    buildMechanicDutyList,
    disableMechanicDuty,
    enableMechanicDuty,
    getMechanicDutyState,
    mapMechanicDutyThread,
    unmapMechanicDutyThread,
} from '../../services/mechanicDutyService.js';

const MANAGEMENT_ROLE_ID = '1414623053471547474';

function hasManagementRole(interaction) {
    const roles = interaction.member?.roles?.cache;
    return Boolean(roles?.has?.(MANAGEMENT_ROLE_ID)
        || (Array.isArray(interaction.member?.roles) && interaction.member.roles.includes(MANAGEMENT_ROLE_ID)));
}

function requireManagement(interaction) {
    if (!interaction.inGuild()) throw new Error('Command ini hanya bisa digunakan di server.');
    if (!hasManagementRole(interaction)) throw new Error('Command ini hanya untuk role Management Company | SKAW.');
}

function safe(value) {
    return String(value || 'Not set').replace(/[\r\n\t]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 100);
}

function listEmbed(records, state) {
    const embed = new EmbedBuilder()
        .setColor(state.enabled ? 0x2563eb : 0x747f8d)
        .setTitle('MECHANIC DUTY · MAPPED MECHANICS')
        .setDescription([
            '**Feature:** ' + (state.enabled ? 'ENABLED' : 'DISABLED'),
            '**Total Mapping:** ' + records.length,
            '',
            ...(records.length
                ? records.map(item => '**' + safe(item.icName) + '** · ' + safe(item.workshop)
                    + '\n<@' + item.userId + '> · <#' + item.threadId + '>')
                : ['Belum ada mapping mekanik.']),
        ].join('\n\n').slice(0, 3900))
        .setFooter({ text: 'SKAW GROUP · Mechanic Duty Monitoring' })
        .setTimestamp(new Date());
    return embed;
}

export default {
    data: new SlashCommandBuilder()
        .setName('mechanic-duty')
        .setDescription('Kelola Mechanic Duty Monitoring SKAW.')
        .addSubcommand(subcommand => subcommand
            .setName('enable')
            .setDescription('Aktifkan monitoring duty mekanik.'))
        .addSubcommand(subcommand => subcommand
            .setName('disable')
            .setDescription('Nonaktifkan automasi monitoring tanpa menghapus data.'))
        .addSubcommand(subcommand => subcommand
            .setName('status')
            .setDescription('Lihat status Mechanic Duty Monitoring.'))
        .addSubcommand(subcommand => subcommand
            .setName('map')
            .setDescription('Hubungkan thread forum dengan akun dan nama IC mekanik.')
            .addUserOption(option => option
                .setName('mechanic')
                .setDescription('Akun Discord mekanik yang dimonitor.')
                .setRequired(true))
            .addStringOption(option => option
                .setName('thread_id')
                .setDescription('ID thread di forum ss-report-mechanic.')
                .setRequired(true)
                .setMinLength(17)
                .setMaxLength(20))
            .addStringOption(option => option
                .setName('ic_name')
                .setDescription('Nama IC yang digunakan pada format report.')
                .setRequired(true)
                .setMaxLength(100))
            .addStringOption(option => option
                .setName('workshop')
                .setDescription('Contoh: WS 3. Jika kosong akan dibaca dari judul thread.')
                .setRequired(false)
                .setMaxLength(40)))
        .addSubcommand(subcommand => subcommand
            .setName('unmap')
            .setDescription('Lepaskan mapping thread mekanik.')
            .addUserOption(option => option
                .setName('mechanic')
                .setDescription('Akun Discord mekanik.')
                .setRequired(true)))
        .addSubcommand(subcommand => subcommand
            .setName('list')
            .setDescription('Lihat semua mapping mekanik.')),

    async execute(interaction, guildConfig, explicitClient) {
        const client = explicitClient || interaction.client;
        try {
            requireManagement(interaction);
            const action = interaction.options.getSubcommand();

            if (action === 'enable') {
                await interaction.deferReply({ flags: MessageFlags.Ephemeral });
                await enableMechanicDuty(client, interaction.guild, interaction.user.id);
                return interaction.editReply('✅ Mechanic Duty Monitoring sekarang **aktif**. Dashboard monitoring sudah tersedia di <#1568057642231009280>.');
            }

            if (action === 'disable') {
                await interaction.deferReply({ flags: MessageFlags.Ephemeral });
                await disableMechanicDuty(client, interaction.guild, interaction.user.id);
                return interaction.editReply('⏸️ Mechanic Duty Monitoring sekarang **nonaktif**. Mapping, report, dan riwayat tetap disimpan; reminder serta eskalasi dihentikan.');
            }

            if (action === 'status') {
                const state = await getMechanicDutyState(client, interaction.guildId);
                const embed = new EmbedBuilder()
                    .setColor(state.enabled ? 0x2ecc71 : 0x747f8d)
                    .setTitle('MECHANIC DUTY · STATUS')
                    .setDescription([
                        '**Feature:** ' + (state.enabled ? '🟢 ENABLED' : '⚪ DISABLED'),
                        '**Mapped Mechanics:** ' + Object.keys(state.mechanics).length,
                        '**Pending Dismissal:** ' + Object.values(state.mechanics).filter(item => ['pending', 'processing'].includes(item.pendingDismissal?.status)).length,
                        '**Last Updated:** ' + (state.updatedAt ? '<t:' + Math.floor(new Date(state.updatedAt).getTime() / 1000) + ':R>' : 'Belum ada'),
                    ].join('\n'))
                    .setFooter({ text: 'SKAW GROUP · Mechanic Duty Monitoring' })
                    .setTimestamp(new Date());
                return interaction.reply({ embeds: [embed], flags: MessageFlags.Ephemeral, allowedMentions: { parse: [] } });
            }

            if (action === 'map') {
                await interaction.deferReply({ flags: MessageFlags.Ephemeral });
                const mechanic = interaction.options.getUser('mechanic', true);
                const threadId = interaction.options.getString('thread_id', true).trim();
                const icName = interaction.options.getString('ic_name', true).trim();
                const workshop = interaction.options.getString('workshop', false) || '';
                const mapped = await mapMechanicDutyThread(client, interaction.guild, {
                    mechanicUserId: mechanic.id,
                    threadId,
                    icName,
                    workshop,
                    actorId: interaction.user.id,
                });
                return interaction.editReply({
                    content: '✅ Mapping tersimpan: **' + safe(mapped.icName) + '** → ' + '<@' + mapped.userId + '> di <#' + mapped.threadId + '> (' + safe(mapped.workshop) + ').',
                    allowedMentions: { parse: [] },
                });
            }

            if (action === 'unmap') {
                await interaction.deferReply({ flags: MessageFlags.Ephemeral });
                const mechanic = interaction.options.getUser('mechanic', true);
                const removed = await unmapMechanicDutyThread(client, interaction.guild, mechanic.id, interaction.user.id);
                return interaction.editReply('✅ Mapping **' + safe(removed.icName) + '** sudah dilepas. Role dan riwayat Employee Logs tidak diubah.');
            }

            if (action === 'list') {
                await interaction.deferReply({ flags: MessageFlags.Ephemeral });
                const state = await getMechanicDutyState(client, interaction.guildId);
                const records = await buildMechanicDutyList(client, interaction.guildId);
                return interaction.editReply({
                    embeds: [listEmbed(records, state)],
                    allowedMentions: { parse: [] },
                });
            }

            throw new Error('Subcommand Mechanic Duty tidak dikenal.');
        } catch (error) {
            const message = error instanceof Error ? error.message : String(error);
            const payload = { content: '❌ Mechanic Duty: ' + message, flags: MessageFlags.Ephemeral, allowedMentions: { parse: [] } };
            if (interaction.deferred || interaction.replied) return interaction.followUp(payload).catch(() => null);
            return interaction.reply(payload).catch(() => null);
        }
    },
};
