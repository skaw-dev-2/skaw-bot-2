import test from 'node:test';
import assert from 'node:assert/strict';
import {
    MECHANIC_DUTY,
    getMechanicDutyState,
    getMechanicDutyNoReportElapsed,
    normalizeMechanicReminderDeliveryState,
    shouldAttemptMechanicDutyReminder,
    getMechanicDutyDmFailureReason,
    mapMechanicDutyThread,
    processMechanicDutyMonitoring,
    sendManualMechanicDutyReminderSweep,
    normalizeMechanicIcName,
    parseMechanicDutyReport,
} from '../services/mechanicDutyService.js';

const GUILD_ID = '77777777777777777';
const MEMBER_ID = '12345678901234567';
const THREAD_ID = '88888888888888888';

function createRuntime() {
    const store = new Map();
    const thread = {
        id: THREAD_ID,
        parentId: MECHANIC_DUTY.forumChannelId,
        name: 'Jimi_Oscar (WS 3)',
        isThread: () => true,
        messages: {
            async fetch() {
                return { size: 0, values: () => [] };
            },
        },
    };
    const dashboardMessages = [];
    const sentDirectMessages = [];
    const dashboardChannel = {
        id: MECHANIC_DUTY.managementChannelId,
        guildId: GUILD_ID,
        isTextBased: () => true,
        isDMBased: () => false,
        permissionsFor: () => ({ has: () => true }),
        messages: {
            async fetch() {
                return dashboardMessages.find(item => item.id === 'dashboard') || null;
            },
        },
        async send(payload) {
            const message = {
                id: 'dashboard',
                payload,
                async edit(next) { this.payload = { ...this.payload, ...next }; return this; },
            };
            dashboardMessages.push(message);
            return message;
        },
    };
    const roles = new Map([
        [MECHANIC_DUTY.mechanicDivisionRoleId, { id: MECHANIC_DUTY.mechanicDivisionRoleId }],
        [MECHANIC_DUTY.managementRoleId, { id: MECHANIC_DUTY.managementRoleId }],
        [MECHANIC_DUTY.workshopOwnerRoleId, { id: MECHANIC_DUTY.workshopOwnerRoleId }],
        [MECHANIC_DUTY.absenceRoleId, { id: MECHANIC_DUTY.absenceRoleId }],
        [MECHANIC_DUTY.civilianRoleId, { id: MECHANIC_DUTY.civilianRoleId }],
        ...Object.values(MECHANIC_DUTY.warningRoleIds).map(id => [id, { id }]),
    ]);
    const member = {
        id: MEMBER_ID,
        displayName: 'Different Discord Nickname',
        roles: { cache: new Set([MECHANIC_DUTY.mechanicDivisionRoleId]) },
        async send(payload) {
            sentDirectMessages.push(payload);
            return { id: 'dm-message-' + sentDirectMessages.length };
        },
    };
    const client = {
        db: {
            isDegraded: () => false,
            isAvailable: () => true,
            async get(key, fallback = null) {
                return store.has(key) ? structuredClone(store.get(key)) : fallback;
            },
            async set(key, value) { store.set(key, structuredClone(value)); },
        },
        channels: {
            async fetch(id) {
                if (id === THREAD_ID) return thread;
                if (id === MECHANIC_DUTY.managementChannelId) return dashboardChannel;
                return null;
            },
        },
    };
    const guild = {
        id: GUILD_ID,
        roles: { cache: roles },
        members: { cache: new Map([[MEMBER_ID, member]]), async fetch(id) { return id === MEMBER_ID ? member : null; } },
        channels: { async fetch(id) { return id === MECHANIC_DUTY.managementChannelId ? dashboardChannel : null; } },
    };
    client.guilds = { cache: new Map([[GUILD_ID, guild]]) };
    return { client, guild, member, thread, store, dashboardMessages, sentDirectMessages };
}

test('underscore, dash and spaces in IC names are treated as the same name', () => {
    assert.equal(normalizeMechanicIcName('Jimi_Oscar'), normalizeMechanicIcName('jimi oscar'));
    assert.equal(normalizeMechanicIcName('Jimi-Oscar'), normalizeMechanicIcName(' JIMI   OSCAR '));
});

