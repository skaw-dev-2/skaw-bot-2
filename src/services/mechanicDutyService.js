import { randomUUID } from 'node:crypto';
import {
    ActionRowBuilder,
    ButtonBuilder,
    ButtonStyle,
    ChannelType,
    EmbedBuilder,
    MessageFlags,
    PermissionFlagsBits,
    escapeMarkdown,
} from 'discord.js';
import {
    createEmployeeLogRecordId,
    getEmployeeAutoRoleConfig,
    getEmployeeLogRecord,
    getEmployeeLogsConfig,
    sendEmployeeLog,
} from './employeeLogsService.js';
import { getEmployeeDirectoryRecord, upsertEmployeeDirectoryFromLog } from './employeeDirectoryService.js';

export const MECHANIC_DUTY = Object.freeze({
    forumChannelId: '1536249043481530438',
    managementChannelId: '1568057642231009280',
    managementRoleId: '1414623053471547474',
    workshopOwnerRoleId: '1414931419050020985',
    mechanicDivisionRoleId: '1414623229288513586',
    absenceRoleId: '1414628665496699003',
    warningRoleIds: Object.freeze({
        1: '1429470453575061515',
        2: '1429470577286189176',
        3: '1582353228131999764',
    }),
    retiredRoleId: '1429469335654633593',
    civilianRoleId: '1415329997396119603',
    reminderMs: 3 * 24 * 60 * 60 * 1000,
    reminderDmRetryMs: 6 * 60 * 60 * 1000,
    reminderDmManagementNoticeMs: 24 * 60 * 60 * 1000,
    firstWarningMs: 6 * 24 * 60 * 60 * 1000,
    warningStepMs: 3 * 24 * 60 * 60 * 1000,
    maxBackfillMessages: 1000,
});

const STATE_KEY = guildId => 'guild:' + guildId + ':mechanic_duty:v1';
const SNOWFLAKE_RE = /^\d{17,20}$/;
const guildLocks = new Map();

function validId(value) {
    const id = String(value || '');
    return SNOWFLAKE_RE.test(id) ? id : '';
}

function cleanText(value, max = 200) {
    return String(value ?? '').replace(/[\r\n\t]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max);
}

function defaultState() {
    return {
        schemaVersion: 1,
        enabled: false,
        mechanics: {},
        dashboardMessageId: null,
        updatedAt: null,
        updatedBy: null,
    };
}

export function normalizeMechanicIcName(value) {
    return cleanText(value, 100)
        .normalize('NFKC')
        .toLocaleLowerCase('en-US')
        .replace(/[_-]+/g, ' ')
        .replace(/\s+/g, ' ')
        .trim();
}

export function parseMechanicDutyReport(content, expectedIcName = '') {
    const source = String(content || '').replace(/\r/g, '');
    if (!/FORMAT\s+SS\s+SUBMIT\s+REPORT\s+DUTY/i.test(source)) {
        return { valid: false, reason: 'missing-template' };
    }

    const fields = { name: '', submitDate: '', submitTime: '' };
    for (const rawLine of source.split('\n')) {
        const line = rawLine
            .replace(/^\s*>\s?/, '')
            .replace(/\*\*/g, '')
            .trim();
        const match = line.match(/^(Nama|Tgl\s*Submit|Jam\s*Submit)\s*:\s*(.*?)\s*$/i);
        if (!match) continue;
        const label = match[1].toLocaleLowerCase('en-US').replace(/\s+/g, '');
        if (label === 'nama') fields.name = cleanText(match[2], 100);
        if (label === 'tglsubmit') fields.submitDate = cleanText(match[2], 80);
        if (label === 'jamsubmit') fields.submitTime = cleanText(match[2], 80);
    }

    if (!fields.name || !fields.submitDate || !fields.submitTime) {
        return { valid: false, reason: 'incomplete-fields', fields };
    }
    if (normalizeMechanicIcName(fields.name) !== normalizeMechanicIcName(expectedIcName)) {
        return { valid: false, reason: 'name-mismatch', fields };
    }
    return { valid: true, fields };
}

export function normalizeMechanicReminderDeliveryState(input = {}) {
    const storedLastReminderAt = Number(input.lastReminderAt) || null;
    const lastError = String(input.lastError || '');
    const legacyDmFailure = Boolean(storedLastReminderAt)
        && lastError.startsWith('DM gagal:');
    // A previous 50035 was caused by an invalid request payload in this bot build.
    // Once the payload is fixed, retry that pending reminder immediately instead
    // of making the mechanic wait for the obsolete six-hour deadline.
    const invalidDmPayloadFailure = lastError.startsWith('DM gagal:')
        && /50035|Invalid Form Body|allowed_mentions[.]parse/i.test(lastError);
    const lastReminderAttemptAt = Number(input.lastReminderAttemptAt)
        || (legacyDmFailure ? storedLastReminderAt : null);
    return {
        // Older builds saved lastReminderAt before attempting the DM. Re-open these
        // as pending retries rather than treating a failed send as successful.
        lastReminderAt: legacyDmFailure ? null : storedLastReminderAt,
        lastReminderAttemptAt,
        nextReminderAttemptAt: invalidDmPayloadFailure
            ? null
            : Number(input.nextReminderAttemptAt)
                || (legacyDmFailure && lastReminderAttemptAt
                    ? lastReminderAttemptAt + MECHANIC_DUTY.reminderDmRetryMs
                    : null),
        lastDmFailureNoticeAt: Number(input.lastDmFailureNoticeAt)
            || (legacyDmFailure ? lastReminderAttemptAt : null),
        dmFailureCount: Math.max(0, Number(input.dmFailureCount) || (legacyDmFailure ? 1 : 0)),
    };
}

export function shouldAttemptMechanicDutyReminder(mechanic, now = Date.now()) {
    if (Number(mechanic?.lastReminderAt) > 0) return false;
    const baseline = Number(mechanic?.monitoringSince) || Number(mechanic?.mappedAt) || Number(now);
    if (Math.max(0, Number(now) - baseline) < MECHANIC_DUTY.reminderMs) return false;
    const nextAttemptAt = Number(mechanic?.nextReminderAttemptAt) || 0;
    return Number(now) >= nextAttemptAt;
}

export function getMechanicDutyDmFailureReason(error) {
    const code = Number(error?.code ?? error?.rawError?.code ?? error?.data?.code ?? 0);
    const status = Number(error?.status ?? error?.statusCode ?? 0);
    if (code === 50007) {
        return 'Discord menolak DM (50007: penerima tidak dapat menerima pesan langsung dari bot). Periksa pengaturan privasi atau apakah bot diblokir.';
    }
    if (code === 50013) {
        return 'Discord menolak DM (50013: Missing Permissions). Periksa akses bot.';
    }
    if (status === 429 || code === 429) {
        return 'Discord sedang membatasi pengiriman pesan (rate limit 429).';
    }
    const detail = cleanText(error?.message || error?.rawError?.message || 'Unknown Discord DM error', 180);
    return (code ? 'Discord error ' + code + ': ' : '') + detail;
}

function resetReminderDeliveryState(mechanic) {
    mechanic.lastReminderAt = null;
    mechanic.lastReminderAttemptAt = null;
    mechanic.nextReminderAttemptAt = null;
    mechanic.lastDmFailureNoticeAt = null;
    mechanic.dmFailureCount = 0;
}

function normalizeMechanicRecord(userId, input = {}) {
    const mappedAt = Number(input.mappedAt) || Date.now();
    const monitoringSince = Number(input.monitoringSince) || mappedAt;
    const reminderDelivery = normalizeMechanicReminderDeliveryState(input);
    return {
        userId,
        threadId: validId(input.threadId),
        icName: cleanText(input.icName, 100),
        workshop: cleanText(input.workshop, 40) || 'Not specified',
        mappedAt,
        monitoringSince,
        lastValidReportAt: Number(input.lastValidReportAt) || null,
        lastValidReportMessageId: validId(input.lastValidReportMessageId) || null,
        lastReportSubmitDate: cleanText(input.lastReportSubmitDate, 80),
        lastReportSubmitTime: cleanText(input.lastReportSubmitTime, 80),
        lastReportSenderId: validId(input.lastReportSenderId) || null,
        ...reminderDelivery,
        nextWarningAt: Number(input.nextWarningAt) || monitoringSince + MECHANIC_DUTY.firstWarningMs,
        absenceStartedAt: Number(input.absenceStartedAt) || null,
        active: input.active !== false,
        lastStatus: cleanText(input.lastStatus, 100) || 'Normal',
        lastStatusAt: Number(input.lastStatusAt) || null,
        pendingDismissal: input.pendingDismissal && typeof input.pendingDismissal === 'object'
            ? { ...input.pendingDismissal }
            : null,
        dismissalHistory: Array.isArray(input.dismissalHistory) ? input.dismissalHistory.slice(-20) : [],
        warningHistory: Array.isArray(input.warningHistory) ? input.warningHistory.slice(-30) : [],
        lastError: cleanText(input.lastError, 300),
        manualReminderCampaignId: cleanText(input.manualReminderCampaignId, 100),
    };
}

function normalizeState(raw) {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return defaultState();
    const mechanics = {};
    for (const [rawUserId, value] of Object.entries(raw.mechanics || {})) {
        const userId = validId(rawUserId);
        const threadId = validId(value?.threadId);
        const icName = cleanText(value?.icName, 100);
        if (!userId || !threadId || !icName) continue;
        mechanics[userId] = normalizeMechanicRecord(userId, value);
    }
    return {
        schemaVersion: 1,
        enabled: raw.enabled === true,
        mechanics,
        dashboardMessageId: validId(raw.dashboardMessageId) || null,
        updatedAt: raw.updatedAt || null,
        updatedBy: validId(raw.updatedBy) || null,
    };
}

