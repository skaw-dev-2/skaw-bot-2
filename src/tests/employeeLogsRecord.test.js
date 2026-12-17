import test from 'node:test';
import assert from 'node:assert/strict';
import {
    getEmployeeLogRecord,
    repairEmployeeLogEditButtons,
    sendEmployeeLog,
    updateEmployeeLogRecord,
} from '../services/employeeLogsService.js';

function createMockRuntime() {
    const store = new Map();
    const client = {
        user: { id: '99999999999999999' },
        db: {
            async get(key, fallback = null) { return store.has(key) ? structuredClone(store.get(key)) : fallback; },
            async set(key, value) { store.set(key, structuredClone(value)); },
        },
        channels: { async fetch() { return channel; } },
    };
    const channel = {
        id: '88888888888888888',
        guildId: '77777777777777777',
        isTextBased: () => true,
        isDMBased: () => false,
        permissionsFor: () => ({ has: () => true }),
        messages: { async fetch() { return message; } },
        async send(payload) { message.payload = payload; return message; },
    };
    const message = {
        id: '66666666666666666',
        author: client.user,
        payload: null,
        async edit(payload) { this.payload = { ...(this.payload || {}), ...payload }; return this; },
    };
    const guild = {
        id: '77777777777777777',
        members: {
            me: { id: client.user.id },
            async fetch() {
                return { id: '12345678901234567', displayName: 'Kevin Monterrey', user: { username: 'Kevin_Monterrey' } };
            },
        },
    };
    store.set('guild:77777777777777777:employee_logs', {
        channels: { sign_in: channel.id, sign_out: channel.id },
        bannerUrl: null,
        banners: {},
        stickers: {},
    });
    return { client, channel, message, guild, store };
}

test('publishing saves a durable record and attaches the Edit button', async () => {
    const { client, channel, message, guild } = createMockRuntime();
    const result = await sendEmployeeLog(client, guild, 'sign_in', {
        userId: '12345678901234567',
        displayName: 'Kevin Monterrey',
        position: '1414629137389322244',
        recordedBy: '12345678901234567',
    });
    assert.equal(result.editButtonAttached, true);
    assert.match((message.payload.embeds[0]?.data?.description ?? message.payload.embeds[0]?.description), /\*\*Employee:\*\* Kevin Monterrey \(\*\*<@12345678901234567>\*\*\)/);
    assert.equal((message.payload.components[0].components[0]?.data?.label ?? message.payload.components[0].components[0]?.label), 'Edit');
    assert.equal((message.payload.components[0].components[0]?.data?.emoji?.name ?? message.payload.components[0].components[0]?.data?.emoji ?? message.payload.components[0].components[0]?.emoji?.name ?? message.payload.components[0].components[0]?.emoji), '✏️');
    const record = await getEmployeeLogRecord(client, guild.id, result.recordId);
    assert.equal(record.messageId, message.id);
    assert.equal(record.channelId, channel.id);
});


test('public Employee Log hides Record ID while durable record and Management controls retain it', async () => {
    const { client, message, guild, store, channel } = createMockRuntime();
    const config = store.get('guild:' + guild.id + ':employee_logs');
    config.channels.warning = channel.id;
    store.set('guild:' + guild.id + ':employee_logs', config);
    const result = await sendEmployeeLog(client, guild, 'warning', {
        userId: '12345678901234567',
        displayName: 'Kevin Monterrey',
        position: '1414629366574354512',
        warn: '1/3',
        reason: 'Test warning.',
        recordedBy: '12345678901234567',
    });
    const description = message.payload.embeds[0]?.data?.description ?? message.payload.embeds[0]?.description;
    assert.doesNotMatch(description, /Record ID:/);
    const saved = await getEmployeeLogRecord(client, guild.id, result.recordId);
    assert.equal(saved.recordId, result.recordId);
    assert.ok(message.payload.components[0].components.some(component =>
        (component.data?.custom_id ?? component.customId) === 'skaw_el_audit_record:' + result.recordId
    ));
});

