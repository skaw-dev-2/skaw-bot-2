import { Events } from 'discord.js';
import { handleEmployeeLogsRoleUpdate } from '../services/employeeLogsAutoRoleService.js';
import { handleMechanicDutyMemberUpdate } from '../services/mechanicDutyService.js';
import { handleSsrpMemberUpdate } from '../services/ssrpService.js';

export default {
    name: Events.GuildMemberUpdate,
    async execute(oldMember, newMember, explicitClient) {
        try {
            await handleMechanicDutyMemberUpdate(oldMember, newMember, explicitClient || newMember?.client);
        } catch (error) {
            console.error('[Mechanic Duty] Unhandled guildMemberUpdate error:', error?.stack || error);
        }
        try {
            await handleSsrpMemberUpdate(oldMember, newMember, explicitClient || newMember?.client);
        } catch (error) {
            console.error('[SSRP] Unhandled guildMemberUpdate error:', error?.stack || error);
        }
        try {
            await handleEmployeeLogsRoleUpdate(oldMember, newMember, explicitClient || newMember?.client);
        } catch (error) {
            console.error('[Employee Auto Logs] Unhandled guildMemberUpdate error:', error?.stack || error);
        }
    },
};
