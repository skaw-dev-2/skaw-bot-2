import { randomUUID } from 'node:crypto';
import { EmbedBuilder, PermissionFlagsBits } from 'discord.js';

export const COMPANY_STRUCTURE_CHANNEL_ID = '1510967982044745738';
export const MANAGEMENT_COMPANY_ROLE_ID = '1414623053471547474';
// Drafts remain available until published, canceled, or the bot process restarts.
// Do not expire a draft by elapsed time: managers may need longer to review the roster.

const DEFAULT_SECTIONS = [
  { key: 'ceo', title: 'Chief Executive Officer', roleId: '1432365826136080625', kind: 'management', order: 10, enabled: true },
  { key: 'coo', title: 'Chief Operating Officer', roleId: '1432366070911598794', kind: 'management', order: 20, enabled: true },
  { key: 'cfo', title: 'Chief Financial Officer', roleId: '1432367796515373056', kind: 'management', order: 30, enabled: true },
  { key: 'cmo', title: 'Chief Marketing Officer', roleId: '1466364388117315665', kind: 'management', order: 40, enabled: true },
  { key: 'human-resources-officer', title: 'Human Resources Officer', roleId: '1432367493242032309', kind: 'management', order: 50, enabled: true },
  { key: 'chief-creative-officer', title: 'Chief Creative Officer', roleId: '1471649299967512587', kind: 'management', order: 60, enabled: true },
  { key: 'chief-mechanic-officer', title: 'Chief Mechanic Officer', roleId: '1466363836951957801', kind: 'management', order: 70, enabled: true },
  { key: 'chief-builder-officer', title: 'Chief Builder Officer', roleId: '1466364144180527241', kind: 'management', order: 80, enabled: true },
  { key: 'chief-trucker-officer', title: 'Chief Trucker Officer', roleId: '1466364014606159934', kind: 'management', order: 90, enabled: true },
  { key: 'deputy-operation-officer', title: 'Deputy Operation Officer', roleId: '1466084643001602081', kind: 'management', order: 110, enabled: true },
  { key: 'deputy-financial-officer', title: 'Deputy Financial Officer', roleId: '1466363661621792823', kind: 'management', order: 120, enabled: true },
  { key: 'deputy-marketing-officer', title: 'Deputy Marketing Officer', roleId: '1466375043138191380', kind: 'management', order: 130, enabled: true },
  { key: 'deputy-mechanic-officer', title: 'Deputy Mechanic Officer', roleId: '1466365041468117083', kind: 'management', order: 140, enabled: true },
  { key: 'deputy-trucker-officer', title: 'Deputy Trucker Officer', roleId: '1466364841282506783', kind: 'management', order: 150, enabled: true },
  { key: 'deputy-builder-officer', title: 'Deputy Builder Officer', roleId: '1466365148708081859', kind: 'management', order: 160, enabled: true },
  { key: 'executive-workshop', title: 'Executive Workshop', roleId: '1432368240012689559', kind: 'management', order: 170, enabled: true },
  { key: 'executive-trucker', title: 'Executive Trucker', roleId: '1432368698664161300', kind: 'management', order: 180, enabled: true },
  { key: 'management-company-fallback', title: 'Management Company | SKAW', roleId: MANAGEMENT_COMPANY_ROLE_ID, kind: 'managementFallback', order: 190, enabled: true },
  { key: 'partnership-company', title: 'Partnership Company | SKAW', roleId: '1414623346452336823', kind: 'partner', order: 210, enabled: true },
  { key: 'mechanic-division', title: 'Mechanic Division | SKAW', roleId: '1414623229288513586', kind: 'division', order: 300, enabled: true },
  { key: 'workshop-1', title: 'Workshop 1', roleId: '1436228415492456448', kind: 'workshop', order: 311, enabled: true },
  { key: 'workshop-2', title: 'Workshop 2', roleId: '1436228814949715998', kind: 'workshop', order: 312, enabled: true },
  { key: 'workshop-3', title: 'Workshop 3', roleId: '1436228874823405589', kind: 'workshop', order: 313, enabled: true },
  { key: 'workshop-4', title: 'Workshop 4', roleId: '1437062950497288212', kind: 'workshop', order: 314, enabled: true },
  { key: 'workshop-5', title: 'Workshop 5', roleId: '1440548885855600681', kind: 'workshop', order: 315, enabled: true },
  { key: 'workshop-6', title: 'Workshop 6', roleId: '1479735429266931883', kind: 'workshop', order: 316, enabled: true },
  { key: 'workshop-7', title: 'Workshop 7', roleId: '1522080501383565484', kind: 'workshop', order: 317, enabled: true },
  { key: 'workshop-8', title: 'Workshop 8', roleId: '1564094273387888691', kind: 'workshop', order: 318, enabled: true },
  { key: 'trucker-division', title: 'Trucker Division | SKAW', roleId: '1414623154151882882', kind: 'division', order: 330, enabled: true },
  { key: 'taxi-division', title: 'Taxi Division | SKAW', roleId: '1521028847380992021', kind: 'division', order: 340, enabled: true },
  { key: 'builder-division', title: 'Builder | SKAW', roleId: '1456912660510543945', kind: 'division', order: 350, enabled: true },
];

