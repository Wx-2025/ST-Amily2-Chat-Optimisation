import { deepClone, normalizeTableDatabaseState } from './infra/database-state.js';
import { assertRecordRelationIdentities, normalizeRecordRelation, validateRecordRelationState } from './record-relations.js';
import { createDefaultTableGroupRegistry, createUserTableGroup, isValidTableGroupId, TABLE_GROUP_IDS, TABLE_GROUP_LIMITS } from './table-groups.js';

export const TABLE_PROFILE_FORMAT = 'amily2.table-profile';
export const TABLE_PROFILE_SCHEMA_VERSION = 1;

/**
 * Creates a portable structure-only profile. Runtime rows never leave the chat.
 */
export function createTableProfile(tables, options = {}) {
    const source = deepClone(tables || []);
    // Opt-in relations must retain their identities before legacy ID repair runs.
    assertRecordRelationIdentities(source);
    const normalizedTables = normalizeTableDatabaseState(source).map(stripRuntimeRows);
    validateRecordRelationState(normalizedTables);
    return {
        format: TABLE_PROFILE_FORMAT,
        schemaVersion: TABLE_PROFILE_SCHEMA_VERSION,
        id: String(options.id || 'default-table-profile'),
        name: String(options.name || '表格档案'),
        description: String(options.description || ''),
        tables: normalizedTables,
        views: Array.isArray(options.views) ? deepClone(options.views) : [],
        templates: deepClone(options.templates || {}),
        meta: deepClone(options.meta || {}),
    };
}

/**
 * Builds the character-portable subset of a live state. Module-owned runtime
 * tables are deliberately excluded and all record data is stripped.
 */
export function createCharacterPortableTableProfile(tables, options = {}) {
    const userTables = Array.isArray(tables)
        ? tables.filter(table => !table?.owner || table.owner === 'user')
        : [];
    const selected = options.independentGroupId;
    const included = selected ? userTables.filter(table => table.groupId === selected) : userTables;
    const meta = { ...options.meta };
    delete meta.cardGroups;
    delete meta.groupTemplates;
    const profile = createTableProfile(included, {
        ...options, meta, views: selected ? [] : options.views,
        templates: selected ? {} : options.templates,
    });
    const groups = (options.tableGroups?.groups || [])
        .filter(group => group.kind === 'user' && !group.readOnly
            && (selected ? group.id === selected : group.id.startsWith('user:'))
            && included.some(table => table.groupId === group.id))
        .map(({ id, label, description }) => ({
            id, label: id === TABLE_GROUP_IDS.AMILY ? profile.name.slice(0, TABLE_GROUP_LIMITS.labelChars).trim() : label,
            description: description || '',
            templates: portableTemplates({ ...options.templates, ...options.groupTemplates?.[id] }),
        }));
    if (selected || groups.length) {
        profile.meta.cardGroups = { mode: selected ? 'append' : 'initialize', groups };
        assertCharacterGroups(profile);
    }
    return profile;
}

function portableTemplates(source) {
    const templates = {};
    for (const key of ['batchFillerRuleTemplate', 'batchFillerFlowTemplate', 'injectionFlowTemplate']) {
        if (typeof source?.[key] === 'string') templates[key] = source[key];
    }
    return templates;
}

// Card IDs are references within the file, never grants to a local group.
export function assertCharacterGroups(profile) {
    const plan = profile.meta?.cardGroups;
    if (plan === undefined) return;
    const invalid = () => { throw new Error('INVALID_CHARACTER_TABLE_GROUP'); };
    if (!['append', 'initialize'].includes(plan?.mode) || !Array.isArray(plan.groups)
        || !plan.groups.length || plan.groups.length > profile.tables.length) invalid();
    const ids = new Set();
    for (const group of plan.groups) {
        if (!isValidTableGroupId(group?.id) || ids.has(group.id)
            || !(group.id.startsWith('user:') || (plan.mode === 'append' && group.id === TABLE_GROUP_IDS.AMILY))
            || !validGroupText(group.label, TABLE_GROUP_LIMITS.labelChars) || !group.label
            || !validGroupText(group.description, TABLE_GROUP_LIMITS.descriptionChars)
            || !profile.tables.some(table => table.groupId === group.id)) invalid();
        ids.add(group.id);
    }
    const targets = new Map(profile.tables.map(table => [table.id, table.groupId]));
    for (const table of profile.tables) {
        if ((plan.mode === 'append' || table.groupId.startsWith('user:')) && !ids.has(table.groupId)) invalid();
        for (const column of table.columns) {
            const target = column.recordRelation?.targetTableId ?? column.references?.tableId;
            if (target !== undefined && targets.get(target) !== table.groupId) invalid();
        }
    }
}

function validGroupText(value, limit) {
    return typeof value === 'string' && value === value.trim() && value.length <= limit && !/[\u0000-\u001f\u007f]/u.test(value);
}