test('publishing resolves the server display name rather than the Discord username when not supplied', async () => {
    const { client, message, guild } = createMockRuntime();
    await sendEmployeeLog(client, guild, 'sign_in', {
        userId: '12345678901234567',
        position: '1414629137389322244',
        recordedBy: '12345678901234567',
    });
    const description = (message.payload.embeds[0]?.data?.description ?? message.payload.embeds[0]?.description);
    assert.match(description, /\*\*Employee:\*\* Kevin Monterrey \(\*\*<@12345678901234567>\*\*\)/);
    assert.doesNotMatch(description, /Kevin_Monterrey/);
});

test('editing Reason and Additional Notes updates the same message and keeps Record ID', async () => {
    const { client, message, guild } = createMockRuntime();
    const result = await sendEmployeeLog(client, guild, 'sign_in', {
        userId: '12345678901234567',
        displayName: 'Kevin Monterrey',
        position: '1414629137389322244',
        recordedBy: '12345678901234567',
    });
    await updateEmployeeLogRecord(client, guild.id, result.recordId, {
        reason: 'New employee assignment.',
        notes: 'Documents verified.',
    }, '12345678901234567');
    const description = (message.payload.embeds[0]?.data?.description ?? message.payload.embeds[0]?.description);
    assert.match(description, /\*\*Reason:\*\* New employee assignment\./);
    assert.match(description, /\*\*ADDITIONAL NOTES\*\*/);
    assert.match(description, /Documents verified\./);
    assert.doesNotMatch(description, /Record ID:/);
    assert.equal((await getEmployeeLogRecord(client, guild.id, result.recordId)).recordId, result.recordId);
    assert.equal(message.payload.components[0].components[0]?.data?.label ?? message.payload.components[0].components[0]?.label, 'Edit');
    const saved = await getEmployeeLogRecord(client, guild.id, result.recordId);
    assert.equal(saved.data.reason, 'New employee assignment.');
    assert.equal(saved.data.notes, 'Documents verified.');
    assert.equal(saved.editHistory.length, 1);
    assert.equal(saved.editHistory[0].editedBy, '12345678901234567');
    assert.deepEqual(saved.editHistory[0].changes.reason, { before: '', after: 'New employee assignment.' });
    assert.deepEqual(saved.editHistory[0].changes.notes, { before: '', after: 'Documents verified.' });
});


test('editing Sign-Out category and details preserves the original Record ID and audits changes', async () => {
    const { client, message, guild } = createMockRuntime();
    const result = await sendEmployeeLog(client, guild, 'sign_out', {
        userId: '12345678901234567',
        displayName: 'Kevin Monterrey',
        division: '1414623229288513586',
        position: '1414629137389322244',
        reasonCategory: 'blacklist',
        reason: 'Repeated serious policy violations.',
        notes: 'Supporting documents archived.',
        recordedBy: '12345678901234567',
    });

    let description = message.payload.embeds[0]?.data?.description ?? message.payload.embeds[0]?.description;
    assert.ok(description.includes('**Division:** <@&1414623229288513586>'));
    assert.ok(description.includes('**Position:** <@&1414629137389322244>'));
    assert.ok(description.includes('**Reason:** Blacklist'));
    assert.ok(description.includes('**Reason Details:** Repeated serious policy violations.'));

    await updateEmployeeLogRecord(client, guild.id, result.recordId, {
        reasonCategory: 'personal_resignation',
        reason: 'Accepted an opportunity outside the company.',
        notes: 'Exit conversation completed.',
    }, '12345678901234567');

    description = message.payload.embeds[0]?.data?.description ?? message.payload.embeds[0]?.description;
    assert.ok(description.includes('**Reason:** Personal Resignation'));
    assert.ok(description.includes('**Reason Details:** Accepted an opportunity outside the company.'));
    assert.ok(description.includes('Exit conversation completed.'));
    assert.ok(!description.includes('Record ID:'));
    assert.equal((await getEmployeeLogRecord(client, guild.id, result.recordId)).recordId, result.recordId);

    const saved = await getEmployeeLogRecord(client, guild.id, result.recordId);
    assert.equal(saved.recordId, result.recordId);
    assert.equal(saved.data.reasonCategory, 'personal_resignation');
    assert.equal(saved.data.reason, 'Accepted an opportunity outside the company.');
    assert.equal(saved.data.notes, 'Exit conversation completed.');
    assert.equal(saved.editHistory.length, 1);
    assert.deepEqual(saved.editHistory[0].changes.reasonCategory, { before: 'blacklist', after: 'personal_resignation' });
    assert.deepEqual(saved.editHistory[0].changes.notes, { before: 'Supporting documents archived.', after: 'Exit conversation completed.' });
});