const draftStore = new Map();

// Full guild-member fetches use Discord Gateway opcode 8, which is rate limited.
// Coalesce concurrent requests and briefly reuse a successful result; Discord's
// member add/update/remove events keep the manager cache current in the meantime.
const memberFetchCache = new WeakMap();
const memberFetchInFlight = new WeakMap();
const MEMBER_FETCH_CACHE_TTL_MS = 20_000;
const MAX_MEMBER_FETCH_ATTEMPTS = 3;

function sleep(ms) {
  return new Promise(resolve => setTimeout(resolve, ms));
}

async function fetchGuildMembers(guild) {
  const manager = guild.members;
  const cached = memberFetchCache.get(manager);
  if (cached && Date.now() - cached.fetchedAt < MEMBER_FETCH_CACHE_TTL_MS) {
    return cached.members;
  }

  const currentRequest = memberFetchInFlight.get(manager);
  if (currentRequest) return currentRequest;

  const request = (async () => {
    for (let attempt = 1; attempt <= MAX_MEMBER_FETCH_ATTEMPTS; attempt += 1) {
      try {
        const members = await manager.fetch();
        memberFetchCache.set(manager, { members, fetchedAt: Date.now() });
        return members;
      } catch (error) {
        const message = String(error?.message || error);
        const retryMatch = message.match(/retry after\s+([\d.]+)\s+seconds?/i);
        const isOpcodeRateLimit = /opcode\s+8.*rate.?limit/i.test(message);
        if (attempt >= MAX_MEMBER_FETCH_ATTEMPTS || (!retryMatch && !isOpcodeRateLimit)) {
          throw error;
        }

        // Respect Discord's explicit retry-after value. If the gateway error
        // omits it, use a conservative pause before retrying once more.
        const retryMs = retryMatch
          ? Math.ceil(Number(retryMatch[1]) * 1000) + 300
          : 6_000;
        await sleep(Math.max(300, retryMs));
      }
    }
    throw new Error('Unable to fetch the server member list after rate-limit retries.');
  })();

  memberFetchInFlight.set(manager, request);
  try {
    return await request;
  } finally {
    if (memberFetchInFlight.get(manager) === request) {
      memberFetchInFlight.delete(manager);
    }
  }
}

function configKey(guildId) {
  return 'guild:' + guildId + ':company_structure';
}

function defaultConfig(guildId) {
  return {
    version: 1,
    guildId,
    channelId: COMPANY_STRUCTURE_CHANNEL_ID,
    bannerUrl: 'https://cdn.discordapp.com/attachments/1563718579742842930/1564497289349697609/CS-BANNER.png?ex=6ae17b24&is=6ae029a4&hm=01936041ed60ce3fdf866e65f11aeba90f32695fb1c64f1cdfd23931bb4736ca',
    bannerConfigured: true,
    footerImageUrl: null,
    messageId: null,
    messageChannelId: null,
    lastUpdatedAt: null,
    rosterNamesByUserId: {},
    rosterNamesByCategory: {},
    updatedAt: new Date().toISOString(),
    sections: DEFAULT_SECTIONS.map(section => ({ ...section })),
  };
}

