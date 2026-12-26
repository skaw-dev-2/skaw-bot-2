import test from 'node:test';
import assert from 'node:assert/strict';
import { MessageFlags } from 'discord.js';
import {
    buildSsrpScheduleMessages,
    buildSsrpScheduleTextDisplayComponents,
    buildSsrpAllowedMentions,
    buildSsrpScheduleForRoster,
    handleSsrpMemberUpdate,
    handleSsrpMemberLeave,
    publishSsrpSchedule,
    refreshScheduleIfPublished,
    getSsrpReminderMinutes,
    getSsrpState,
    buildSsrpReminderTrackingEmbed,
    getSsrpWeekInfo,
    getSsrpScheduleWeekInfo,
    isEligibleSsrpMember,
    syncSsrpMemberInState,
    syncSsrpMembers,
    processSsrpAutomation,
    processSsrpReminders,
    SSRP,
    isValidLunarPrideUrl,
    parseSsrpScheduleInput,
    parseSsrpWorkshopNumber,
} from '../services/ssrpService.js';

test('SSRP reminder default runs at 15:00, 18:00 and 21:00 WIB', () => {
    assert.deepEqual(getSsrpReminderMinutes({ startMinute: 900, intervalMinutes: 180 }), [900, 1080, 1260]);
});

test('SSRP reminder schedule never crosses midnight', () => {
    assert.deepEqual(getSsrpReminderMinutes({ startMinute: 21 * 60, intervalMinutes: 180 }), [1260]);
});


test('SSRP reminder delivery tracking records sent, failed and skipped mechanics and is idempotent per slot', async () => {
    const guildId = 'guild-reminder-delivery-tracking';
    const state = await getSsrpState({
        db: { get: async (_key, fallback) => fallback, set: async () => true },
    }, guildId);
    const workshop = state.workshops[0];
    for (const other of state.workshops.slice(1)) other.active = false;

    const sentId = '33333333333333333';
    const failedId = '44444444444444444';
    const completedId = '55555555555555555';
    const ineligibleId = '66666666666666666';
    const ids = [sentId, failedId, completedId, ineligibleId];
    workshop.memberIds = ids;
    workshop.schedule = { 6: ids };
    state.enabled = true;
    state.reminders = { startMinute: 900, intervalMinutes: 180 };

    const now = new Date('2026-12-26T08:00:00.000Z'); // Sabtu, 15:00 WIB
    const dateKey = getSsrpWeekInfo(now).dateKey;
    state.submissions.push({
        id: 'completed-test',
        workshopId: workshop.id,
        submitterId: completedId,
        scheduleDate: dateKey,
        status: 'completed',
    });

    let storedState = JSON.parse(JSON.stringify(state));
    const sentTo = [];
    const managementMessages = [];
    const members = new Map();
    const sentMember = makeSsrpMember(sentId, workshop.roleId);
    sentMember.displayName = 'Mechanic Sent';
    sentMember.user.username = 'mechanic_sent';
    sentMember.send = async () => { sentTo.push(sentId); };
    members.set(sentId, sentMember);

    const failedMember = makeSsrpMember(failedId, workshop.roleId);
    failedMember.displayName = 'Mechanic Failed';
    failedMember.user.username = 'mechanic_failed';
    failedMember.send = async () => { throw new Error('Cannot send messages to this user'); };
    members.set(failedId, failedMember);

    const completedMember = makeSsrpMember(completedId, workshop.roleId);
    completedMember.displayName = 'Mechanic Completed';
    completedMember.user.username = 'mechanic_completed';
    completedMember.send = async () => { throw new Error('completed mechanic must not receive a reminder'); };
    members.set(completedId, completedMember);

    const ineligibleMember = {
        id: ineligibleId,
        displayName: 'Mechanic Ineligible',
        user: { id: ineligibleId, bot: false, username: 'mechanic_ineligible' },
        roles: { cache: new Set(['1564660065783390371', workshop.roleId]) },
        send: async () => { throw new Error('ineligible mechanic must not receive a reminder'); },
    };
    members.set(ineligibleId, ineligibleMember);

    const managementChannel = {
        isTextBased: () => true,
        send: async payload => { managementMessages.push(payload); },
    };
    const guild = {
        id: guildId,
        members: {
            cache: members,
            fetch: async id => members.get(id) || null,
        },
        channels: {
            fetch: async id => id === SSRP.managementMonitorChannelId ? managementChannel : null,
        },
    };
    const client = {
        db: {
            get: async (_key, fallback) => storedState || fallback,
            set: async (_key, value) => {
                storedState = JSON.parse(JSON.stringify(value));
                return true;
            },
        },
    };

    const first = await processSsrpReminders(client, guild, now);
    assert.deepEqual(first, {
        scheduled: 4, sent: 1, failed: 1, skipped: 2, alreadyProcessed: 0,
    });
    assert.deepEqual(sentTo, [sentId]);

    const statuses = Object.fromEntries(storedState.reminderHistory.map(item => [item.userId, item.status]));
    assert.equal(statuses[sentId], 'sent');
    assert.equal(statuses[failedId], 'failed');
    assert.equal(statuses[completedId], 'skipped-completed');
    assert.equal(statuses[ineligibleId], 'skipped-ineligible');
    assert.ok(storedState.reminderHistory.find(item => item.userId === failedId).error.includes('Cannot send messages'));
    assert.ok(storedState.reminderHistory.find(item => item.userId === ineligibleId).reason.includes('Mechanic Division'));
    assert.equal(managementMessages.length, 2, 'Management should be notified about failed DM and ineligible roster');

    const second = await processSsrpReminders(client, guild, now);
    assert.deepEqual(second, {
        scheduled: 4, sent: 0, failed: 0, skipped: 0, alreadyProcessed: 4,
    });
    assert.equal(sentTo.length, 1, 'the same reminder slot must not DM a mechanic twice');
    assert.equal(storedState.reminderHistory.length, 4, 'one persistent tracking row is stored per mechanic and reminder slot');

    const tracking = buildSsrpReminderTrackingEmbed(storedState, now);
    assert.ok(tracking.data.title.includes('REMINDER DELIVERY TRACKING'));
    assert.ok(tracking.data.description.includes('Mechanic Sent'));
    assert.ok(tracking.data.description.includes('SENT'));
    assert.ok(tracking.data.description.includes('Mechanic Failed'));
    assert.ok(tracking.data.description.includes('FAILED'));
    assert.ok(tracking.data.description.includes('Mechanic Completed'));
    assert.ok(tracking.data.description.includes('COMPLETED'));
    assert.ok(tracking.data.description.includes('Mechanic Ineligible'));
    assert.ok(tracking.data.description.includes('SKIPPED'));
});

