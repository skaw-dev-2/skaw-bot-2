import test from 'node:test';
import assert from 'node:assert/strict';
import {
    buildSsrpScheduleEmbeds,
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

test('weekly SSRP announcement uses a responsive single-column roster with business-name links', async () => {
    const state = await getSsrpState({
        db: { get: async (_key, fallback) => fallback, set: async () => true },
    }, 'guild-test');
    const payloads = buildSsrpScheduleEmbeds(state).map(embed => embed.toJSON());

    assert.equal(payloads.length, 1, 'the announcement stays in one clean embed');
    const fields = payloads[0].fields;
    assert.equal(payloads[0].title, 'JADWAL SSRP');
    assert.ok(!payloads[0].description.includes('WORKSHOP AKTIF'));
    assert.ok(!payloads[0].description.includes('PENUGASAN'));
    assert.ok(!payloads[0].description.includes('REMINDER ACTIVE'));
    assert.ok(!payloads[0].description.includes('REMINDER DISABLED'));

    const workshopFields = fields.filter(field => field.name !== '__CATATAN PENTING__:');
    assert.equal(workshopFields.length, 7);
    assert.ok(workshopFields.every(field => field.inline === false), 'workshop sections must use full-width layout');
    assert.ok(workshopFields.every(field => !field.name.includes('\\u200b')), 'no empty spacer fields');
    assert.ok(fields.at(-1).name === '__CATATAN PENTING__:');
    assert.ok(fields.at(-1).value.includes('Setiap pegawai workshop WAJIB SSRP sesuai jadwal yang sudah ditentukan.'));
    assert.ok(fields.at(-1).value.includes('WAJIB melapor ke Forum WS masing-masing'));
    assert.ok(fields.at(-1).value.includes('akan dikenakan **WARN.**'));
    assert.ok(fields.at(-1).value.includes('FAKE SSRP'));
    assert.ok(fields.at(-1).value.includes('format roleplay yang berlaku.'));
    assert.ok(workshopFields.every(field =>
        field.value.includes('SEN · ') && field.value.includes('KAM · ') && field.value.includes('SAB · ')));
    assert.ok(workshopFields.some(field => field.value.includes('[StreetKing AutoWorks 1](')));
    assert.ok(workshopFields.every(field => !field.value.includes('BUKA TOPIK FORUM')));
    assert.ok(fields.length <= 25, 'Discord embed field limit is respected');
});

test('important SSRP notes use neat aligned bullet dots instead of diamond markers', async () => {
    const state = await getSsrpState({
        db: { get: async (_key, fallback) => fallback, set: async () => true },
    }, 'guild-test');
    const embed = buildSsrpScheduleEmbeds(state)[0].toJSON();
    const notes = embed.fields.at(-1);
    const lines = notes.value.split('\n');
    assert.equal(lines.length, 5);
    assert.ok(lines.every(line => line.startsWith('• ')));
    assert.ok(!notes.value.includes('🔸'));
});