test('a report is valid only when the template and all three fields match the mapped IC name', () => {
    const report = [
        '** FORMAT SS SUBMIT REPORT DUTY **',
        '',
        '> Nama           : Jimi Oscar',
        '> Tgl Submit    : 15/12/2026',
        '> Jam Submit  : 14:30',
    ].join('\n');
    const parsed = parseMechanicDutyReport(report, 'Jimi_Oscar');
    assert.equal(parsed.valid, true);
    assert.equal(parsed.fields.name, 'Jimi Oscar');
    assert.equal(parsed.fields.submitDate, '15/12/2026');
    assert.equal(parsed.fields.submitTime, '14:30');
});

test('a normal message, incomplete template or different IC name is not a valid report', () => {
    assert.equal(parseMechanicDutyReport('Izin telat report ya', 'Jimi_Oscar').valid, false);
    const incomplete = '** FORMAT SS SUBMIT REPORT DUTY **\n> Nama: Jimi Oscar\n> Tgl Submit: 15/12/2026';
    assert.equal(parseMechanicDutyReport(incomplete, 'Jimi_Oscar').reason, 'incomplete-fields');
    const wrongName = '** FORMAT SS SUBMIT REPORT DUTY **\n> Nama: Jimi Alex\n> Tgl Submit: 15/12/2026\n> Jam Submit: 14:30';
    assert.equal(parseMechanicDutyReport(wrongName, 'Jimi_Oscar').reason, 'name-mismatch');
});

test('dashboard No report duration follows the last valid report even when monitoringSince was reset', () => {
    const now = Date.UTC(2026, 11, 17, 2, 33); // 17 Dec 2026, 09:33 WIB
    const lastValidReportAt = Date.UTC(2026, 11, 15, 12, 37); // 15 Dec 2026, 19:37 WIB
    const monitoringSince = now - ((20 * 60 + 42) * 60 * 1000);

    assert.equal(
        getMechanicDutyNoReportElapsed({ lastValidReportAt, monitoringSince }, now),
        (37 * 60 + 56) * 60 * 1000,
    );
});

test('dashboard No report duration falls back to monitoring start when no valid report exists', () => {
    const now = Date.UTC(2026, 11, 17, 2, 33);
    const monitoringSince = now - (4 * 60 + 15) * 60 * 1000;
    assert.equal(
        getMechanicDutyNoReportElapsed({ lastValidReportAt: null, monitoringSince }, now),
        (4 * 60 + 15) * 60 * 1000,
    );
});

test('legacy failed DM attempts are reopened and scheduled for retry', () => {
    const failedAt = Date.UTC(2026, 11, 15, 13, 0);
    const normalized = normalizeMechanicReminderDeliveryState({
        lastReminderAt: failedAt,
        lastError: 'DM gagal: DiscordAPIError[50007]: Cannot send messages to this user',
    });
    assert.equal(normalized.lastReminderAt, null);
    assert.equal(normalized.lastReminderAttemptAt, failedAt);
    assert.equal(normalized.nextReminderAttemptAt, failedAt + 6 * 60 * 60 * 1000);
    assert.equal(normalized.dmFailureCount, 1);
});

test('successfully delivered reminder stays complete and does not send again', () => {
    const deliveredAt = Date.UTC(2026, 11, 15, 13, 0);
    const normalized = normalizeMechanicReminderDeliveryState({ lastReminderAt: deliveredAt });
    assert.equal(normalized.lastReminderAt, deliveredAt);
    assert.equal(shouldAttemptMechanicDutyReminder({
        monitoringSince: deliveredAt - MECHANIC_DUTY.reminderMs,
        ...normalized,
    }, deliveredAt + 60 * 60 * 1000), false);
});