test('SSRP schedule parser accepts Indonesian weekdays and multiple members', () => {
    const parsed = parseSsrpScheduleInput(
        'Senin: 1523372605891936265, 683855432199962757\nKamis: 1270872736419549214\nSabtu: 1187642554355822665'
    );
    assert.deepEqual(parsed, {
        1: ['1523372605891936265', '683855432199962757'],
        4: ['1270872736419549214'],
        6: ['1187642554355822665'],
    });
});

test('SSRP schedule parser rejects unknown weekdays and malformed assignments', () => {
    assert.throws(() => parseSsrpScheduleInput('Funday: 123456789012345678'), /Nama hari tidak dikenali/);
    assert.throws(() => parseSsrpScheduleInput('Kamis: tidak ada anggota'), /minimal satu ID/);
});

test('week label uses Monday-start calendar week numbering', () => {
    const info = getSsrpWeekInfo(new Date('2026-12-22T05:00:00.000Z'));
    assert.equal(info.weekOfMonth, 4);
    assert.equal(info.monthName, 'Desember');
    assert.equal(info.year, 2026);
    assert.equal(info.startLabel, '21 Desember');
    assert.equal(info.endLabel, '27 Desember');
});

test('SSRP public schedule advances to the next Monday-Sunday period at Sunday 00:00 WIB', () => {
    const sundayMidnightWib = new Date('2026-12-26T17:00:00.000Z');
    const saturdayBefore = new Date('2026-12-26T16:59:00.000Z');
    const mondayMidnightWib = new Date('2026-12-27T17:00:00.000Z');

    const beforeRollover = getSsrpScheduleWeekInfo(saturdayBefore);
    const atSundayRollover = getSsrpScheduleWeekInfo(sundayMidnightWib);
    const afterMondayRollover = getSsrpScheduleWeekInfo(mondayMidnightWib);

    assert.equal(beforeRollover.weekKey, '2026-12-21');
    assert.equal(atSundayRollover.weekKey, '2026-12-28');
    assert.equal(atSundayRollover.startLabel, '28 Desember');
    assert.equal(atSundayRollover.endLabel, '3 Januari');
    assert.equal(afterMondayRollover.weekKey, atSundayRollover.weekKey,
        'Monday must keep the period already published on Sunday instead of publishing twice');
});

test('SSRP weekly schedule rendered on Sunday shows next-week dates and month rollover', async () => {
    const state = await getSsrpState({
        db: { get: async (_key, fallback) => fallback, set: async () => true },
    }, 'guild-sunday-schedule-rollover');
    const sundayMidnightWib = new Date('2026-12-26T17:00:00.000Z');
    const allText = buildSsrpScheduleMessages(state, sundayMidnightWib).join('\\n\\n');

    assert.ok(allText.includes('Periode: 28 Desember – 3 Januari'));
    assert.ok(allText.includes('**Desember Senin (28)**'));
    assert.ok(allText.includes('**Desember Kamis (31)**'));
    assert.ok(allText.includes('**Januari Sabtu (2)**'));
});

test('only canonical LunarPride topic URLs are accepted', () => {
    assert.equal(isValidLunarPrideUrl('https://forum.lunarpride.net/topic/53005-example/'), true);
    assert.equal(isValidLunarPrideUrl('https://forum.lunarpride.net/topic/53005-example/#comment-2'), true);
    assert.equal(isValidLunarPrideUrl('http://forum.lunarpride.net/topic/53005-example/'), false);
    assert.equal(isValidLunarPrideUrl('https://example.com/topic/53005/'), false);
});

test('eligible SSRP members must have all three required roles', () => {
    const ids = ['1564660065783390371', '1414623229288513586', '1436228415492456448'];
    const makeMember = roleIds => ({
        user: { bot: false },
        roles: { cache: new Map(roleIds.map(id => [id, true])) },
    });
    assert.equal(isEligibleSsrpMember(makeMember(ids), ids[2]), true);
    assert.equal(isEligibleSsrpMember(makeMember(ids.slice(0, 2)), ids[2]), false);
    assert.equal(isEligibleSsrpMember(makeMember(ids), '1436228814949715998'), false);
    assert.equal(isEligibleSsrpMember({ ...makeMember(ids), user: { bot: true } }, ids[2]), false);
});

test('initial SSRP state contains the seven configured workshops and default reminder settings', async () => {
    const state = await getSsrpState({ db: { get: async (_key, fallback) => fallback, set: async () => true } }, 'guild-test');
    assert.equal(state.enabled, false);
    assert.equal(state.scheduleDesignVersion, 0);
    assert.equal(state.rosterAllocationVersion, 0);
    assert.deepEqual(state.workshops.map(item => item.code), ['WS 1', 'WS 2', 'WS 3', 'WS 5', 'WS 6', 'WS 7', 'WS 8']);
    assert.equal(state.workshops[0].location, 'Montgomery');
    assert.equal(state.workshops[3].name, 'StreetKing AutoWorks 9');
    assert.equal(state.reminders.startMinute, 900);
    assert.equal(state.reminders.intervalMinutes, 180);
});



test('workshop numbers allow zero and require numeric identifiers from 0 to 9999', () => {
    assert.equal(parseSsrpWorkshopNumber('0'), 0);
    assert.equal(parseSsrpWorkshopNumber('4'), 4);
    assert.equal(parseSsrpWorkshopNumber('10'), 10);
    assert.throws(() => parseSsrpWorkshopNumber('-1'), /0–9999/);
    assert.throws(() => parseSsrpWorkshopNumber('WS 4'), /0–9999/);
    assert.throws(() => parseSsrpWorkshopNumber('10000'), /0–9999/);
});

test('workshop zero is repaired and workshop list is sorted by its numeric identifier', async () => {
    const base = await getSsrpState({
        db: { get: async (_key, fallback) => fallback, set: async () => true },
    }, 'guild-workshop-order-base');
    const rawState = {
        ...base,
        workshops: [
            ...base.workshops,
            {
                ...base.workshops[0],
                id: 'ws-new-zero',
                number: 9,
                code: 'WS 9',
                name: 'StreetKing AutoWorks 0',
                location: 'Jakarta Timur',
            },
            {
                ...base.workshops[0],
                id: 'ws-new-four',
                number: 4,
                code: 'WS 9',
                name: 'StreetKing AutoWorks 4',
                location: 'Lokasi Workshop 4',
            },
        ],
    };
    // This test checks numeric ordering, not roster rendering. Keep only the five
    // relevant workshops active and remove their assignments to stay within the
    // single-message Components V2 text limit.
    const orderOnlyIds = new Set(['ws-new-zero', 'ws-1', 'ws-3', 'ws-new-four', 'ws-5']);
    rawState.workshops = rawState.workshops.map(item => ({
        ...item,
        active: orderOnlyIds.has(item.id),
        schedule: {},
    }));
    const state = await getSsrpState({
        db: { get: async () => rawState, set: async () => true },
    }, 'guild-workshop-order');
    const zero = state.workshops.find(item => item.id === 'ws-new-zero');
    const four = state.workshops.find(item => item.id === 'ws-new-four');

    assert.equal(zero.number, 0);
    assert.equal(zero.code, 'WS 0');
    assert.equal(four.number, 4);
    assert.equal(four.code, 'WS 4');
    assert.deepEqual(state.workshops.map(item => item.number), [0, 1, 2, 3, 4, 5, 6, 7, 8]);

    const allText = buildSsrpScheduleMessages(state).join('\\n\\n');
    assert.ok(allText.indexOf('**__WORKSHOP 0 – Daerah Jakarta Timur__**')
        < allText.indexOf('**__WORKSHOP 1 – Daerah Montgomery__**'));
    assert.ok(allText.indexOf('**__WORKSHOP 3 – Daerah Flint County__**')
        < allText.indexOf('**__WORKSHOP 4 – Daerah Lokasi Workshop 4__**'));
    assert.ok(allText.indexOf('**__WORKSHOP 4 – Daerah Lokasi Workshop 4__**')
        < allText.indexOf('**__WORKSHOP 5 – Daerah Gracia__**'));
});

