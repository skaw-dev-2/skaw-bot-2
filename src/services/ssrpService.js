import { randomUUID } from 'node:crypto';
import {
    ActionRowBuilder, ButtonBuilder, ButtonStyle, ChannelType, EmbedBuilder, PermissionFlagsBits,
    MessageFlags, ModalBuilder, StringSelectMenuBuilder, TextInputBuilder,
    TextInputStyle, escapeMarkdown,
} from 'discord.js';
import { logger } from '../utils/logger.js';

export const SSRP = Object.freeze({
    timezone: 'Asia/Jakarta',
    scheduleChannelId: '1415683744844742666',
    forumChannelId: '1436220402081726474',
    managementMonitorChannelId: '1568057642231009280',
    managementRoleId: '1414623053471547474',
    ownerRoleId: '1414931419050020985',
    companyStaffRoleId: '1564660065783390371',
    mechanicRoleId: '1414623229288513586',
    color: 0x1A9EF3,
    key: guildId => 'temp:skaw:ssrp:' + String(guildId) + ':v1',
});

const DAYS = Object.freeze({ 0: 'Minggu', 1: 'Senin', 2: 'Selasa', 3: 'Rabu', 4: 'Kamis', 5: 'Jumat', 6: 'Sabtu' });
const DAY_ALIASES = Object.freeze({
    senin: 1, monday: 1, mon: 1, selasa: 2, tuesday: 2, tue: 2,
    rabu: 3, wednesday: 3, wed: 3, kamis: 4, thursday: 4, thu: 4,
    jumat: 5, friday: 5, fri: 5, sabtu: 6, saturday: 6, sat: 6,
    minggu: 0, sunday: 0, sun: 0,
});
const DAY_ORDER = [1, 2, 3, 4, 5, 6, 0];
const ID_RE = /^\d{17,20}$/;
export function parseSsrpWorkshopNumber(value) {
    const raw = String(value ?? '').trim();
    if (!/^[0-9]{1,4}$/.test(raw)) {
        throw new Error('Nomor workshop harus berupa angka 0–9999.');
    }
    const number = Number(raw);
    if (!Number.isInteger(number) || number < 0 || number > 9999) {
        throw new Error('Nomor workshop harus berupa angka 0–9999.');
    }
    return number;
}

function compareWorkshopsByNumber(a, b) {
    return Number(a.number) - Number(b.number)
        || String(a.id || '').localeCompare(String(b.id || ''));
}

const locks = new Map();
const publishLocks = new Map();
const running = new Set();
const startupRosterSynced = new Set();

const SEED = [
    { id: 'ws-1', number: 1, code: 'WS 1', name: 'StreetKing AutoWorks 1', location: 'Montgomery', roleId: '1436228415492456448', forumUrl: 'https://forum.lunarpride.net/topic/53005-id2-workshop-streetking-auto-works-hugo_francisco/', schedule: { 1: ['1523372605891936265', '683855432199962757'], 4: ['683855432199962757'], 6: ['1523372605891936265'] } },
    { id: 'ws-2', number: 2, code: 'WS 2', name: 'StreetKing AutoWorks 2', location: 'Pom Idlewood', roleId: '1436228814949715998', forumUrl: 'https://forum.lunarpride.net/topic/53473-id0-workshop-streetking-autoworks-2-hugo_francisco/', schedule: { 1: ['1191960097103028297'], 4: ['1270872736419549214'], 6: ['1187642554355822665'] } },
    { id: 'ws-3', number: 3, code: 'WS 3', name: 'StreetKing AutoWorks 3', location: 'Flint County', roleId: '1436228874823405589', forumUrl: 'https://forum.lunarpride.net/topic/50243-id3-workshop-streetking-autoworks-3-castillo_depablo/', schedule: { 1: ['1510858442892513330'], 4: ['1481650245409701889'], 6: ['1298202508652445732'] } },
    { id: 'ws-5', number: 5, code: 'WS 5', name: 'StreetKing AutoWorks 9', location: 'Gracia', roleId: '1440548885855600681', forumUrl: 'https://forum.lunarpride.net/topic/52363-id8-workshop-mont-x-skaw-autoworks-9-asep_dian/', schedule: { 1: ['963807688368721983'], 4: ['1240984462976876610'], 6: ['919884784598142977'] } },
    { id: 'ws-6', number: 6, code: 'WS 6', name: 'StreetKing AutoWorks 6', location: 'Palomino', roleId: '1479735429266931883', forumUrl: 'https://forum.lunarpride.net/topic/51105-id10-workshop-streetking-autoworks-6-hari_parker/#comment-337783', schedule: { 1: ['902597042633846786'], 4: ['1218857229697024040'], 6: ['1030390479147257856'] } },
    { id: 'ws-7', number: 7, code: 'WS 7', name: 'SKAW 7 X Florenmishima', location: 'Fort Carson', roleId: '1522080501383565484', forumUrl: 'https://forum.lunarpride.net/topic/50775-id22-workshop-skaw-7-x-florenmishima-alena-florenzia/', schedule: { 1: ['1413252819418349720'], 4: ['1216674071899668480'], 6: ['957851777074614273'] } },
    { id: 'ws-8', number: 8, code: 'WS 8', name: 'StreetKing AutoWorks 8', location: 'Dragon Lot', roleId: '1564094273387888691', forumUrl: 'https://forum.lunarpride.net/topic/53729-id14-workshop-streetking-autoworks-8-donz_emanuel/', schedule: { 1: ['922712715728916551'], 4: ['1002875243234328577'], 6: ['1168692529751920712'] } },
];