function normalizeConfig(raw, guildId) {
  const defaults = defaultConfig(guildId);
  if (!raw || typeof raw !== 'object') return defaults;

  return {
    ...defaults,
    ...raw,
    guildId,
    channelId: String(raw.channelId || defaults.channelId),
    bannerUrl: typeof raw.bannerUrl === 'string' && raw.bannerUrl.trim()
      ? raw.bannerUrl.trim()
      : (raw.bannerConfigured === true ? null : defaults.bannerUrl),
    bannerConfigured: raw.bannerConfigured === true || Boolean(raw.bannerUrl),
    footerImageUrl: typeof raw.footerImageUrl === 'string' && raw.footerImageUrl.trim()
      ? raw.footerImageUrl.trim()
      : null,
    messageId: raw.messageId ? String(raw.messageId) : null,
    messageChannelId: raw.messageChannelId ? String(raw.messageChannelId) : null,
    rosterNamesByUserId: raw.rosterNamesByUserId && typeof raw.rosterNamesByUserId === 'object'
      ? Object.fromEntries(Object.entries(raw.rosterNamesByUserId)
          .filter(([userId, name]) => /^\d{17,20}$/.test(userId) && typeof name === 'string')
          .map(([userId, name]) => [userId, normalizeRosterName(name)]))
      : {},
    rosterNamesByCategory: raw.rosterNamesByCategory && typeof raw.rosterNamesByCategory === 'object'
      ? Object.fromEntries(Object.entries(raw.rosterNamesByCategory)
          .filter(([sectionKey, names]) => typeof sectionKey === 'string' && sectionKey.length > 0
            && names && typeof names === 'object' && !Array.isArray(names))
          .map(([sectionKey, names]) => [sectionKey, Object.fromEntries(Object.entries(names)
            .filter(([userId, name]) => /^\d{17,20}$/.test(userId) && typeof name === 'string')
            .map(([userId, name]) => [userId, normalizeRosterName(name)]))]))
      : {},
    sections: Array.isArray(raw.sections)
      ? raw.sections.map(section => ({
          ...section,
          key: String(section.key || ''),
          title: String(section.title || 'Untitled category'),
          roleId: String(section.roleId || ''),
          kind: ['management', 'managementFallback', 'division', 'workshop', 'partner'].includes(section.kind)
            ? section.kind
            : 'division',
          order: Number.isFinite(Number(section.order)) ? Number(section.order) : 999,
          enabled: section.enabled !== false,
          customTitle: section.customTitle === true,
        })).filter(section => section.key && /^\d{17,20}$/.test(section.roleId))
      : defaults.sections,
    updatedAt: typeof raw.updatedAt === 'string' ? raw.updatedAt : defaults.updatedAt,
  };
}

function mergeRosterNamesByCategory(...sources) {
  const merged = {};
  for (const source of sources) {
    if (!source || typeof source !== 'object' || Array.isArray(source)) continue;
    for (const [sectionKey, names] of Object.entries(source)) {
      if (!sectionKey || !names || typeof names !== 'object' || Array.isArray(names)) continue;
      const validNames = Object.fromEntries(Object.entries(names)
        .filter(([userId, name]) => /^\d{17,20}$/.test(userId) && typeof name === 'string')
        .map(([userId, name]) => [userId, normalizeRosterName(name)]));
      merged[sectionKey] = { ...(merged[sectionKey] || {}), ...validNames };
    }
  }
  return merged;
}

export async function getCompanyStructureConfig(client, guildId) {
  if (!client?.db || typeof client.db.get !== 'function' || typeof client.db.set !== 'function') {
    throw new Error('Database is not available for Company Structure settings.');
  }

  const key = configKey(guildId);
  const raw = await client.db.get(key, null);
  if (!raw || typeof raw !== 'object') {
    const config = defaultConfig(guildId);
    return await saveCompanyStructureConfig(client, guildId, config);
  }
  return normalizeConfig(raw, guildId);
}

export async function saveCompanyStructureConfig(client, guildId, config) {
  const normalized = normalizeConfig({
    ...config,
    guildId,
    updatedAt: new Date().toISOString(),
  }, guildId);

  const result = await client.db.set(configKey(guildId), normalized);
  if (result === false) {
    throw new Error('The database could not save Company Structure settings. Check PostgreSQL status.');
  }
  return normalized;
}

export async function canManageCompanyStructure(interaction) {
  if (!interaction?.guild || !interaction?.user) return false;
  const member = await interaction.guild.members.fetch(interaction.user.id).catch(() => null);
  if (!member) return false;

  if (
    member.id === interaction.guild.ownerId ||
    member.permissions.has(PermissionFlagsBits.Administrator) ||
    member.permissions.has(PermissionFlagsBits.ManageGuild)
  ) {
    return true;
  }

  const managementRoleIds = new Set([
    MANAGEMENT_COMPANY_ROLE_ID,
    '1432365826136080625', '1432366070911598794', '1432367796515373056',
    '1466364388117315665', '1432367493242032309', '1471649299967512587',
    '1466363836951957801', '1466364144180527241', '1466364014606159934',
    '1466084643001602081', '1466363661621792823', '1466375043138191380',
    '1466365041468117083', '1466364841282506783', '1466365148708081859',
    '1432368240012689559', '1432368698664161300',
  ]);

  return [...managementRoleIds].some(roleId => member.roles.cache.has(roleId));
}

function normalizeRosterName(value) {
  return String(value || 'Unknown')
    // Remove Markdown escapes left by older preview edits before normalizing.
    .replace(/\\+([_*~|>])/g, '$1')
    .replace(/[\r\n]+/g, ' ')
    .trim()
    .replace(/\s+/g, '_')
    .replace(/_+/g, '_')
    .slice(0, 80) || 'Unknown';
}