test('SSRP submission history is preserved beyond the old 1,000-record threshold', async () => {
    const submissions = Array.from({ length: 1205 }, (_, index) => ({ id: 'submission-' + index }));
    const state = await getSsrpState({
        db: {
            get: async (_key, fallback) => ({ ...fallback, submissions }),
            set: async () => true,
        },
    }, 'guild-test');
    assert.equal(state.submissions.length, 1205);
    assert.equal(state.submissions[0].id, 'submission-0');
    assert.equal(state.submissions.at(-1).id, 'submission-1204');
});



test('SSRP schedule allow-lists only user and role mentions present in the generated text', () => {
    const userA = '1157826420844793866';
    const userB = '1240984462976876610';
    const role = '1414623229288513586';
    const allowed = buildSsrpAllowedMentions(
        '<@' + userA + '> <@!' + userB + '> <@&' + role + '> <@' + userA + '> @everyone @here'
    );

    assert.deepEqual(allowed, {
        users: [userA, userB],
        roles: [role],
        repliedUser: false,
    });
    assert.ok(!Object.hasOwn(allowed, 'parse'), 'explicit allow-lists must be used instead of disabling all mentions');
});

test('weekly SSRP schedule is one Components V2 message with calendar emoji, quote rows and workshop links', async () => {
    const state = await getSsrpState({
        db: { get: async (_key, fallback) => fallback, set: async () => true },
    }, 'guild-test');
    const messages = buildSsrpScheduleMessages(state);
    const allText = messages.join('\n\n');
    const expectedDateLabel = day => {
        const offset = (day + 6) % 7;
        const date = new Date(getSsrpWeekInfo().startDate.getTime() + offset * 86400000);
        const month = new Intl.DateTimeFormat('id-ID', { timeZone: 'UTC', month: 'long' }).format(date);
        const dayName = { 1: 'Senin', 2: 'Selasa', 3: 'Rabu', 4: 'Kamis', 5: 'Jumat', 6: 'Sabtu', 0: 'Minggu' }[day];
        return month + ' ' + dayName + ' (' + date.getUTCDate() + ')';
    };

    assert.equal(messages.length, 1, 'the complete schedule and notes must remain one Discord message');
    assert.ok(messages[0].length <= 4000, 'the full schedule must stay within the Components V2 combined text limit');
    const workshopEightIndex = allText.indexOf('**__WORKSHOP 8 – Daerah Dragon Lot__**');
    const notesIndex = allText.indexOf('#NOTE : Jadwal Bisa Berganti Kapan saja.');
    assert.ok(workshopEightIndex >= 0 && notesIndex > workshopEightIndex,
        'the important notes must appear directly after the workshop schedule, including Workshop 8');
    const displays = buildSsrpScheduleTextDisplayComponents(messages[0]);
    assert.ok(displays.every(component => component.type === 10 && component.content.length <= 4000));
    assert.ok(allText.includes('**__JADWAL SSRP MINGGU INI__**'));
    assert.match(allText, /MINGGU KE-\d+ .* \d{4}/);
    assert.ok(allText.includes('> 🗓️ **' + expectedDateLabel(4) + '**: **<@683855432199962757>**'));
    assert.ok(allText.includes('> 🗓️ **' + expectedDateLabel(6) + '**: **<@1523372605891936265>**'));
    assert.ok(allText.includes('> 🗓️ **' + expectedDateLabel(1) + '**: **<@1523372605891936265>**/**<@683855432199962757>**'));
    assert.ok(allText.includes('**__WORKSHOP 1 – Daerah Montgomery__**'));
    assert.ok(allText.includes('**__WORKSHOP 2 – Pom Idlewood__**'));
    assert.ok(allText.includes('Website: [StreetKing AutoWorks 1](https://forum.lunarpride.net/topic/53005-id2-workshop-streetking-auto-works-hugo_francisco/)'));
    assert.ok(allText.includes('Website: [StreetKing AutoWorks 9](https://forum.lunarpride.net/topic/52363-id8-workshop-mont-x-skaw-autoworks-9-asep_dian/)'));
    assert.ok(allText.includes('#NOTE : Jadwal Bisa Berganti Kapan saja.'));
    assert.ok(allText.includes('# 📢 │ PEMBERITAHUAN LAPORAN ACTIVITY ROLEPLAY WORKSHOP'));
    assert.ok(allText.includes('<@&1414623229288513586>'));
    assert.ok(allText.includes('General Workshop masing-masing'));
    assert.ok(allText.includes('FAKE SSRP'));
    assert.ok(!allText.includes('REMINDER ACTIVE'));
    assert.ok(!allText.includes('WORKSHOP AKTIF'));
});


test('Components V2 keeps schedule text in one display and enforces the 4,000-character limit', () => {
    const source = 'A'.repeat(4000);
    const displays = buildSsrpScheduleTextDisplayComponents(source);
    assert.deepEqual(displays, [{ type: 10, content: source }]);
    assert.throws(() => buildSsrpScheduleTextDisplayComponents('A'.repeat(4001)), /4.000 karakter/);
});

test('legacy SSRP announcement message id is retained when converting to one Components V2 message', async () => {
    const legacyId = '12345678901234567';
    const state = await getSsrpState({
        db: {
            get: async (_key, fallback) => ({ ...fallback, scheduleMessageId: legacyId }),
            set: async () => true,
        },
    }, 'guild-test');
    assert.equal(state.scheduleMessageId, legacyId);
    assert.deepEqual(state.scheduleMessageIds, [legacyId]);
});

