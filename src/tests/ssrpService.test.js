import test from 'node:test';
import assert from 'node:assert/strict';
import {
    buildSsrpScheduleMessages,
    publishSsrpSchedule,
    getSsrpReminderMinutes,
    getSsrpState,
    getSsrpWeekInfo,
    isEligibleSsrpMember,
    isValidLunarPrideUrl,
    parseSsrpScheduleInput,
} from '../services/ssrpService.js';

test('SSRP reminder default runs at 15:00, 18:00 and 21:00 WIB', () => {
    assert.deepEqual(getSsrpReminderMinutes({ startMinute: 900, intervalMinutes: 180 }), [900, 1080, 1260]);
});

test('SSRP reminder schedule never crosses midnight', () => {
    assert.deepEqual(getSsrpReminderMinutes({ startMinute: 21 * 60, intervalMinutes: 180 }), [1260]);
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
    assert.deepEqual(state.workshops.map(item => item.code), ['WS 1', 'WS 2', 'WS 3', 'WS 5', 'WS 6', 'WS 7', 'WS 8']);
    assert.equal(state.workshops[0].location, 'Montgomery');
    assert.equal(state.workshops[3].name, 'StreetKing AutoWorks 9');
    assert.equal(state.reminders.startMinute, 900);
    assert.equal(state.reminders.intervalMinutes, 180);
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

test('weekly SSRP schedule is consolidated into one plain-text Discord message', async () => {
    const state = await getSsrpState({
        db: { get: async (_key, fallback) => fallback, set: async () => true },
    }, 'guild-test');
    const messages = buildSsrpScheduleMessages(state);
    assert.equal(messages.length, 1, 'the current seven-workshop roster must publish as one message');

    const content = messages[0];
    assert.ok(content.length <= 1950, 'leave a safety margin below Discord 2,000 character limit');
    assert.ok(content.includes('**JADWAL SSRP · MINGGU KE-' + getSsrpWeekInfo().weekOfMonth));
    assert.ok(content.includes(getSsrpWeekInfo().monthName.toLocaleUpperCase('id-ID')));
    assert.ok(content.includes('> 🗓️ KAM <@683855432199962757>/SAB <@1523372605891936265>/SEN <@1523372605891936265>/<@683855432199962757>'));
    assert.ok(content.includes('**WS1 · Montgomery**'));
    assert.ok(content.includes('**WS2 · Pom Idlewood**'));
    assert.ok(content.includes('[StreetKing AutoWorks 1](https://forum.lunarpride.net/topic/53005-id2-workshop-streetking-auto-works-hugo_francisco/)'));
    assert.ok(content.includes('[StreetKing AutoWorks 9](https://forum.lunarpride.net/topic/52363-id8-workshop-mont-x-skaw-autoworks-9-asep_dian/)'));
    assert.ok(content.includes('[StreetKing AutoWorks 6](https://forum.lunarpride.net/topic/51105-id10-workshop-streetking-autoworks-6-hari_parker/#comment-337783)'));
    assert.ok(content.includes('[SKAW 7 X Florenmishima](https://forum.lunarpride.net/topic/50775-id22-workshop-skaw-7-x-florenmishima-alena-florenzia/)'));
    assert.ok(content.includes('#NOTE: Jadwal bisa berubah.'));
    assert.ok(content.includes('**__CATATAN PENTING__**'));
    assert.ok(content.includes('Lapor General Workshop sebelum upload.'));
    assert.ok(content.includes('FAKE SSRP'));
    assert.ok(content.includes('<@&1414623229288513586>'));
    assert.ok(!content.includes('REMINDER ACTIVE'));
    assert.ok(!content.includes('WORKSHOP AKTIF'));
    assert.ok(!content.includes('Website:'));
});


test('legacy SSRP announcement message id is retained when migrating to multiple plain-text messages', async () => {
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

test('important SSRP notes keep clean bullet dots in ordinary text', async () => {
    const state = await getSsrpState({
        db: { get: async (_key, fallback) => fallback, set: async () => true },
    }, 'guild-test');
    const allText = buildSsrpScheduleMessages(state).join('\n\n');
    const marker = '**__CATATAN PENTING__**';
    const notes = allText.slice(allText.indexOf(marker));
    const noteLines = notes.split('\n').filter(line => line.startsWith('• '));
    assert.equal(noteLines.length, 5);
    assert.ok(!notes.includes('🔸'));
});


test('publishing ordinary SSRP text edits the legacy message and tracks additional parts', async () => {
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

    assert.equal(editedPayloads.length, 1, 'the previous embed message should be converted in-place');
    assert.equal(editedPayloads[0].content, expectedParts[0]);
    assert.deepEqual(editedPayloads[0].embeds, []);
    assert.equal(sentPayloads.length, expectedParts.length - 1);
    assert.ok(sentPayloads.every(payload => typeof payload.content === 'string' && payload.embeds.length === 0));
    assert.deepEqual(messageIds, storedState.scheduleMessageIds);
    assert.equal(storedState.scheduleMessageId, legacyId);
    assert.equal(storedState.scheduleDesignVersion, 10);
});