/** Bind once, before the first snapshot. Keep existing local IDs, rows and prompts intact. */
export function bindCharacterTableGroups(card, base = null) {
    assertCharacterGroups(card);
    const plan = card.meta.cardGroups;
    if ((plan.mode === 'append') !== Boolean(base)) throw new Error('INVALID_CHARACTER_TABLE_BASE');
    let registry = createDefaultTableGroupRegistry();
    const localIds = new Map();
    const groupTemplates = {};
    for (const group of plan.groups) {
        const created = createUserTableGroup(registry, {
            label: group.label, description: group.description, aiAccess: 'none',
        }, { expectedRevision: registry.revision });
        registry = created.registry;
        localIds.set(group.id, created.descriptor.id);
        groupTemplates[created.descriptor.id] = portableTemplates(group.templates);
    }
    const incoming = createTableStateFromProfile(card);
    if (base) {
        // Identical templates (including default tables) can exist on both sides.
        // Re-key the whole imported set so references never point into local data.
        const ids = new Map(incoming.map((table, i) => [table.id,
            'card.' + localIds.get(table.groupId).slice(5) + '.' + i]));
        for (const table of incoming) {
            table.id = ids.get(table.id);
            for (const column of table.columns) {
                if (column.references) column.references.tableId = ids.get(column.references.tableId);
                if (column.recordRelation) column.recordRelation.targetTableId = ids.get(column.recordRelation.targetTableId);
            }
        }
    }
    for (const table of incoming) table.groupId = localIds.get(table.groupId) ?? table.groupId;
    const tables = [...(base?.tables ?? []), ...incoming];
    const source = base?.profile ?? card;
    const meta = { ...source.meta, source: 'character', groupTemplates };
    delete meta.cardGroups;
    const profile = createTableProfile(tables, { ...source, meta });
    return { tables, profile, tableGroups: registry };
}

/** Fill missing template fields once when a profile becomes a chat snapshot. */
export function materializeTableProfile(profile, fallbackTemplates = {}, meta = {}) {
    const normalized = normalizeTableProfile(profile);
    if (!normalized) return null;
    const ownTemplates = normalized.templates && typeof normalized.templates === 'object'
        ? normalized.templates
        : {};
    const templates = {};
    for (const key of ['batchFillerRuleTemplate', 'batchFillerFlowTemplate', 'injectionFlowTemplate']) {
        const value = ownTemplates[key] ?? fallbackTemplates[key];
        if (typeof value === 'string') templates[key] = value;
    }
    return createTableProfile(normalized.tables, {
        id: normalized.id,
        name: normalized.name,
        description: normalized.description,
        views: normalized.views,
        templates,
        meta: { ...normalized.meta, ...deepClone(meta) },
    });
}

export function normalizeTableProfile(profile, { relationTargetTables } = {}) {
    if (!profile || typeof profile !== 'object' || profile.format !== TABLE_PROFILE_FORMAT) return null;
    if (profile.schemaVersion !== TABLE_PROFILE_SCHEMA_VERSION || !Array.isArray(profile.tables)) return null;

    const tables = deepClone(profile.tables);
    // A chat profile can predate user-created relation targets. Add only their
    // structure, including transitive targets; never infer IDs or replace schemas.
    if (Array.isArray(relationTargetTables)) {
        const present = new Set(tables.map(table => table.id));
        for (const table of tables) {
            for (const column of table.columns || []) {
                if (!Object.hasOwn(column, 'recordRelation')) continue;
                const { targetTableId } = normalizeRecordRelation(column.recordRelation);
                if (present.has(targetTableId)) continue;
                const targets = relationTargetTables.filter(candidate => candidate.id === targetTableId);
                if (targets.length !== 1) {
                    const code = targets.length ? 'RELATION_IDENTITY_INVALID' : 'RELATION_TARGET_MISSING';
                    throw Object.assign(new Error(code), { code });
                }
                tables.push(stripRuntimeRows(deepClone(targets[0])));
                present.add(targetTableId);
            }
        }
    }
    return createTableProfile(tables, {
        id: profile.id,
        name: profile.name,
        description: profile.description,
        views: profile.views,
        templates: profile.templates,
        meta: profile.meta,
    });
}

export function createTableStateFromProfile(profile) {
    const normalized = normalizeTableProfile(profile);
    if (!normalized) return null;
    const tables = deepClone(normalized.tables).map(table => ({
        ...table,
        rows: [],
        rowMeta: [],
        rowStatuses: [],
    }));
    return normalizeTableDatabaseState(tables);
}

function stripRuntimeRows(table) {
    const { simplifyRowThreshold: _runtimeSimplifyThreshold, ...portableTable } = table;
    return {
        ...portableTable,
        rows: [],
        rowMeta: [],
        rowStatuses: [],
    };
}