test('important SSRP notes use the Discord small orange diamond emoji for all five points', async () => {
    const state = await getSsrpState({
        db: { get: async (_key, fallback) => fallback, set: async () => true },
    }, 'guild-test');
    const allText = buildSsrpScheduleMessages(state).join('\n\n');
    const marker = '**__CATATAN PENTING__**';
    const notes = allText.slice(allText.indexOf(marker));
    const noteLines = notes.split('\n').filter(line => line.startsWith('**:small_orange_diamond:** '));
    assert.equal(noteLines.length, 5);
    assert.ok(!notes.includes('• '), 'old bullet characters must not remain in the important notes');
    assert.ok(notes.includes('**:small_orange_diamond:** Setiap pegawai workshop WAJIB SSRP sesuai jadwal yang sudah ditentukan.'));
    assert.ok(notes.includes('**:small_orange_diamond:** Pastikan SSRP dibuat dengan benar dan mengikuti format roleplay yang berlaku.'));
});


test('publishing SSRP converts the legacy schedule into one Components V2 message', async () => {
    const legacyId = '12345678901234567';
    const channelMessages = new Map();
    const editedPayloads = [];
    const sentPayloads = [];
    let storedState = null;

    const oldMessage = {
        id: legacyId,
        async edit(payload) {
            editedPayloads.push(payload);
            return this;
        },
        async delete() {
            channelMessages.delete(this.id);
        },
    };
    channelMessages.set(legacyId, oldMessage);

    const channel = {
        isTextBased: () => true,
        messages: {
            fetch: async id => channelMessages.get(id) || null,
        },
        send: async payload => {
            sentPayloads.push(payload);
            const id = String(22345678901234567 + sentPayloads.length);
            const message = {
                id,
                payload,
                async edit(nextPayload) {
                    this.payload = nextPayload;
                    return this;
                },
                async delete() {
                    channelMessages.delete(this.id);
                },
            };
            channelMessages.set(id, message);
            return message;
        },
    };

    const client = {
        db: {
            get: async (_key, fallback) => storedState || { ...fallback, scheduleMessageId: legacyId },
            set: async (_key, value) => {
                storedState = JSON.parse(JSON.stringify(value));
                return true;
            },
        },
    };
    const guild = {
        id: 'guild-test',
        channels: { fetch: async () => channel },
    };

    const expectedParts = buildSsrpScheduleMessages(await getSsrpState({
        db: { get: async (_key, fallback) => ({ ...fallback, scheduleMessageId: legacyId }), set: async () => true },
    }, guild.id));
    const messageIds = await publishSsrpSchedule(client, guild);

    assert.equal(editedPayloads.length, 1, 'the legacy schedule message should be converted in-place');
    assert.equal(editedPayloads[0].content, null);
    assert.deepEqual(editedPayloads[0].embeds, []);
    assert.equal(editedPayloads[0].flags, MessageFlags.IsComponentsV2);
    assert.equal(editedPayloads[0].components.map(component => component.content).join(''), expectedParts[0]);
    assert.equal(sentPayloads.length, 0, 'no additional schedule messages should be created');
    assert.ok(editedPayloads[0].allowedMentions.users.length > 0, 'edited legacy schedule messages must retain user mention parsing');
    assert.ok(editedPayloads[0].allowedMentions.roles.includes('1414623229288513586'),
        'role mentions in Components V2 text must remain allow-listed');

    assert.deepEqual(messageIds, storedState.scheduleMessageIds);
    assert.equal(storedState.scheduleMessageId, legacyId);
    assert.equal(storedState.scheduleDesignVersion, 23);
});


test('publishing a schedule preserves a workshop added while Discord publishing is in flight', async () => {
    const guildId = 'guild-publish-preserves-concurrent-workshop';
    const legacyId = '12345678901234567';
    const botId = '99999999999999999';
    const base = await getSsrpState({
        db: {
            get: async (_key, fallback) => ({ ...fallback, scheduleMessageId: legacyId, scheduleMessageIds: [legacyId] }),
            set: async () => true,
        },
    }, guildId);
    base.scheduleMessageId = legacyId;
    base.scheduleMessageIds = [legacyId];

    let storedState = JSON.parse(JSON.stringify(base));
    const workshopZero = {
        ...base.workshops[0],
        id: 'ws-concurrent-zero',
        number: 0,
        code: 'WS 0',
        name: 'StreetKing AutoWorks 0',
        location: 'Rodeo',
        schedule: { 1: ['1551364940244455551'], 4: ['1551364940244455551'], 6: ['1551364940244455551'] },
        active: true,
    };
    let injected = false;
    const channelMessages = new Map();
    const legacyMessage = {
        id: legacyId,
        author: { id: botId, bot: true },
        content: '**__JADWAL SSRP MINGGU INI__**',
        async edit(payload) {
            this.content = payload.content;
            this.components = payload.components || [];
            if (!injected) {
                injected = true;
                // Simulate saveWorkshop committing after publish read its initial snapshot.
                const latest = JSON.parse(JSON.stringify(storedState));
                latest.workshops.push(workshopZero);
                storedState = latest;
            }
            return this;
        },
        async delete() { channelMessages.delete(this.id); },
    };
    channelMessages.set(legacyId, legacyMessage);

    let nextMessageNumber = 0;
    const channel = {
        isTextBased: () => true,
        messages: {
            fetch: async query => typeof query === 'string'
                ? channelMessages.get(query) || null
                : new Map(channelMessages),
        },
        async send(payload) {
            nextMessageNumber++;
            const id = '2234567890123456' + String(nextMessageNumber);
            const message = {
                id,
                author: { id: botId, bot: true },
                content: payload.content,
                components: payload.components || [],
                embeds: [],
                async edit(nextPayload) {
                    this.content = nextPayload.content;
                    this.components = nextPayload.components || [];
                    this.embeds = nextPayload.embeds || [];
                    return this;
                },
                async delete() { channelMessages.delete(this.id); },
            };
            channelMessages.set(id, message);
            return message;
        },
    };
    const client = {
        user: { id: botId },
        db: {
            get: async (_key, fallback) => storedState || fallback,
            set: async (_key, value) => {
                storedState = JSON.parse(JSON.stringify(value));
                return true;
            },
        },
    };
    const guild = {
        id: guildId,
        channels: { fetch: async () => channel },
    };

    await publishSsrpSchedule(client, guild);
    assert.ok(storedState.workshops.some(item => item.id === workshopZero.id),
        'the concurrent WS 0 record must not be overwritten by a stale publish snapshot');

    await publishSsrpSchedule(client, guild);
    const publishedText = [...channelMessages.values()].flatMap(message => [
        message.content || '',
        ...(message.components || []).map(component => component.content || ''),
    ]).join('\n\n');
    assert.ok(publishedText.includes('**__WORKSHOP 0 – Daerah Rodeo__**'),
        'the next refresh must render the preserved WS 0 workshop');
});

function makeSsrpMember(userId, workshopRoleId, roleIds = []) {
    return {
        id: userId,
        user: { id: userId, bot: false },
        roles: { cache: new Set([...roleIds, '1564660065783390371', '1414623229288513586', workshopRoleId]) },
    };
}