test('failed DM is retried after the retry deadline rather than every cron tick', () => {
    const now = Date.UTC(2026, 11, 17, 10, 0);
    const baseline = now - MECHANIC_DUTY.reminderMs - 1000;
    assert.equal(shouldAttemptMechanicDutyReminder({
        monitoringSince: baseline,
        lastReminderAt: null,
        nextReminderAttemptAt: now + MECHANIC_DUTY.reminderDmRetryMs,
    }, now), false);
    assert.equal(shouldAttemptMechanicDutyReminder({
        monitoringSince: baseline,
        lastReminderAt: null,
        nextReminderAttemptAt: now - 1,
    }, now), true);
});

test('legacy invalid Discord 50035 reminder payloads are retried immediately after the fix', () => {
    const now = Date.UTC(2026, 11, 20, 12, 0);
    const failedAt = now - 60 * 60 * 1000;
    const normalized = normalizeMechanicReminderDeliveryState({
        lastReminderAt: null,
        lastReminderAttemptAt: failedAt,
        nextReminderAttemptAt: failedAt + MECHANIC_DUTY.reminderDmRetryMs,
        dmFailureCount: 4,
        lastError: 'DM gagal: Discord error 50035: Invalid Form Body allowed_mentions.parse[0]',
    });

    assert.equal(normalized.lastReminderAt, null);
    assert.equal(normalized.nextReminderAttemptAt, null);
    assert.equal(shouldAttemptMechanicDutyReminder({
        monitoringSince: now - MECHANIC_DUTY.reminderMs - 1000,
        ...normalized,
    }, now), true);
});