test('publishing an automatic-style warning includes Edit controls in the initial message payload', async () => {
    const { client, message, guild, store, channel } = createMockRuntime();
    const config = store.get('guild:' + guild.id + ':employee_logs');
    config.channels.warning = channel.id;
    store.set('guild:' + guild.id + ':employee_logs', config);

    const result = await sendEmployeeLog(client, guild, 'warning', {
        userId: '12345678901234567',
        displayName: 'Kevin Monterrey',
        position: '1414629137389322244',
        warn: '2/3',
        reason: '',
        notes: '',
        automatic: true,
        recordedBy: '12345678901234567',
    });

    assert.equal(result.editButtonAttached, true);
    assert.ok(message.payload.components?.[0]?.components?.some(component =>
        (component.data?.custom_id ?? component.customId) === 'skaw_el_edit_record:' + result.recordId
        || (component.data?.label ?? component.label) === 'Edit'));
    assert.ok(message.payload.components?.[0]?.components?.some(component =>
        (component.data?.custom_id ?? component.customId) === 'skaw_el_audit_record:' + result.recordId
        || (component.data?.label ?? component.label) === 'Audit Trail'));
});

test('Un Warning Employee Log uses the existing Warning channel as its default destination', async () => {
    const { client, message, guild, store, channel } = createMockRuntime();
    const config = store.get('guild:' + guild.id + ':employee_logs');
    config.channels.warning = channel.id;
    store.set('guild:' + guild.id + ':employee_logs', config);

    const result = await sendEmployeeLog(client, guild, 'unwarning', {
        userId: '12345678901234567',
        displayName: 'Kevin Monterrey',
        position: '1414629366574354512',
        warningRoleId: '1429470577286189176',
        warningLevel: '2/3',
        reason: 'Dikarenakan tidak sengaja.',
        notes: 'Request ID: SKAW-UNW-TEST Original Warning Reason: internal detail Applicant Note: private note',
        automatic: true,
        recordedBy: '12345678901234567',
    });
    const description = message.payload.embeds[0]?.data?.description ?? message.payload.embeds[0]?.description;
    assert.equal(result.channel.id, channel.id);
    assert.match(description, /EMPLOYEE UN WARNING/);
    assert.match(description, /Warning Role Removed.*<@&1429470577286189176>/);
    assert.match(description, /Warning Level.*2\/3/);
    assert.match(description, /Request Reason.*Dikarenakan tidak sengaja/);
    assert.doesNotMatch(description, /ADDITIONAL NOTES/);
    assert.doesNotMatch(description, /SKAW-UNW-TEST/);
    assert.doesNotMatch(description, /Original Warning Reason/);
    assert.doesNotMatch(description, /Applicant Note/);
    const saved = await getEmployeeLogRecord(client, guild.id, result.recordId);
    assert.equal(saved.type, 'unwarning');
});

test('repair restores missing Edit/Audit buttons on an existing warning without changing its Record ID', async () => {
    const { client, message, guild, store, channel } = createMockRuntime();
    const config = store.get('guild:' + guild.id + ':employee_logs');
    config.channels.warning = channel.id;
    store.set('guild:' + guild.id + ':employee_logs', config);

    const published = await sendEmployeeLog(client, guild, 'warning', {
        userId: '12345678901234567',
        displayName: 'Kevin Monterrey',
        position: '1414629137389322244',
        warn: '2/3',
        reason: '',
        notes: '',
        automatic: true,
        recordedBy: '12345678901234567',
    });
    message.components = [];
    message.payload.components = [];

    const repaired = await repairEmployeeLogEditButtons(client, guild.id, { type: 'warning' });
    assert.equal(repaired.scanned, 1);
    assert.equal(repaired.repaired, 1);
    assert.equal(message.payload.components[0].components[0]?.data?.label ?? message.payload.components[0].components[0]?.label, 'Edit');
    const record = await getEmployeeLogRecord(client, guild.id, published.recordId);
    assert.equal(record.recordId, published.recordId);
    assert.equal(record.messageId, message.id);
});