test('SSRP day allocation follows the workshop headcount rule for one, two and three mechanics', () => {
    const [first, second, third] = [
        '11111111111111111',
        '22222222222222222',
        '33333333333333333',
    ];

    assert.deepEqual(buildSsrpScheduleForRoster([first], {}), {
        1: [first], 4: [first], 6: [first],
    });

    assert.deepEqual(buildSsrpScheduleForRoster([first, second], {
        1: [first, second], 4: [first], 6: [second],
    }), {
        1: [first, second], 4: [first], 6: [second],
    });

    assert.deepEqual(buildSsrpScheduleForRoster([first, second, third], {
        1: [first, second, third], 4: [second], 6: [first],
    }), {
        1: [third], 4: [second], 6: [first],
    });
});

test('a first eligible mechanic is automatically assigned standard SSRP days when no schedule exists', async () => {
    const state = await getSsrpState({
        db: { get: async (_key, fallback) => fallback, set: async () => true },
    }, 'guild-single');
    const workshop = state.workshops[0];
    workshop.schedule = {};
    workshop.scheduleManaged = false;
    workshop.memberIds = [];

    const memberId = '12345678901234567';
    const changed = await syncSsrpMemberInState(state, makeSsrpMember(memberId, workshop.roleId));

    assert.equal(changed, true);
    assert.deepEqual(workshop.schedule, {
        1: [memberId],
        4: [memberId],
        6: [memberId],
    });
    assert.ok(workshop.memberIds.includes(memberId));
});

test('a third eligible mechanic moves to the remaining SSRP day and leaves one person per day', async () => {
    const state = await getSsrpState({
        db: { get: async (_key, fallback) => fallback, set: async () => true },
    }, 'guild-three-mechanics');
    const workshop = state.workshops[0];
    workshop.memberIds = [...new Set(Object.values(workshop.schedule).flat())];
    workshop.scheduleManaged = true;

    const newMechanicId = '12345678901234567';
    const changed = await syncSsrpMemberInState(state, makeSsrpMember(newMechanicId, workshop.roleId));
    const announcement = buildSsrpScheduleMessages(state).join('\n\n');

    assert.equal(changed, true);
    assert.deepEqual(workshop.schedule, {
        1: [newMechanicId],
        4: ['683855432199962757'],
        6: ['1523372605891936265'],
    });
    assert.ok(workshop.memberIds.includes(newMechanicId));
    assert.ok(announcement.includes('**Desember Senin ('));
    assert.ok(announcement.includes('**<@' + newMechanicId + '>**'));
    assert.ok(!announcement.includes('Menunggu penempatan hari'));
});

test('a completed role assignment automatically refreshes the published SSRP schedule', async () => {
    const guildId = 'guild-auto-refresh';
    const legacyMessageId = '12345678901234567';
    const newMemberId = '22345678901234567';
    const seed = await getSsrpState({
        db: { get: async (_key, fallback) => fallback, set: async () => true },
    }, guildId);
    const workshop = seed.workshops[0];
    workshop.memberIds = [...new Set(Object.values(workshop.schedule).flat())];
    seed.scheduleMessageId = legacyMessageId;
    seed.scheduleMessageIds = [legacyMessageId];

    let storedState = JSON.parse(JSON.stringify(seed));
    const messageEdits = [];
    const sentMessages = [];
    const messages = new Map();
    messages.set(legacyMessageId, {
        id: legacyMessageId,
        async edit(payload) {
            messageEdits.push(payload);
            return this;
        },
        async delete() {},
    });
    const channel = {
        isTextBased: () => true,
        messages: { fetch: async id => messages.get(id) || null },
        async send(payload) {
            sentMessages.push(payload);
            const id = String(32345678901234567 + sentMessages.length);
            const message = {
                id,
                async edit(next) { this.payload = next; return this; },
                async delete() { messages.delete(id); },
            };
            messages.set(id, message);
            return message;
        },
    };
    const guild = {
        id: guildId,
        channels: { fetch: async () => channel },
    };
    const client = {
        db: {
            get: async (_key, fallback) => storedState || fallback,
            set: async (_key, value) => {
                storedState = JSON.parse(JSON.stringify(value));
                return true;
            },
        },
    };
    const oldMember = {
        id: newMemberId,
        user: { id: newMemberId, bot: false },
        roles: { cache: new Set(['1564660065783390371', '1414623229288513586']) },
    };
    const newMember = makeSsrpMember(newMemberId, workshop.roleId);
    newMember.guild = guild;

    const result = await handleSsrpMemberUpdate(oldMember, newMember, client);

    assert.equal(result.rosterChanged, true);
    assert.equal(messageEdits.length, 1, 'the existing public schedule message should be edited automatically');
    const publishedText = (messageEdits[0].components || [])
        .map(component => component.content || '').join('\n');
    assert.ok(publishedText.includes('**Desember Senin ('));
    assert.ok(publishedText.includes('**<@' + newMemberId + '>**'));
    assert.ok(!publishedText.includes('Menunggu penempatan hari'));
    assert.equal(sentMessages.length, 0, 'the complete announcement is refreshed in the existing message only');
    assert.ok(storedState.workshops[0].memberIds.includes(newMemberId));
});


test('bulk member resync balances all SSRP days when a third workshop mechanic is added', async () => {
    const guildId = 'guild-bulk-resync';
    const state = await getSsrpState({
        db: { get: async (_key, fallback) => fallback, set: async () => true },
    }, guildId);
    const workshop = state.workshops[0];
    const existingAssignedIds = [...new Set(Object.values(workshop.schedule).flat())];
    const newMemberId = '32345678901234567';
    workshop.memberIds = [...existingAssignedIds];
    workshop.scheduleManaged = true;

    let storedState = JSON.parse(JSON.stringify(state));
    const members = new Map(
        [...existingAssignedIds, newMemberId].map(id => [id, makeSsrpMember(id, workshop.roleId)])
    );
    const client = {
        db: {
            isDegraded: () => false,
            get: async (_key, fallback) => storedState || fallback,
            set: async (_key, value) => {
                storedState = JSON.parse(JSON.stringify(value));
                return true;
            },
        },
    };
    const guild = {
        id: guildId,
        members: { fetch: async () => members },
        channels: { fetch: async () => null },
    };

    const result = await syncSsrpMembers(client, guild);
    const updatedWorkshop = storedState.workshops.find(item => item.id === workshop.id);

    assert.equal(result.rosterChanged, true);
    assert.deepEqual(updatedWorkshop.schedule, {
        1: [newMemberId],
        4: ['683855432199962757'],
        6: ['1523372605891936265'],
    });
    assert.ok(!buildSsrpScheduleMessages(storedState).join('\n\n').includes('Menunggu penempatan hari'));
});