test('Mechanic Duty reminder DM uses a valid allowed_mentions payload and records delivery', async () => {
    const { client, guild, store, sentDirectMessages } = createRuntime();
    await mapMechanicDutyThread(client, guild, {
        mechanicUserId: MEMBER_ID,
        threadId: THREAD_ID,
        icName: 'Jimi_Oscar',
        actorId: '99999999999999999',
    });

    const stateKey = 'guild:' + GUILD_ID + ':mechanic_duty:v1';
    const state = store.get(stateKey);
    const now = Date.now();
    state.enabled = true;
    state.mechanics[MEMBER_ID].monitoringSince = now - MECHANIC_DUTY.reminderMs - 60_000;
    state.mechanics[MEMBER_ID].nextWarningAt = now + MECHANIC_DUTY.firstWarningMs;
    store.set(stateKey, state);

    const totals = await processMechanicDutyMonitoring(client);
    assert.equal(sentDirectMessages.length, 1);
    assert.deepEqual(sentDirectMessages[0].allowedMentions, { parse: [] });
    assert.equal(sentDirectMessages[0].embeds.length, 1);
    const reminderEmbed = sentDirectMessages[0].embeds[0].toJSON?.()
        || sentDirectMessages[0].embeds[0].data
        || sentDirectMessages[0].embeds[0];
    assert.equal(reminderEmbed.title, 'MECHANIC DUTY REMINDER');
    assert.match(reminderEmbed.description, /Halo, \*\*Jimi\\_Oscar\*\*!/);
    assert.match(reminderEmbed.description, /report duty yang valid selama \\*\\*3 hari 0 jam\\*\\*/);
    assert.match(reminderEmbed.description, /forum <#1536249043481530438>/i);
    assert.match(reminderEmbed.footer?.text || '', /SKAW GROUP · MECHANIC DIVISION · PEOPLE OPERATIONS/);

    const saved = store.get(stateKey).mechanics[MEMBER_ID];
    assert.ok(saved.lastReminderAt > 0);
    assert.equal(saved.nextReminderAttemptAt, null);
    assert.equal(totals.reminders, 1);

    await processMechanicDutyMonitoring(client);
    assert.equal(sentDirectMessages.length, 1, 'a delivered reminder must not be sent again');
});

test('manual reminder campaign resends only overdue active mechanics and is idempotent', async () => {
    const { client, guild, store, sentDirectMessages } = createRuntime();
    await mapMechanicDutyThread(client, guild, {
        mechanicUserId: MEMBER_ID,
        threadId: THREAD_ID,
        icName: 'Jimi_Oscar',
        actorId: '99999999999999999',
    });

    const stateKey = 'guild:' + GUILD_ID + ':mechanic_duty:v1';
    const state = store.get(stateKey);
    const now = Date.now();
    state.enabled = true;
    state.mechanics[MEMBER_ID].lastValidReportAt = now - MECHANIC_DUTY.reminderMs - 60_000;
    state.mechanics[MEMBER_ID].monitoringSince = now - MECHANIC_DUTY.reminderMs - 60_000;
    state.mechanics[MEMBER_ID].lastReminderAt = now - 60_000;
    store.set(stateKey, state);

    const campaignId = 'manual-reminder-test-2026-12-20';
    const first = await sendManualMechanicDutyReminderSweep(client, campaignId);
    assert.equal(first.eligible, 1);
    assert.equal(first.sent, 1);
    assert.equal(first.failed, 0);
    assert.equal(sentDirectMessages.length, 1);
    assert.match(
        (sentDirectMessages[0].embeds[0].toJSON?.() || sentDirectMessages[0].embeds[0].data).description,
        /report duty yang valid selama/,
    );
    assert.equal(store.get(stateKey).mechanics[MEMBER_ID].manualReminderCampaignId, campaignId);

    const second = await sendManualMechanicDutyReminderSweep(client, campaignId);
    assert.equal(second.sent, 0);
    assert.equal(second.alreadyProcessed, 1);
    assert.equal(sentDirectMessages.length, 1, 'a campaign retry must not send a duplicate DM');
});

test('manual reminder campaign excludes mechanics who are on Absence', async () => {
    const { client, guild, member, store, sentDirectMessages } = createRuntime();
    await mapMechanicDutyThread(client, guild, {
        mechanicUserId: MEMBER_ID,
        threadId: THREAD_ID,
        icName: 'Jimi_Oscar',
        actorId: '99999999999999999',
    });

    const stateKey = 'guild:' + GUILD_ID + ':mechanic_duty:v1';
    const state = store.get(stateKey);
    const now = Date.now();
    state.enabled = true;
    state.mechanics[MEMBER_ID].lastValidReportAt = now - MECHANIC_DUTY.reminderMs - 60_000;
    store.set(stateKey, state);
    member.roles.cache.add(MECHANIC_DUTY.absenceRoleId);

    const result = await sendManualMechanicDutyReminderSweep(client, 'manual-reminder-absence-test');
    assert.equal(result.eligible, 0);
    assert.equal(result.skipped, 1);
    assert.equal(sentDirectMessages.length, 0);
});

test('Discord closed-DM failure code is explained clearly', () => {
    const reason = getMechanicDutyDmFailureReason({ code: 50007 });
    assert.match(reason, /50007/);
    assert.match(reason, /tidak dapat menerima pesan langsung/i);
});

test('the feature is disabled by default and the management mapping is stored by Discord user ID', async () => {
    const { client, guild, store, thread } = createRuntime();
    const initial = await getMechanicDutyState(client, GUILD_ID);
    assert.equal(initial.enabled, false);

    const mechanic = await mapMechanicDutyThread(client, guild, {
        mechanicUserId: MEMBER_ID,
        threadId: THREAD_ID,
        icName: 'Jimi_Oscar',
        actorId: '99999999999999999',
    });
    assert.equal(mechanic.userId, MEMBER_ID);
    assert.equal(mechanic.threadId, THREAD_ID);
    assert.equal(mechanic.icName, 'Jimi_Oscar');
    assert.equal(mechanic.workshop, 'WS 3');

    const saved = await client.db.get('guild:' + GUILD_ID + ':mechanic_duty:v1');
    assert.equal(saved.enabled, false);
    assert.equal(saved.mechanics[MEMBER_ID].threadId, thread.id);
    assert.ok(saved.mechanics[MEMBER_ID].nextWarningAt > saved.mechanics[MEMBER_ID].monitoringSince);
});

test('role and channel IDs are fixed to the Management-provided SKAW configuration', () => {
    assert.equal(MECHANIC_DUTY.forumChannelId, '1536249043481530438');
    assert.equal(MECHANIC_DUTY.managementChannelId, '1568057642231009280');
    assert.equal(MECHANIC_DUTY.warningRoleIds[3], '1582353228131999764');
    assert.equal(MECHANIC_DUTY.civilianRoleId, '1415329997396119603');
});