function clean(value, max = 300) {
    return String(value ?? '').replace(/[\r\n\t]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max);
}
function safe(value, max = 100) { return escapeMarkdown(clean(value, max)) || 'Belum diatur'; }
function validId(value) {
    const id = String(value || '').replace(/[<@!&#>]/g, '').trim();
    return ID_RE.test(id) ? id : '';
}
function hasRole(member, roleId) {
    return Boolean(member?.roles?.cache?.has?.(roleId)
        || (Array.isArray(member?.roles) && member.roles.includes(roleId)));
}
function missingSsrpRoleLabels(member, workshopRoleId) {
    const missing = [];
    if (!hasRole(member, SSRP.companyStaffRoleId)) missing.push('Company Staff | SKAW');
    if (!hasRole(member, SSRP.mechanicRoleId)) missing.push('Mechanic Division | SKAW');
    if (!hasRole(member, String(workshopRoleId || ''))) missing.push('Role Workshop');
    return missing;
}

export function isEligibleSsrpMember(member, workshopRoleId) {
    return Boolean(member && !member.user?.bot
        && hasRole(member, SSRP.companyStaffRoleId)
        && hasRole(member, SSRP.mechanicRoleId)
        && hasRole(member, String(workshopRoleId || '')));
}
function isManagement(member) { return hasRole(member, SSRP.managementRoleId); }
function isReviewer(member) { return isManagement(member) || hasRole(member, SSRP.ownerRoleId); }
export function isValidLunarPrideUrl(value) {
    try {
        const url = new URL(String(value || '').trim());
        return url.protocol === 'https:' && url.hostname.toLowerCase() === 'forum.lunarpride.net'
            && /^\/topic\/\d+(?:-|\/|$)/i.test(url.pathname);
    } catch { return false; }
}

function defaultState() {
    const now = new Date().toISOString();
    return {
        schemaVersion: 1, enabled: false,
        scheduleChannelId: SSRP.scheduleChannelId, forumChannelId: SSRP.forumChannelId,
        reminders: { startMinute: 900, intervalMinutes: 180 },
        workshops: SEED.map(item => ({
            ...item, threadId: null, active: true, memberIds: [], needsReview: [],
            createdAt: now, updatedAt: now,
            schedule: Object.fromEntries(Object.entries(item.schedule).map(([day, ids]) => [day, [...ids]])),
        })),
        submissions: [], reminderAttempts: {}, reminderHistory: [],
        scheduleMessageId: null, scheduleMessageIds: [], scheduleDesignVersion: 0, rosterAllocationVersion: 0, scheduleNeedsPublish: false, lastAnnouncementWeekKey: null, lastMemberSyncAt: null,
        updatedAt: now, updatedBy: null,
    };
}
function normalizeWorkshop(input = {}) {
    const schedule = {};
    for (const [rawDay, rawIds] of Object.entries(input.schedule || {})) {
        const day = Number(rawDay);
        if (!Object.prototype.hasOwnProperty.call(DAYS, day) || !Array.isArray(rawIds)) continue;
        const ids = [...new Set(rawIds.map(validId).filter(Boolean))];
        if (ids.length) schedule[String(day)] = ids;
    }
    const hasExplicitNumber = input.number !== null && input.number !== undefined
        && String(input.number).trim() !== '';
    const parsedNumber = hasExplicitNumber ? Number(input.number) : Number.NaN;
    const codeNumber = String(input.code || '').match(/^ *WS *#? *([0-9]+) *$/i);
    const number = Number.isInteger(parsedNumber) && parsedNumber >= 0 && parsedNumber <= 9999
        ? parsedNumber
        : (codeNumber ? Number(codeNumber[1]) : 1);
    return {
        id: clean(input.id, 64), number, code: 'WS ' + number,
        name: clean(input.name, 100) || 'Workshop', location: clean(input.location, 100) || 'Belum ditentukan',
        roleId: validId(input.roleId), forumUrl: isValidLunarPrideUrl(input.forumUrl) ? String(input.forumUrl) : '',
        threadId: validId(input.threadId) || null, active: input.active !== false, schedule,
        scheduleManaged: input.scheduleManaged !== false, rosterEmptyNotifiedAt: Number(input.rosterEmptyNotifiedAt) || null,
        memberIds: [...new Set((Array.isArray(input.memberIds) ? input.memberIds : []).map(validId).filter(Boolean))],
        needsReview: Array.isArray(input.needsReview) ? input.needsReview.slice(-100) : [],
        createdAt: input.createdAt || new Date().toISOString(), updatedAt: input.updatedAt || null,
    };
}
function normalizeState(raw) {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return defaultState();
    const base = defaultState();
    const workshops = Array.isArray(raw.workshops) && raw.workshops.length
        ? raw.workshops.map(normalizeWorkshop).filter(item => item.id) : base.workshops;

    // Fix the previously auto-numbered WS 9 entry that was created for AutoWorks 0.
    // The migration is intentionally exact and will not change other AutoWorks names.
    const legacyZeroWorkshop = workshops.find(item =>
        /^StreetKing +AutoWorks +0$/i.test(String(item.name || '').trim())
        && item.number !== 0);
    if (legacyZeroWorkshop && !workshops.some(item =>
        item.id !== legacyZeroWorkshop.id && item.number === 0)) {
        legacyZeroWorkshop.number = 0;
        legacyZeroWorkshop.code = 'WS 0';
    }
    workshops.sort(compareWorkshopsByNumber);
    return {
        ...base, ...raw, schemaVersion: 1, enabled: raw.enabled === true,
        scheduleChannelId: validId(raw.scheduleChannelId) || SSRP.scheduleChannelId,
        forumChannelId: validId(raw.forumChannelId) || SSRP.forumChannelId,
        reminders: {
            startMinute: Math.min(1439, Math.max(0, Number(raw.reminders?.startMinute ?? 900))),
            intervalMinutes: Math.min(720, Math.max(15, Number(raw.reminders?.intervalMinutes ?? 180))),
        },
        workshops, submissions: Array.isArray(raw.submissions) ? raw.submissions : [],
        reminderAttempts: raw.reminderAttempts && typeof raw.reminderAttempts === 'object' ? raw.reminderAttempts : {},
        reminderHistory: Array.isArray(raw.reminderHistory) ? raw.reminderHistory.slice(-2000) : [],
        scheduleMessageId: validId(raw.scheduleMessageId)
            || (Array.isArray(raw.scheduleMessageIds) ? raw.scheduleMessageIds.map(validId).find(Boolean) : null)
            || null,
        scheduleMessageIds: [...new Set([
            ...(Array.isArray(raw.scheduleMessageIds) ? raw.scheduleMessageIds.map(validId) : []),
            validId(raw.scheduleMessageId),
        ].filter(Boolean))],
        scheduleDesignVersion: Math.max(0, Number(raw.scheduleDesignVersion) || 0),
        rosterAllocationVersion: Math.max(0, Number(raw.rosterAllocationVersion) || 0),
        scheduleNeedsPublish: raw.scheduleNeedsPublish === true,
        lastAnnouncementWeekKey: clean(raw.lastAnnouncementWeekKey, 20) || null,
        lastMemberSyncAt: Number(raw.lastMemberSyncAt) || null,
        updatedAt: raw.updatedAt || null, updatedBy: validId(raw.updatedBy) || null,
    };
}
async function assertStorage(client) {
    if (!client?.db || typeof client.db.get !== 'function' || typeof client.db.set !== 'function') {
        throw new Error('Database SSRP belum tersedia.');
    }
}
async function withLock(guildId, callback) {
    const key = String(guildId);
    const previous = locks.get(key) || Promise.resolve();
    let release;
    const gate = new Promise(resolve => { release = resolve; });
    const tail = previous.catch(() => {}).then(() => gate);
    locks.set(key, tail);
    await previous.catch(() => {});
    try { return await callback(); }
    finally {
        release();
        if (locks.get(key) === tail) locks.delete(key);
    }
}
async function readState(client, guildId) {
    await assertStorage(client);
    return normalizeState(await client.db.get(SSRP.key(guildId), defaultState()));
}
async function writeState(client, guildId, state, actorId = null) {
    await assertStorage(client);
    if (Array.isArray(state.workshops)) {
        state.workshops.sort(compareWorkshopsByNumber);
        for (const workshop of state.workshops) workshop.code = 'WS ' + workshop.number;
    }
    state.updatedAt = new Date().toISOString();
    state.updatedBy = validId(actorId) || state.updatedBy || null;
    const saved = await client.db.set(SSRP.key(guildId), state);
    if (saved === false) throw new Error('Gagal menyimpan data SSRP ke database.');
    return state;
}
export async function getSsrpState(client, guildId) { return readState(client, guildId); }

export function parseSsrpScheduleInput(value) {
    const result = {};
    const source = String(value || '').trim();
    if (!source) return result;
    for (const entry of source.split(/[;\n]+/).map(item => item.trim()).filter(Boolean)) {
        const separator = entry.indexOf(':');
        if (separator < 1) throw new Error('Format jadwal tidak valid. Contoh: Senin: ID, Kamis: ID.');
        const dayName = entry.slice(0, separator).trim().toLowerCase();
        const day = DAY_ALIASES[dayName];
        if (day === undefined) throw new Error('Nama hari tidak dikenali: ' + entry.slice(0, separator));
        const ids = [...new Set((entry.slice(separator + 1).match(/\d{17,20}/g) || []).map(validId).filter(Boolean))];
        if (!ids.length) throw new Error('Masukkan minimal satu ID/mention untuk ' + DAYS[day] + '.');
        result[String(day)] = ids;
    }
    return result;
}
export function getSsrpReminderMinutes(settings = {}) {
    const start = Math.min(1439, Math.max(0, Number(settings.startMinute ?? 900)));
    const interval = Math.min(720, Math.max(15, Number(settings.intervalMinutes ?? 180)));
    const result = [];
    for (let minute = start; minute < 1440 && result.length < 24; minute += interval) result.push(minute);
    return result;
}
export function getSsrpWeekInfo(date = new Date()) {
    const parts = new Intl.DateTimeFormat('en-US', {
        timeZone: SSRP.timezone, year: 'numeric', month: '2-digit', day: '2-digit',
        weekday: 'short', hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
    }).formatToParts(date).reduce((out, part) => {
        if (part.type !== 'literal') out[part.type] = part.value;
        return out;
    }, {});
    const year = Number(parts.year), month = Number(parts.month), day = Number(parts.day);
    const weekday = ({ Sun: 0, Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6 })[parts.weekday] ?? 0;
    const utcDate = new Date(Date.UTC(year, month - 1, day));
    const monday = new Date(utcDate.getTime() - ((weekday + 6) % 7) * 86400000);
    const sunday = new Date(monday.getTime() + 6 * 86400000);
    const first = new Date(Date.UTC(year, month - 1, 1));
    const weekOfMonth = Math.floor((day - 1 + ((first.getUTCDay() + 6) % 7)) / 7) + 1;
    const monthName = new Intl.DateTimeFormat('id-ID', { month: 'long', timeZone: 'UTC' })
        .format(new Date(Date.UTC(year, month - 1, 1)));
    const key = d => d.getUTCFullYear() + '-' + String(d.getUTCMonth() + 1).padStart(2, '0') + '-' + String(d.getUTCDate()).padStart(2, '0');
    const label = d => new Intl.DateTimeFormat('id-ID', { timeZone: 'UTC', day: 'numeric', month: 'long' }).format(d);
    return {
        year, month, day, weekday, hour: Number(parts.hour), minute: Number(parts.minute),
        weekOfMonth, monthName, weekKey: key(monday), dateKey: key(utcDate),
        startDate: monday, endDate: sunday, startLabel: label(monday), endLabel: label(sunday),
    };
}

export function getSsrpScheduleWeekInfo(date = new Date()) {
    const currentWeek = getSsrpWeekInfo(date);
    // The next Monday-Sunday schedule is published at the start of Sunday (WIB),
    // giving mechanics the upcoming week's dates one day before that period begins.
    return currentWeek.weekday === 0
        ? getSsrpWeekInfo(new Date(date.getTime() + 86400000))
        : currentWeek;
}
function dateForWeekday(week, weekday) {
    return new Date(week.startDate.getTime() + ((weekday + 6) % 7) * 86400000);
}
function formatDayDate(date) {
    return new Intl.DateTimeFormat('id-ID', { timeZone: 'UTC', day: 'numeric', month: 'long' }).format(date);
}
export function buildSsrpAllowedMentions(content) {
    const text = String(content || '');
    const users = [...new Set([...text.matchAll(/<@!?(\d+)>/g)]
        .map(match => validId(match[1])).filter(Boolean))].slice(0, 100);
    const roles = [...new Set([...text.matchAll(/<@&(\d+)>/g)]
        .map(match => validId(match[1])).filter(Boolean))].slice(0, 100);
    return { users, roles, repliedUser: false };
}

export function buildSsrpScheduleMessages(state, date = new Date()) {
    const week = getSsrpScheduleWeekInfo(date);
    const active = state.workshops.filter(item => item.active).sort((a, b) => a.number - b.number);
    const announcementDayOrder = [4, 6, 1, 2, 3, 5, 0];
    const monthForDate = date => new Intl.DateTimeFormat('id-ID', {
        timeZone: 'UTC',
        month: 'long',
    }).format(date);
    const dateLabel = day => {
        const date = dateForWeekday(week, day);
        return monthForDate(date) + ' ' + DAYS[day] + ' (' + date.getUTCDate() + ')';
    };

    const sections = [
        [
            '**__JADWAL SSRP MINGGU INI__**',
            '**MINGGU KE-' + week.weekOfMonth + ' ' + week.monthName.toLocaleUpperCase('id-ID') + ' ' + week.year + '**',
            'Periode: ' + week.startLabel + ' – ' + week.endLabel,
        ].join('\n'),
    ];

    for (const ws of active) {
        const location = clean(ws.location, 90);
        const locationLabel = /^daerah\b/i.test(location) || /^pom idlewood$/i.test(location)
            ? location
            : 'Daerah ' + location;
        const lines = [
            '**__WORKSHOP ' + ws.number + ' – ' + safe(locationLabel, 110) + '__**',
        ];

        for (const day of announcementDayOrder) {
            const ids = ws.schedule[String(day)] || [];
            if (ids.length) {
                // Break very large rosters into readable quote lines without producing
                // a single line that approaches Discord's 2,000-character message limit.
                for (let index = 0; index < ids.length; index += 8) {
                    const mentions = ids.slice(index, index + 8)
                        .map(id => '**<@' + id + '>**').join('/');
                    lines.push('> 🗓️ **' + dateLabel(day) + '**: ' + mentions);
                }
                continue;
            }

            const needsManagementReview = ws.needsReview.some(item => Number(item.day) === day);
            if (needsManagementReview) {
                lines.push('> 🗓️ **' + dateLabel(day) + '**: _Menunggu peninjauan Management._');
            }
        }

        if (lines.length === 1) lines.push('> _Jadwal belum diatur._');

        lines.push('Website: ' + (ws.forumUrl
            ? '[' + safe(ws.name, 90) + '](' + ws.forumUrl + ')'
            : '_Forum LunarPride belum diatur._'));

        sections.push(lines.join('\n'));
    }

    sections.push([
        '#NOTE : Jadwal Bisa Berganti Kapan saja.',
        '<@&' + SSRP.mechanicRoleId + '>',
        '',
        '# 📢 │ PEMBERITAHUAN LAPORAN ACTIVITY ROLEPLAY WORKSHOP',
        '',
        '**__CATATAN PENTING__**:',
        '**:small_orange_diamond:** Setiap pegawai workshop WAJIB SSRP sesuai jadwal yang sudah ditentukan.',
        '**:small_orange_diamond:** Sebelum upload SSRP ke forum, WAJIB melapor ke General Workshop masing-masing untuk dicek kebenarannya.',
        '**:small_orange_diamond:** Jangan asal upload! Jika SSRP tidak dikoreksi atau tidak sesuai, akan dikenakan **WARN.**',
        '**:small_orange_diamond:** Jangan melakukan FAKE SSRP, SSRP wajib mengambil teks sesuai dari chatlog dan sesuai aktivitas visualnya.',
        '**:small_orange_diamond:** Pastikan SSRP dibuat dengan benar dan mengikuti format roleplay yang berlaku.',
        '',
        '*Ingat dan patuhi jadwal masing-masing!*',
        '*Tertib, rapi, dan sesuai prosedur.*',
        '<@&' + SSRP.mechanicRoleId + '>',
    ].join('\n'));

    // Keep the complete schedule, workshop 8, and the important notes in one
    // Discord message. Discord currently limits combined Text Display text to 4,000 characters.
    const fullContent = sections.join('\n\n');
    if (fullContent.length > 4000) {
        throw new Error('Jadwal SSRP melebihi batas 4.000 karakter untuk satu pesan. Kurangi teks atau roster terlebih dahulu.');
    }
    return [fullContent];
}

export function buildSsrpScheduleTextDisplayComponents(content) {
    const text = String(content ?? '');
    if (!text.trim()) throw new Error('Konten jadwal SSRP tidak boleh kosong.');
    if (text.length > 4000) {
        throw new Error('Jadwal SSRP melebihi batas 4.000 karakter untuk satu pesan.');
    }
    return [{ type: 10, content: text }];
}
async function withPublishLock(guildId, callback) {
    const key = String(guildId);
    const previous = publishLocks.get(key) || Promise.resolve();
    let release;
    const gate = new Promise(resolve => { release = resolve; });
    const tail = previous.catch(() => {}).then(() => gate);
    publishLocks.set(key, tail);
    await previous.catch(() => {});
    try { return await callback(); }
    finally {
        release();
        if (publishLocks.get(key) === tail) publishLocks.delete(key);
    }
}

function isSsrpScheduleMessage(message) {
    const componentTexts = [];
    const collectComponentText = components => {
        for (const component of components || []) {
            if (typeof component?.content === 'string') componentTexts.push(component.content);
            if (Array.isArray(component?.components)) collectComponentText(component.components);
        }
    };
    collectComponentText(message?.components);
    const content = [message?.content, ...componentTexts].filter(Boolean).join('\n').trimStart();
    const embedTitles = (message?.embeds || []).map(embed =>
        String(embed?.title || '').trim().toUpperCase());
    if (embedTitles.some(title => title === 'SSRP SCHEDULE' || title === 'JADWAL SSRP')) return true;

    if (
        content.startsWith('**__JADWAL SSRP MINGGU INI__**')
        || content.startsWith('**JADWAL SSRP · MINGGU KE-')
    ) return true;

    if (/^\*\*__WORKSHOP\s+\d+\s*[–—-]/u.test(content)) return true;
    if (/^#NOTE\s*:\s*Jadwal bisa berganti/i.test(content)) return true;
    return false;
}

async function removeOrphanedSsrpScheduleMessages(channel, client, keepIds) {
    const botId = validId(client?.user?.id || channel?.client?.user?.id);
    if (!botId || !channel?.messages?.fetch) return 0;

    const recent = await channel.messages.fetch({ limit: 100 }).catch(() => null);
    if (!recent) return 0;
    const messages = typeof recent.values === 'function'
        ? [...recent.values()]
        : Array.isArray(recent) ? recent : [];
    let deleted = 0;

    for (const message of messages) {
        if (!message?.id || keepIds.has(String(message.id))) continue;
        if (String(message.author?.id || '') !== botId) continue;
        if (!isSsrpScheduleMessage(message)) continue;
        await message.delete().then(() => { deleted++; }).catch(() => null);
    }

    return deleted;
}

export async function publishSsrpSchedule(client, guild, actorId = null, options = {}) {
    return withPublishLock(guild.id, async () => {
    const state = await readState(client, guild.id);
    const channel = await guild.channels.fetch(state.scheduleChannelId).catch(() => null);
    if (!channel?.isTextBased?.() || typeof channel.send !== 'function') {
        throw new Error('Channel #ssrp-schedule tidak ditemukan atau tidak dapat mengirim pesan.');
    }

    const contents = buildSsrpScheduleMessages(state);
    const previousIds = [...new Set([
        ...(Array.isArray(state.scheduleMessageIds) ? state.scheduleMessageIds : []),
        state.scheduleMessageId,
    ].map(validId).filter(Boolean))];
    const existingIds = options.recreate === true ? [] : [...previousIds];
    const trackedIds = [...existingIds];
    const messageIds = [];

    for (let index = 0; index < contents.length; index++) {
        const content = contents[index];
        const existingId = existingIds[index];
        let message = existingId
            ? await channel.messages.fetch(existingId).catch(() => null)
            : null;
        const payload = {
            content: null,
            embeds: [],
            components: buildSsrpScheduleTextDisplayComponents(content),
            allowedMentions: buildSsrpAllowedMentions(content),
            // Components V2 lets the full announcement remain one message.
            // Preserve flags already set on an existing message; suppress push/desktop
            // notifications only when creating a new announcement.
            flags: (Number(message?.flags?.bitfield) || 0)
                | MessageFlags.IsComponentsV2
                | (!message ? MessageFlags.SuppressNotifications : 0),
        };

        if (message) {
            await message.edit(payload);
        } else {
            message = await channel.send(payload);
        }

        messageIds.push(message.id);
        trackedIds[index] = message.id;
        // Persist only the schedule-message pointers into the latest database state.
        // Never write the stale workshop snapshot captured before Discord network calls.
        await withLock(guild.id, async () => {
            const latestState = await readState(client, guild.id);
            latestState.scheduleMessageIds = [...new Set(trackedIds.map(validId).filter(Boolean))];
            latestState.scheduleMessageId = validId(messageIds[0]) || null;
            await writeState(client, guild.id, latestState, actorId);
        });
    }

    // When migrating legacy schedule posts, replace them with fresh messages so
    // they receive SUPPRESS_NOTIFICATIONS at creation time, then remove the old copies.
    if (options.recreate === true) {
        for (const oldId of previousIds) {
            const oldMessage = await channel.messages.fetch(oldId).catch(() => null);
            if (oldMessage) await oldMessage.delete().catch(() => null);
        }
    }

    // Remove obsolete overflow messages if the new announcement is shorter.
    for (const staleId of trackedIds.slice(contents.length)) {
        const staleMessage = await channel.messages.fetch(staleId).catch(() => null);
        if (staleMessage) await staleMessage.delete().catch(() => null);
    }

    // Merge the completed publish metadata with the latest state as well.
    // Concurrent workshop edits/syncs must survive schedule publication.
    await withLock(guild.id, async () => {
        const latestState = await readState(client, guild.id);
        latestState.scheduleMessageIds = [...new Set(messageIds.map(validId).filter(Boolean))];
        latestState.scheduleMessageId = validId(messageIds[0]) || null;
        latestState.scheduleDesignVersion = 23;
        latestState.scheduleNeedsPublish = false;
        latestState.lastAnnouncementWeekKey = getSsrpScheduleWeekInfo().weekKey;
        await writeState(client, guild.id, latestState, actorId);
    });

    // Remove orphaned copies left by previous concurrent publishes or older layouts.
    // Only messages authored by this bot and matching an SSRP announcement signature
    // are eligible; ordinary management/member messages are never touched.
    const removedDuplicates = await removeOrphanedSsrpScheduleMessages(
        channel, client, new Set(messageIds.map(String))
    );
    if (removedDuplicates > 0) {
        logger.info('[SSRP] Removed ' + removedDuplicates + ' orphaned schedule message(s) in guild ' + guild.id + '.');
    }

    return messageIds;
    });
}
function addNeedsReview(ws, userId, reason) {
    for (const [day, ids] of Object.entries(ws.schedule)) {
        if (!ids.includes(String(userId))) continue;
        if (!ws.needsReview.some(item => item.userId === String(userId) && item.day === Number(day))) {
            ws.needsReview.push({ userId: String(userId), day: Number(day), reason: clean(reason, 160), detectedAt: new Date().toISOString() });
        }
    }
    ws.needsReview = ws.needsReview.slice(-100);
}
function clearNeedsReview(ws, userId) {
    ws.needsReview = ws.needsReview.filter(item => item.userId !== String(userId));
}

function removeMemberFromActiveSchedule(ws, userId) {
    const targetId = String(userId);
    let removed = false;
    for (const [day, rawIds] of Object.entries(ws.schedule || {})) {
        if (!Array.isArray(rawIds) || !rawIds.some(id => String(id) === targetId)) continue;
        // Record the assignment before removing the mention so management can review it.
        addNeedsReview(ws, targetId, 'Pegawai tidak lagi memenuhi role wajib atau sudah keluar dari server.');
        ws.schedule[day] = rawIds.filter(id => String(id) !== targetId);
        removed = true;
    }
    if (removed) ws.updatedAt = new Date().toISOString();
    return removed;
}

const SSRP_SCHEDULE_DAYS = ['1', '4', '6']; // Senin, Kamis, Sabtu

export function buildSsrpScheduleForRoster(memberIds, currentSchedule = {}) {
    const members = [...new Set((memberIds || []).map(validId).filter(Boolean))];
    const next = { 1: [], 4: [], 6: [] };
    if (!members.length) return next;

    if (members.length === 1) {
        for (const day of SSRP_SCHEDULE_DAYS) next[day] = [members[0]];
        return next;
    }

    // For two mechanics, Monday is the shared day; Thursday and Saturday
    // each keep one mechanic. Prefer the existing weekday owners for stability.
    if (members.length === 2) {
        const ordered = [];
        for (const day of ['4', '6', '1']) {
            for (const id of currentSchedule?.[day] || []) {
                const value = String(id);
                if (members.includes(value) && !ordered.includes(value)) ordered.push(value);
            }
        }
        for (const id of members) if (!ordered.includes(id)) ordered.push(id);
        const [first, second] = ordered;
        next['1'] = [first, second];
        next['4'] = [first];
        next['6'] = [second];
        return next;
    }

    // With three mechanics, assign one unique mechanic per day. Keep a mechanic
    // on an existing exclusive day when possible; this preserves Thursday/Saturday
    // owners and places the new third mechanic on the remaining day (often Monday).
    const used = new Set();
    for (const day of ['4', '6', '1']) {
        const candidates = [...new Set((currentSchedule?.[day] || [])
            .map(String).filter(id => members.includes(id)))];
        if (candidates.length === 1 && !used.has(candidates[0])) {
            next[day] = [candidates[0]];
            used.add(candidates[0]);
        }
    }

    const unassigned = members.filter(id => !used.has(id));
    const emptyDays = SSRP_SCHEDULE_DAYS.filter(day => next[day].length === 0);
    for (let index = 0; index < unassigned.length; index++) {
        const id = unassigned[index];
        if (emptyDays.length) {
            const day = emptyDays.shift();
            next[day] = [id];
        } else {
            // For more than three mechanics, distribute additional members
            // to the currently lightest day in a deterministic order.
            const day = SSRP_SCHEDULE_DAYS.reduce((best, candidate) =>
                next[candidate].length < next[best].length ? candidate : best, SSRP_SCHEDULE_DAYS[0]);
            next[day].push(id);
        }
    }
    return next;
}

function rebalanceWorkshopSchedule(ws, eligibleMemberIds) {
    const next = buildSsrpScheduleForRoster(eligibleMemberIds, ws.schedule);
    const current = Object.fromEntries(SSRP_SCHEDULE_DAYS.map(day => [
        day, [...new Set((ws.schedule?.[day] || []).map(String))],
    ]));
    const normalized = Object.fromEntries(SSRP_SCHEDULE_DAYS.map(day => [day, next[day]]));
    if (JSON.stringify(current) === JSON.stringify(normalized)) return false;

    ws.schedule = normalized;
    ws.scheduleManaged = true;
    ws.updatedAt = new Date().toISOString();
    return true;
}
export async function syncSsrpMemberInState(state, member) {
    let rosterChanged = false;
    for (const ws of state.workshops) {
        const eligible = ws.active && isEligibleSsrpMember(member, ws.roleId);
        const existed = ws.memberIds.includes(member.id);
        const assigned = Object.values(ws.schedule || {}).some(ids => ids.includes(member.id));
        let workshopRosterChanged = false;

        if (eligible && !existed) {
            ws.memberIds.push(member.id);
            workshopRosterChanged = true;
        }

        if (!eligible && (existed || assigned)) {
            if (existed) ws.memberIds = ws.memberIds.filter(id => id !== member.id);
            if (assigned) removeMemberFromActiveSchedule(ws, member.id);
            workshopRosterChanged = true;
            if (!assigned) {
                addNeedsReview(ws, member.id, 'Role wajib tidak lagi lengkap atau anggota keluar dari workshop.');
            }
        }

        if (eligible) {
            const previousReviewCount = ws.needsReview.length;
            clearNeedsReview(ws, member.id);
            if (ws.needsReview.length !== previousReviewCount) workshopRosterChanged = true;
        }

        if (eligible && workshopRosterChanged) {
            workshopRosterChanged = rebalanceWorkshopSchedule(ws, ws.memberIds) || workshopRosterChanged;
        }

        if (workshopRosterChanged) rosterChanged = true;
    }
    return rosterChanged;
}
export async function handleSsrpMemberUpdate(oldMember, newMember, client = newMember?.client) {
    try {
        if (!newMember?.guild || !client?.db || newMember.user?.bot) return { skipped: 'invalid-member' };
        let rosterChanged = false;
        await withLock(newMember.guild.id, async () => {
            const state = await readState(client, newMember.guild.id);
            if (oldMember) {
                const relevantRoleIds = new Set([
                    SSRP.companyStaffRoleId,
                    SSRP.mechanicRoleId,
                    ...state.workshops.map(ws => ws.roleId).filter(Boolean),
                ]);
                const roleChanged = [...relevantRoleIds].some(roleId =>
                    hasRole(oldMember, roleId) !== hasRole(newMember, roleId));
                if (!roleChanged) return;
            }
            rosterChanged = await syncSsrpMemberInState(state, newMember);
            if (rosterChanged) {
                state.lastMemberSyncAt = Date.now();
                await writeState(client, newMember.guild.id, state);
            }
        });

        if (rosterChanged) {
            await refreshScheduleIfPublished(client, newMember.guild);
        }
        return { processed: true, rosterChanged };
    } catch (error) {
        logger.error('[SSRP] Member role synchronization failed:', error);
        return { skipped: 'error', error: error.message };
    }
}
export async function handleSsrpMemberJoin(member, client = member?.client) {
    return handleSsrpMemberUpdate(null, member, client);
}
export async function handleSsrpMemberLeave(member, client = member?.client) {
    try {
        if (!member?.guild || !client?.db) return { skipped: 'invalid-member' };
        let rosterChanged = false;
        let stateChanged = false;
        await withLock(member.guild.id, async () => {
            const state = await readState(client, member.guild.id);
            for (const ws of state.workshops) {
                const wasEligible = ws.memberIds.includes(member.id);
                const wasAssigned = removeMemberFromActiveSchedule(ws, member.id);
                if (wasEligible) {
                    ws.memberIds = ws.memberIds.filter(id => id !== member.id);
                    stateChanged = true;
                }
                if (wasAssigned) stateChanged = true;
                if (wasEligible || wasAssigned) rosterChanged = true;
            }
            if (stateChanged) await writeState(client, member.guild.id, state);
        });
        if (rosterChanged) await refreshScheduleIfPublished(client, member.guild);
        return { processed: true, rosterChanged };
    } catch (error) {
        logger.error('[SSRP] Member leave synchronization failed:', error);
        return { skipped: 'error', error: error.message };
    }
}
export async function syncSsrpMembers(client, guild, actorId = null, options = {}) {
    if (!client?.db || client.db.isDegraded?.()) {
        throw new Error('SSRP membutuhkan PostgreSQL aktif agar data jadwal dan riwayat tersimpan permanen.');
    }
    const members = await guild.members.fetch();
    const summary = await withLock(guild.id, async () => {
        const state = await readState(client, guild.id);
        const emptyRosterNotices = [];
        const rebalancedWorkshops = [];
        let rosterChanged = false;
        const workshopDiagnostics = [];
        for (const ws of state.workshops) {
            const previousMembers = [...ws.memberIds];
            const previousSchedule = JSON.stringify(ws.schedule);
            const beforeCounts = {
                monday: (ws.schedule?.['1'] || []).length,
                thursday: (ws.schedule?.['4'] || []).length,
                saturday: (ws.schedule?.['6'] || []).length,
            };
            const eligible = [...members.values()].filter(member => isEligibleSsrpMember(member, ws.roleId)).map(member => member.id);
            ws.memberIds = eligible;
            if (previousMembers.length !== eligible.length
                || previousMembers.some(id => !eligible.includes(id))) rosterChanged = true;
            if (ws.active && eligible.length === 0 && !ws.rosterEmptyNotifiedAt) {
                ws.rosterEmptyNotifiedAt = Date.now();
                emptyRosterNotices.push(ws.code + ' — ' + ws.location);
            } else if (eligible.length > 0) {
                ws.rosterEmptyNotifiedAt = null;
            }
            const eligibleSet = new Set(eligible);
            let invalidAssignmentRemoved = false;
            for (const [day, ids] of Object.entries(ws.schedule)) {
                const invalidIds = ids.filter(id => !eligibleSet.has(String(id)));
                for (const id of invalidIds) {
                    addNeedsReview(ws, id, 'Penugasan perlu ditinjau: role Company Staff, Mechanic Division, atau role workshop tidak lengkap.');
                }
                if (invalidIds.length) {
                    ws.schedule[day] = ids.filter(id => eligibleSet.has(String(id)));
                    invalidAssignmentRemoved = true;
                    rosterChanged = true;
                }
                for (const id of ids) {
                    if (eligibleSet.has(String(id))) clearNeedsReview(ws, id);
                }
            }

            const membershipChanged = previousMembers.length !== eligible.length
                || previousMembers.some(id => !eligible.includes(id));
            let wasRebalanced = false;
            if ((membershipChanged || options.rebalance === true) && !invalidAssignmentRemoved) {
                wasRebalanced = rebalanceWorkshopSchedule(ws, eligible);
                if (wasRebalanced) {
                    rosterChanged = true;
                    rebalancedWorkshops.push(ws.code + ' — ' + ws.location + ' (' + eligible.length + ' pegawai)');
                }
            }
            if (JSON.stringify(ws.schedule) !== previousSchedule) rosterChanged = true;
            const workshopRoleMembers = [...members.values()].filter(member =>
                !member.user?.bot && hasRole(member, ws.roleId));
            workshopDiagnostics.push({
                workshop: ws.code,
                eligibleMembers: eligible.length,
                eligibleNames: eligible.map(id => {
                    const member = members.get(id);
                    return member?.displayName || member?.user?.globalName
                        || member?.user?.username || id;
                }),
                scheduledAssignments: Object.fromEntries(['1', '4', '6'].map(day => [
                    day,
                    (ws.schedule?.[day] || []).map(id => {
                        const member = members.get(String(id));
                        return {
                            userId: String(id),
                            memberResolved: Boolean(member),
                            username: member?.user?.username || null,
                            displayName: member?.displayName || member?.user?.globalName || null,
                            eligible: eligibleSet.has(String(id)),
                        };
                    }),
                ])),
                incompleteWorkshopRoleMembers: workshopRoleMembers
                    .filter(member => !isEligibleSsrpMember(member, ws.roleId))
                    .map(member => ({
                        name: member.displayName || member.user?.globalName || member.user?.username || member.id,
                        missingRoles: missingSsrpRoleLabels(member, ws.roleId),
                    })),
                before: beforeCounts,
                after: {
                    monday: (ws.schedule?.['1'] || []).length,
                    thursday: (ws.schedule?.['4'] || []).length,
                    saturday: (ws.schedule?.['6'] || []).length,
                },
                rebalanced: wasRebalanced,
            });
        }
        state.lastMemberSyncAt = Date.now();
        await writeState(client, guild.id, state, actorId);
        return {
            membersFetched: members.size,
            workshops: state.workshops.length,
            eligibleMembers: state.workshops.reduce((sum, ws) => sum + ws.memberIds.length, 0),
            needsReview: state.workshops.reduce((sum, ws) => sum + ws.needsReview.length, 0),
            emptyRosterNotices,
            rebalancedWorkshops,
            workshopDiagnostics,
            rosterChanged,
        };
    });
    if (summary.rebalancedWorkshops.length) {
        logger.info('[SSRP] Roster schedule rebalanced: ' + summary.rebalancedWorkshops.join('; '));
    }
    if (summary.rosterChanged && options.suppressPublish !== true) await refreshScheduleIfPublished(client, guild);
    for (const label of summary.emptyRosterNotices) {
        await managementNotice(guild, '⚠️ SSRP: **' + label + '** belum memiliki mekanik dengan seluruh role wajib (Company Staff, Mechanic Division, dan role workshop). Mohon Management meninjau roster.');
    }
    return summary;
}

function localClock(date = new Date()) {
    const parts = new Intl.DateTimeFormat('en-US', {
        timeZone: SSRP.timezone, weekday: 'short', hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
    }).formatToParts(date).reduce((out, part) => {
        if (part.type !== 'literal') out[part.type] = part.value;
        return out;
    }, {});
    return { weekday: ({ Sun: 0, Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6 })[parts.weekday] ?? 0, minute: Number(parts.hour) * 60 + Number(parts.minute) };
}
function scheduleComplete(state, workshopId, userId, dateKey) {
    return state.submissions.some(item => item.workshopId === workshopId
        && item.submitterId === userId && item.scheduleDate === dateKey && item.status === 'completed');
}
async function managementNotice(guild, content) {
    const channel = await guild.channels.fetch(SSRP.managementMonitorChannelId).catch(() => null);
    if (channel?.isTextBased?.()) await channel.send({ content, allowedMentions: { parse: [] } }).catch(() => null);
}
function reminderText(member, ws) {
    const name = clean(member?.displayName || member?.user?.username || 'Mekanik', 80);
    return [
        'Halo, **' + name + '**! 👋', '',
        'Kami ingin mengingatkan bahwa hari ini merupakan jadwal **SSRP (Screenshot Roleplay)** kamu untuk **' + clean(ws.name, 90) + ' — ' + clean(ws.location, 70) + '**.',
        '',
        'Mohon segera melaksanakan dan menyelesaikan laporan SSRP sesuai jadwal serta prosedur yang berlaku. Jangan lupa untuk melakukan pengecekan kepada Owner Workshop atau Management Company sebelum mengunggah laporan ke forum LunarPride.',
        '',
        'Apabila kamu sudah menyelesaikan SSRP dan mengirimkan laporan sesuai prosedur, silakan abaikan pesan pengingat ini.',
        '', 'Terima kasih atas perhatian dan kerja samanya!', '', '*SKAW GROUP — MECHANIC DIVISION*',
    ].join('\n');
}
function upsertReminderHistory(state, entry) {
    if (!Array.isArray(state.reminderHistory)) state.reminderHistory = [];
    const index = state.reminderHistory.findIndex(item => item.key === entry.key);
    if (index >= 0) {
        state.reminderHistory[index] = { ...state.reminderHistory[index], ...entry };
    } else {
        state.reminderHistory.push(entry);
    }
    state.reminderHistory = state.reminderHistory.slice(-2000);
}

export async function processSsrpReminders(client, guild, now = new Date()) {
    const clock = localClock(now);
    const reminderState = await readState(client, guild.id);
    const dueMinute = getSsrpReminderMinutes(reminderState.reminders)
        .find(value => clock.minute >= value && clock.minute <= value + 5);
    const summary = { scheduled: 0, sent: 0, failed: 0, skipped: 0, alreadyProcessed: 0 };
    if (dueMinute === undefined) return summary;

    const week = getSsrpWeekInfo(now);
    const dueAssignments = reminderState.workshops.filter(ws => ws.active)
        .filter(ws => (ws.schedule[String(clock.weekday)] || []).length)
        .flatMap(ws => (ws.schedule[String(clock.weekday)] || []).map(userId => ({
            workshopId: ws.id,
            workshopCode: ws.code,
            workshopName: ws.name,
            location: ws.location,
            userId,
        })));
    summary.scheduled = dueAssignments.length;

    for (const assignment of dueAssignments) {
        const key = week.dateKey + ':' + assignment.workshopId + ':' + assignment.userId + ':' + dueMinute;
        const member = guild.members.cache.get(assignment.userId)
            || await guild.members.fetch(assignment.userId).catch(() => null);
        const memberName = clean(member?.displayName || member?.user?.globalName || member?.user?.username, 80);
        const prepared = await withLock(guild.id, async () => {
            const state = await readState(client, guild.id);
            const ws = state.workshops.find(item => item.id === assignment.workshopId);
            const previous = state.reminderAttempts[key];
            const canRetryStaleAttempt = previous?.status === 'attempting'
                && Date.now() - Number(previous.at || 0) > 2 * 60 * 1000;
            if (previous && !canRetryStaleAttempt) return { skip: true, alreadyProcessed: true };

            const baseEvent = {
                key,
                date: week.dateKey,
                workshopId: assignment.workshopId,
                workshop: assignment.workshopCode,
                workshopName: assignment.workshopName,
                location: assignment.location,
                userId: assignment.userId,
                memberName,
                minute: dueMinute,
                attempts: Math.max(0, Number(state.reminderHistory.find(item => item.key === key)?.attempts) || 0) + 1,
            };
            const persistSkip = async (status, reason) => {
                const at = new Date().toISOString();
                state.reminderAttempts[key] = { status, at: Date.now(), error: '', reason };
                upsertReminderHistory(state, {
                    ...baseEvent, status, reason, error: '', at, completedAt: at,
                });
                await writeState(client, guild.id, state);
                return { skip: true, status };
            };

            if (!ws || !ws.active || !(ws.schedule[String(clock.weekday)] || []).includes(assignment.userId)) {
                return persistSkip('skipped-unscheduled', 'Jadwal berubah atau workshop sudah nonaktif sebelum reminder diproses.');
            }
            if (!state.enabled) {
                return persistSkip('skipped-disabled', 'Sistem SSRP sedang dinonaktifkan.');
            }
            if (scheduleComplete(state, ws.id, assignment.userId, week.dateKey)) {
                return persistSkip('skipped-completed', 'SSRP hari ini sudah berstatus Completed.');
            }
            if (!isEligibleSsrpMember(member, ws.roleId)) {
                const missingRoles = member ? missingSsrpRoleLabels(member, ws.roleId) : [];
                const reason = member
                    ? 'Role wajib belum lengkap: ' + (missingRoles.join(', ') || 'periksa kembali role anggota.')
                    : 'Anggota tidak ditemukan di server Discord.';
                addNeedsReview(ws, assignment.userId, reason);
                const result = await persistSkip('skipped-ineligible', reason);
                result.notifyManagement = true;
                result.workshopCode = ws.code;
                return result;
            }

            const at = new Date().toISOString();
            state.reminderAttempts[key] = { status: 'attempting', at: Date.now(), error: '' };
            upsertReminderHistory(state, {
                ...baseEvent, status: 'attempting', reason: '', error: '',
                attemptedAt: at, at, completedAt: null,
            });
            await writeState(client, guild.id, state);
            return { skip: false, workshop: { ...ws } };
        });

        if (prepared.alreadyProcessed) {
            summary.alreadyProcessed++;
            continue;
        }
        if (prepared.skip) {
            summary.skipped++;
            if (prepared.notifyManagement) {
                await managementNotice(guild, '⚠️ SSRP: penugasan <@' + assignment.userId + '> pada **' + (prepared.workshopCode || assignment.workshopCode) + '** dilewati karena anggota tidak eligible. ' + (member ? 'Periksa kelengkapan role wajib.' : 'Anggota tidak ditemukan di server.'));
            }
            continue;
        }

        let status = 'sent', errorText = '', reason = '';
        try {
            await member.send({ content: reminderText(member, prepared.workshop), allowedMentions: { parse: [] } });
            summary.sent++;
        } catch (error) {
            status = 'failed';
            errorText = clean(error?.message || error, 180);
            reason = 'DM gagal dikirim. Periksa pengaturan privasi Discord anggota.';
            summary.failed++;
            await managementNotice(guild, '⚠️ SSRP reminder untuk <@' + assignment.userId + '> (' + prepared.workshop.code + ') gagal dikirim melalui DM. Periksa pengaturan privasi Discord anggota.');
        }

        await withLock(guild.id, async () => {
            const state = await readState(client, guild.id);
            const at = new Date().toISOString();
            state.reminderAttempts[key] = { status, at: Date.now(), error: errorText, reason };
            upsertReminderHistory(state, {
                key, date: week.dateKey, workshopId: assignment.workshopId,
                workshop: prepared.workshop.code, workshopName: prepared.workshop.name,
                location: prepared.workshop.location, userId: assignment.userId,
                memberName, minute: dueMinute, status, error: errorText, reason,
                at, completedAt: at,
            });
            const keys = Object.keys(state.reminderAttempts);
            if (keys.length > 3000) {
                for (const oldKey of keys.slice(0, keys.length - 2500)) delete state.reminderAttempts[oldKey];
            }
            await writeState(client, guild.id, state);
        });
    }
    return summary;
}

export async function autoMapSsrpForumThreads(client, guild, actorId = null) {
    const forum = await guild.channels.fetch(SSRP.forumChannelId).catch(() => null);
    if (!forum || forum.type !== ChannelType.GuildForum) throw new Error('#mechanic-ssrp tidak ditemukan atau bukan Forum Channel.');
    const found = new Map();
    const active = await forum.threads.fetchActive().catch(() => null);
    for (const thread of active?.threads?.values?.() || []) found.set(thread.id, thread);
    const archived = await forum.threads.fetchArchived({ type: 'public', limit: 100 }).catch(() => null);
    for (const thread of archived?.threads?.values?.() || []) found.set(thread.id, thread);
    const result = await withLock(guild.id, async () => {
        const state = await readState(client, guild.id);
        let mapped = 0;
        const used = new Set(state.workshops.map(item => item.threadId).filter(Boolean));
        for (const ws of state.workshops) {
            const matches = [...found.values()].filter(thread => {
                const match = String(thread.name || '').match(/\b(?:ws|workshop)\s*#?\s*(\d+)\b/i);
                return match && Number(match[1]) === ws.number && (!used.has(thread.id) || ws.threadId === thread.id);
            });
            if (matches.length === 1) {
                if (ws.threadId) used.delete(ws.threadId);
                ws.threadId = matches[0].id;
                used.add(ws.threadId);
                ws.updatedAt = new Date().toISOString();
                mapped++;
            }
        }
        await writeState(client, guild.id, state, actorId);
        return { discovered: found.size, mapped };
    });
    return result;
}

function isForumThread(channel) {
    return Boolean(channel?.isThread?.() && String(channel.parentId || '') === SSRP.forumChannelId);
}
function getImageAttachments(message) {
    return [...(message.attachments?.values?.() || [])].filter(item => {
        const contentType = String(item.contentType || '').toLowerCase();
        const name = String(item.name || item.url || '').toLowerCase();
        return contentType.startsWith('image/') || /\.(png|jpe?g|gif|webp|bmp)$/i.test(name);
    }).slice(0, 10).map(item => ({ name: clean(item.name || 'SSRP Evidence', 100), url: item.url }));
}
function submissionStatus(status) {
    return ({
        pending_review: '⏳ Menunggu pemeriksaan',
        approved_awaiting_url: '✅ Bukti disetujui · menunggu URL LunarPride',
        revision_required: '📝 Perlu revisi',
        completed: '✅ Completed',
    })[status] || 'Tidak diketahui';
}
function submissionEmbed(item) {
    const lines = [
        '**Workshop:** ' + safe(item.workshopCode, 30) + ' — ' + safe(item.location, 80),
        '**Mekanik:** <@' + item.submitterId + '>',
        '**Status:** ' + submissionStatus(item.status),
        '**Dikirim:** <t:' + Math.floor(new Date(item.createdAt).getTime() / 1000) + ':F>',
        '**Bukti:** ' + (item.messageUrl || 'Tidak tersedia'),
    ];
    if (item.reviewerId) lines.push('**Pemeriksa:** <@' + item.reviewerId + '>');
    if (item.reviewNote) lines.push('**Catatan:** ' + safe(item.reviewNote, 700));
    if (item.lunarPrideUrl) lines.push('**URL LunarPride:** ' + item.lunarPrideUrl);
    const color = item.status === 'completed' ? 0x2ecc71 : item.status === 'revision_required' ? 0xe67e22 : SSRP.color;
    const embed = new EmbedBuilder().setColor(color).setTitle('SSRP SUBMISSION · ' + safe(item.workshopCode, 30))
        .setDescription(lines.join('\n').slice(0, 3900))
        .setFooter({ text: 'SKAW GROUP · SSRP VERIFICATION' }).setTimestamp(new Date(item.createdAt));
    if (item.attachments?.[0]?.url) embed.setImage(item.attachments[0].url);
    return embed;
}
function submissionComponents(item) {
    if (item.status === 'pending_review') {
        return [new ActionRowBuilder().addComponents(
            new ButtonBuilder().setCustomId('skaw_ssrp:approve:' + item.id).setLabel('Approve').setStyle(ButtonStyle.Success),
            new ButtonBuilder().setCustomId('skaw_ssrp:revision:' + item.id).setLabel('Request Revision').setStyle(ButtonStyle.Danger),
        )];
    }
    if (item.status === 'approved_awaiting_url') {
        return [new ActionRowBuilder().addComponents(
            new ButtonBuilder().setCustomId('skaw_ssrp:url:' + item.id).setLabel('Submit Forum URL').setStyle(ButtonStyle.Primary),
        )];
    }
    return [];
}
async function saveSubmission(client, guild, item) {
    return withLock(guild.id, async () => {
        const state = await readState(client, guild.id);
        if (state.submissions.some(saved => saved.sourceMessageId === item.sourceMessageId)) return null;
        state.submissions.push(item);
        await writeState(client, guild.id, state);
        return item;
    });
}
export async function handleSsrpMessageCreate(message, client = message?.client) {
    try {
        if (!message?.guild || message.author?.bot || !isForumThread(message.channel)) return { skipped: 'not-ssrp-thread' };
        const state = await readState(client, message.guild.id);
        if (!state.enabled) return { skipped: 'disabled' };
        const ws = state.workshops.find(item => item.active && item.threadId === message.channel.id);
        if (!ws) return { skipped: 'unmapped-thread' };
        const attachments = getImageAttachments(message);
        if (!attachments.length) return { skipped: 'no-image-evidence' };
        const assigned = Object.values(ws.schedule).some(ids => ids.includes(message.author.id));
        if (!assigned) {
            await message.reply({ content: 'Laporan SSRP belum dapat dicatat karena kamu tidak tercantum sebagai petugas workshop ini. Hubungi Management untuk memeriksa jadwal.', allowedMentions: { parse: [] } }).catch(() => null);
            return { skipped: 'not-assigned' };
        }
        const submitter = message.member || await message.guild.members.fetch(message.author.id).catch(() => null);
        if (!isEligibleSsrpMember(submitter, ws.roleId)) {
            await message.reply({ content: 'Laporan SSRP belum dapat dicatat karena role Company Staff, Mechanic Division, atau role workshop kamu belum lengkap. Hubungi Management untuk pemeriksaan.', allowedMentions: { parse: [] } }).catch(() => null);
            return { skipped: 'submitter-not-eligible' };
        }
        const clock = localClock(new Date(message.createdTimestamp || Date.now()));
        const week = getSsrpWeekInfo(new Date(message.createdTimestamp || Date.now()));
        const scheduleDate = (ws.schedule[String(clock.weekday)] || []).includes(message.author.id) ? week.dateKey : null;
        const item = {
            id: randomUUID().replace(/-/g, '').slice(0, 16), workshopId: ws.id, workshopCode: ws.code,
            location: ws.location, threadId: message.channel.id, sourceMessageId: message.id,
            messageUrl: message.url, submitterId: message.author.id, attachments, scheduleDate,
            status: 'pending_review', reviewerId: null, reviewNote: '', lunarPrideUrl: null,
            createdAt: new Date(message.createdTimestamp || Date.now()).toISOString(),
        };
        const saved = await saveSubmission(client, message.guild, item);
        if (!saved) return { skipped: 'duplicate' };
        const card = await message.channel.send({
            embeds: [submissionEmbed(item)], components: submissionComponents(item),
            allowedMentions: { parse: [] },
        });
        await withLock(message.guild.id, async () => {
            const latest = await readState(client, message.guild.id);
            const record = latest.submissions.find(entry => entry.id === item.id);
            if (record) record.reviewMessageId = card.id;
            await writeState(client, message.guild.id, latest);
        });
        return { processed: true, submissionId: item.id };
    } catch (error) {
        logger.error('[SSRP] Forum message processing failed:', error);
        return { skipped: 'error', error: error.message };
    }
}
async function findSubmission(client, guildId, id) {
    const state = await readState(client, guildId);
    return { state, item: state.submissions.find(record => record.id === id) || null };
}
async function updateSubmissionCard(guild, item) {
    if (!item?.threadId || !item.reviewMessageId) return;
    const thread = await guild.channels.fetch(item.threadId).catch(() => null);
    const card = await thread?.messages?.fetch(item.reviewMessageId).catch(() => null);
    if (card) await card.edit({ embeds: [submissionEmbed(item)], components: submissionComponents(item), allowedMentions: { parse: [] } });
}
async function memberForInteraction(interaction) {
    if (interaction.member?.roles?.cache) return interaction.member;
    return interaction.guild?.members?.fetch(interaction.user.id).catch(() => null);
}
async function replyPrivate(interaction, content) {
    const payload = { content, allowedMentions: { parse: [] } };
    if (interaction.deferred) return interaction.editReply(payload).catch(() => null);
    if (interaction.replied) return interaction.followUp({ ...payload, flags: MessageFlags.Ephemeral }).catch(() => null);
    return interaction.reply({ ...payload, flags: MessageFlags.Ephemeral }).catch(() => null);
}
function revisionModal(id) {
    const modal = new ModalBuilder().setCustomId('skaw_ssrp:modal:revision:' + id).setTitle('SSRP · Request Revision');
    const input = new TextInputBuilder().setCustomId('reason').setLabel('Catatan pemeriksaan / revisi')
        .setStyle(TextInputStyle.Paragraph).setRequired(true).setMinLength(5).setMaxLength(1000)
        .setPlaceholder('Jelaskan bagian laporan yang harus diperbaiki.');
    modal.addComponents(new ActionRowBuilder().addComponents(input));
    return modal;
}
function urlModal(id) {
    const modal = new ModalBuilder().setCustomId('skaw_ssrp:modal:url:' + id).setTitle('SSRP · Submit Forum URL');
    const input = new TextInputBuilder().setCustomId('url').setLabel('URL laporan final LunarPride')
        .setStyle(TextInputStyle.Short).setRequired(true).setMaxLength(500)
        .setPlaceholder('https://forum.lunarpride.net/topic/...');
    modal.addComponents(new ActionRowBuilder().addComponents(input));
    return modal;
}
async function handleReviewButton(interaction, client, action, id) {
    if (!interaction.inGuild?.() || !interaction.guild) return replyPrivate(interaction, 'Pemeriksaan SSRP hanya dapat dilakukan di server.');
    const member = await memberForInteraction(interaction);
    if (!isReviewer(member)) return replyPrivate(interaction, 'Pemeriksaan SSRP hanya untuk Owner Workshop | SKAW atau Management Company | SKAW.');
    const { item } = await findSubmission(client, interaction.guildId, id);
    if (!item) return replyPrivate(interaction, 'Laporan SSRP tidak ditemukan.');
    if (action === 'revision') {
        if (item.status !== 'pending_review') return replyPrivate(interaction, 'Laporan ini sudah diproses.');
        return interaction.showModal(revisionModal(id));
    }
    if (action !== 'approve' || item.status !== 'pending_review') return replyPrivate(interaction, 'Laporan ini sudah diproses.');
    await interaction.deferReply({ flags: MessageFlags.Ephemeral });
    let updated;
    await withLock(interaction.guildId, async () => {
        const state = await readState(client, interaction.guildId);
        updated = state.submissions.find(record => record.id === id);
        if (!updated || updated.status !== 'pending_review') throw new Error('Laporan sudah diproses.');
        updated.status = 'approved_awaiting_url';
        updated.reviewerId = interaction.user.id;
        updated.reviewedAt = new Date().toISOString();
        updated.reviewNote = '';
        await writeState(client, interaction.guildId, state, interaction.user.id);
    });
    await updateSubmissionCard(interaction.guild, updated);
    await interaction.guild.members.fetch(updated.submitterId).then(target => target.send({
        content: '✅ Bukti SSRP kamu untuk **' + updated.workshopCode + ' — ' + updated.location + '** telah disetujui oleh <@' + interaction.user.id + '>.\n\nSetelah mengunggah laporan final ke forum LunarPride, buka kembali thread workshop dan tekan tombol **Submit Forum URL** pada kartu laporan SSRP kamu.',
        allowedMentions: { parse: [] },
    })).catch(() => null);
    return interaction.editReply({ content: '✅ Bukti SSRP disetujui. Mekanik telah diberi instruksi untuk mengirim URL LunarPride.', allowedMentions: { parse: [] } });
}
async function handleRevisionModal(interaction, client, id) {
    const member = await memberForInteraction(interaction);
    if (!isReviewer(member)) return replyPrivate(interaction, 'Hanya Owner Workshop atau Management Company yang dapat meminta revisi.');
    const reason = clean(interaction.fields.getTextInputValue('reason'), 1000);
    if (reason.length < 5) return replyPrivate(interaction, 'Catatan revisi minimal 5 karakter.');
    let updated;
    await withLock(interaction.guildId, async () => {
        const state = await readState(client, interaction.guildId);
        updated = state.submissions.find(record => record.id === id);
        if (!updated || updated.status !== 'pending_review') throw new Error('Laporan ini sudah diproses.');
        updated.status = 'revision_required';
        updated.reviewerId = interaction.user.id;
        updated.reviewedAt = new Date().toISOString();
        updated.reviewNote = reason;
        await writeState(client, interaction.guildId, state, interaction.user.id);
    });
    await updateSubmissionCard(interaction.guild, updated);
    await interaction.guild.members.fetch(updated.submitterId).then(target => target.send({
        content: '📝 Laporan SSRP kamu untuk **' + updated.workshopCode + ' — ' + updated.location + '** memerlukan revisi.\n\n**Catatan pemeriksa:**\n' + reason + '\n\nSilakan perbaiki bukti dan kirim laporan baru pada thread workshop yang sama.',
        allowedMentions: { parse: [] },
    })).catch(() => null);
    return replyPrivate(interaction, '📝 Catatan revisi telah dikirim kepada mekanik.');
}
async function handleUrlButton(interaction, client, id) {
    const { item } = await findSubmission(client, interaction.guildId, id);
    if (!item || item.status !== 'approved_awaiting_url') return replyPrivate(interaction, 'Tautan LunarPride hanya dapat dikirim setelah bukti disetujui.');
    if (interaction.user.id !== item.submitterId) return replyPrivate(interaction, 'Hanya mekanik pengirim laporan yang dapat mencatat URL LunarPride.');
    return interaction.showModal(urlModal(id));
}
async function handleUrlModal(interaction, client, id) {
    const url = interaction.fields.getTextInputValue('url').trim();
    if (!isValidLunarPrideUrl(url)) return replyPrivate(interaction, 'URL harus berasal dari https://forum.lunarpride.net/topic/ yang valid.');
    let updated;
    await withLock(interaction.guildId, async () => {
        const state = await readState(client, interaction.guildId);
        updated = state.submissions.find(record => record.id === id);
        if (!updated || updated.status !== 'approved_awaiting_url' || updated.submitterId !== interaction.user.id) {
            throw new Error('Laporan tidak tersedia untuk pencatatan URL.');
        }
        updated.status = 'completed';
        updated.lunarPrideUrl = url;
        updated.completedAt = new Date().toISOString();
        await writeState(client, interaction.guildId, state, interaction.user.id);
    });
    await updateSubmissionCard(interaction.guild, updated);
    return replyPrivate(interaction, '✅ URL LunarPride berhasil dicatat. SSRP berstatus **Completed** dan reminder jadwal ini dihentikan.');
}

function homeEmbed(state) {
    const active = state.workshops.filter(ws => ws.active);
    const pending = state.submissions.filter(item => item.status === 'pending_review').length;
    const reminderTimes = getSsrpReminderMinutes(state.reminders).map(value =>
        String(Math.floor(value / 60)).padStart(2, '0') + ':' + String(value % 60).padStart(2, '0')).join(' · ');
    return new EmbedBuilder().setColor(SSRP.color).setTitle('SKAW GROUP · SSRP CONTROL PANEL')
        .setDescription([
            'Pusat pengelolaan **Screenshot Roleplay** Mechanic Division.',
            '', '**Status sistem:** ' + (state.enabled ? '🟢 ENABLED' : '⚪ DISABLED'),
            '**Workshop aktif:** ' + active.length + ' / ' + state.workshops.length,
            '**Forum terhubung:** ' + active.filter(ws => ws.threadId).length + ' / ' + active.length,
            '**Menunggu pemeriksaan:** ' + pending,
            '**Reminder WIB:** ' + reminderTimes,
            '', '**Jadwal:** <#' + state.scheduleChannelId + '>',
            '**Forum:** <#' + state.forumChannelId + '>',
        ].join('\n'))
        .setFooter({ text: 'Panel ini hanya untuk Management Company | SKAW' }).setTimestamp(new Date());
}
function homeComponents(state) {
    return [
        new ActionRowBuilder().addComponents(
            new ButtonBuilder().setCustomId('skaw_ssrp:panel:workshops').setLabel('Workshop Management').setStyle(ButtonStyle.Primary),
            new ButtonBuilder().setCustomId('skaw_ssrp:panel:schedule').setLabel('Schedule Management').setStyle(ButtonStyle.Primary),
            new ButtonBuilder().setCustomId('skaw_ssrp:panel:mapping').setLabel('Forum Mapping').setStyle(ButtonStyle.Secondary),
            new ButtonBuilder().setCustomId('skaw_ssrp:panel:settings').setLabel('Reminder Settings').setStyle(ButtonStyle.Secondary),
        ),
        new ActionRowBuilder().addComponents(
            new ButtonBuilder().setCustomId('skaw_ssrp:panel:sync').setLabel('Member Sync').setStyle(ButtonStyle.Secondary),
            new ButtonBuilder().setCustomId('skaw_ssrp:panel:monitor').setLabel('Monitoring').setStyle(ButtonStyle.Secondary),
            new ButtonBuilder().setCustomId('skaw_ssrp:panel:history').setLabel('History').setStyle(ButtonStyle.Secondary),
            new ButtonBuilder().setCustomId('skaw_ssrp:panel:publish').setLabel('Publish Schedule').setStyle(ButtonStyle.Success),
            new ButtonBuilder().setCustomId('skaw_ssrp:panel:reminder_tracking').setLabel('Reminder Tracking').setStyle(ButtonStyle.Success),
        ),
        new ActionRowBuilder().addComponents(
            new ButtonBuilder().setCustomId('skaw_ssrp:panel:toggle').setLabel(state.enabled ? 'Disable SSRP System' : 'Enable SSRP System')
                .setStyle(state.enabled ? ButtonStyle.Danger : ButtonStyle.Success),
        ),
    ];
}
function backComponents() {
    return [new ActionRowBuilder().addComponents(
        new ButtonBuilder().setCustomId('skaw_ssrp:panel:home').setLabel('Kembali ke Panel').setStyle(ButtonStyle.Secondary),
    )];
}
function workshopListPayload(state, mode) {
    const title = mode === 'schedule' ? 'SCHEDULE MANAGEMENT' : mode === 'mapping' ? 'FORUM THREAD MAPPING' : 'WORKSHOP MANAGEMENT';
    const lines = state.workshops.slice().sort((a, b) => a.number - b.number).map(ws =>
        '**' + safe(ws.code, 24) + ' — ' + safe(ws.location, 60) + '** · '
        + (ws.active ? 'Aktif' : 'Nonaktif') + ' · ' + (ws.threadId ? '<#' + ws.threadId + '>' : 'Belum terhubung'));
    const options = state.workshops.slice().sort((a, b) => a.number - b.number).map(ws => ({
        label: (ws.code + ' — ' + ws.location).slice(0, 100), value: ws.id,
        description: (ws.active ? 'Aktif' : 'Nonaktif') + (ws.threadId ? ' · Terhubung' : ' · Belum terhubung'),
    }));
    const select = new StringSelectMenuBuilder().setCustomId('skaw_ssrp:select_ws:' + mode)
        .setPlaceholder('Pilih workshop').addOptions(options);
    const rows = [new ActionRowBuilder().addComponents(select)];
    if (mode === 'workshops') rows.push(new ActionRowBuilder().addComponents(
        new ButtonBuilder().setCustomId('skaw_ssrp:panel:add_ws').setLabel('Tambah Workshop').setStyle(ButtonStyle.Success),
        new ButtonBuilder().setCustomId('skaw_ssrp:panel:auto_map').setLabel('Auto Map Forum Posts').setStyle(ButtonStyle.Secondary),
        new ButtonBuilder().setCustomId('skaw_ssrp:panel:home').setLabel('Kembali').setStyle(ButtonStyle.Secondary),
    ));
    else rows.push(new ActionRowBuilder().addComponents(
        new ButtonBuilder().setCustomId('skaw_ssrp:panel:auto_map').setLabel('Auto Map Forum Posts').setStyle(ButtonStyle.Secondary),
        new ButtonBuilder().setCustomId('skaw_ssrp:panel:home').setLabel('Kembali').setStyle(ButtonStyle.Secondary),
    ));
    return {
        embeds: [new EmbedBuilder().setColor(SSRP.color).setTitle('SSRP · ' + title)
            .setDescription(lines.join('\n').slice(0, 3900) || 'Belum ada workshop.')
            .setFooter({ text: 'Pilih workshop dari menu di bawah.' })],
        components: rows, allowedMentions: { parse: [] },
    };
}
function workshopDetailPayload(ws, mode) {
    const schedule = DAY_ORDER.filter(day => (ws.schedule[String(day)] || []).length)
        .map(day => DAYS[day] + ': ' + ws.schedule[String(day)].map(id => '<@' + id + '>').join(', '));
    const embed = new EmbedBuilder().setColor(ws.active ? SSRP.color : 0x747f8d).setTitle('SSRP · ' + safe(ws.code, 30))
        .setDescription([
            '**Nama:** ' + safe(ws.name, 100), '**Lokasi:** ' + safe(ws.location, 100),
            '**Role:** ' + (ws.roleId ? '<@&' + ws.roleId + '>' : 'Belum diatur'),
            '**Status:** ' + (ws.active ? 'Aktif' : 'Nonaktif'),
            '**Forum post:** ' + (ws.threadId ? '<#' + ws.threadId + '>' : 'Belum dihubungkan'),
            '**Forum LunarPride:** ' + (ws.forumUrl || 'Belum diatur'),
            '**Anggota eligible:** ' + ws.memberIds.length, '**Penugasan perlu ditinjau:** ' + ws.needsReview.length,
            '', '**Jadwal mingguan:**', ...(schedule.length ? schedule : ['Belum ada penugasan.']),
        ].join('\n').slice(0, 3900)).setFooter({ text: 'ID permanen: ' + ws.id });
    const rows = [];
    if (mode === 'workshops') rows.push(new ActionRowBuilder().addComponents(
        new ButtonBuilder().setCustomId('skaw_ssrp:panel:edit_ws:' + ws.id).setLabel('Edit Workshop').setStyle(ButtonStyle.Primary),
        new ButtonBuilder().setCustomId('skaw_ssrp:panel:toggle_ws:' + ws.id).setLabel(ws.active ? 'Nonaktifkan' : 'Aktifkan').setStyle(ws.active ? ButtonStyle.Danger : ButtonStyle.Success),
    ));
    if (mode === 'workshops' || mode === 'schedule') rows.push(new ActionRowBuilder().addComponents(
        new ButtonBuilder().setCustomId('skaw_ssrp:panel:edit_schedule:' + ws.id).setLabel('Atur Jadwal').setStyle(ButtonStyle.Primary),
        new ButtonBuilder().setCustomId('skaw_ssrp:panel:home').setLabel('Kembali').setStyle(ButtonStyle.Secondary),
    ));
    else rows.push(new ActionRowBuilder().addComponents(
        new ButtonBuilder().setCustomId('skaw_ssrp:panel:map_thread:' + ws.id).setLabel('Hubungkan Forum Post').setStyle(ButtonStyle.Primary),
        new ButtonBuilder().setCustomId('skaw_ssrp:panel:home').setLabel('Kembali').setStyle(ButtonStyle.Secondary),
    ));
    return { embeds: [embed], components: rows, allowedMentions: { parse: [] } };
}
function modalField(id, label, value, max, required = true, style = TextInputStyle.Short, placeholder = '') {
    const input = new TextInputBuilder().setCustomId(id).setLabel(label).setStyle(style).setRequired(required).setMaxLength(max);
    if (value) input.setValue(String(value).slice(0, max));
    if (placeholder) input.setPlaceholder(placeholder);
    return new ActionRowBuilder().addComponents(input);
}
function addWorkshopModal() {
    const modal = new ModalBuilder().setCustomId('skaw_ssrp:modal:add_ws').setTitle('Tambah Workshop SSRP');
    modal.addComponents(
        modalField('number', 'Nomor workshop (0–9999)', '', 4, true, TextInputStyle.Short, '0, 4, 5, 10, ...'),
        modalField('name', 'Nama workshop / bisnis', '', 100, true, TextInputStyle.Short, 'StreetKing AutoWorks 0'),
        modalField('location', 'Lokasi workshop', '', 100, true, TextInputStyle.Short, 'Montgomery'),
        modalField('role', 'ID atau mention role workshop', '', 30, true, TextInputStyle.Short, '123456789012345678'),
        modalField('url', 'URL topik LunarPride', '', 500, true, TextInputStyle.Short, 'https://forum.lunarpride.net/topic/...'),
    );
    return modal;
}
function editWorkshopModal(ws) {
    const modal = new ModalBuilder().setCustomId('skaw_ssrp:modal:edit_ws:' + ws.id).setTitle('Edit ' + ws.code);
    modal.addComponents(
        modalField('number', 'Nomor workshop (0–9999)', String(ws.number), 4, true, TextInputStyle.Short, '0, 4, 5, 10, ...'),
        modalField('name', 'Nama workshop / bisnis', ws.name, 100),
        modalField('location', 'Lokasi workshop', ws.location, 100),
        modalField('role', 'ID atau mention role workshop', ws.roleId, 30),
        modalField('url', 'URL topik LunarPride', ws.forumUrl, 500),
    );
    return modal;
}
function scheduleModal(ws) {
    const value = DAY_ORDER.filter(day => (ws.schedule[String(day)] || []).length)
        .map(day => DAYS[day] + ': ' + ws.schedule[String(day)].join(', ')).join('\n');
    const modal = new ModalBuilder().setCustomId('skaw_ssrp:modal:schedule:' + ws.id).setTitle('Atur Jadwal ' + ws.code);
    modal.addComponents(modalField(
        'schedule', 'Hari: Discord ID atau mention', value, 4000, false,
        TextInputStyle.Paragraph, 'Senin: 123456789012345678\nKamis: 123456789012345678\nSabtu: 123456789012345678',
    ));
    return modal;
}
function threadModal(ws) {
    const modal = new ModalBuilder().setCustomId('skaw_ssrp:modal:map_thread:' + ws.id).setTitle('Hubungkan Post ' + ws.code);
    modal.addComponents(modalField('thread', 'ID post/thread Discord', '', 20, true, TextInputStyle.Short, 'Masukkan ID thread di #mechanic-ssrp'));
    return modal;
}
function settingsModal(state) {
    const start = state.reminders.startMinute;
    const time = String(Math.floor(start / 60)).padStart(2, '0') + ':' + String(start % 60).padStart(2, '0');
    const modal = new ModalBuilder().setCustomId('skaw_ssrp:modal:settings').setTitle('SSRP · Reminder Settings');
    modal.addComponents(
        modalField('start', 'Waktu mulai (WIB, HH:MM)', time, 5),
        modalField('interval', 'Interval reminder (menit)', state.reminders.intervalMinutes, 3),
    );
    return modal;
}
function parseTime(value) {
    const match = String(value || '').trim().match(/^([01]\d|2[0-3]):([0-5]\d)$/);
    if (!match) throw new Error('Format waktu harus HH:MM, contoh 15:00.');
    return Number(match[1]) * 60 + Number(match[2]);
}
async function saveWorkshop(client, guild, id, form, actorId, isNew) {
    const number = parseSsrpWorkshopNumber(form.number);
    const name = clean(form.name, 100), location = clean(form.location, 100);
    const roleId = validId(form.role), forumUrl = String(form.url || '').trim();
    if (!name || !location || !roleId) throw new Error('Nama, lokasi, dan role workshop wajib diisi.');
    if (!isValidLunarPrideUrl(forumUrl)) throw new Error('URL harus berasal dari forum.lunarpride.net/topic/.');
    if (!await guild.roles.fetch(roleId).catch(() => null)) throw new Error('Role workshop tidak ditemukan di server.');
    return withLock(guild.id, async () => {
        const state = await readState(client, guild.id);
        const duplicate = state.workshops.find(item => item.id !== id && item.number === number);
        if (duplicate) {
            throw new Error('Nomor WS ' + number + ' sudah digunakan oleh ' + duplicate.code + '. Setiap nomor workshop harus unik.');
        }
        let ws;
        if (isNew) {
            if (state.workshops.length >= 25) throw new Error('Batas saat ini 25 workshop agar seluruhnya dapat dikelola melalui menu Discord.');
            ws = normalizeWorkshop({
                id: 'ws-' + randomUUID(), number, code: 'WS ' + number, name, location, roleId, forumUrl,
                active: true, schedule: {}, scheduleManaged: false, memberIds: [], createdAt: new Date().toISOString(),
            });
            state.workshops.push(ws);
        } else {
            ws = state.workshops.find(item => item.id === id);
            if (!ws) throw new Error('Workshop tidak ditemukan.');
            if (ws.roleId !== roleId) {
                for (const [day, ids] of Object.entries(ws.schedule)) for (const userId of ids) {
                    addNeedsReview(ws, userId, 'Role workshop berubah; validasi ulang penugasan.');
                }
                ws.memberIds = [];
            }
            Object.assign(ws, { number, code: 'WS ' + number, name, location, roleId, forumUrl, updatedAt: new Date().toISOString() });
        }
        state.workshops.sort(compareWorkshopsByNumber);
        await writeState(client, guild.id, state, actorId);
        return ws;
    });
}
async function saveWorkshopSchedule(client, guild, id, input, actorId) {
    const schedule = parseSsrpScheduleInput(input);
    const state = await readState(client, guild.id);
    const ws = state.workshops.find(item => item.id === id);
    if (!ws) throw new Error('Workshop tidak ditemukan.');
    for (const ids of Object.values(schedule)) for (const userId of ids) {
        const member = guild.members.cache.get(userId) || await guild.members.fetch(userId).catch(() => null);
        if (!isEligibleSsrpMember(member, ws.roleId)) {
            throw new Error('Anggota <@' + userId + '> harus memiliki role Company Staff, Mechanic Division, dan role workshop ini.');
        }
    }
    await withLock(guild.id, async () => {
        const latest = await readState(client, guild.id);
        const current = latest.workshops.find(item => item.id === id);
        if (!current) throw new Error('Workshop tidak ditemukan.');
        current.schedule = schedule;
        current.scheduleManaged = true;
        current.needsReview = [];
        current.updatedAt = new Date().toISOString();
        await writeState(client, guild.id, latest, actorId);
    });
}
async function mapWorkshopThread(client, guild, id, threadId, actorId) {
    const thread = await client.channels.fetch(validId(threadId)).catch(() => null);
    if (!isForumThread(thread)) throw new Error('Post harus merupakan thread dalam #mechanic-ssrp.');
    await withLock(guild.id, async () => {
        const state = await readState(client, guild.id);
        const ws = state.workshops.find(item => item.id === id);
        if (!ws) throw new Error('Workshop tidak ditemukan.');
        if (state.workshops.some(item => item.id !== id && item.threadId === thread.id)) throw new Error('Post tersebut sudah dipetakan ke workshop lain.');
        ws.threadId = thread.id;
        ws.updatedAt = new Date().toISOString();
        await writeState(client, guild.id, state, actorId);
    });
}
export async function refreshScheduleIfPublished(client, guild) {
    const state = await readState(client, guild.id);
    if (!state.scheduleMessageId) return false;
    try {
        await publishSsrpSchedule(client, guild);
        return true;
    } catch (error) {
        logger.warn('[SSRP] Schedule refresh failed; queued for retry: ' + error.message);
        await withLock(guild.id, async () => {
            const latest = await readState(client, guild.id);
            latest.scheduleNeedsPublish = true;
            await writeState(client, guild.id, latest);
        }).catch(markError => logger.error('[SSRP] Could not persist pending schedule refresh:', markError));
        return false;
    }
}

async function validateSsrpActivation(guild, state) {
    const scheduleChannel = await guild.channels.fetch(state.scheduleChannelId).catch(() => null);
    if (!scheduleChannel?.isTextBased?.() || typeof scheduleChannel.send !== 'function') {
        throw new Error('Channel #ssrp-schedule tidak ditemukan atau bot tidak dapat mengirim pesan ke sana.');
    }
    const forum = await guild.channels.fetch(state.forumChannelId).catch(() => null);
    if (!forum || forum.type !== ChannelType.GuildForum) {
        throw new Error('Channel #mechanic-ssrp tidak ditemukan atau bukan Forum Channel.');
    }
    const botMember = guild.members.me || await guild.members.fetchMe().catch(() => null);
    if (!botMember) throw new Error('Bot tidak dapat memverifikasi permission channel.');
    const schedulePermissions = scheduleChannel.permissionsFor(botMember);
    if (!schedulePermissions?.has([
        PermissionFlagsBits.ViewChannel,
        PermissionFlagsBits.ReadMessageHistory,
        PermissionFlagsBits.SendMessages,
        PermissionFlagsBits.EmbedLinks,
    ])) {
        throw new Error('Bot membutuhkan View Channel, Read Message History, Send Messages, dan Embed Links di #ssrp-schedule.');
    }
    const forumPermissions = forum.permissionsFor(botMember);
    if (!forumPermissions?.has([
        PermissionFlagsBits.ViewChannel,
        PermissionFlagsBits.ReadMessageHistory,
        PermissionFlagsBits.SendMessagesInThreads,
        PermissionFlagsBits.EmbedLinks,
    ])) {
        throw new Error('Bot membutuhkan View Channel, Read Message History, Send Messages in Threads, dan Embed Links di #mechanic-ssrp.');
    }
    const missing = [];
    for (const ws of state.workshops.filter(item => item.active)) {
        if (!ws.threadId) {
            missing.push(ws.code + ' (belum dipetakan)');
            continue;
        }
        const thread = await guild.channels.fetch(ws.threadId).catch(() => null);
        if (!isForumThread(thread)) {
            missing.push(ws.code + ' (thread tidak valid / bukan di #mechanic-ssrp)');
            continue;
        }
        const threadPermissions = thread.permissionsFor(botMember);
        if (!threadPermissions?.has([
            PermissionFlagsBits.ViewChannel,
            PermissionFlagsBits.ReadMessageHistory,
            PermissionFlagsBits.SendMessagesInThreads,
            PermissionFlagsBits.EmbedLinks,
        ])) {
            missing.push(ws.code + ' (permission thread belum cukup)');
        }
        if (!await guild.roles.fetch(ws.roleId).catch(() => null)) {
            missing.push(ws.code + ' (role workshop tidak ditemukan)');
        }
    }
    if (missing.length) {
        throw new Error('Konfigurasi belum lengkap. Periksa: ' + missing.join(', ') + '. Gunakan Forum Mapping dan Workshop Management.');
    }
}
function buildMonitoringEmbed(state) {
    const week = getSsrpWeekInfo();
    const lines = [];
    for (const ws of state.workshops.filter(item => item.active).sort((a, b) => a.number - b.number)) {
        const assigned = ws.schedule[String(week.weekday)] || [];
        const todays = state.submissions.filter(item => item.workshopId === ws.id && item.scheduleDate === week.dateKey);
        const completed = todays.filter(item => item.status === 'completed').length;
        const pending = todays.filter(item => item.status === 'pending_review').length;
        const awaiting = todays.filter(item => item.status === 'approved_awaiting_url').length;
        lines.push('**' + safe(ws.code, 30) + ' — ' + safe(ws.location, 70) + '**');
        lines.push('Petugas hari ini: ' + (assigned.length ? assigned.map(id => '<@' + id + '>').join(', ') : 'Tidak ada jadwal'));
        lines.push('Status: ' + completed + ' Completed · ' + pending + ' Pending · ' + awaiting + ' Menunggu URL');
        lines.push('Forum: ' + (ws.threadId ? '<#' + ws.threadId + '>' : 'Belum terhubung'));
        if (ws.needsReview.length) lines.push('⚠ Penugasan perlu ditinjau: ' + ws.needsReview.length);
        lines.push('');
    }
    return new EmbedBuilder().setColor(SSRP.color).setTitle('SSRP · MONITORING')
        .setDescription(lines.join('\n').slice(0, 3900) || 'Belum ada workshop aktif.')
        .setFooter({ text: 'Tanggal ' + week.dateKey + ' · Asia/Jakarta' }).setTimestamp(new Date());
}
function buildHistoryEmbed(state) {
    const recent = state.submissions.slice(-12).reverse();
    const lines = recent.map(item =>
        '**' + safe(item.workshopCode, 24) + ' — ' + safe(item.location, 60) + '**'
        + '\n<@' + item.submitterId + '> · ' + submissionStatus(item.status)
        + '\n<t:' + Math.floor(new Date(item.createdAt).getTime() / 1000) + ':R>'
        + (item.lunarPrideUrl ? ' · [LunarPride](' + item.lunarPrideUrl + ')' : ''));
    return new EmbedBuilder().setColor(SSRP.color).setTitle('SSRP · SUBMISSION HISTORY')
        .setDescription(lines.join('\n\n').slice(0, 3900) || 'Belum ada laporan SSRP.')
        .setFooter({ text: 'Menampilkan maksimal 12 laporan terbaru.' }).setTimestamp(new Date());
}


function reminderStatusLabel(status) {
    switch (status) {
        case 'sent': return '✅ SENT';
        case 'failed': return '❌ FAILED';
        case 'attempting': return '🟡 ATTEMPTING';
        case 'skipped-completed': return '⏭️ SKIPPED · COMPLETED';
        case 'skipped-ineligible': return '⚠️ SKIPPED · ROLE / MEMBER';
        case 'skipped-unscheduled': return '⏭️ SKIPPED · SCHEDULE CHANGED';
        case 'skipped-disabled': return '⏸️ SKIPPED · SYSTEM DISABLED';
        default: return '⚪ ' + clean(status || 'UNKNOWN', 40).toUpperCase();
    }
}
export function buildSsrpReminderTrackingEmbed(state, date = new Date()) {
    const day = getSsrpWeekInfo(date);
    const today = (Array.isArray(state.reminderHistory) ? state.reminderHistory : [])
        .filter(item => item.date === day.dateKey)
        .sort((a, b) => new Date(b.at || b.attemptedAt || 0).getTime() - new Date(a.at || a.attemptedAt || 0).getTime());
    const scheduledCount = state.workshops.filter(ws => ws.active)
        .reduce((total, ws) => total + (ws.schedule[String(day.weekday)] || []).length, 0);
    const count = status => today.filter(item => item.status === status).length;
    const skipped = today.filter(item => String(item.status || '').startsWith('skipped-')).length;
    const timeSlots = getSsrpReminderMinutes(state.reminders).map(value =>
        String(Math.floor(value / 60)).padStart(2, '0') + ':' + String(value % 60).padStart(2, '0')).join(' · ');
    const lines = [
        '**Tanggal:** ' + day.dateKey + ' · Asia/Jakarta',
        '**Sistem SSRP:** ' + (state.enabled ? '🟢 ENABLED' : '⚪ DISABLED'),
        '**Petugas terjadwal hari ini:** ' + scheduledCount,
        '**Percobaan tercatat:** ' + today.length,
        '✅ SENT: **' + count('sent') + '**  ·  ❌ FAILED: **' + count('failed') + '**',
        '⏭️ SKIPPED: **' + skipped + '**  ·  🟡 ATTEMPTING: **' + count('attempting') + '**',
        '**Slot reminder WIB:** ' + (timeSlots || 'Belum diatur'),
        '',
        '**RIWAYAT PENGIRIMAN TERBARU**',
    ];
    const recent = today.slice(0, 12);
    if (!recent.length) {
        lines.push('Belum ada percobaan reminder yang tercatat untuk hari ini.');
        lines.push('Riwayat akan muncul otomatis ketika slot reminder berjalan.');
    } else {
        for (const item of recent) {
            const timestamp = new Date(item.at || item.attemptedAt || 0);
            const time = Number.isNaN(timestamp.getTime())
                ? '--:--'
                : new Intl.DateTimeFormat('id-ID', {
                    timeZone: SSRP.timezone, hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
                }).format(timestamp);
            const workshop = clean(item.workshop || item.workshopCode || 'Workshop', 24);
            const location = clean(item.location || '', 50);
            const name = clean(item.memberName || '', 70);
            const identity = name || (item.userId ? '<@' + item.userId + '>' : 'Anggota tidak diketahui');
            lines.push('');
            lines.push('**' + safe(workshop, 24) + (location ? ' — ' + safe(location, 50) : '') + '**');
            lines.push(identity + ' · ' + time + ' WIB · **' + reminderStatusLabel(item.status) + '**');
            const detail = clean(item.reason || item.error, 170);
            if (detail) lines.push('Alasan: ' + safe(detail, 170));
        }
    }
    return new EmbedBuilder().setColor(SSRP.color).setTitle('SSRP · REMINDER DELIVERY TRACKING')
        .setDescription(lines.join('\n').slice(0, 3900))
        .setFooter({ text: 'Menampilkan maksimal 12 percobaan terbaru hari ini · Riwayat tersimpan di database.' })
        .setTimestamp(new Date());
}
function reminderTrackingComponents() {
    return [new ActionRowBuilder().addComponents(
        new ButtonBuilder().setCustomId('skaw_ssrp:panel:tracking_refresh').setLabel('Refresh Tracking').setStyle(ButtonStyle.Primary),
        new ButtonBuilder().setCustomId('skaw_ssrp:panel:home').setLabel('Kembali ke Panel').setStyle(ButtonStyle.Secondary),
    )];
}

export async function openSsrpPanel(interaction, client = interaction.client) {
    if (!interaction.inGuild?.() || !interaction.guild) return replyPrivate(interaction, '/ssrp hanya dapat digunakan di server.');
    const member = await memberForInteraction(interaction);
    if (!isManagement(member)) return replyPrivate(interaction, 'Panel /ssrp hanya dapat digunakan oleh Management Company | SKAW.');
    const state = await readState(client, interaction.guildId);
    return interaction.reply({ embeds: [homeEmbed(state)], components: homeComponents(state), flags: MessageFlags.Ephemeral, allowedMentions: { parse: [] } });
}
function isSsrpComponent(interaction) {
    return String(interaction?.customId || '').startsWith('skaw_ssrp:')
        && (interaction.isButton?.() || interaction.isStringSelectMenu?.() || interaction.isModalSubmit?.());
}
export function isSsrpInteraction(interaction) { return isSsrpComponent(interaction); }

async function renderHome(interaction, client) {
    const state = await readState(client, interaction.guildId);
    return interaction.update({ embeds: [homeEmbed(state)], components: homeComponents(state), allowedMentions: { parse: [] } });
}
async function renderList(interaction, client, mode) {
    const state = await readState(client, interaction.guildId);
    return interaction.update(workshopListPayload(state, mode));
}
export async function handleSsrpInteraction(interaction, client = interaction.client) {
    if (!isSsrpComponent(interaction)) return false;
    const parts = String(interaction.customId).split(':');
    try {
        if (parts[1] === 'approve' || parts[1] === 'revision') {
            await handleReviewButton(interaction, client, parts[1], parts[2]);
            return true;
        }
        if (parts[1] === 'url') {
            await handleUrlButton(interaction, client, parts[2]);
            return true;
        }
        if (!interaction.inGuild?.() || !interaction.guild) {
            return replyPrivate(interaction, 'Pengaturan SSRP hanya dapat digunakan di server.');
        }
        if (parts[1] === 'modal') {
            const kind = parts[2], id = parts[3];
            if (kind === 'url') {
                await interaction.deferReply({ flags: MessageFlags.Ephemeral });
                await handleUrlModal(interaction, client, id);
                return true;
            }
            const actor = await memberForInteraction(interaction);
            if (kind === 'revision') {
                await interaction.deferReply({ flags: MessageFlags.Ephemeral });
                await handleRevisionModal(interaction, client, id);
                return true;
            }
            if (!isManagement(actor)) return replyPrivate(interaction, 'Pengaturan SSRP hanya untuk Management Company | SKAW.');
            await interaction.deferReply({ flags: MessageFlags.Ephemeral });
            if (kind === 'add_ws' || kind === 'edit_ws') {
                const form = {
                    number: interaction.fields.getTextInputValue('number'),
                    name: interaction.fields.getTextInputValue('name'),
                    location: interaction.fields.getTextInputValue('location'),
                    role: interaction.fields.getTextInputValue('role'),
                    url: interaction.fields.getTextInputValue('url'),
                };
                const ws = await saveWorkshop(client, interaction.guild, kind === 'add_ws' ? null : id, form, interaction.user.id, kind === 'add_ws');
                await refreshScheduleIfPublished(client, interaction.guild);
                return replyPrivate(interaction, '✅ ' + ws.code + ' berhasil disimpan.');
            }
            if (kind === 'schedule') {
                await saveWorkshopSchedule(client, interaction.guild, id, interaction.fields.getTextInputValue('schedule'), interaction.user.id);
                await refreshScheduleIfPublished(client, interaction.guild);
                return replyPrivate(interaction, '✅ Jadwal workshop berhasil diperbarui.');
            }
            if (kind === 'map_thread') {
                await mapWorkshopThread(client, interaction.guild, id, interaction.fields.getTextInputValue('thread'), interaction.user.id);
                return replyPrivate(interaction, '✅ Post forum berhasil dihubungkan ke workshop.');
            }
            if (kind === 'settings') {
                const startMinute = parseTime(interaction.fields.getTextInputValue('start'));
                const intervalMinutes = Number(interaction.fields.getTextInputValue('interval'));
                if (!Number.isInteger(intervalMinutes) || intervalMinutes < 15 || intervalMinutes > 720) throw new Error('Interval reminder harus 15–720 menit.');
                await withLock(interaction.guildId, async () => {
                    const state = await readState(client, interaction.guildId);
                    state.reminders = { startMinute, intervalMinutes };
                    state.reminderAttempts = {};
                    await writeState(client, interaction.guildId, state, interaction.user.id);
                });
                return replyPrivate(interaction, '✅ Reminder diperbarui: mulai ' + interaction.fields.getTextInputValue('start') + ' WIB, setiap ' + intervalMinutes + ' menit.');
            }
            return replyPrivate(interaction, 'Form SSRP tidak dikenali.');
        }
        if (interaction.isStringSelectMenu?.() && parts[1] === 'select_ws') {
            const currentMember = await memberForInteraction(interaction);
            if (!isManagement(currentMember)) return replyPrivate(interaction, 'Panel hanya untuk Management Company | SKAW.');
            const mode = parts[2] || 'workshops';
            const state = await readState(client, interaction.guildId);
            const ws = state.workshops.find(item => item.id === interaction.values?.[0]);
            if (!ws) return replyPrivate(interaction, 'Workshop tidak ditemukan.');
            return interaction.update(workshopDetailPayload(ws, mode));
        }
        if (interaction.isButton?.() && parts[1] === 'panel') {
            const action = parts[2], id = parts[3];
            const actor = await memberForInteraction(interaction);
            if (!isManagement(actor)) return replyPrivate(interaction, 'Panel hanya untuk Management Company | SKAW.');
            if (action === 'home') return renderHome(interaction, client);
            if (['workshops', 'schedule', 'mapping'].includes(action)) return renderList(interaction, client, action);
            if (action === 'settings') return interaction.showModal(settingsModal(await readState(client, interaction.guildId)));
            if (action === 'reminder_tracking' || action === 'tracking_refresh') {
                const state = await readState(client, interaction.guildId);
                return interaction.update({
                    embeds: [buildSsrpReminderTrackingEmbed(state)],
                    components: reminderTrackingComponents(),
                    allowedMentions: { parse: [] },
                });
            }
            if (action === 'monitor' || action === 'history') {
                const state = await readState(client, interaction.guildId);
                const embed = action === 'monitor' ? buildMonitoringEmbed(state) : buildHistoryEmbed(state);
                return interaction.update({ embeds: [embed], components: backComponents(), allowedMentions: { parse: [] } });
            }
            if (action === 'add_ws') return interaction.showModal(addWorkshopModal());
            if (action === 'edit_ws' || action === 'edit_schedule' || action === 'map_thread') {
                const state = await readState(client, interaction.guildId);
                const ws = state.workshops.find(item => item.id === id);
                if (!ws) return replyPrivate(interaction, 'Workshop tidak ditemukan.');
                if (action === 'edit_ws') return interaction.showModal(editWorkshopModal(ws));
                if (action === 'edit_schedule') return interaction.showModal(scheduleModal(ws));
                return interaction.showModal(threadModal(ws));
            }
            if (action === 'toggle_ws') {
                await withLock(interaction.guildId, async () => {
                    const state = await readState(client, interaction.guildId);
                    const ws = state.workshops.find(item => item.id === id);
                    if (!ws) throw new Error('Workshop tidak ditemukan.');
                    ws.active = !ws.active;
                    ws.updatedAt = new Date().toISOString();
                    await writeState(client, interaction.guildId, state, interaction.user.id);
                });
                await refreshScheduleIfPublished(client, interaction.guild);
                const state = await readState(client, interaction.guildId);
                return interaction.update(workshopDetailPayload(state.workshops.find(ws => ws.id === id), 'workshops'));
            }
            if (action === 'auto_map') {
                await interaction.deferReply({ flags: MessageFlags.Ephemeral });
                const result = await autoMapSsrpForumThreads(client, interaction.guild, interaction.user.id);
                return interaction.editReply('✅ Auto mapping selesai. Post ditemukan: ' + result.discovered + ' · workshop terhubung: ' + result.mapped + '. Periksa hasil mapping sebelum mengaktifkan sistem.');
            }
            if (action === 'sync') {
                await interaction.deferReply({ flags: MessageFlags.Ephemeral });
                const result = await syncSsrpMembers(client, interaction.guild, interaction.user.id, { rebalance: true });
                return interaction.editReply('✅ Sinkronisasi selesai. Anggota diperiksa: ' + result.membersFetched + ' · anggota eligible: ' + result.eligibleMembers + ' · penugasan perlu ditinjau: ' + result.needsReview + '.');
            }
            if (action === 'publish') {
                await interaction.deferReply({ flags: MessageFlags.Ephemeral });
                await publishSsrpSchedule(client, interaction.guild, interaction.user.id);
                return interaction.editReply('✅ Jadwal diterbitkan atau diperbarui di <#' + SSRP.scheduleChannelId + '>.');
            }
            if (action === 'toggle') {
                await interaction.deferUpdate();
                const state = await readState(client, interaction.guildId);
                const enabling = !state.enabled;
                if (enabling) {
                    await validateSsrpActivation(interaction.guild, state);
                    await syncSsrpMembers(client, interaction.guild, interaction.user.id);
                }
                await withLock(interaction.guildId, async () => {
                    const latest = await readState(client, interaction.guildId);
                    latest.enabled = enabling;
                    await writeState(client, interaction.guildId, latest, interaction.user.id);
                });
                try {
                    await publishSsrpSchedule(client, interaction.guild, interaction.user.id);
                } catch (error) {
                    if (enabling) {
                        await withLock(interaction.guildId, async () => {
                            const latest = await readState(client, interaction.guildId);
                            latest.enabled = false;
                            await writeState(client, interaction.guildId, latest, interaction.user.id);
                        });
                        throw new Error('Aktivasi SSRP dibatalkan karena jadwal tidak berhasil diterbitkan: ' + clean(error?.message || error, 240));
                    }
                    throw error;
                }
                const latest = await readState(client, interaction.guildId);
                return interaction.editReply({ embeds: [homeEmbed(latest)], components: homeComponents(latest), allowedMentions: { parse: [] } });
            }
        }
        return false;
    } catch (error) {
        logger.error('[SSRP] Interaction handler failed:', error);
        return replyPrivate(interaction, '❌ SSRP: ' + clean(error?.message || error, 800));
    }
}

export async function processSsrpAutomation(client) {
    if (!client?.db || client.db.isDegraded?.()) return { skipped: 'database-unavailable' };
    const totals = { guilds: 0, syncs: 0, published: 0, errors: 0, rosterReconciliations: 0, rebalancedWorkshops: [], workshopDiagnostics: [] };
    for (const guild of client.guilds.cache.values()) {
        if (running.has(guild.id)) continue;
        running.add(guild.id);
        try {
            let state = await readState(client, guild.id);

            // Re-render existing announcement once when the public schedule format changes.
            if (state.scheduleMessageId && state.scheduleDesignVersion < 23) {
                await publishSsrpSchedule(client, guild);
                state = await readState(client, guild.id);
            }

            // Roster allocation has its own one-time migration marker. It must not
            // depend on the message design version, which publish updates separately.
            if (state.rosterAllocationVersion < 6) {
                const result = await syncSsrpMembers(client, guild, null, { rebalance: true, suppressPublish: true });
                await publishSsrpSchedule(client, guild);
                totals.rosterReconciliations++;
                totals.rebalancedWorkshops.push(...result.rebalancedWorkshops.map(name => guild.id + ':' + name));
                totals.workshopDiagnostics.push(...result.workshopDiagnostics.map(item => ({ guildId: guild.id, ...item })));
                state = await readState(client, guild.id);
                state.rosterAllocationVersion = 6;
                startupRosterSynced.add(guild.id);
                await writeState(client, guild.id, state);
                state = await readState(client, guild.id);
                logger.info('[SSRP] Initial roster allocation reconciliation completed for guild '
                    + guild.id + '; rebalanced workshops: '
                    + (result.rebalancedWorkshops.join(', ') || 'none')
                    + '; workshop diagnostics: ' + JSON.stringify(result.workshopDiagnostics));
            }
            if (!startupRosterSynced.has(guild.id)) {
                const syncResult = await syncSsrpMembers(client, guild, null, { rebalance: true });
                startupRosterSynced.add(guild.id);
                state = await readState(client, guild.id);
                totals.syncs++;
                logger.info('[SSRP] Startup member sync completed for guild ' + guild.id
                    + '; members fetched: ' + syncResult.membersFetched
                    + '; eligible assignments: ' + syncResult.eligibleMembers
                    + '; stale schedule IDs removed or roster changes: ' + syncResult.rosterChanged);
            }

            if (state.scheduleMessageId && state.scheduleNeedsPublish) {
                await publishSsrpSchedule(client, guild)
                    .catch(error => logger.warn('[SSRP] Pending schedule publish retry failed: ' + error.message));
                state = await readState(client, guild.id);
            }

            // Keep the public calendar current even when SSRP reminders are disabled.
            // The Sunday 00:00 WIB rollover publishes the next Monday-Sunday period;
            // the same week key is retained when Monday arrives, preventing a duplicate post.
            if (state.scheduleMessageId && state.lastAnnouncementWeekKey !== getSsrpScheduleWeekInfo().weekKey) {
                await publishSsrpSchedule(client, guild)
                    .then(() => totals.published++)
                    .catch(error => logger.warn('[SSRP] Weekly schedule refresh failed: ' + error.message));
                state = await readState(client, guild.id);
            }

            if (!state.enabled) continue;
            totals.guilds++;
            // Send due reminders first so a full member sync cannot delay the 15:00/18:00/21:00 slots.
            await processSsrpReminders(client, guild, new Date());
            state = await readState(client, guild.id);
            if (!state.lastMemberSyncAt || Date.now() - state.lastMemberSyncAt >= 5 * 60 * 1000) {
                await syncSsrpMembers(client, guild, null, { rebalance: true }).catch(error => logger.warn('[SSRP] Member sync failed: ' + error.message));
                state = await readState(client, guild.id);
                totals.syncs++;
            }
        } catch (error) {
            totals.errors++;
            logger.error('[SSRP] Automation failed for guild ' + guild.id + ':', error);
        } finally { running.delete(guild.id); }
    }
    return totals;
}