test('bulk reconciliation fixes a three-person Monday pile-up even when an unrelated old review record remains', async () => {
    const guildId = 'guild-monday-pileup-recovery';
    const state = await getSsrpState({
        db: { get: async (_key, fallback) => fallback, set: async () => true },
    }, guildId);
    const workshop = state.workshops[0];
    const [eugene, kevin, donz] = [
        '683855432199962757',
        '1523372605891936265',
        '33333333333333333',
    ];

    workshop.memberIds = [eugene, kevin, donz];
    workshop.schedule = {
        1: [kevin, eugene, donz],
        4: [eugene],
        6: [kevin],
    };
    workshop.needsReview = [{
        userId: '44444444444444444',
        day: 2,
        reason: 'Historical review record unrelated to the current roster.',
        detectedAt: new Date().toISOString(),
    }];

    let storedState = JSON.parse(JSON.stringify(state));
    const members = new Map([
        [eugene, makeSsrpMember(eugene, workshop.roleId)],
        [kevin, makeSsrpMember(kevin, workshop.roleId)],
        [donz, makeSsrpMember(donz, workshop.roleId)],
    ]);
    const client = {
        db: {
            isDegraded: () => false,
            get: async (_key, fallback) => storedState || fallback,
            set: async (_key, value) => {
                storedState = JSON.parse(JSON.stringify(value));
                return true;
            },
        },
    };
    const guild = {
        id: guildId,
        members: { fetch: async () => members },
        channels: { fetch: async () => null },
    };

    const result = await syncSsrpMembers(client, guild, null, { rebalance: true });
    const updated = storedState.workshops.find(item => item.id === workshop.id);

    assert.equal(result.rosterChanged, true);
    assert.deepEqual(updated.schedule, {
        1: [donz],
        4: [eugene],
        6: [kevin],
    });
    assert.deepEqual(result.workshopDiagnostics[0].scheduledAssignments['1'].map(item => item.userId), [donz]);
    assert.ok(updated.memberIds.includes(donz));
    assert.ok(updated.needsReview.length === 1, 'the unrelated historical record is preserved');
    const publicText = buildSsrpScheduleMessages(storedState).join('\n\n');
    const mondayLine = publicText.split('\n').find(line => line.includes('**Desember Senin ('));
    assert.ok(mondayLine?.includes('**<@' + donz + '>**'));
    assert.ok(!mondayLine?.includes('**<@' + kevin + '>**'));
});



test('bulk reconciliation removes invalid-role assignees without silently reassigning the remaining roster', async () => {
    const guildId = 'guild-invalid-assignee-recovery';
    const state = await getSsrpState({
        db: { get: async (_key, fallback) => fallback, set: async () => true },
    }, guildId);
    const workshop = state.workshops[0];
    const eugene = '683855432199962757';
    const kevin = '1523372605891936265';
    const donz = '33333333333333333';
    const invalid = '44444444444444444';

    workshop.memberIds = [eugene, kevin, donz];
    workshop.schedule = { 1: [kevin, eugene, donz, invalid], 4: [eugene], 6: [kevin] };
    workshop.needsReview = [];

    let storedState = JSON.parse(JSON.stringify(state));
    const members = new Map([
        [eugene, makeSsrpMember(eugene, workshop.roleId)],
        [kevin, makeSsrpMember(kevin, workshop.roleId)],
        [donz, makeSsrpMember(donz, workshop.roleId)],
        [invalid, {
            id: invalid,
            user: { id: invalid, bot: false },
            roles: { cache: new Set(['1414623229288513586', workshop.roleId]) },
        }],
    ]);
    const client = {
        db: {
            isDegraded: () => false,
            get: async (_key, fallback) => storedState || fallback,
            set: async (_key, value) => {
                storedState = JSON.parse(JSON.stringify(value));
                return true;
            },
        },
    };
    const guild = {
        id: guildId,
        members: { fetch: async () => members },
        channels: { fetch: async () => null },
    };

    const result = await syncSsrpMembers(client, guild, null, { rebalance: true });
    const updated = storedState.workshops.find(item => item.id === workshop.id);

    assert.equal(result.rosterChanged, true);
    assert.deepEqual(updated.schedule, {
        1: [kevin, eugene, donz],
        4: [eugene],
        6: [kevin],
    }, 'the stale user is removed but all other employees retain their current assignments for Management review');
    assert.ok(updated.needsReview.some(item => item.userId === invalid));
    assert.ok(result.workshopDiagnostics[0].incompleteWorkshopRoleMembers.some(item => item.name === invalid && item.missingRoles.includes('Company Staff | SKAW')));
});



test('startup automation reconciles a three-person WS 1 roster even without a stored schedule message ID', async () => {
    const guildId = 'guild-startup-roster-reconcile';
    const initial = await getSsrpState({
        db: { get: async (_key, fallback) => fallback, set: async () => true },
    }, guildId);
    const workshop = initial.workshops[0];
    for (const otherWorkshop of initial.workshops.slice(1)) otherWorkshop.active = false;
    const eugene = '683855432199962757';
    const kevin = '1523372605891936265';
    const donz = '33333333333333333';

    workshop.memberIds = [eugene, kevin, donz];
    workshop.schedule = { 1: [kevin, eugene, donz], 4: [eugene], 6: [kevin] };
    initial.scheduleMessageId = null;
    initial.scheduleMessageIds = [];
    initial.rosterAllocationVersion = 0;
    initial.enabled = false;

    let storedState = JSON.parse(JSON.stringify(initial));
    const members = new Map([
        [eugene, makeSsrpMember(eugene, workshop.roleId)],
        [kevin, makeSsrpMember(kevin, workshop.roleId)],
        [donz, makeSsrpMember(donz, workshop.roleId)],
    ]);
    const startupMessages = new Map();
    const startupChannel = {
        isTextBased: () => true,
        messages: { fetch: async id => startupMessages.get(id) || null },
        async send(payload) {
            const id = '7234567890123456' + String(startupMessages.size + 1);
            const message = {
                id, content: payload.content, embeds: [],
                author: { id: '99999999999999999', bot: true },
                async edit(next) { this.content = next.content; this.embeds = next.embeds; return this; },
                async delete() { startupMessages.delete(this.id); },
            };
            startupMessages.set(id, message);
            return message;
        },
    };
    const guild = {
        id: guildId,
        members: { fetch: async () => members },
        channels: { fetch: async () => startupChannel },
    };
    const client = {
        db: {
            isDegraded: () => false,
            get: async (_key, fallback) => storedState || fallback,
            set: async (_key, value) => {
                storedState = JSON.parse(JSON.stringify(value));
                return true;
            },
        },
        guilds: { cache: new Map([[guildId, guild]]) },
    };

    const result = await processSsrpAutomation(client);
    const updated = storedState.workshops.find(item => item.id === workshop.id);

    assert.equal(result.errors, 0);
    assert.equal(storedState.rosterAllocationVersion, 6);
    assert.ok(storedState.scheduleMessageIds.length > 0);
    assert.ok(startupMessages.size > 0);
    assert.deepEqual(updated.schedule, {
        1: [donz],
        4: [eugene],
        6: [kevin],
    });
});