function assertPersistentStorage(client) {
    if (!client?.db) throw new Error('Database Mechanic Duty belum tersedia.');
    if (client.db.isDegraded?.()) throw new Error('Mechanic Duty membutuhkan PostgreSQL aktif. Database sedang berada dalam mode sementara.');
    if (typeof client.db.isAvailable === 'function' && !client.db.isAvailable()) {
        throw new Error('Database PostgreSQL belum siap. Tidak ada perubahan yang disimpan.');
    }
}

async function withGuildLock(guildId, callback) {
    const key = String(guildId);
    const previous = guildLocks.get(key) || Promise.resolve();
    let release;
    const gate = new Promise(resolve => { release = resolve; });
    const tail = previous.catch(() => {}).then(() => gate);
    guildLocks.set(key, tail);
    await previous.catch(() => {});
    try {
        return await callback();
    } finally {
        release();
        if (guildLocks.get(key) === tail) guildLocks.delete(key);
    }
}

async function readState(client, guildId) {
    assertPersistentStorage(client);
    return normalizeState(await client.db.get(STATE_KEY(guildId), defaultState()));
}

async function writeState(client, guildId, state, actorId = null) {
    assertPersistentStorage(client);
    state.updatedAt = new Date().toISOString();
    state.updatedBy = validId(actorId) || state.updatedBy || null;
    await client.db.set(STATE_KEY(guildId), state);
    return state;
}

function memberHasRole(member, roleId) {
    return Boolean(member?.roles?.cache?.has?.(roleId)
        || (Array.isArray(member?.roles) && member.roles.includes(roleId)));
}

function getWarningLevelFromMember(member) {
    for (const level of [3, 2, 1]) {
        if (memberHasRole(member, MECHANIC_DUTY.warningRoleIds[level])) return level;
    }
    return 0;
}

function getWarningRoleIds(member) {
    return [1, 2, 3]
        .map(level => MECHANIC_DUTY.warningRoleIds[level])
        .filter(roleId => memberHasRole(member, roleId));
}

function safeName(value, max = 100) {
    return escapeMarkdown(cleanText(value, max)) || 'Not recorded';
}

function formatWib(value) {
    if (!value) return 'Belum ada report valid';
    const date = new Date(Number(value));
    if (Number.isNaN(date.getTime())) return 'Tidak diketahui';
    const dateText = new Intl.DateTimeFormat('id-ID', {
        timeZone: 'Asia/Jakarta',
        day: '2-digit',
        month: 'short',
        year: 'numeric',
    }).format(date);
    const timeText = new Intl.DateTimeFormat('id-ID', {
        timeZone: 'Asia/Jakarta',
        hour: '2-digit',
        minute: '2-digit',
        hourCycle: 'h23',
    }).format(date);
    return dateText + ' · ' + timeText + ' WIB';
}

function formatElapsed(milliseconds) {
    const totalMinutes = Math.max(0, Math.floor(milliseconds / 60000));
    const days = Math.floor(totalMinutes / 1440);
    const hours = Math.floor((totalMinutes % 1440) / 60);
    const minutes = totalMinutes % 60;
    if (days) return days + ' hari ' + hours + ' jam';
    if (hours) return hours + ' jam ' + minutes + ' menit';
    return minutes + ' menit';
}

export function getMechanicDutyNoReportElapsed(mechanic, now = Date.now()) {
    const lastValidReportAt = Number(mechanic?.lastValidReportAt);
    const monitoringSince = Number(mechanic?.monitoringSince) || Number(mechanic?.mappedAt) || Number(now);
    const baseline = Number.isFinite(lastValidReportAt) && lastValidReportAt > 0
        ? lastValidReportAt
        : monitoringSince;
    return Math.max(0, Number(now) - baseline);
}