function escapeMarkdownText(value) {
  return String(value || 'Unknown')
    .replace(/\\/g, '\\\\')
    .replace(/([_*~|>])/g, '\\$1')
    .replace(/\n|\r/g, ' ')
    .slice(0, 80);
}

export async function buildCompanyStructureSnapshot(guild, config) {
  await guild.roles.fetch();
  const members = await fetchGuildMembers(guild);
  const sectionOrder = [...config.sections].sort((a, b) => a.order - b.order);
  const rosterNamesByUserId = { ...(config.rosterNamesByUserId || {}) };
  const rosterNamesByCategory = mergeRosterNamesByCategory(config.rosterNamesByCategory);
  // Older configs only stored one name per Discord account. Use that as a
  // one-time migration fallback until per-category names have been published.
  const hasCategorySpecificNames = Object.keys(rosterNamesByCategory).length > 0;
  const missingRoles = sectionOrder
    .filter(section => section.enabled && !guild.roles.cache.has(section.roleId))
    .map(section => ({ key: section.key, title: section.title, roleId: section.roleId }));

  const managementPositionRoleIds = new Set(
    sectionOrder.filter(section => section.kind === 'management').map(section => section.roleId),
  );
  const fallbackSection = sectionOrder.find(section => section.kind === 'managementFallback');
  const fallbackRoleId = fallbackSection?.roleId || MANAGEMENT_COMPANY_ROLE_ID;

  // Management positions use the configured section order as their priority.
  // A person with multiple configured management-position roles is shown in
  // only the first enabled role category that matches. Division and workshop
  // membership are processed separately below and may still list that person.
  const orderedManagementPositions = sectionOrder.filter(section =>
    section.kind === 'management'
      && section.enabled
      && guild.roles.cache.has(section.roleId),
  );
  const primaryManagementRoleByMember = new Map();
  for (const member of members.values()) {
    const primarySection = orderedManagementPositions.find(section =>
      member.roles.cache.has(section.roleId),
    );
    if (primarySection) {
      primaryManagementRoleByMember.set(member.id, primarySection.roleId);
    }
  }

  const sections = sectionOrder.map(section => {
    const roleExists = guild.roles.cache.has(section.roleId);
    let holders = [];

    if (section.enabled && roleExists) {
      holders = [...members.values()].filter(member => {
        if (section.kind === 'managementFallback') {
          return member.roles.cache.has(fallbackRoleId)
            && ![...managementPositionRoleIds].some(roleId => member.roles.cache.has(roleId));
        }
        if (section.kind === 'management') {
          return primaryManagementRoleByMember.get(member.id) === section.roleId;
        }
        return member.roles.cache.has(section.roleId);
      });
    }

    const uniqueEntries = new Map();
    for (const member of holders) {
      const userId = String(member.id);
      const categorySavedName = rosterNamesByCategory[section.key]?.[userId];
      const legacySavedName = hasCategorySpecificNames ? null : config.rosterNamesByUserId?.[userId];
      const displayName = normalizeRosterName(categorySavedName || legacySavedName || member.displayName || member.user?.username);
      uniqueEntries.set(userId, { userId, displayName });
    }

    const memberEntries = [...uniqueEntries.values()].sort((a, b) =>
      a.displayName.localeCompare(b.displayName, 'id', { sensitivity: 'base' })
      || a.userId.localeCompare(b.userId),
    );
    for (const entry of memberEntries) {
      rosterNamesByCategory[section.key] ??= {};
      rosterNamesByCategory[section.key][entry.userId] = entry.displayName;
      // Keep the old flat map as a migration source only. Once category names
      // exist, changing one role must never rewrite a user's other IC names.
      if (!hasCategorySpecificNames) rosterNamesByUserId[entry.userId] = entry.displayName;
    }

    return {
      ...section,
      roleExists,
      memberEntries,
      members: memberEntries.map(entry => entry.displayName),
    };
  });

  // Multiple workshop roles are valid placements now, not a conflict. The
  // Company Structure renderer will display every assigned workshop beside
  // the member in the single Mechanic Division roster.
  const workshopConflicts = [];

  return {
    sections,
    missingRoles,
    workshopConflicts,
    rosterNamesByUserId,
    rosterNamesByCategory,
    generatedAt: new Date().toISOString(),
  };
}