test('a member who loses a required role is removed from active SSRP mentions and left for Management review', async () => {
    const state = await getSsrpState({
        db: { get: async (_key, fallback) => fallback, set: async () => true },
    }, 'guild-role-loss');
    const workshop = state.workshops[0];
    const departedId = '1523372605891936265';
    const retainedId = '683855432199962757';
    workshop.memberIds = [departedId, retainedId];
    workshop.schedule = { 1: [departedId, retainedId], 4: [retainedId], 6: [departedId] };

    const memberWithoutStaffRole = {
        id: departedId,
        user: { id: departedId, bot: false, username: 'Former Mechanic' },
        roles: { cache: new Set(['1414623229288513586', workshop.roleId]) },
    };

    const changed = await syncSsrpMemberInState(state, memberWithoutStaffRole);
    const announcement = buildSsrpScheduleMessages(state).join('\\n\\n');

    assert.equal(changed, true);
    assert.ok(!workshop.memberIds.includes(departedId));
    assert.deepEqual(workshop.schedule, { 1: [retainedId], 4: [retainedId], 6: [] });
    assert.ok(workshop.needsReview.some(item => item.userId === departedId && item.day === 1));
    assert.ok(workshop.needsReview.some(item => item.userId === departedId && item.day === 6));
    assert.ok(!announcement.includes('<@' + departedId + '>'));
    assert.ok(announcement.includes('Menunggu peninjauan Management.'));
});

test('a member leaving the server is removed from all public SSRP assignments without deleting history', async () => {
    const guildId = 'guild-member-leave';
    const departedId = '1523372605891936265';
    const retainedId = '683855432199962757';
    const state = await getSsrpState({
        db: { get: async (_key, fallback) => fallback, set: async () => true },
    }, guildId);
    const workshop = state.workshops[0];
    workshop.memberIds = [departedId, retainedId];
    workshop.schedule = { 1: [departedId, retainedId], 4: [retainedId], 6: [departedId] };
    state.submissions = [{
        id: 'history-1', workshopId: workshop.id, submitterId: departedId,
        status: 'completed', createdAt: new Date().toISOString(),
    }];
    let storedState = JSON.parse(JSON.stringify(state));

    const client = {
        db: {
            get: async (_key, fallback) => storedState || fallback,
            set: async (_key, value) => {
                storedState = JSON.parse(JSON.stringify(value));
                return true;
            },
        },
    };
    const guild = { id: guildId, channels: { fetch: async () => null } };
    const member = { id: departedId, guild, client };

    const result = await handleSsrpMemberLeave(member, client);
    const updated = storedState.workshops.find(item => item.id === workshop.id);
    const announcement = buildSsrpScheduleMessages(storedState).join('\\n\\n');

    assert.equal(result.processed, true);
    assert.equal(result.rosterChanged, true);
    assert.ok(!updated.memberIds.includes(departedId));
    assert.deepEqual(updated.schedule, { 1: [retainedId], 4: [retainedId], 6: [] });
    assert.ok(updated.needsReview.some(item => item.userId === departedId));
    assert.equal(storedState.submissions.length, 1, 'historical SSRP submissions must be retained');
    assert.ok(!announcement.includes('<@' + departedId + '>'));
    assert.ok(announcement.includes('Menunggu peninjauan Management.'));
});

test('bulk member resync prunes stale scheduled IDs but does not silently reassign the vacant day', async () => {
    const guildId = 'guild-bulk-stale-id';
    const departedId = '1523372605891936265';
    const retainedId = '683855432199962757';
    const state = await getSsrpState({
        db: { get: async (_key, fallback) => fallback, set: async () => true },
    }, guildId);
    const workshop = state.workshops[0];
    workshop.memberIds = [departedId, retainedId];
    workshop.schedule = { 1: [departedId, retainedId], 4: [retainedId], 6: [departedId] };

    let storedState = JSON.parse(JSON.stringify(state));
    const members = new Map([
        [retainedId, makeSsrpMember(retainedId, workshop.roleId)],
    ]);
    const client = {
        db: {
            isDegraded: () => false,
            get: async (_key, fallback) => storedState || fallback,
            set: async (_key, value) => {
                storedState = JSON.parse(JSON.stringify(value));
                return true;
            },
        },
    };
    const guild = {
        id: guildId,
        members: { fetch: async () => members },
        channels: { fetch: async () => null },
    };

    const result = await syncSsrpMembers(client, guild, null, { rebalance: true });
    const updated = storedState.workshops.find(item => item.id === workshop.id);
    const announcement = buildSsrpScheduleMessages(storedState).join('\\n\\n');

    assert.equal(result.rosterChanged, true);
    assert.deepEqual(updated.schedule, { 1: [retainedId], 4: [retainedId], 6: [] });
    assert.ok(updated.needsReview.some(item => item.userId === departedId));
    assert.ok(!announcement.includes('<@' + departedId + '>'));
    assert.ok(announcement.includes('Menunggu peninjauan Management.'));
});



test('each bot process forces a startup roster sync even when the last persisted sync was recent', async () => {
    const guildId = 'guild-startup-forced-sync';
    const memberId = '683855432199962757';
    const departedId = '1523372605891936265';
    const initial = await getSsrpState({
        db: { get: async (_key, fallback) => fallback, set: async () => true },
    }, guildId);
    const workshop = initial.workshops[0];
    for (const other of initial.workshops.slice(1)) other.active = false;
    workshop.memberIds = [memberId, departedId];
    workshop.schedule = { 1: [memberId, departedId], 4: [memberId], 6: [departedId] };
    initial.enabled = false;
    initial.scheduleMessageId = null;
    initial.scheduleMessageIds = [];
    initial.rosterAllocationVersion = 6;
    initial.lastMemberSyncAt = Date.now();

    let storedState = JSON.parse(JSON.stringify(initial));
    const members = new Map([
        [memberId, makeSsrpMember(memberId, workshop.roleId)],
    ]);
    const guild = {
        id: guildId,
        members: { fetch: async () => members },
    };
    const client = {
        db: {
            isDegraded: () => false,
            get: async (_key, fallback) => storedState || fallback,
            set: async (_key, value) => {
                storedState = JSON.parse(JSON.stringify(value));
                return true;
            },
        },
        guilds: { cache: new Map([[guildId, guild]]) },
    };

    const result = await processSsrpAutomation(client);
    const updated = storedState.workshops.find(item => item.id === workshop.id);

    assert.equal(result.errors, 0);
    assert.equal(result.syncs, 1, 'must force one full sync for this fresh process');
    assert.deepEqual(updated.memberIds, [memberId]);
    assert.deepEqual(updated.schedule, { 1: [memberId], 4: [memberId], 6: [] });
    assert.ok(updated.needsReview.some(item => item.userId === departedId));
});