function workshopFromTitle(title) {
    const match = String(title || '').match(/\bWS\s*[-#]?\s*([A-Za-z0-9_-]+)/i);
    return match ? 'WS ' + match[1] : 'Not specified';
}

function isForumThread(channel) {
    return Boolean(channel?.isThread?.()
        && String(channel.parentId || '') === MECHANIC_DUTY.forumChannelId);
}

async function resolveThread(client, threadId) {
    const thread = await client.channels.fetch(threadId).catch(() => null);
    if (!isForumThread(thread)) throw new Error('Thread harus berasal dari forum #ss-report-mechanic.');
    return thread;
}

async function submittingMember(message) {
    if (message.member) return message.member;
    const fetchMember = message.guild?.members?.fetch;
    if (typeof fetchMember !== 'function' || !message.author?.id) return null;
    return fetchMember.call(message.guild.members, message.author.id).catch(() => null);
}

async function isAuthorizedReportSender(message, mechanicUserId) {
    if (String(message.author?.id || '') === String(mechanicUserId)) return true;
    const member = await submittingMember(message);
    return memberHasRole(member, MECHANIC_DUTY.managementRoleId)
        || memberHasRole(member, MECHANIC_DUTY.workshopOwnerRoleId);
}

async function findLatestValidReport(thread, mechanic) {
    let before;
    let scanned = 0;
    while (scanned < MECHANIC_DUTY.maxBackfillMessages) {
        const limit = Math.min(100, MECHANIC_DUTY.maxBackfillMessages - scanned);
        const options = { limit };
        if (before) options.before = before;
        const batch = await thread.messages.fetch(options);
        if (!batch?.size) break;
        const messages = [...batch.values()].sort((a, b) => b.createdTimestamp - a.createdTimestamp);
        for (const message of messages) {
            if (message.author?.bot) continue;
            const parsed = parseMechanicDutyReport(message.content, mechanic.icName);
            if (!parsed.valid || !(await isAuthorizedReportSender(message, mechanic.userId))) continue;
            return { message, parsed };
        }
        scanned += batch.size;
        before = messages[messages.length - 1]?.id;
        if (batch.size < limit || !before) break;
    }
    return null;
}

function resetReportTimer(mechanic, report, now = Date.now()) {
    const timestamp = Number(report.message.createdTimestamp) || now;
    mechanic.lastValidReportAt = timestamp;
    mechanic.lastValidReportMessageId = String(report.message.id);
    mechanic.lastReportSubmitDate = report.parsed.fields.submitDate;
    mechanic.lastReportSubmitTime = report.parsed.fields.submitTime;
    mechanic.lastReportSenderId = validId(report.message.author?.id) || null;
    mechanic.monitoringSince = timestamp;
    resetReminderDeliveryState(mechanic);
    mechanic.nextWarningAt = timestamp + MECHANIC_DUTY.firstWarningMs;
    mechanic.lastError = '';
}

function openDismissal(request) {
    return Boolean(request && ['pending', 'processing'].includes(String(request.status)));
}

function dismissalComponents(mechanic) {
    const request = mechanic.pendingDismissal;
    if (!request || !['pending', 'processing'].includes(request.status)) return [];
    const row = new ActionRowBuilder().addComponents(
        new ButtonBuilder()
            .setCustomId('skaw_md_accept:' + mechanic.userId + ':' + request.id)
            .setLabel(request.logRecordId ? 'Retry Dismissal' : 'Accept')
            .setEmoji('✅')
            .setStyle(ButtonStyle.Success),
    );
    if (!request.logRecordId) {
        row.addComponents(
            new ButtonBuilder()
                .setCustomId('skaw_md_reject:' + mechanic.userId + ':' + request.id)
                .setLabel('Reject')
                .setEmoji('✖️')
                .setStyle(ButtonStyle.Danger),
        );
    }
    return [row];
}

function dismissalEmbed(mechanic, request = mechanic.pendingDismissal) {
    const labels = {
        pending: 'PENDING APPROVAL',
        processing: 'PROCESSING DISMISSAL',
        recovered: 'REPORT RECEIVED · REVIEW CLOSED',
        rejected: 'REJECTED BY MANAGEMENT',
        accepted: 'DISMISSED',
        superseded: 'REQUEST NO LONGER VALID',
        paused_absence: 'ON HOLD · ABSENCE',
        warning_cleared: 'WARNING CLEARED',
    };
    const elapsed = Date.now() - Number(request?.baselineAt || mechanic.monitoringSince || Date.now());
    const embed = new EmbedBuilder()
        .setColor(request?.status === 'accepted' ? 0x2ecc71 : request?.status === 'pending' ? 0xe67e22 : 0x5865f2)
        .setTitle('MECHANIC DISMISSAL REQUEST')
        .setDescription([
            '**Employee:** ' + safeName(mechanic.icName) + ' (<@' + mechanic.userId + '>)',
            '**Workshop:** ' + safeName(mechanic.workshop, 40),
            '**Last Valid Report:** ' + formatWib(mechanic.lastValidReportAt),
            '**No Report For:** ' + formatElapsed(elapsed),
            '**Disciplinary Status:** Warning (3/3)',
            '**Reason:** Tidak mengirim report duty sesuai periode monitoring.',
            '',
            '**Decision Status:** ' + (labels[request?.status] || 'PENDING APPROVAL'),
        ].join('\n'))
        .setFooter({ text: 'Request ID: ' + String(request?.id || 'unknown') })
        .setTimestamp(new Date(Number(request?.createdAt) || Date.now()));
    if (request?.approvedBy) embed.addFields({ name: 'Approved By', value: '<@' + request.approvedBy + '>', inline: true });
    if (request?.rejectedBy) embed.addFields({ name: 'Rejected By', value: '<@' + request.rejectedBy + '>', inline: true });
    if (request?.lastError) embed.addFields({ name: 'Last Error', value: safeName(request.lastError, 900), inline: false });
    return embed;
}

async function managementChannel(guild) {
    const channel = await guild.channels.fetch(MECHANIC_DUTY.managementChannelId).catch(() => null);
    if (!channel?.isTextBased?.() || channel.isDMBased?.() || String(channel.guildId) !== String(guild.id)) {
        throw new Error('Channel #management-monitor tidak ditemukan atau bukan channel teks.');
    }
    return channel;
}

async function managementNotice(guild, title, description, color = 0x2563eb) {
    const channel = await managementChannel(guild);
    const embed = new EmbedBuilder()
        .setColor(color)
        .setTitle(title)
        .setDescription(description)
        .setFooter({ text: 'SKAW GROUP · Mechanic Duty Monitoring' })
        .setTimestamp(new Date());
    return channel.send({ embeds: [embed], allowedMentions: { parse: [] } });
}

async function ensureDismissalMessage(guild, mechanic) {
    const request = mechanic.pendingDismissal;
    if (!request) return null;
    const channel = await managementChannel(guild);
    let message = request.messageId
        ? await channel.messages.fetch(request.messageId).catch(() => null)
        : null;

    if (!message && request.status === 'pending') {
        message = await channel.send({
            embeds: [dismissalEmbed(mechanic)],
            components: dismissalComponents(mechanic),
            allowedMentions: { parse: [] },
        });
        request.messageId = String(message.id);
        return message;
    }
    if (message) {
        await message.edit({
            embeds: [dismissalEmbed(mechanic)],
            components: dismissalComponents(mechanic),
            allowedMentions: { parse: [] },
        }).catch(() => {});
    }
    return message;
}

function createDismissalRequest(mechanic, now = Date.now()) {
    const previous = mechanic.pendingDismissal;
    if (previous) {
        mechanic.dismissalHistory.push({
            id: previous.id,
            status: previous.status,
            createdAt: previous.createdAt,
            decidedAt: previous.decidedAt || null,
            decidedBy: previous.approvedBy || previous.rejectedBy || null,
            logRecordId: previous.logRecordId || null,
        });
        mechanic.dismissalHistory = mechanic.dismissalHistory.slice(-20);
    }
    mechanic.pendingDismissal = {
        id: randomUUID().replaceAll('-', '').slice(0, 12),
        status: 'pending',
        createdAt: now,
        baselineAt: mechanic.monitoringSince,
        messageId: null,
        logRecordId: null,
        approvedBy: null,
        rejectedBy: null,
        decidedAt: null,
        lastError: null,
    };
}

async function updateDismissalMessage(guild, mechanic) {
    if (!mechanic.pendingDismissal) return;
    await ensureDismissalMessage(guild, mechanic).catch(() => null);
}

async function sendReminder(member, mechanic) {
    const now = Date.now();
    const noReportDuration = formatElapsed(getMechanicDutyNoReportElapsed(mechanic, now));
    const embed = new EmbedBuilder()
        .setColor(0xe6a23c)
        .setTitle('MECHANIC DUTY REMINDER')
        .setDescription([
            'Halo, **' + safeName(mechanic.icName) + '**!',
            '',
            'Berdasarkan hasil monitoring **SKAW GROUP**, kamu belum mengirimkan **report duty yang valid selama ' + noReportDuration + '**.',
            '',
            'Mohon segera mengirimkan report duty melalui forum <#' + MECHANIC_DUTY.forumChannelId + '> sesuai format yang telah ditentukan agar aktivitas duty kamu tercatat dengan baik.',
            '',
            'Apabila sedang berhalangan bertugas, pastikan kamu telah mengajukan izin dan mendapatkan persetujuan Management melalui prosedur **Absence**.',
            '',
            'Terima kasih atas perhatian dan tanggung jawabmu.',
        ].join('\n'))
        .setFooter({ text: 'SKAW GROUP · MECHANIC DIVISION · PEOPLE OPERATIONS' })
        .setTimestamp(new Date(now));
    // This DM does not need to mention/ping the recipient. Discord's
    // allowed_mentions.parse only accepts "users", "roles", or "everyone";
    // user IDs belong in the separate users field, never inside parse.
    return member.send({ embeds: [embed], allowedMentions: { parse: [] } });
}

function currentStatus(member, mechanic, now) {
    if (!member) return 'Member tidak ditemukan';
    if (!memberHasRole(member, MECHANIC_DUTY.mechanicDivisionRoleId)) return 'Tidak aktif · bukan Mechanic Division';
    if (memberHasRole(member, MECHANIC_DUTY.absenceRoleId)) return 'Absence · monitoring dijeda';
    if (openDismissal(mechanic.pendingDismissal)) return 'Pending Dismissal Approval';
    const level = getWarningLevelFromMember(member);
    const baseline = Number(mechanic.monitoringSince) || Number(mechanic.mappedAt) || now;
    if (now - baseline >= MECHANIC_DUTY.reminderMs) return level ? 'Warning (' + level + '/3)' : 'Reminder · belum report';
    return level ? 'Warning (' + level + '/3) · monitoring berjalan' : 'Normal';
}

function dashboardEmbed(state, guild) {
    const now = Date.now();
    const records = Object.values(state.mechanics).sort((a, b) =>
        String(a.workshop).localeCompare(String(b.workshop), 'en', { numeric: true })
        || String(a.icName).localeCompare(String(b.icName), 'en', { sensitivity: 'base' }),
    );
    const active = records.filter(record => record.active).length;
    const pending = records.filter(record => openDismissal(record.pendingDismissal)).length;
    const lines = records.map(record => {
        const member = guild.members.cache.get(record.userId) || null;
        const warning = getWarningLevelFromMember(member);
        // Display elapsed time from the last valid report. The internal
        // monitoringSince baseline may reset after Absence/Warning changes.
        const elapsed = getMechanicDutyNoReportElapsed(record, now);
        return [
            '**' + safeName(record.icName) + '** · ' + safeName(record.workshop, 40) + ' — <@' + record.userId + '>',
            'Status: **' + safeName(currentStatus(member, record, now), 90) + '** · Warning: **' + (warning ? warning + '/3' : 'Bersih') + '**',
            'Last valid report: ' + formatWib(record.lastValidReportAt)
                + (memberHasRole(member, MECHANIC_DUTY.mechanicDivisionRoleId) && !memberHasRole(member, MECHANIC_DUTY.absenceRoleId)
                    ? ' · No report: ' + formatElapsed(elapsed) : ''),
        ].join('\n');
    });
    let description = [
        '**Status:** ' + (state.enabled ? '🟢 ENABLED' : '⚪ DISABLED'),
        '**Mapped Mechanics:** ' + records.length,
        '**Active Mechanics:** ' + active,
        '**Pending Dismissal:** ' + pending,
        '',
        ...(lines.length ? lines : ['Belum ada mekanik yang dihubungkan ke forum report.']),
    ].join('\n\n');
    if (description.length > 3900) {
        description = description.slice(0, 3850) + '\n\n… daftar dipotong. Gunakan /mechanic-duty list untuk seluruh mapping.';
    }
    return new EmbedBuilder()
        .setColor(state.enabled ? 0x2563eb : 0x747f8d)
        .setTitle('MECHANIC DUTY MONITORING')
        .setDescription(description)
        .setFooter({ text: 'Dashboard diperbarui otomatis · Asia/Jakarta' })
        .setTimestamp(new Date());
}

export async function refreshMechanicDutyDashboard(client, guild) {
    try {
        const state = await readState(client, guild.id);
        const channel = await managementChannel(guild);
        let message = state.dashboardMessageId
            ? await channel.messages.fetch(state.dashboardMessageId).catch(() => null)
            : null;
        if (message) {
            await message.edit({ embeds: [dashboardEmbed(state, guild)], allowedMentions: { parse: [] } });
        } else {
            message = await channel.send({ embeds: [dashboardEmbed(state, guild)], allowedMentions: { parse: [] } });
            await withGuildLock(guild.id, async () => {
                const latest = await readState(client, guild.id);
                latest.dashboardMessageId = String(message.id);
                await writeState(client, guild.id, latest);
            });
        }
        return { updated: true, messageId: message.id };
    } catch (error) {
        console.error('[Mechanic Duty] Dashboard update failed:', error?.message || error);
        return { updated: false, error: error?.message || String(error) };
    }
}

async function publishWarningLogWhenAutoLogsDisabled(client, guild, member, mechanic, level) {
    const autoConfig = await getEmployeeAutoRoleConfig(client, guild.id).catch(() => ({ enabled: false }));
    if (autoConfig.enabled) return;
    const profile = await getEmployeeDirectoryRecord(client, guild.id, member.id).catch(() => null);
    await sendEmployeeLog(client, guild, 'warning', {
        userId: member.id,
        displayName: member.displayName,
        position: profile?.currentPosition?.id || profile?.lastKnownPosition?.id || '',
        warn: level + '/3',
        reason: 'Tidak mengirim report duty sesuai periode monitoring Mechanic Division.',
        notes: 'Warning otomatis dari Mechanic Duty Monitoring. IC Name: ' + mechanic.icName + '. Workshop: ' + mechanic.workshop + '.',
        recordedBy: client.user?.id || '',
        automatic: true,
    });
}

async function assignWarning(client, guild, member, mechanic, level) {
    const newRoleId = MECHANIC_DUTY.warningRoleIds[level];
    const role = guild.roles.cache.get(newRoleId) || await guild.roles.fetch(newRoleId).catch(() => null);
    const botMember = guild.members.me || await guild.members.fetchMe().catch(() => null);
    if (!role) throw new Error('Role Warning (' + level + '/3) tidak ditemukan.');
    if (!botMember?.permissions?.has(PermissionFlagsBits.ManageRoles) || !role.editable || !member.manageable) {
        throw new Error('Bot belum memiliki izin/hierarki role untuk memberikan Warning (' + level + '/3).');
    }
    const oldWarningRoles = getWarningRoleIds(member).filter(id => id !== newRoleId);
    await member.roles.add(newRoleId, 'Mechanic Duty Monitoring: Warning ' + level + '/3');
    if (oldWarningRoles.length) {
        await member.roles.remove(oldWarningRoles, 'Mengganti role Warning ke tingkat ' + level + '/3');
    }
    const fresh = await guild.members.fetch(member.id).catch(() => member);
    await publishWarningLogWhenAutoLogsDisabled(client, guild, fresh, mechanic, level).catch(error => {
        console.error('[Mechanic Duty] Warning Employee Log failed:', error?.message || error);
    });
    return fresh;
}

async function createPendingDismissal(guild, mechanic, now) {
    if (openDismissal(mechanic.pendingDismissal)) {
        await ensureDismissalMessage(guild, mechanic);
        return false;
    }
    createDismissalRequest(mechanic, now);
    await managementNotice(
        guild,
        'MECHANIC DUTY · WARNING 3/3',
        '**' + safeName(mechanic.icName) + '** (<@' + mechanic.userId + '>) telah mencapai Warning (3/3).\n'
        + 'Workshop: **' + safeName(mechanic.workshop, 40) + '**\n'
        + 'Management diminta meninjau permintaan dismissal pada pesan persetujuan.',
        0xe67e22,
    ).catch(() => null);
    await ensureDismissalMessage(guild, mechanic);
    return true;
}

async function processMechanic(client, guild, mechanic, now, state) {
    const member = await guild.members.fetch(mechanic.userId).catch(() => null);
    if (!member) {
        mechanic.active = false;
        mechanic.lastStatus = 'Member tidak ditemukan';
        mechanic.lastStatusAt = now;
        return;
    }

    if (!memberHasRole(member, MECHANIC_DUTY.mechanicDivisionRoleId)) {
        mechanic.active = false;
        mechanic.absenceStartedAt = null;
        mechanic.lastStatus = 'Tidak aktif · bukan Mechanic Division';
        mechanic.lastStatusAt = now;
        if (mechanic.pendingDismissal?.status === 'pending') {
            mechanic.pendingDismissal.status = 'superseded';
            mechanic.pendingDismissal.decidedAt = now;
        }
        return;
    }

    mechanic.active = true;
    if (memberHasRole(member, MECHANIC_DUTY.absenceRoleId)) {
        if (!mechanic.absenceStartedAt) mechanic.absenceStartedAt = now;
        mechanic.lastStatus = 'Absence · monitoring dijeda';
        mechanic.lastStatusAt = now;
        if (mechanic.pendingDismissal?.status === 'pending') {
            mechanic.pendingDismissal.status = 'paused_absence';
            mechanic.pendingDismissal.decidedAt = now;
        }
        return;
    }

    if (mechanic.absenceStartedAt) {
        mechanic.absenceStartedAt = null;
        mechanic.monitoringSince = now;
        resetReminderDeliveryState(mechanic);
        mechanic.nextWarningAt = now + MECHANIC_DUTY.firstWarningMs;
        if (mechanic.pendingDismissal?.status === 'paused_absence') {
            mechanic.dismissalHistory.push({
                id: mechanic.pendingDismissal.id,
                status: 'superseded',
                createdAt: mechanic.pendingDismissal.createdAt,
                decidedAt: now,
                decidedBy: null,
                logRecordId: mechanic.pendingDismissal.logRecordId || null,
            });
            mechanic.pendingDismissal = null;
        }
    }

    const baseline = Number(mechanic.monitoringSince) || Number(mechanic.mappedAt) || now;
    const elapsed = Math.max(0, now - baseline);
    if (shouldAttemptMechanicDutyReminder(mechanic, now)) {
        // Persist the retry deadline before contacting Discord; a restart won't immediately spam DM.
        mechanic.lastReminderAttemptAt = now;
        mechanic.nextReminderAttemptAt = now + MECHANIC_DUTY.reminderDmRetryMs;
        mechanic.lastStatus = 'Reminder · belum report';
        mechanic.lastStatusAt = now;
        if (state) await writeState(client, guild.id, state);

        try {
            const deliveredMessage = await sendReminder(member, mechanic);

            // This line is emitted only after Discord confirms member.send().
            console.info('[Mechanic Duty] Reminder DM delivered:', {
                guildId: guild.id,
                userId: mechanic.userId,
                icName: mechanic.icName,
                workshop: mechanic.workshop,
                attempt: Math.max(0, Number(mechanic.dmFailureCount) || 0) + 1,
                messageId: deliveredMessage?.id || null,
                deliveredAt: new Date().toISOString(),
            });

            // Count it as delivered only after Discord confirms member.send().
            mechanic.lastReminderAt = now;
            mechanic.lastReminderAttemptAt = now;
            mechanic.nextReminderAttemptAt = null;
            mechanic.lastDmFailureNoticeAt = null;
            mechanic.dmFailureCount = 0;
            mechanic.lastError = '';

            // Posting to Management is independent: a channel failure must not imply a DM failure.
            try {
                await managementNotice(
                    guild,
                    'MECHANIC DUTY · REMINDER',
                    '**' + safeName(mechanic.icName) + '** (<@' + mechanic.userId + '>) belum mengirim report valid selama **'
                    + formatElapsed(elapsed) + '**.\nWorkshop: **' + safeName(mechanic.workshop, 40) + '**\nReminder DM berhasil dikirim.',
                    0xe6a23c,
                );
            } catch (noticeError) {
                console.warn('[Mechanic Duty] Reminder DM sent but Management notice failed:', {
                    guildId: guild.id,
                    userId: mechanic.userId,
                    error: noticeError?.message || String(noticeError),
                });
            }
        } catch (error) {
            const failedAt = Date.now();
            const failureReason = getMechanicDutyDmFailureReason(error);
            mechanic.dmFailureCount = Math.max(0, Number(mechanic.dmFailureCount) || 0) + 1;
            mechanic.lastError = 'DM gagal: ' + cleanText(failureReason, 240);
            mechanic.lastReminderAt = null;
            mechanic.lastReminderAttemptAt = failedAt;
            mechanic.nextReminderAttemptAt = failedAt + MECHANIC_DUTY.reminderDmRetryMs;
            mechanic.lastStatus = 'Reminder gagal · DM tidak terkirim';
            mechanic.lastStatusAt = failedAt;

            console.warn('[Mechanic Duty] Reminder DM delivery failed:', {
                guildId: guild.id,
                userId: mechanic.userId,
                icName: mechanic.icName,
                discordCode: error?.code ?? error?.rawError?.code ?? null,
                httpStatus: error?.status ?? error?.statusCode ?? null,
                attempt: mechanic.dmFailureCount,
                retryAt: new Date(mechanic.nextReminderAttemptAt).toISOString(),
                error: error?.message || String(error),
            });

            const shouldNotifyManagement = !mechanic.lastDmFailureNoticeAt
                || failedAt - Number(mechanic.lastDmFailureNoticeAt) >= MECHANIC_DUTY.reminderDmManagementNoticeMs;
            if (shouldNotifyManagement) {
                mechanic.lastDmFailureNoticeAt = failedAt;
                await managementNotice(
                    guild,
                    'MECHANIC DUTY · REMINDER',
                    '**' + safeName(mechanic.icName) + '** (<@' + mechanic.userId + '>) belum mengirim report valid selama **'
                    + formatElapsed(elapsed) + '**.\nWorkshop: **' + safeName(mechanic.workshop, 40) + '**\n'
                    + '**DM gagal dikirim:** ' + escapeMarkdown(cleanText(failureReason, 260)) + '\n'
                    + 'Bot akan mencoba kembali dalam **6 jam**. Management perlu ikut mengingatkan.',
                    0xe6a23c,
                ).catch(noticeError => {
                    console.warn('[Mechanic Duty] Could not publish reminder DM failure to Management:', {
                        guildId: guild.id,
                        userId: mechanic.userId,
                        error: noticeError?.message || String(noticeError),
                    });
                });
            }
        }
    }

    if (now >= Number(mechanic.nextWarningAt || baseline + MECHANIC_DUTY.firstWarningMs)) {
        const latestMember = await guild.members.fetch(member.id).catch(() => member);
        const currentLevel = getWarningLevelFromMember(latestMember);
        try {
            if (currentLevel >= 3) {
                await createPendingDismissal(guild, mechanic, now);
            } else {
                const nextLevel = currentLevel + 1;
                const fresh = await assignWarning(client, guild, latestMember, mechanic, nextLevel);
                mechanic.warningHistory.push({ level: nextLevel, at: now, reason: 'Tidak ada report valid selama periode monitoring.' });
                mechanic.warningHistory = mechanic.warningHistory.slice(-30);
                mechanic.lastStatus = 'Warning (' + nextLevel + '/3)';
                mechanic.lastStatusAt = now;
                mechanic.lastError = '';
                await managementNotice(
                    guild,
                    'MECHANIC DUTY · WARNING ' + nextLevel + '/3',
                    '**' + safeName(mechanic.icName) + '** (<@' + mechanic.userId + '>) mendapatkan Warning (' + nextLevel + '/3).\n'
                    + 'Workshop: **' + safeName(mechanic.workshop, 40) + '**\nTidak ada report valid selama **'
                    + formatElapsed(elapsed) + '**.',
                    0xe67e22,
                ).catch(() => null);
                if (nextLevel === 3) await createPendingDismissal(guild, mechanic, now);
                void fresh;
            }
            mechanic.nextWarningAt = now + MECHANIC_DUTY.warningStepMs;
        } catch (error) {
            mechanic.lastError = cleanText(error?.message || error, 280);
            mechanic.lastStatus = 'Warning tertunda · ' + mechanic.lastError;
            mechanic.lastStatusAt = now;
        }
    }

    if (mechanic.pendingDismissal?.status === 'pending' && !mechanic.pendingDismissal.messageId) {
        await ensureDismissalMessage(guild, mechanic).catch(error => {
            mechanic.lastError = cleanText(error?.message || error, 280);
        });
    }
}

export async function sendManualMechanicDutyReminderSweep(client, campaignId) {
    const id = cleanText(campaignId, 100);
    if (!id) throw new Error('Campaign ID wajib diisi untuk pengiriman reminder manual.');
    assertPersistentStorage(client);

    const totals = {
        guilds: 0,
        scanned: 0,
        eligible: 0,
        sent: 0,
        failed: 0,
        skipped: 0,
        alreadyProcessed: 0,
    };

    for (const guild of client.guilds.cache.values()) {
        const initial = await readState(client, guild.id);
        if (!initial.enabled) continue;
        totals.guilds += 1;

        await withGuildLock(guild.id, async () => {
            const state = await readState(client, guild.id);
            for (const mechanic of Object.values(state.mechanics)) {
                totals.scanned += 1;
                if (mechanic.manualReminderCampaignId === id) {
                    totals.alreadyProcessed += 1;
                    continue;
                }
                if (!mechanic.active) {
                    totals.skipped += 1;
                    continue;
                }

                const member = await guild.members.fetch(mechanic.userId).catch(() => null);
                if (!member
                    || !memberHasRole(member, MECHANIC_DUTY.mechanicDivisionRoleId)
                    || memberHasRole(member, MECHANIC_DUTY.absenceRoleId)) {
                    totals.skipped += 1;
                    continue;
                }

                const now = Date.now();
                const elapsed = getMechanicDutyNoReportElapsed(mechanic, now);
                if (elapsed < MECHANIC_DUTY.reminderMs) {
                    totals.skipped += 1;
                    continue;
                }

                totals.eligible += 1;

                // Persist the campaign claim before sending so a service restart cannot
                // cause the same one-time test campaign to DM this mechanic twice.
                mechanic.manualReminderCampaignId = id;
                mechanic.lastReminderAttemptAt = now;
                await writeState(client, guild.id, state);

                try {
                    const deliveredMessage = await sendReminder(member, mechanic);
                    const sentAt = Date.now();
                    mechanic.lastReminderAt = sentAt;
                    mechanic.lastReminderAttemptAt = sentAt;
                    mechanic.nextReminderAttemptAt = null;
                    mechanic.lastDmFailureNoticeAt = null;
                    mechanic.dmFailureCount = 0;
                    mechanic.lastError = '';
                    mechanic.lastStatus = 'Reminder · pengiriman manual berhasil';
                    mechanic.lastStatusAt = sentAt;
                    totals.sent += 1;

                    console.info('[Mechanic Duty] Manual reminder DM delivered:', {
                        campaignId: id,
                        guildId: guild.id,
                        userId: mechanic.userId,
                        icName: mechanic.icName,
                        workshop: mechanic.workshop,
                        messageId: deliveredMessage?.id || null,
                        deliveredAt: new Date(sentAt).toISOString(),
                    });

                    await writeState(client, guild.id, state);
                    await managementNotice(
                        guild,
                        'MECHANIC DUTY · MANUAL REMINDER',
                        '**' + safeName(mechanic.icName) + '** (<@' + mechanic.userId + '>) menerima DM reminder uji coba.\n'
                            + 'Workshop: **' + safeName(mechanic.workshop, 40) + '**\n'
                            + 'Tidak ada report valid selama **' + formatElapsed(elapsed) + '**.',
                        0xe6a23c,
                    ).catch(noticeError => {
                        console.warn('[Mechanic Duty] Manual reminder delivered but Management notice failed:', {
                            guildId: guild.id,
                            userId: mechanic.userId,
                            error: noticeError?.message || String(noticeError),
                        });
                    });
                } catch (error) {
                    const failedAt = Date.now();
                    const failureReason = getMechanicDutyDmFailureReason(error);
                    mechanic.lastReminderAt = null;
                    mechanic.lastReminderAttemptAt = failedAt;
                    mechanic.nextReminderAttemptAt = failedAt + MECHANIC_DUTY.reminderDmRetryMs;
                    mechanic.dmFailureCount = Math.max(0, Number(mechanic.dmFailureCount) || 0) + 1;
                    mechanic.lastError = 'DM gagal: ' + cleanText(failureReason, 240);
                    mechanic.lastStatus = 'Reminder gagal · DM tidak terkirim';
                    mechanic.lastStatusAt = failedAt;
                    totals.failed += 1;

                    console.warn('[Mechanic Duty] Manual reminder DM delivery failed:', {
                        campaignId: id,
                        guildId: guild.id,
                        userId: mechanic.userId,
                        icName: mechanic.icName,
                        discordCode: error?.code ?? error?.rawError?.code ?? null,
                        retryAt: new Date(mechanic.nextReminderAttemptAt).toISOString(),
                        error: error?.message || String(error),
                    });

                    await writeState(client, guild.id, state);
                    await managementNotice(
                        guild,
                        'MECHANIC DUTY · MANUAL REMINDER',
                        '**' + safeName(mechanic.icName) + '** (<@' + mechanic.userId + '>) belum menerima DM reminder uji coba.\n'
                            + '**Alasan:** ' + escapeMarkdown(cleanText(failureReason, 240))
                            + '\nBot akan mencoba kembali dalam **6 jam**.',
                        0xe6a23c,
                    ).catch(noticeError => {
                        console.warn('[Mechanic Duty] Could not publish manual reminder failure to Management:', {
                            guildId: guild.id,
                            userId: mechanic.userId,
                            error: noticeError?.message || String(noticeError),
                        });
                    });
                }
            }

            await writeState(client, guild.id, state);
        });

        // Refresh after releasing the guild lock: dashboard refresh may acquire
        // the same lock when it needs to persist a newly-created dashboard message.
        await refreshMechanicDutyDashboard(client, guild).catch(error => {
            console.warn('[Mechanic Duty] Could not refresh dashboard after manual reminder sweep:', error?.message || error);
        });
    }

    console.info('[Mechanic Duty] Manual reminder resend campaign completed:', { campaignId: id, ...totals });
    return totals;
}

export async function processMechanicDutyMonitoring(client) {
    if (!client?.db || client.db.isDegraded?.()) return { skipped: 'database-unavailable' };
    const totals = { guilds: 0, mechanics: 0, reminders: 0, warnings: 0, dismissalRequests: 0, errors: 0 };
    for (const guild of client.guilds.cache.values()) {
        try {
            const existing = await readState(client, guild.id);
            if (!existing.enabled) continue;
            totals.guilds++;
            const before = Object.fromEntries(Object.entries(existing.mechanics).map(([id, mechanic]) => [
                id,
                {
                    lastReminderAt: mechanic.lastReminderAt,
                    warningCount: mechanic.warningHistory.length,
                    pendingId: mechanic.pendingDismissal?.id || null,
                },
            ]));
            let updated;
            await withGuildLock(guild.id, async () => {
                updated = await readState(client, guild.id);
                for (const mechanic of Object.values(updated.mechanics)) {
                    try {
                        totals.mechanics++;
                        await processMechanic(client, guild, mechanic, Date.now(), updated);
                    } catch (error) {
                        totals.errors++;
                        mechanic.lastError = cleanText(error?.message || error, 280);
                        mechanic.lastStatus = 'Error · periksa konfigurasi bot';
                        mechanic.lastStatusAt = Date.now();
                        console.error('[Mechanic Duty] Monitoring failed for ' + mechanic.userId + ':', error?.stack || error);
                    }
                }
                await writeState(client, guild.id, updated);
            });
            for (const [userId, mechanic] of Object.entries(updated.mechanics)) {
                const old = before[userId] || {};
                if (mechanic.lastReminderAt && mechanic.lastReminderAt !== old.lastReminderAt) totals.reminders++;
                if (mechanic.warningHistory.length > (old.warningCount || 0)) totals.warnings++;
                if (mechanic.pendingDismissal?.id && mechanic.pendingDismissal.id !== old.pendingId) totals.dismissalRequests++;
                if (mechanic.pendingDismissal && openDismissal(mechanic.pendingDismissal)) {
                    await updateDismissalMessage(guild, mechanic);
                }
            }
            await refreshMechanicDutyDashboard(client, guild);
        } catch (error) {
            totals.errors++;
            console.error('[Mechanic Duty] Guild processing failed for ' + guild.id + ':', error?.stack || error);
        }
    }
    return totals;
}

export async function enableMechanicDuty(client, guild, actorId) {
    assertPersistentStorage(client);
    const forum = await client.channels.fetch(MECHANIC_DUTY.forumChannelId).catch(() => null);
    if (!forum || forum.type !== ChannelType.GuildForum) {
        throw new Error('Forum #ss-report-mechanic tidak ditemukan atau bukan channel Forum.');
    }
    const channel = await managementChannel(guild);
    const botMember = guild.members.me || await guild.members.fetchMe().catch(() => null);
    const required = PermissionFlagsBits.ViewChannel | PermissionFlagsBits.SendMessages | PermissionFlagsBits.EmbedLinks | PermissionFlagsBits.ReadMessageHistory;
    if (!channel.permissionsFor(botMember || client.user)?.has(required)) {
        throw new Error('Bot membutuhkan View Channel, Send Messages, Embed Links, dan Read Message History di #management-monitor.');
    }
    const forumPermissions = forum.permissionsFor(botMember || client.user);
    const forumRequired = PermissionFlagsBits.ViewChannel | PermissionFlagsBits.ReadMessageHistory;
    if (!forumPermissions?.has(forumRequired)) {
        throw new Error('Bot membutuhkan View Channel dan Read Message History di forum #ss-report-mechanic.');
    }
    if (!botMember?.permissions?.has(PermissionFlagsBits.ManageRoles)) {
        throw new Error('Bot membutuhkan permission Manage Roles untuk memberikan Warning dan menyelesaikan Dismissal.');
    }
    const logs = await getEmployeeLogsConfig(client, guild.id);
    const missingChannels = ['warning', 'dismissal'].filter(type => !logs.channels?.[type]);
    if (missingChannels.length) {
        throw new Error('Atur channel Employee Logs ' + missingChannels.join(' dan ') + ' melalui /epl panel → Settings → Channel Routing.');
    }
    const roleIds = [
        MECHANIC_DUTY.managementRoleId,
        MECHANIC_DUTY.workshopOwnerRoleId,
        MECHANIC_DUTY.mechanicDivisionRoleId,
        MECHANIC_DUTY.absenceRoleId,
        MECHANIC_DUTY.civilianRoleId,
        ...Object.values(MECHANIC_DUTY.warningRoleIds),
    ];
    const missingRoles = roleIds.filter(id => !guild.roles.cache.has(id));
    if (missingRoles.length) throw new Error('Role konfigurasi tidak ditemukan: ' + missingRoles.join(', '));
    const assignmentRoles = [
        ...Object.values(MECHANIC_DUTY.warningRoleIds).map(id => guild.roles.cache.get(id)),
        guild.roles.cache.get(MECHANIC_DUTY.civilianRoleId),
    ];
    if (assignmentRoles.some(role => !role?.editable)) {
        throw new Error('Ada role Warning/Civilian yang berada di atas role bot atau tidak bisa dikelola. Naikkan role bot di atas role tersebut sebelum mengaktifkan fitur.');
    }
    await withGuildLock(guild.id, async () => {
        const state = await readState(client, guild.id);
        state.enabled = true;
        await writeState(client, guild.id, state, actorId);
    });
    await refreshMechanicDutyDashboard(client, guild);
    return { enabled: true };
}

export async function disableMechanicDuty(client, guild, actorId) {
    await withGuildLock(guild.id, async () => {
        const state = await readState(client, guild.id);
        state.enabled = false;
        await writeState(client, guild.id, state, actorId);
    });
    await refreshMechanicDutyDashboard(client, guild);
    return { enabled: false };
}

export async function getMechanicDutyState(client, guildId) {
    return readState(client, guildId);
}

export async function mapMechanicDutyThread(client, guild, input) {
    assertPersistentStorage(client);
    const userId = validId(input?.mechanicUserId);
    const threadId = validId(input?.threadId);
    const icName = cleanText(input?.icName, 100);
    if (!userId || !threadId || !icName) throw new Error('Mechanic User, Thread ID, dan IC Name wajib valid.');
    const member = await guild.members.fetch(userId).catch(() => null);
    if (!member || !memberHasRole(member, MECHANIC_DUTY.mechanicDivisionRoleId)) {
        throw new Error('Anggota harus tersedia di server dan memiliki role Mechanic Division | SKAW.');
    }
    const thread = await client.channels.fetch(threadId).catch(() => null);
    if (!isForumThread(thread)) throw new Error('Thread harus berasal dari forum #ss-report-mechanic.');
    const now = Date.now();
    const current = await readState(client, guild.id);
    const existing = current.mechanics[userId];
    const sameThread = existing?.threadId === threadId;
    const mechanic = sameThread
        ? normalizeMechanicRecord(userId, { ...existing, icName, workshop: cleanText(input?.workshop, 40) || workshopFromTitle(thread.name) })
        : normalizeMechanicRecord(userId, {
            threadId,
            icName,
            workshop: cleanText(input?.workshop, 40) || workshopFromTitle(thread.name),
            mappedAt: now,
            monitoringSince: now,
            nextWarningAt: now + MECHANIC_DUTY.firstWarningMs,
        });
    mechanic.threadId = threadId;
    const latest = await findLatestValidReport(thread, mechanic);
    if (latest && (!mechanic.lastValidReportAt || latest.message.createdTimestamp > mechanic.lastValidReportAt)) {
        resetReportTimer(mechanic, latest, now);
    }
    await withGuildLock(guild.id, async () => {
        const state = await readState(client, guild.id);
        const collision = Object.values(state.mechanics).find(item => item.threadId === threadId && item.userId !== userId);
        if (collision) throw new Error('Thread sudah terhubung dengan mekanik lain: ' + collision.icName + '.');
        state.mechanics[userId] = mechanic;
        await writeState(client, guild.id, state, input?.actorId);
    });
    await refreshMechanicDutyDashboard(client, guild);
    return mechanic;
}

export async function unmapMechanicDutyThread(client, guild, mechanicUserId, actorId = null) {
    const userId = validId(mechanicUserId);
    if (!userId) throw new Error('Discord User ID mekanik tidak valid.');
    let removed = null;
    await withGuildLock(guild.id, async () => {
        const state = await readState(client, guild.id);
        removed = state.mechanics[userId] || null;
        if (!removed) throw new Error('Mekanik belum memiliki mapping forum.');
        if (removed.pendingDismissal?.status === 'pending') {
            removed.pendingDismissal.status = 'superseded';
            removed.pendingDismissal.decidedAt = Date.now();
        }
        delete state.mechanics[userId];
        await writeState(client, guild.id, state, actorId);
    });
    if (removed?.pendingDismissal?.messageId) {
        const channel = await managementChannel(guild).catch(() => null);
        const message = await channel?.messages?.fetch(removed.pendingDismissal.messageId).catch(() => null);
        await message?.edit({
            embeds: [dismissalEmbed(removed, { ...removed.pendingDismissal, status: 'superseded' })],
            components: [],
            allowedMentions: { parse: [] },
        }).catch(() => {});
    }
    await refreshMechanicDutyDashboard(client, guild);
    return removed;
}

async function saveValidReport(client, guild, message, mechanic, parsed) {
    let changed = false;
    let updated;
    await withGuildLock(guild.id, async () => {
        const state = await readState(client, guild.id);
        const stored = state.mechanics[mechanic.userId];
        if (!stored || stored.threadId !== String(message.channel.id)) return;
        const timestamp = Number(message.createdTimestamp) || Date.now();
        if (stored.lastValidReportAt && timestamp < stored.lastValidReportAt) return;
        if (stored.lastValidReportMessageId === String(message.id)
            && stored.lastValidReportAt === timestamp
            && stored.lastReportSubmitDate === parsed.fields.submitDate
            && stored.lastReportSubmitTime === parsed.fields.submitTime) return;
        resetReportTimer(stored, { message, parsed });
        if (stored.pendingDismissal?.status === 'pending' && timestamp > Number(stored.pendingDismissal.baselineAt || 0)) {
            stored.pendingDismissal.status = 'recovered';
            stored.pendingDismissal.decidedAt = Date.now();
            stored.pendingDismissal.recoveredMessageId = String(message.id);
        }
        stored.lastStatus = 'Normal · report valid diterima';
        stored.lastStatusAt = Date.now();
        updated = stored;
        await writeState(client, guild.id, state);
        changed = true;
    });
    if (changed) {
        if (updated?.pendingDismissal?.status === 'recovered') await updateDismissalMessage(guild, updated);
        await refreshMechanicDutyDashboard(client, guild);
        return { processed: true };
    }
    return { processed: false };
}

async function handleDutyMessage(message, client) {
    if (!message?.guild || !message.channel || message.author?.bot || !isForumThread(message.channel)) return { skipped: 'not-duty-thread' };
    const state = await readState(client, message.guild.id);
    const mechanic = Object.values(state.mechanics).find(item => item.threadId === String(message.channel.id));
    if (!mechanic) return { skipped: 'unmapped-thread' };
    const parsed = parseMechanicDutyReport(message.content, mechanic.icName);
    if (!parsed.valid) return { skipped: parsed.reason };
    if (!(await isAuthorizedReportSender(message, mechanic.userId))) return { skipped: 'unauthorized-sender' };
    return saveValidReport(client, message.guild, message, mechanic, parsed);
}

export async function handleMechanicDutyMessageCreate(message, client) {
    try {
        return await handleDutyMessage(message, client);
    } catch (error) {
        console.error('[Mechanic Duty] Message processing failed:', error?.stack || error);
        return { skipped: 'error', error: error?.message || String(error) };
    }
}

export async function handleMechanicDutyMessageUpdate(oldMessage, newMessage) {
    try {
        if (!newMessage?.guild || newMessage.author?.bot || !isForumThread(newMessage.channel)) return { skipped: 'not-duty-thread' };
        const state = await readState(newMessage.client, newMessage.guild.id);
        const mechanic = Object.values(state.mechanics).find(item => item.threadId === String(newMessage.channel.id));
        if (!mechanic) return { skipped: 'unmapped-thread' };
        const parsed = parseMechanicDutyReport(newMessage.content, mechanic.icName);
        if (parsed.valid && await isAuthorizedReportSender(newMessage, mechanic.userId)) {
            return saveValidReport(newMessage.client, newMessage.guild, newMessage, mechanic, parsed);
        }
        if (mechanic.lastValidReportMessageId === String(newMessage.id)) {
            return reconcileLatestReport(newMessage.client, newMessage.guild, mechanic);
        }
        return { skipped: parsed.reason || 'not-latest-report' };
    } catch (error) {
        console.error('[Mechanic Duty] Edited message processing failed:', error?.stack || error);
        return { skipped: 'error', error: error?.message || String(error) };
    }
}

async function reconcileLatestReport(client, guild, mechanic) {
    const thread = await client.channels.fetch(mechanic.threadId).catch(() => null);
    if (!thread) return { skipped: 'thread-not-found' };
    const latest = await findLatestValidReport(thread, mechanic);
    await withGuildLock(guild.id, async () => {
        const state = await readState(client, guild.id);
        const stored = state.mechanics[mechanic.userId];
        if (!stored) return;
        if (latest) {
            resetReportTimer(stored, latest);
            stored.lastStatus = 'Normal · report terakhir divalidasi ulang';
        } else {
            const now = Date.now();
            stored.lastValidReportAt = null;
            stored.lastValidReportMessageId = null;
            stored.lastReportSubmitDate = '';
            stored.lastReportSubmitTime = '';
            stored.lastReportSenderId = null;
            stored.monitoringSince = now;
            stored.nextWarningAt = now + MECHANIC_DUTY.firstWarningMs;
            resetReminderDeliveryState(stored);
            stored.lastStatus = 'Normal · report terakhir dihapus/tidak valid';
        }
        stored.lastStatusAt = Date.now();
        await writeState(client, guild.id, state);
    });
    await refreshMechanicDutyDashboard(client, guild);
    return { processed: true, rebuilt: Boolean(latest) };
}

export async function handleMechanicDutyMessageDelete(message) {
    try {
        if (!message?.guild || !message.channel || !isForumThread(message.channel)) return { skipped: 'not-duty-thread' };
        const state = await readState(message.client, message.guild.id);
        const mechanic = Object.values(state.mechanics).find(item =>
            item.threadId === String(message.channel.id) && item.lastValidReportMessageId === String(message.id),
        );
        if (!mechanic) return { skipped: 'not-latest-report' };
        return reconcileLatestReport(message.client, message.guild, mechanic);
    } catch (error) {
        console.error('[Mechanic Duty] Deleted message reconciliation failed:', error?.stack || error);
        return { skipped: 'error', error: error?.message || String(error) };
    }
}

export async function handleMechanicDutyMemberUpdate(oldMember, newMember, client = newMember?.client) {
    try {
        if (!client?.db || !newMember?.guild || !oldMember) return { skipped: 'missing-context' };
        let changed = false;
        let updated;
        await withGuildLock(newMember.guild.id, async () => {
            const state = await readState(client, newMember.guild.id);
            const mechanic = state.mechanics[String(newMember.id)];
            if (!mechanic) return;
            const oldDivision = memberHasRole(oldMember, MECHANIC_DUTY.mechanicDivisionRoleId);
            const newDivision = memberHasRole(newMember, MECHANIC_DUTY.mechanicDivisionRoleId);
            const oldAbsence = memberHasRole(oldMember, MECHANIC_DUTY.absenceRoleId);
            const newAbsence = memberHasRole(newMember, MECHANIC_DUTY.absenceRoleId);
            const oldWarnings = getWarningRoleIds(oldMember);
            const newWarnings = getWarningRoleIds(newMember);
            const warningStateChanged = [...oldWarnings].sort().join(',') !== [...newWarnings].sort().join(',');
            if (oldDivision === newDivision && oldAbsence === newAbsence && !warningStateChanged) return;
            const now = Date.now();

            if (!oldDivision && newDivision) {
                mechanic.active = true;
                mechanic.monitoringSince = now;
                resetReminderDeliveryState(mechanic);
                mechanic.nextWarningAt = now + MECHANIC_DUTY.firstWarningMs;
            } else if (oldDivision && !newDivision) {
                mechanic.active = false;
                mechanic.lastStatus = 'Tidak aktif · bukan Mechanic Division';
                if (mechanic.pendingDismissal?.status === 'pending') {
                    mechanic.pendingDismissal.status = 'superseded';
                    mechanic.pendingDismissal.decidedAt = now;
                }
            }

            if (!oldAbsence && newAbsence) {
                mechanic.absenceStartedAt = now;
                if (mechanic.pendingDismissal?.status === 'pending') {
                    mechanic.pendingDismissal.status = 'paused_absence';
                    mechanic.pendingDismissal.decidedAt = now;
                }
            } else if (oldAbsence && !newAbsence) {
                mechanic.absenceStartedAt = null;
                mechanic.monitoringSince = now;
                resetReminderDeliveryState(mechanic);
                mechanic.nextWarningAt = now + MECHANIC_DUTY.firstWarningMs;
                if (mechanic.pendingDismissal?.status === 'paused_absence') {
                    mechanic.dismissalHistory.push({
                        id: mechanic.pendingDismissal.id,
                        status: 'superseded',
                        createdAt: mechanic.pendingDismissal.createdAt,
                        decidedAt: now,
                        decidedBy: null,
                        logRecordId: mechanic.pendingDismissal.logRecordId || null,
                    });
                    mechanic.pendingDismissal = null;
                }
            }

            if (oldWarnings.length && !newWarnings.length) {
                mechanic.monitoringSince = now;
                resetReminderDeliveryState(mechanic);
                mechanic.nextWarningAt = now + MECHANIC_DUTY.firstWarningMs;
                if (mechanic.pendingDismissal?.status === 'pending') {
                    mechanic.pendingDismissal.status = 'warning_cleared';
                    mechanic.pendingDismissal.decidedAt = now;
                }
            }

            mechanic.lastStatusAt = now;
            updated = mechanic;
            await writeState(client, newMember.guild.id, state);
            changed = true;
        });
        if (changed) {
            if (updated?.pendingDismissal && ['superseded', 'paused_absence', 'warning_cleared'].includes(updated.pendingDismissal.status)) {
                await updateDismissalMessage(newMember.guild, updated);
            }
            await refreshMechanicDutyDashboard(client, newMember.guild);
        }
        return { processed: changed };
    } catch (error) {
        console.error('[Mechanic Duty] Member role update failed:', error?.stack || error);
        return { skipped: 'error', error: error?.message || String(error) };
    }
}

function hasManagementRole(member) {
    return memberHasRole(member, MECHANIC_DUTY.managementRoleId);
}

async function validateDismissal(client, guild, member, mechanic, request) {
    if (!member) throw new Error('Mekanik tidak ditemukan di server.');
    if (!memberHasRole(member, MECHANIC_DUTY.mechanicDivisionRoleId)) {
        throw new Error('Mekanik sudah tidak memiliki role Mechanic Division; dismissal dibatalkan.');
    }
    if (memberHasRole(member, MECHANIC_DUTY.absenceRoleId)) {
        throw new Error('Mekanik sedang memiliki role Absence; dismissal tidak dapat diproses.');
    }
    if (!memberHasRole(member, MECHANIC_DUTY.warningRoleIds[3])) {
        throw new Error('Role Warning (3/3) sudah tidak ada; permintaan dismissal tidak berlaku.');
    }
    if (Number(mechanic.lastValidReportAt || 0) > Number(request.createdAt || 0)) {
        throw new Error('Mekanik sudah mengirim report valid setelah permintaan dibuat; dismissal dibatalkan.');
    }
    const botMember = guild.members.me || await guild.members.fetchMe().catch(() => null);
    const civilian = guild.roles.cache.get(MECHANIC_DUTY.civilianRoleId)
        || await guild.roles.fetch(MECHANIC_DUTY.civilianRoleId).catch(() => null);
    if (!civilian) throw new Error('Role Civilian | SKAW tidak ditemukan.');
    if (!botMember?.permissions?.has(PermissionFlagsBits.ManageRoles) || !civilian.editable || !member.manageable) {
        throw new Error('Bot belum memiliki izin Manage Roles atau hierarki role yang cukup.');
    }
    const unmanageable = member.roles.cache.filter(role =>
        role.id !== guild.id && role.id !== MECHANIC_DUTY.civilianRoleId && !role.editable,
    );
    if (unmanageable.size) {
        const names = [...unmanageable.values()].map(role => role.name).slice(0, 5).join(', ');
        throw new Error('Bot tidak bisa melepas role: ' + names + '. Periksa hierarki role bot.');
    }
}

async function completeDismissal(client, guild, member, mechanic, request, actorId, state) {
    const logs = await getEmployeeLogsConfig(client, guild.id);
    if (!logs.channels?.dismissal) {
        throw new Error('Channel Employee Dismissal belum diatur melalui /epl panel → Settings → Channel Routing.');
    }

    if (!request.logRecordId) {
        request.logRecordId = createEmployeeLogRecordId(new Date());
        request.status = 'processing';
        await writeState(client, guild.id, state, actorId);
    }

    let record = await getEmployeeLogRecord(client, guild.id, request.logRecordId).catch(() => null);
    if (!record) {
        const profile = await getEmployeeDirectoryRecord(client, guild.id, mechanic.userId).catch(() => null);
        const position = profile?.currentPosition?.id || profile?.lastKnownPosition?.id || '';
        await sendEmployeeLog(client, guild, 'dismissal', {
            recordId: request.logRecordId,
            userId: mechanic.userId,
            displayName: member.displayName,
            position,
            reason: 'Tidak mengirim report duty hingga mencapai Warning (3/3) pada Mechanic Duty Monitoring.',
            notes: 'Dismissal disetujui oleh Management (<@' + actorId + '>). Workshop: ' + mechanic.workshop
                + '. IC Name: ' + mechanic.icName + '. Request ID: ' + request.id + '.',
            recordedBy: actorId,
            automatic: false,
        });
        record = await getEmployeeLogRecord(client, guild.id, request.logRecordId).catch(() => null);
    }
    if (!record || record.type !== 'dismissal' || String(record.data?.userId) !== String(mechanic.userId)) {
        throw new Error('Employee Dismissal Log belum tersimpan dengan benar. Role belum dicopot.');
    }

    let profile = await getEmployeeDirectoryRecord(client, guild.id, mechanic.userId).catch(() => null);
    if (profile?.status !== 'former') {
        await upsertEmployeeDirectoryFromLog(client, guild, record);
        profile = await getEmployeeDirectoryRecord(client, guild.id, mechanic.userId).catch(() => null);
    }
    if (profile?.status !== 'former') {
        throw new Error('Employee Directory belum menjadi former. Role belum dicopot agar arsip tidak hilang.');
    }

    const currentIds = [...member.roles.cache.keys()].filter(id => id !== guild.id);
    if (currentIds.length !== 1 || currentIds[0] !== MECHANIC_DUTY.civilianRoleId) {
        await member.roles.set(
            [MECHANIC_DUTY.civilianRoleId],
            'SKAW dismissal approved by Management. Keep Civilian | SKAW only. Employee Log: ' + request.logRecordId,
        );
    }
    return { logRecordId: request.logRecordId };
}

async function approveDismissal(client, guild, userId, requestId, actorId) {
    return withGuildLock(guild.id, async () => {
        const state = await readState(client, guild.id);
        const mechanic = state.mechanics[userId];
        const request = mechanic?.pendingDismissal;
        if (!mechanic || !request || request.id !== requestId) {
            throw new Error('Permintaan dismissal tidak ditemukan atau sudah diganti.');
        }
        if (!state.enabled) throw new Error('Mechanic Duty sedang nonaktif. Aktifkan kembali untuk memproses permintaan.');
        if (!['pending', 'processing'].includes(request.status)) {
            if (request.status === 'accepted') return { accepted: true, mechanic };
            throw new Error('Permintaan sudah tidak pending (' + request.status + ').');
        }

        const member = await guild.members.fetch(userId).catch(() => null);
        const existingRecord = request.logRecordId
            ? await getEmployeeLogRecord(client, guild.id, request.logRecordId).catch(() => null)
            : null;
        if (!existingRecord) {
            const thread = await resolveThread(client, mechanic.threadId);
            const latestReport = await findLatestValidReport(thread, mechanic);
            if (latestReport && latestReport.message.createdTimestamp > Number(request.createdAt || 0)) {
                resetReportTimer(mechanic, latestReport);
                request.status = 'recovered';
                request.decidedAt = Date.now();
                request.recoveredMessageId = String(latestReport.message.id);
                await writeState(client, guild.id, state);
                throw new Error('Ada report valid baru setelah permintaan dismissal dibuat. Permintaan ditutup dan monitoring di-reset.');
            }
            await validateDismissal(client, guild, member, mechanic, request);
        } else if (!member) {
            throw new Error('Mekanik tidak ditemukan di server.');
        }

        request.status = 'processing';
        request.approvedBy = actorId;
        request.lastError = null;
        await writeState(client, guild.id, state, actorId);

        try {
            const result = await completeDismissal(client, guild, member, mechanic, request, actorId, state);
            request.status = 'accepted';
            request.approvedBy = actorId;
            request.decidedAt = Date.now();
            request.logRecordId = result.logRecordId;
            mechanic.active = false;
            mechanic.lastStatus = 'Dismissed · Civilian | SKAW';
            mechanic.lastStatusAt = Date.now();
            await writeState(client, guild.id, state, actorId);
            return { accepted: true, mechanic };
        } catch (error) {
            request.status = 'pending';
            request.lastError = cleanText(error?.message || error, 280);
            await writeState(client, guild.id, state, actorId).catch(() => {});
            throw error;
        }
    });
}

async function rejectDismissal(client, guild, userId, requestId, actorId) {
    return withGuildLock(guild.id, async () => {
        const state = await readState(client, guild.id);
        const mechanic = state.mechanics[userId];
        const request = mechanic?.pendingDismissal;
        if (!mechanic || !request || request.id !== requestId || request.status !== 'pending') {
            throw new Error('Permintaan dismissal tidak ditemukan atau sudah tidak pending.');
        }
        if (request.logRecordId) {
            throw new Error('Employee Dismissal Log sudah diterbitkan. Gunakan Accept untuk menyelesaikan role cleanup; permintaan tidak bisa ditolak setelah log resmi terbit.');
        }
        const now = Date.now();
        request.status = 'rejected';
        request.rejectedBy = actorId;
        request.decidedAt = now;
        mechanic.monitoringSince = now;
        resetReminderDeliveryState(mechanic);
        mechanic.nextWarningAt = now + MECHANIC_DUTY.firstWarningMs;
        mechanic.lastStatus = 'Dismissal ditolak Management · monitoring dilanjutkan';
        mechanic.lastStatusAt = now;
        await writeState(client, guild.id, state, actorId);
        return mechanic;
    });
}

export function isMechanicDutyInteraction(interaction) {
    return Boolean(interaction?.isButton?.() && /^skaw_md_(accept|reject):/.test(String(interaction.customId || '')));
}

export async function handleMechanicDutyInteraction(interaction, client = interaction.client) {
    if (!isMechanicDutyInteraction(interaction)) return false;
    if (!interaction.inGuild?.() || !hasManagementRole(interaction.member)) {
        const payload = {
            content: 'Hanya role Management Company | SKAW yang bisa memproses permintaan ini.',
            flags: MessageFlags.Ephemeral,
            allowedMentions: { parse: [] },
        };
        if (interaction.deferred || interaction.replied) return interaction.followUp(payload);
        return interaction.reply(payload);
    }

    const parts = String(interaction.customId).split(':');
    const action = parts[0] === 'skaw_md_accept' ? 'accept' : 'reject';
    const userId = validId(parts[1]);
    const requestId = cleanText(parts[2], 24);
    if (!userId || !requestId) {
        return interaction.reply({ content: 'Data permintaan dismissal tidak valid.', flags: MessageFlags.Ephemeral });
    }

    await interaction.deferReply({ flags: MessageFlags.Ephemeral });
    try {
        if (action === 'accept') {
            await approveDismissal(client, interaction.guild, userId, requestId, interaction.user.id);
            const state = await readState(client, interaction.guildId);
            const mechanic = state.mechanics[userId];
            if (mechanic) await updateDismissalMessage(interaction.guild, mechanic);
            await refreshMechanicDutyDashboard(client, interaction.guild);
            return interaction.editReply({
                content: '✅ Dismissal berhasil diproses. Employee Dismissal Log sudah diterbitkan dan hanya role Civilian | SKAW yang tersisa.',
            });
        }
        const mechanic = await rejectDismissal(client, interaction.guild, userId, requestId, interaction.user.id);
        await updateDismissalMessage(interaction.guild, mechanic);
        await refreshMechanicDutyDashboard(client, interaction.guild);
        return interaction.editReply({ content: 'Permintaan dismissal ditolak. Mekanik tidak dikeluarkan dan monitoring dimulai kembali.' });
    } catch (error) {
        const message = cleanText(error?.message || error, 900);
        const state = await readState(client, interaction.guildId).catch(() => null);
        const mechanic = state?.mechanics?.[userId];
        if (mechanic) await updateDismissalMessage(interaction.guild, mechanic);
        await refreshMechanicDutyDashboard(client, interaction.guild);
        return interaction.editReply({ content: '❌ ' + message });
    }
}

export async function buildMechanicDutyList(client, guildId) {
    const state = await readState(client, guildId);
    return Object.values(state.mechanics).sort((a, b) =>
        String(a.workshop).localeCompare(String(b.workshop), 'en', { numeric: true })
        || String(a.icName).localeCompare(String(b.icName), 'en', { sensitivity: 'base' }),
    );
}

export async function handleMechanicDutyMemberLeave(guild, userId, client = guild?.client) {
    if (!client?.db || !guild || !validId(userId)) return;
    await withGuildLock(guild.id, async () => {
        const state = await readState(client, guild.id);
        const mechanic = state.mechanics[String(userId)];
        if (!mechanic) return;
        mechanic.active = false;
        mechanic.lastStatus = 'Member keluar dari server';
        mechanic.lastStatusAt = Date.now();
        if (mechanic.pendingDismissal?.status === 'pending') {
            mechanic.pendingDismissal.status = 'superseded';
            mechanic.pendingDismissal.decidedAt = Date.now();
        }
        await writeState(client, guild.id, state);
    });
}