function renderStructureText(snapshot) {
  // Workshops supply assignment metadata for the mechanic roster; they are
  // no longer rendered as separate member lists.
  const visibleSections = snapshot.sections.filter(section =>
    section.enabled
      && section.roleExists
      && section.kind !== 'workshop'
      && section.members.length > 0,
  );
  if (visibleSections.length === 0) {
    return 'No members currently match the configured Company Structure roles.';
  }

  const managementSections = visibleSections.filter(section =>
    section.kind === 'management' || section.kind === 'managementFallback',
  );
  const otherSections = visibleSections.filter(section =>
    section.kind !== 'management' && section.kind !== 'managementFallback',
  );

  const workshopNumber = section => {
    const label = String(section.title || '') + ' ' + String(section.key || '');
    const match = label.match(/(?:workshop|ws)[ _-]*#?([0-9]+)/i);
    return match ? Number(match[1]) : null;
  };
  const workshopSections = snapshot.sections
    .filter(section => section.enabled && section.roleExists && section.kind === 'workshop')
    .sort((a, b) => {
      const aNumber = workshopNumber(a);
      const bNumber = workshopNumber(b);
      if (aNumber !== null && bNumber !== null && aNumber !== bNumber) return aNumber - bNumber;
      if (aNumber !== null && bNumber === null) return -1;
      if (aNumber === null && bNumber !== null) return 1;
      return a.order - b.order;
    });
  const workshopRoleOrder = new Map(workshopSections.map((section, index) => [section.roleId, index]));
  const workshopRoleIdsByUserId = new Map();
  for (const workshop of workshopSections) {
    for (const entry of workshop.memberEntries || []) {
      const userId = String(entry.userId || '');
      if (!userId) continue;
      const assignedRoles = workshopRoleIdsByUserId.get(userId) || [];
      assignedRoles.push(workshop.roleId);
      workshopRoleIdsByUserId.set(userId, assignedRoles);
    }
  }

  let isFirstHeading = true;
  const renderSection = section => {
    // Always render the configured Discord role as a real role mention.
    // Category titles are management metadata; using them here would show
    // plain text instead of the role tag.
    const heading = (isFirstHeading ? '' : '> ') + '**<@&' + section.roleId + '>**';
    isFirstHeading = false;

    const nameQueuesByName = new Map();
    for (const entry of section.memberEntries || []) {
      const key = normalizeRosterName(entry.displayName);
      const queue = nameQueuesByName.get(key) || [];
      queue.push(entry);
      nameQueuesByName.set(key, queue);
    }

    const memberRows = section.members.map(name => {
      // Match a display name back to its member ID so manual roster edits
      // can retain saved identities and Workshop assignments.
      const queue = nameQueuesByName.get(normalizeRosterName(name));
      const entry = queue?.shift();
      const workshopRoleIds = section.key === 'mechanic-division' && entry?.userId
        ? (workshopRoleIdsByUserId.get(String(entry.userId)) || [])
        : [];
      return { name, entry, workshopRoleIds };
    });

    if (section.key === 'mechanic-division') {
      // Primary sort is the lowest-numbered Workshop role on the mechanic.
      // Multi-Workshop mechanics appear in that earliest Workshop's position;
      // mechanics without a Workshop role are placed at the bottom.
      memberRows.sort((a, b) => {
        const aRank = a.workshopRoleIds.length > 0
          ? Math.min(...a.workshopRoleIds.map(roleId => workshopRoleOrder.get(roleId) ?? Number.MAX_SAFE_INTEGER))
          : Number.MAX_SAFE_INTEGER;
        const bRank = b.workshopRoleIds.length > 0
          ? Math.min(...b.workshopRoleIds.map(roleId => workshopRoleOrder.get(roleId) ?? Number.MAX_SAFE_INTEGER))
          : Number.MAX_SAFE_INTEGER;
        return aRank - bRank
          || a.name.localeCompare(b.name, 'id', { sensitivity: 'base' })
          || String(a.entry?.userId || '').localeCompare(String(b.entry?.userId || ''));
      });
    }

    if (section.key === 'mechanic-division') {
      // Display the hierarchy as Division → Workshop → Personnel. A mechanic
      // assigned to multiple workshops is listed under each assignment so no
      // placement is hidden; unassigned mechanics have their own final group.
      const renderTree = rows => rows.map((row, index) => {
        const branch = index === rows.length - 1 ? '└─' : '├─';
        return '　　　' + branch + ' ' + escapeMarkdownText(row.name);
      }).join('\n');

      const workshopGroups = workshopSections
        .map(workshop => ({
          workshop,
          rows: memberRows.filter(row => row.workshopRoleIds.includes(workshop.roleId)),
        }))
        .filter(group => group.rows.length > 0)
        .map(({ workshop, rows }) => '　　<@&' + workshop.roleId + '>\n' + renderTree(rows));

      const unassignedRows = memberRows.filter(row => row.workshopRoleIds.length === 0);
      if (unassignedRows.length > 0) {
        workshopGroups.push('　　**UNASSIGNED**\n' + renderTree(unassignedRows));
      }

      return heading + (workshopGroups.length > 0
        ? '\n\n' + workshopGroups.join('\n\n')
        : '\n\n　　No personnel assigned.');
    }

    const memberLines = memberRows.length > 0
      ? memberRows.map(({ name }) => '• ' + escapeMarkdownText(name)).join('\n')
      : 'N/A';
    return heading + '\n' + memberLines;
  };

  const managementText = managementSections.map(renderSection).join('\n');
  // Keep the non-management sections spaced for readability; only management is compact.
  const otherText = otherSections.map(renderSection).join('\n\n');
  const separator = '-------------------------------------------------';

  if (managementText && otherText) {
    return managementText + '\n\n' + separator + '\n\n' + otherText;
  }
  return managementText || otherText;
}

function chunkText(text, maxChunkLength) {
  const chunks = [];
  let current = '';

  for (const line of text.split('\n')) {
    const candidate = current ? current + '\n' + line : line;
    if (candidate.length <= maxChunkLength) {
      current = candidate;
      continue;
    }

    if (current) chunks.push(current);
    if (line.length > maxChunkLength) {
      for (let i = 0; i < line.length; i += maxChunkLength) {
        chunks.push(line.slice(i, i + maxChunkLength));
      }
      current = '';
    } else {
      current = line;
    }
  }

  if (current) chunks.push(current);
  return chunks;
}

function formatJakartaTimestamp(value) {
  const date = value instanceof Date ? value : new Date(value);
  return new Intl.DateTimeFormat('en-GB', {
    timeZone: 'Asia/Jakarta',
    day: '2-digit',
    month: 'short',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  }).format(date) + ' WIB';
}

export function buildCompanyStructureEmbeds(snapshot, config, options = {}) {
  const isPreview = options.preview === true;
  const structureText = renderStructureText(snapshot);
  if (structureText.length > 5400) {
    throw new Error('The structure exceeds Discord message embed limits. Remove unnecessary categories or shorten member display names before publishing.');
  }

  const chunks = chunkText(structureText, 3500);
  const publishedAt = config.lastUpdatedAt ? new Date(config.lastUpdatedAt) : null;
  const displayUpdatedAt = publishedAt || new Date();
  const footerText = isPreview
    ? (publishedAt
      ? 'Preview • Last published ' + formatJakartaTimestamp(publishedAt) + ' • timestamp updates on Publish'
      : 'Preview only • timestamp updates on Publish')
    : 'SKAW Group • Company Structure';

  const embeds = [];
  if (config.bannerUrl) {
    const banner = new EmbedBuilder()
      .setColor(0x0878FF)
      .setTitle(isPreview ? 'COMPANY STRUCTURE • PREVIEW' : 'COMPANY STRUCTURE')
      .setImage(config.bannerUrl);
    embeds.push(banner);
  }

  const structureEmbeds = chunks.map((chunk, index) => {
    const isFinalStructureEmbed = index === chunks.length - 1;
    const timestampLine = isPreview
      ? (publishedAt
        ? '🕒 **Last Published:** ' + formatJakartaTimestamp(publishedAt) + ' • updates on Publish'
        : '🕒 **Last Updated:** Will be set on Publish')
      : '🕒 **Last Updated:** ' + formatJakartaTimestamp(displayUpdatedAt);
    const description = isFinalStructureEmbed ? chunk + '\n\n' + timestampLine : chunk;

    const embed = new EmbedBuilder()
      .setColor(0x0878FF)
      .setDescription(description);

    if (!config.bannerUrl && index === 0) {
      embed.setTitle(isPreview ? 'COMPANY STRUCTURE • PREVIEW' : 'COMPANY STRUCTURE');
    }

    if (isFinalStructureEmbed) {
      // Keep the footer image inside the final structure embed, below its roster and timestamp.
      if (config.footerImageUrl) embed.setImage(config.footerImageUrl);
      embed.setFooter({ text: footerText });
    }

    return embed;
  });
  embeds.push(...structureEmbeds);

  if (isPreview && (snapshot.missingRoles || []).length > 0) {
    const missingText = snapshot.missingRoles
      .map(role => '• ' + role.title + ' (' + role.roleId + ')')
      .join('\n')
      .slice(0, 1500);
    embeds.unshift(new EmbedBuilder()
      .setColor(0xE74C3C)
      .setTitle('Review required • missing Discord roles')
      .setDescription('**MISSING ROLES — Publish is blocked**\n' + missingText + '\nFix or remove these categories in /cs manage, then run /cs update again.'));
  }

  if (embeds.length > 10) {
    throw new Error('This structure needs more than 10 Discord embeds. Shorten the member list or reduce the structure before publishing.');
  }

  return embeds;
}

export async function createCompanyStructureDraft(client, guild, ownerId) {
  const config = await getCompanyStructureConfig(client, guild.id);
  const snapshot = await buildCompanyStructureSnapshot(guild, config);
  const draft = {
    id: randomUUID().replace(/-/g, '').slice(0, 12),
    guildId: guild.id,
    ownerId,
    createdAt: Date.now(),
    configUpdatedAt: config.updatedAt,
    config: structuredClone(config),
    snapshot,
    overrides: {},
    pendingRosterNamesByCategory: {},
  };
  draftStore.set(draft.id, draft);
  while (draftStore.size > 100) draftStore.delete(draftStore.keys().next().value);
  return draft;
}

export function getCompanyStructureDraft(draftId) {
  // Deliberately no time-based expiry. A manager can review and edit the
  // structure for as long as needed; drafts are removed on cancel/publish,
  // or when a bot restart clears this in-memory store.
  return draftStore.get(draftId) || null;
}

export function deleteCompanyStructureDraft(draftId) {
  draftStore.delete(draftId);
}

export function getDraftSnapshotView(draft) {
  const pendingNamesByCategory = draft.pendingRosterNamesByCategory || {};
  return {
    ...draft.snapshot,
    // Pending edits are scoped to one category, so the same Discord user may
    // legitimately display different IC character names in other categories.
    rosterNamesByCategory: mergeRosterNamesByCategory(
      draft.snapshot.rosterNamesByCategory,
      pendingNamesByCategory,
    ),
    sections: draft.snapshot.sections.map(section => {
      const pendingNames = pendingNamesByCategory[section.key] || {};
      const memberEntries = Array.isArray(section.memberEntries)
        ? section.memberEntries.map(entry => ({
            ...entry,
            displayName: pendingNames[String(entry.userId)] || entry.displayName,
          }))
        : [];
      const members = Object.hasOwn(draft.overrides, section.key)
        ? [...draft.overrides[section.key]]
        : (memberEntries.length > 0
          ? memberEntries.map(entry => entry.displayName)
          : [...section.members]);
      return { ...section, memberEntries, members };
    }),
  };
}

export function setCompanyStructureDraftRoster(draft, sectionKey, rawText) {
  const section = draft.snapshot.sections.find(item => item.key === sectionKey && item.enabled && item.roleExists);
  if (!section) throw new Error('That category is unavailable in this preview.');
  const names = String(rawText || '')
    .split(/\r?\n/)
    .map(line => normalizeRosterName(line.replace(/^\s*(?:[•*-]\s*)/, '').trim()))
    .filter(Boolean);
  if (names.length > 100) throw new Error('A category can contain at most 100 manually edited preview entries.');

  // Keep the editor forgiving: it accepts both a normal display name and
  // names copied from older embeds that already contain Markdown backslashes.
  const oldEntries = Array.isArray(section.memberEntries) ? section.memberEntries : [];
  const matchForInput = new Array(names.length).fill(null);
  const usedUserIds = new Set();

  // First preserve identities for unchanged names, even when the roster was reordered.
  for (let inputIndex = 0; inputIndex < names.length; inputIndex += 1) {
    const normalizedInput = names[inputIndex].toLocaleLowerCase('id');
    const match = oldEntries.find(entry =>
      !usedUserIds.has(String(entry.userId))
      && String(entry.displayName).toLocaleLowerCase('id') === normalizedInput,
    );
    if (match) {
      matchForInput[inputIndex] = match;
      usedUserIds.add(String(match.userId));
    }
  }

  // If the line count is unchanged, treat remaining unmatched lines as renames
  // of the remaining members. With a changed line count, do not guess identity.
  const remainingInputs = matchForInput
    .map((entry, index) => entry ? -1 : index)
    .filter(index => index >= 0);
  const remainingEntries = oldEntries.filter(entry => !usedUserIds.has(String(entry.userId)));
  if (names.length === oldEntries.length && remainingInputs.length === remainingEntries.length) {
    remainingInputs.forEach((inputIndex, index) => {
      const entry = remainingEntries[index];
      matchForInput[inputIndex] = entry;
      usedUserIds.add(String(entry.userId));
    });
  }

  draft.pendingRosterNamesByCategory ??= {};
  draft.pendingRosterNamesByCategory[sectionKey] ??= {};
  for (let index = 0; index < matchForInput.length; index += 1) {
    const entry = matchForInput[index];
    if (entry?.userId) {
      draft.pendingRosterNamesByCategory[sectionKey][String(entry.userId)] = names[index];
    }
  }

  draft.overrides[sectionKey] = names;
}

export async function publishCompanyStructureDraft(client, draft) {
  const guild = await client.guilds.fetch(draft.guildId);
  const currentConfig = await getCompanyStructureConfig(client, draft.guildId);
  if (currentConfig.updatedAt !== draft.configUpdatedAt) {
    throw new Error('Company Structure settings changed after this preview. Run /cs update again before publishing.');
  }

  // Refresh the role cache (a normal REST role request, not opcode 8) so a
  // role deleted after preview cannot slip through to publication.
  await guild.roles.fetch();
  const currentlyMissingRoles = currentConfig.sections.filter(section =>
    section.enabled && !guild.roles.cache.has(section.roleId),
  );
  if (currentlyMissingRoles.length > 0) {
    throw new Error('Publishing is blocked because configured Discord roles are missing: '
      + currentlyMissingRoles.map(section => section.title).join(', ')
      + '. Resolve them in /cs manage and preview again.');
  }

  // Publish the reviewed preview snapshot instead of issuing a second opcode-8
  // guild-member request. The config timestamp check above ensures its category
  // configuration still matches the draft; roster edits are applied below.
  if (draft.snapshot.missingRoles.length > 0) {
    throw new Error('Publishing is blocked because one or more configured Discord roles were missing in the preview. Run /cs update again before publishing.');
  }

  // Publish exactly the reviewed preview. Category-specific names are scoped
  // to one section so different IC characters on the same Discord account stay independent.
  const snapshot = getDraftSnapshotView(draft);
  const publicationTimestamp = new Date().toISOString();
  const publicationConfig = { ...currentConfig, lastUpdatedAt: publicationTimestamp };
  const embeds = buildCompanyStructureEmbeds(snapshot, publicationConfig, { preview: false });
  const channel = await client.channels.fetch(currentConfig.channelId).catch(() => null);
  if (!channel || !channel.isTextBased() || channel.isDMBased() || typeof channel.send !== 'function') {
    throw new Error('The configured Company Structure channel is unavailable or is not a text channel. Open /cs manage to fix it.');
  }

  const previousChannelId = currentConfig.messageChannelId || currentConfig.channelId;
  let previousMessage = null;
  if (currentConfig.messageId && previousChannelId === currentConfig.channelId) {
    previousMessage = await channel.messages.fetch(currentConfig.messageId).catch(() => null);
  } else if (currentConfig.messageId && previousChannelId !== currentConfig.channelId) {
    const oldChannel = await client.channels.fetch(previousChannelId).catch(() => null);
    if (oldChannel?.messages?.fetch) {
      previousMessage = await oldChannel.messages.fetch(currentConfig.messageId).catch(() => null);
    }
  }

  let message;
  let action;
  if (previousMessage && previousChannelId === currentConfig.channelId) {
    message = await previousMessage.edit({ content: null, embeds, allowedMentions: { parse: [] } });
    action = 'edited';
  } else {
    message = await channel.send({ embeds, allowedMentions: { parse: [] } });
    action = 'created';

    if (previousMessage && previousChannelId !== currentConfig.channelId) {
      await previousMessage.delete().catch(() => {});
    }
  }

  const persistedConfig = {
    ...currentConfig,
    rosterNamesByUserId: {
      ...(currentConfig.rosterNamesByUserId || {}),
      // Preserve legacy names on the first migration publish only. Subsequent
      // edits are stored exclusively in rosterNamesByCategory.
      ...(Object.keys(currentConfig.rosterNamesByCategory || {}).length === 0
        ? (draft.snapshot.rosterNamesByUserId || {})
        : {}),
    },
    rosterNamesByCategory: mergeRosterNamesByCategory(
      currentConfig.rosterNamesByCategory,
      snapshot.rosterNamesByCategory,
      draft.pendingRosterNamesByCategory,
    ),
    messageId: message.id,
    messageChannelId: currentConfig.channelId,
    lastUpdatedAt: publicationTimestamp,
  };

  let configSaved = true;
  try {
    await saveCompanyStructureConfig(client, draft.guildId, persistedConfig);
  } catch {
    configSaved = false;
  }

  return { message, action, configSaved, channelId: currentConfig.channelId };
}

export function buildCompanyStructurePreviewComponents(draft) {
  const { ActionRowBuilder, ButtonBuilder, ButtonStyle } = globalThis.__unusedCompanyStructureComponents || {};
  // Component builders are loaded lazily by the command/handlers so this service stays focused on data and rendering.
  return { ActionRowBuilder, ButtonBuilder, ButtonStyle, draftId: draft.id };
}

export function makeCompanyStructureCategoryKey(roleId, title) {
  const slug = String(title || 'category')
    .normalize('NFKD')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '')
    .slice(0, 20) || 'category';
  return 'custom-' + slug + '-' + String(roleId).slice(-5);
}