test('failed event-driven schedule publish is queued and cleared after a successful retry', async () => {
    const guildId = 'guild-pending-schedule-publish';
    const legacyId = '12345678901234567';
    const base = await getSsrpState({
        db: { get: async (_key, fallback) => ({ ...fallback, scheduleMessageId: legacyId, scheduleMessageIds: [legacyId] }), set: async () => true },
    }, guildId);
    const partIds = buildSsrpScheduleMessages(base).map((_, index) =>
        String(BigInt(legacyId) + BigInt(index)));
    base.scheduleMessageId = partIds[0];
    base.scheduleMessageIds = partIds;
    base.scheduleNeedsPublish = false;

    let storedState = JSON.parse(JSON.stringify(base));
    let shouldFail = true;
    const channelMessages = new Map(partIds.map((id, index) => [id, {
        id,
        author: { id: '99999999999999999' },
        content: '**__JADWAL SSRP MINGGU INI__**',
        async edit() {
            if (index === 0 && shouldFail) {
                shouldFail = false;
                throw new Error('temporary Discord API failure');
            }
            return this;
        },
        async delete() { channelMessages.delete(id); },
    }]));
    const channel = {
        isTextBased: () => true,
        messages: {
            fetch: async query => typeof query === 'string'
                ? channelMessages.get(query) || null
                : channelMessages,
        },
        async send() { throw new Error('unexpected schedule message creation'); },
    };
    const client = {
        user: { id: '99999999999999999' },
        db: {
            get: async (_key, fallback) => storedState || fallback,
            set: async (_key, value) => {
                storedState = JSON.parse(JSON.stringify(value));
                return true;
            },
        },
    };
    const guild = {
        id: guildId,
        channels: { fetch: async () => channel },
    };

    const first = await refreshScheduleIfPublished(client, guild);
    assert.equal(first, false);
    assert.equal(storedState.scheduleNeedsPublish, true);

    const second = await refreshScheduleIfPublished(client, guild);
    assert.equal(second, true);
    assert.equal(storedState.scheduleNeedsPublish, false);
});

test('concurrent SSRP publishes are serialized and do not create duplicate message parts', async () => {
    const guildId = 'guild-publish-lock';
    let storedState = null;
    const channelMessages = new Map();
    const sentPayloads = [];
    let sendCount = 0;

    const channel = {
        isTextBased: () => true,
        messages: {
            fetch: async query => {
                if (typeof query === 'string') return channelMessages.get(query) || null;
                return new Map(channelMessages);
            },
        },
        async send(payload) {
            sendCount++;
            await new Promise(resolve => setTimeout(resolve, 10));
            sentPayloads.push(payload);
            const id = '5234567890123456' + String(sendCount);
            const message = {
                id,
                author: { id: '99999999999999999', bot: true },
                content: payload.content,
                embeds: [],
                async edit(next) {
                    this.content = next.content;
                    this.embeds = next.embeds;
                    return this;
                },
                async delete() {
                    channelMessages.delete(this.id);
                },
            };
            channelMessages.set(id, message);
            return message;
        },
    };
    const client = {
        user: { id: '99999999999999999' },
        db: {
            get: async (_key, fallback) => storedState || fallback,
            set: async (_key, value) => {
                storedState = JSON.parse(JSON.stringify(value));
                return true;
            },
        },
    };
    const guild = {
        id: guildId,
        channels: { fetch: async () => channel },
    };

    const expectedParts = buildSsrpScheduleMessages(await getSsrpState({
        db: { get: async (_key, fallback) => fallback, set: async () => true },
    }, guildId));
    const [first, second] = await Promise.all([
        publishSsrpSchedule(client, guild),
        publishSsrpSchedule(client, guild),
    ]);

    assert.equal(first.length, expectedParts.length);
    assert.deepEqual(second, first);
    assert.equal(sendCount, expectedParts.length, 'only one set of schedule parts should be sent');
    assert.equal(channelMessages.size, expectedParts.length, 'the channel should contain exactly one current schedule set');
    assert.deepEqual(storedState.scheduleMessageIds, first);
});

test('publishing SSRP removes orphaned bot schedule copies but preserves unrelated messages', async () => {
    const legacyId = '12345678901234567';
    const orphanHeaderId = '22345678901234567';
    const orphanContinuationId = '32345678901234567';
    const memberMessageId = '42345678901234567';
    const channelMessages = new Map();
    let storedState = null;
    const deleted = [];

    const makeMessage = (id, authorId, content, embeds = []) => ({
        id,
        author: { id: authorId, bot: authorId === '99999999999999999' },
        content,
        embeds,
        async edit(payload) {
            this.content = payload.content;
            this.embeds = payload.embeds;
            return this;
        },
        async delete() {
            deleted.push(this.id);
            channelMessages.delete(this.id);
        },
    });

    channelMessages.set(legacyId, makeMessage(legacyId, '99999999999999999', 'old embed'));
    channelMessages.set(orphanHeaderId, makeMessage(
        orphanHeaderId,
        '99999999999999999',
        '**__JADWAL SSRP MINGGU INI__**\\nold duplicate'
    ));
    channelMessages.set(orphanContinuationId, makeMessage(
        orphanContinuationId,
        '99999999999999999',
        '**__WORKSHOP 5 – Daerah Gracia__**\\nold duplicate continuation'
    ));
    channelMessages.set(memberMessageId, makeMessage(
        memberMessageId,
        '88888888888888888',
        '**__WORKSHOP 5 – Daerah Gracia__**\\nmember message'
    ));

    const channel = {
        isTextBased: () => true,
        messages: {
            fetch: async query => {
                if (typeof query === 'string') return channelMessages.get(query) || null;
                return new Map(channelMessages);
            },
        },
        async send(payload) {
            const id = '52345678901234567';
            const message = makeMessage(id, '99999999999999999', payload.content, payload.embeds);
            channelMessages.set(id, message);
            return message;
        },
    };
    const client = {
        user: { id: '99999999999999999' },
        db: {
            get: async (_key, fallback) => storedState || {
                ...fallback,
                scheduleMessageId: legacyId,
                scheduleMessageIds: [legacyId],
            },
            set: async (_key, value) => {
                storedState = JSON.parse(JSON.stringify(value));
                return true;
            },
        },
    };
    const guild = {
        id: 'guild-cleanup',
        channels: { fetch: async () => channel },
    };

    const ids = await publishSsrpSchedule(client, guild);

    assert.equal(ids.length, 1, 'the current schedule must occupy a single Discord message');
    assert.deepEqual(deleted.sort(), [orphanHeaderId, orphanContinuationId].sort());
    assert.ok(channelMessages.has(memberMessageId), 'messages written by members must not be deleted');
    assert.ok(ids.every(id => channelMessages.has(id)), 'the active schedule messages must remain');
});
