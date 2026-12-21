/**
 * @file actions/ui-mutations.js —— 19 个 UI 突变（Phase 0.4 自 manager.js 搬出）
 *
 * 表格面板上的所有用户操作入口：增删行列 / 移动 / 重命名 / 规则更新 / 清空等。
 * 函数签名与行为与搬出前完全一致；manager.js re-export 这些函数，外部调用路径零改动。
 *
 * 依赖说明：
 *   - 状态读写走 infra/store.js，持久化走 infra/persistence.js
 *   - SuperMemory 分发走 events-dispatch.js（与 manager 共用，无环）
 *   - loadTables 仍从 manager 引入（addTable 空状态兜底），
 *     manager ↔ ui-mutations 构成 ESM 循环，但二者均为 hoisted 函数声明、
 *     仅在运行时调用，与既有 manager ↔ ui/table-bindings 环同模式，安全
 */

import { getContext } from '/scripts/extensions.js';
import { getRelationLifecycleRowState } from '../record-relation-lifecycle.js';

import { log } from '../logger.js';
import { t } from '../../../utils/i18n/index.js';
import { formatTableError } from '../../../ui/table/error-message.js';
import { updateRenderedTableRowStatus } from '../../../ui/table-bindings.js';
import { dispatchTableUpdate, dispatchAllTablesUpdate } from '../events-dispatch.js';
import { getMemoryStateForScope, loadTables, setMemoryState } from '../manager.js';

import {
    getState,
    getStateRevision,
    addHighlight,
    markTableUpdated,
    getUpdatedTables,
} from '../infra/store.js';

import {
    commitAuxiliaryChatMutationAsync,
    commitChatTableStateAsync,
    commitToLastMessage,
    commitToLastMessageAsync,
    TABLE_DATA_KEY,
} from '../infra/persistence.js';
import {
    createRecordMetadata,
    deepClone,
    normalizeTableDatabaseState,
    normalizeTableIdentity,
    readChatTableState,
} from '../infra/database-state.js';
import { applyPendingRecordDeletions, validateTableState } from '../module-tables.js';
import { captureChatScope, chatScopesMatch } from '../infra/chat-scope.js';
import { CURRENT_TABLE_FILL_PROTOCOL_VERSION } from '../table-fill-protocol.js';
import {
    isUserTableCreationGroupId,
    TABLE_GROUP_IDS,
    resolveTableGroupRegistryForState,
    isTableGroupUserEditable,
} from '../table-groups.js';
import { assertRecordRelationCommitContext, createRecordRelationCandidate, assertRecordRelationDeletionTransition } from '../record-relations.js';
import { createRowStatusCandidate } from './row-status-candidate.js';
import { invalidateSummaryCompactionOwnership } from '../summary-compaction-ownership.js';
import { readCurrentIndexDependencies } from '../index-dependencies-runtime.js';
import { assertIndexChangesAllowed, assertIndexDependencySnapshot } from '../index-dependencies.js';
import { createRelationMigrationBackupPlan } from '../relation-migration-backup.js';
import { configureUserTable, insertUserTableRow, configureUserTableIndexes } from '../table-foundation.js';
import { isDeletedRow } from '../row-lifecycle.js';
import { acquireSecondaryFillerProgressMutationLock } from '../secondary-filler.js';
import {
    createTableClearRecoveryPlan,
    createTableClearRestorePlan,
    notifyTableClearRecoveryChanged,
    readPendingTableClearRecovery,
    summarizePendingTableClearRecovery,
} from '../table-clear-recovery.js';

const ROW_STATUS_PERSIST_DELAY_MS = 75;
let rowStatusPersistenceTimer = null;
let rowStatusPersistenceSequence = 0;

function createMutationDraft() {
    const current = getState();
    return Array.isArray(current) ? deepClone(current) : null;
}

function assertStructureEditable(table, action) {
    if (table?.owner && table.owner !== 'user') {
        const error = new Error(`模块表“${table.name || table.id}”的固定结构不能通过普通表格界面${action}。`);
        error.code = 'TABLE_STRUCTURE_LOCKED';
        throw error;
    }
}

async function acceptMutation(draft, action) {
    const scope = captureChatScope(getContext());
    const expectedStateRevision = getStateRevision();
    let validated;
    try {
        assertRecordRelationDeletionTransition(getState(), draft);
        validated = validateTableState(draft);
        const committed = await commitToLastMessageAsync(validated, undefined, {
            expectedChatId: scope.chatId, expectedChatScope: scope, expectedStateRevision,
            publish: state => setMemoryState(state, scope),
        });
        if (!committed) throw Object.assign(new Error('Table state was not persisted.'), { code: 'TABLE_PERSIST_FAILED' });
        cancelScheduledRowStatusPersistence();
        return validated;
    } catch (error) {
        const persistenceCodes = new Set(['TABLE_WRITE_OUTCOME_UNKNOWN', 'TABLE_WRITE_DURABLE_UNPUBLISHED',
            'TABLE_WRITE_RECOVERY_REQUIRED', 'TABLE_PERSISTENCE_CONFLICT', 'TABLE_PERSISTENCE_SCOPE_CHANGED']);
        const diagnostic = persistenceCodes.has(error?.code) ? error.code : 'TABLE_PERSIST_FAILED';
        const message = formatTableError({ code: error?.code }, key => t(`tableRuntimeUi.${key}`), `${diagnostic} [phase=commit]`);
        log(`${action}失败: ${message}`, 'error');
        if (typeof toastr !== 'undefined') toastr.error(message, `${action}失败`);
        return null;
    }
}

function cancelScheduledRowStatusPersistence() {
    rowStatusPersistenceSequence += 1;
    if (rowStatusPersistenceTimer !== null) {
        clearTimeout(rowStatusPersistenceTimer);
        rowStatusPersistenceTimer = null;
    }
}

function scheduleRowStatusPersistence() {
    const sequence = ++rowStatusPersistenceSequence;
    const expectedScope = captureChatScope(getContext());
    if (rowStatusPersistenceTimer !== null) clearTimeout(rowStatusPersistenceTimer);
    rowStatusPersistenceTimer = setTimeout(() => {
        rowStatusPersistenceTimer = null;
        void persistLatestRowStatusSnapshot(sequence, expectedScope);
    }, ROW_STATUS_PERSIST_DELAY_MS);
}

async function persistLatestRowStatusSnapshot(sequence, expectedScope) {
    if (sequence !== rowStatusPersistenceSequence
        || !chatScopesMatch(expectedScope, captureChatScope(getContext()))) {
        return;
    }

    const state = getState();
    if (!Array.isArray(state)) return;
    const expectedStateRevision = getStateRevision();
    const transaction = { expectedStateRevision };
    if (expectedScope?.chatId) {
        transaction.expectedChatId = expectedScope.chatId;
        transaction.expectedChatScope = expectedScope;
    }

    let committed = false;
    try {
        committed = await commitToLastMessageAsync(state, undefined, transaction);
    } catch (error) {
        log(`删除状态后台保存失败: ${formatTableError(error, key => t(`tableRuntimeUi.${key}`), `${error.code || 'TABLE_PERSIST_FAILED'} ${error.message}`)}`, 'error');
    }

    const stillLatest = sequence === rowStatusPersistenceSequence
        && getStateRevision() === expectedStateRevision
        && chatScopesMatch(expectedScope, captureChatScope(getContext()));
    if (!committed && stillLatest) {
        log('删除状态尚未持久化；数据没有被永久删除，后续表格提交会再次保存当前状态。', 'warn');
        if (typeof toastr !== 'undefined') {
            toastr.warning('删除标记暂未保存，原记录仍然安全。', '表格保存延迟');
        }
    }
}

async function applyRowStatusMutation(tableIndex, rowIndex, nextStatus, action) {
    const mutation = createRowStatusCandidate(getState(), tableIndex, rowIndex, nextStatus);
    if (!mutation) return false;
    // The status candidate shares metadata on no-op/normal transitions.
    // Revoke only a private copy so even a rejected operation leaves the source intact.
    const table = { ...mutation.table, rowMeta: mutation.table.rowMeta?.slice() };
    if (table.rowMeta?.[rowIndex]) table.rowMeta[rowIndex] = { ...table.rowMeta[rowIndex] };
    const revoked = invalidateSummaryCompactionOwnership(table, rowIndex, { reason: 'ui-row-status' });
    if (!mutation.changed && !revoked) return false;
    mutation.state = mutation.state.slice();
    mutation.state[tableIndex] = table;
    mutation.table = table;

    if (!await acceptMutation(mutation.state, action)) return false;

    markTableUpdated(tableIndex);
    updateRenderedTableRowStatus(tableIndex, rowIndex);
    dispatchTableUpdate(tableIndex);
    return mutation.table;
}

export async function configureCurrentUserTable(tableId, options, expectedScope, expectedRevision) {
    return commitUserTableDialog(expectedScope, expectedRevision,
        state => configureUserTable(state, tableId, options));
}

export async function configureCurrentUserTableIndexes(tableId, definitions, expectedScope, expectedRevision, dependencySnapshot) {
    let expected;
    let dependencies;
    const check = () => {
        const current = getCurrentRecordRelationSnapshot(expected.expectedGroupId);
        assertRecordRelationCommitContext(expected, current);
        const table = current.state.find(item => item.id === tableId);
        if (!table || !current.access.canWriteTable(table)) {
            throw Object.assign(new Error('Table group is read-only.'), { code: 'TABLE_ACCESS_DENIED' });
        }
        const latest = readCurrentIndexDependencies(table);
        if (dependencies) assertIndexDependencySnapshot(dependencies, latest);
        if (dependencySnapshot) assertIndexDependencySnapshot(dependencySnapshot, latest);
        assertIndexChangesAllowed(table, definitions, latest);
        dependencies ??= latest;
    };
    return commitUserTableDialog(expectedScope, expectedRevision, state => {
        const table = state.find(item => item.id === tableId);
        const snapshot = getCurrentRecordRelationSnapshot(table?.groupId);
        expected = { expectedChatScope: expectedScope, expectedStateRevision: expectedRevision,
            expectedGroupRevision: snapshot.access.registry.revision, expectedGroupId: table?.groupId, expectedCaller: 'user' };
        check();
        return configureUserTableIndexes(state, tableId, definitions);
    }, check);
}

export function getCurrentRecordRelationSnapshot(groupId) {
    const context = getContext();
    const scope = captureChatScope(context);
    const state = getMemoryStateForScope(scope);
    const registry = resolveTableGroupRegistryForState(state, readChatTableState(context)?.tableGroups);
    const group = registry.groups.find(item => item.id === groupId);
    return { state: deepClone(state), scope, revision: getStateRevision(), access: {
        caller: 'user', groupId, registry,
        getRowState: (table, index) => getRelationLifecycleRowState(context, table, index),
        canReadTable: table => table.owner === 'user' && table.groupId === groupId,
        canWriteTable: table => table.owner === 'user' && table.readOnly !== true
            && table.groupId === groupId && isTableGroupUserEditable(group),
    } };
}

export async function commitCurrentRecordRelation(request, expected) {
    if (!['configure', 'set', 'migrate'].includes(request?.type)) {
        throw Object.assign(new Error('Unsupported relation write.'), { code: 'RELATION_OPERATION_UNSUPPORTED' });
    }
    let backupPlan;
    const check = info => {
        assertRecordRelationCommitContext(expected, getCurrentRecordRelationSnapshot(expected.expectedGroupId));
        backupPlan?.beforeSave(info);
    };
    return commitUserTableDialog(expected.expectedChatScope, expected.expectedStateRevision, state => {
        const current = getCurrentRecordRelationSnapshot(expected.expectedGroupId);
        assertRecordRelationCommitContext(expected, current);
        const candidate = createRecordRelationCandidate(state, request, current.access);
        if (candidate.repairBackup) backupPlan = createRelationMigrationBackupPlan(getContext(), candidate.repairBackup);
        return validateTableState(candidate.state);
    }, check, info => backupPlan?.rollback(info));
}

export async function insertCurrentUserTableRow(tableId, values, index, expectedScope, expectedRevision) {
    return commitUserTableDialog(expectedScope, expectedRevision,
        state => insertUserTableRow(state, tableId, values, index));
}

async function commitUserTableDialog(expectedScope, expectedRevision, createDraft, assertCurrent = () => {}, rollback) {
    const release = acquireSecondaryFillerProgressMutationLock();
    if (!release) throw Object.assign(new Error('Table filling is busy.'), { code: 'TABLE_BUSY' });
    try {
        if (!expectedScope?.chatId || !chatScopesMatch(expectedScope, captureChatScope(getContext()))
            || getStateRevision() !== expectedRevision) {
            throw Object.assign(new Error('The table changed. Reopen its settings.'), { code: 'TABLE_STALE' });
        }
        const draft = createDraft(getMemoryStateForScope(expectedScope));
        const saved = await commitToLastMessageAsync(draft, undefined, {
            expectedStateRevision: expectedRevision,
            expectedChatId: expectedScope.chatId,
            expectedChatScope: expectedScope,
            strictExpectedChatScope: true,
            beforeSave: assertCurrent,
            rollback,
            publish: state => setMemoryState(state, expectedScope),
        });
        if (!saved || !chatScopesMatch(expectedScope, captureChatScope(getContext()))) {
            throw Object.assign(new Error('Table settings were not saved.'), { code: 'TABLE_PERSIST_FAILED' });
        }
        dispatchAllTablesUpdate();
        return true;
    } finally {
        release();
    }
}

export async function deleteColumn(tableIndex, colIndex) {
    const tables = createMutationDraft();
    if (!tables || !tables[tableIndex] || colIndex < 0 || colIndex >= tables[tableIndex].headers.length) {
        log(`删除列失败：在表格 ${tableIndex} 中找不到索引为 ${colIndex} 的列。`, 'error');
        return;
    }

    const table = normalizeTableIdentity(tables[tableIndex], tableIndex);
    try {
        assertStructureEditable(table, '删除列');
    } catch (error) {
        log(error.message, 'error');
        if (typeof toastr !== 'undefined') toastr.error(error.message, '删除列失败');
        return;
    }
    table.headers.splice(colIndex, 1);
    table.rows.forEach(row => {
        if (row.length > colIndex) row.splice(colIndex, 1);
    });
    if (table.columnWidths && table.columnWidths.length > colIndex) {
        table.columnWidths.splice(colIndex, 1);
    }
    table.columns.splice(colIndex, 1);

    if (!await acceptMutation(tables, '删除列')) return;
    log(`成功删除了表格 ${tableIndex} 的第 ${colIndex + 1} 列。`, 'success');
    dispatchTableUpdate(tableIndex);
}

export async function moveRow(tableIndex, rowIndex, direction) {
    const tables = createMutationDraft();
    const table = tables?.[tableIndex] && normalizeTableIdentity(tables[tableIndex], tableIndex);
    if (!table || rowIndex < 0 || rowIndex >= table.rows.length) return;

    const newIndex = direction === 'up' ? rowIndex - 1 : rowIndex + 1;
    if (newIndex < 0 || newIndex >= table.rows.length) return;

    const [movedRow] = table.rows.splice(rowIndex, 1);
    table.rows.splice(newIndex, 0, movedRow);

    if (table.rowStatuses && table.rowStatuses.length === table.rows.length) {
        const [movedStatus] = table.rowStatuses.splice(rowIndex, 1);
        table.rowStatuses.splice(newIndex, 0, movedStatus);
    }
    const [movedMeta] = table.rowMeta.splice(rowIndex, 1);
    table.rowMeta.splice(newIndex, 0, movedMeta);

    if (!await acceptMutation(tables, '移动行')) return;
    log(`成功将表格 ${tableIndex} 的第 ${rowIndex + 1} 行移动到第 ${newIndex + 1} 行。`, 'success');
    dispatchTableUpdate(tableIndex);
}

export async function insertRow(tableIndex, data, position = 'below') {
    const tables = createMutationDraft();
    const table = tables?.[tableIndex] && normalizeTableIdentity(tables[tableIndex], tableIndex);
    if (!table) {
        log(`插入行失败：找不到索引为 ${tableIndex} 的表格。`, 'error');
        return;
    }

    let insertIndex;
    if (typeof data === 'number') {
        insertIndex = position === 'above' ? data : data + 1;
    } else {
        insertIndex = table.rows.length;
    }
    if (insertIndex < 0) insertIndex = 0;
    if (insertIndex > table.rows.length) insertIndex = table.rows.length;

    const newRow = new Array(table.headers.length).fill('');

    if (typeof data === 'object' && data !== null) {
        for (const colIndex in data) {
            const cIndex = parseInt(colIndex, 10);
            if (!isNaN(cIndex) && cIndex < newRow.length) {
                newRow[cIndex] = data[colIndex];
            }
        }
    }

    table.rows.splice(insertIndex, 0, newRow);
    if (!table.rowStatuses) table.rowStatuses = Array(table.rows.length).fill('normal');
    table.rowStatuses.splice(insertIndex, 0, 'normal');
    table.rowMeta.splice(insertIndex, 0, createRecordMetadata(table, newRow, insertIndex));

    if (!await acceptMutation(tables, '插入行')) return;
    if (typeof data === 'object' && data !== null) {
        Object.keys(data).forEach(colIndex => {
            const parsed = Number.parseInt(colIndex, 10);
            if (Number.isInteger(parsed) && parsed >= 0 && parsed < newRow.length) {
                addHighlight(tableIndex, insertIndex, parsed);
            }
        });
    }
    markTableUpdated(tableIndex);
    dispatchTableUpdate(tableIndex);
    log(`成功在表格 ${table.name} (索引 ${tableIndex}) 的第 ${insertIndex + 1} 行位置插入了新行。`, 'success');
}

export async function addRow(tableIndex) {
    const tables = createMutationDraft();
    if (!tables || !tables[tableIndex]) return;
    const table = normalizeTableIdentity(tables[tableIndex], tableIndex);
    const colCount = table.headers.length;
    const newRow = Array(colCount).fill('');
    table.rows.push(newRow);
    if (!table.rowStatuses) table.rowStatuses = Array(table.rows.length).fill('normal');
    table.rowStatuses.push('normal');
    table.rowMeta.push(createRecordMetadata(table, newRow, table.rows.length - 1));
    if (!await acceptMutation(tables, '新增行')) return;
    markTableUpdated(tableIndex);
    dispatchTableUpdate(tableIndex);
    log(`表格 [${table.name}] 新增了一行。`, 'info');

}

export async function addColumn(tableIndex) {
    const tables = createMutationDraft();
    if (!tables || !tables[tableIndex]) return;
    const table = normalizeTableIdentity(tables[tableIndex], tableIndex);
    try {
        assertStructureEditable(table, '新增列');
    } catch (error) {
        log(error.message, 'error');
        if (typeof toastr !== 'undefined') toastr.error(error.message, '新增列失败');
        return;
    }
    const newHeader = `新列 ${table.headers.length + 1}`;
    table.headers.push(newHeader);
    table.rows.forEach(row => row.push(''));
    if (!table.columnWidths) table.columnWidths = [];
    table.columnWidths.push(null);
    table.columns.push({ id: `column-${globalThis.crypto?.randomUUID?.() || Date.now()}`, label: newHeader, type: 'string' });
    if (!await acceptMutation(tables, '新增列')) return;
    log(`表格 [${table.name}] 新增了一列。`, 'info');
}

export async function updateHeader(tableIndex, colIndex, value) {
    const tables = createMutationDraft();
    if (!tables || !tables[tableIndex] || tables[tableIndex].headers[colIndex] === undefined) return;
    const table = normalizeTableIdentity(tables[tableIndex], tableIndex);
    try {
        assertStructureEditable(table, '修改列名');
    } catch (error) {
        log(error.message, 'error');
        if (typeof toastr !== 'undefined') toastr.error(error.message, '修改列名失败');
        return;
    }
    const tableName = table.name;
    const originalHeader = table.headers[colIndex];
    table.headers[colIndex] = value;
    table.columns[colIndex].label = value;
    if (!await acceptMutation(tables, '修改列名')) return;
    log(`表格 [${tableName}] 的表头“${originalHeader}”已更新为“${value}”。`, 'info');
}

export async function deleteRow(tableIndex, rowIndex) {
    const table = await applyRowStatusMutation(
        tableIndex,
        rowIndex,
        'pending-deletion',
        '标记删除行',
    );
    if (!table) return false;
    log(`表格 [${table.name}] 的第 ${rowIndex + 1} 行已标记为待删除。`, 'info');
    return true;
}

export async function restoreRow(tableIndex, rowIndex) {
    const table = await applyRowStatusMutation(tableIndex, rowIndex, 'normal', '恢复行');
    if (!table) return false;
    log(`表格 [${table.name}] 的第 ${rowIndex + 1} 行已恢复。`, 'info');
    return true;
}

export async function commitPendingDeletions() {
    const tables = createMutationDraft();
    if (!tables) return false;
    let result;
    try {
        result = applyPendingRecordDeletions(tables);
    } catch (error) {
        log(`提交删除行失败，整批变更已回退: ${formatTableError(error, key => t(`tableRuntimeUi.${key}`), `${error.code || 'TABLE_VALIDATION_FAILED'} ${error.message}`)}`, 'error');
        if (typeof toastr !== 'undefined') toastr.error(formatTableError(error, key => t(`tableRuntimeUi.${key}`), error.message), '提交删除行失败');
        return false;
    }

    if (result.deletedCount > 0) {
        if (!await acceptMutation(result.state, '提交删除行')) return false;
        result.affectedTableIndices.forEach(tableIndex => markTableUpdated(tableIndex));
        log(`已提交并永久删除了 ${result.deletedCount} 行。`, 'info');
        const updated = getUpdatedTables();
        if (updated.size > 0) {
            updated.forEach(tableIndex => dispatchTableUpdate(tableIndex));
        }
        return true;
    }
    return false;
}

export async function insertColumn(tableIndex, colIndex, position) {
    const tables = createMutationDraft();
    if (!tables || !tables[tableIndex]) return;
    const table = normalizeTableIdentity(tables[tableIndex], tableIndex);
    try {
        assertStructureEditable(table, '插入列');
    } catch (error) {
        log(error.message, 'error');
        if (typeof toastr !== 'undefined') toastr.error(error.message, '插入列失败');
        return;
    }

    const insertAt = position === 'left' ? colIndex : colIndex + 1;
    table.headers.splice(insertAt, 0, '新列');
    table.rows.forEach(row => row.splice(insertAt, 0, ''));
    if (!table.columnWidths) table.columnWidths = [];
    table.columnWidths.splice(insertAt, 0, null);
    table.columns.splice(insertAt, 0, { id: `column-${globalThis.crypto?.randomUUID?.() || Date.now()}`, label: '新列', type: 'string' });

    if (!await acceptMutation(tables, '插入列')) return;
    log(`表格 [${table.name}] 在第 ${colIndex + 1} 列的${position === 'left' ? '左侧' : '右侧'}插入了新列。`, 'info');
}

export async function moveColumn(tableIndex, colIndex, direction) {
    const tables = createMutationDraft();
    if (!tables || !tables[tableIndex]) return;
    const table = normalizeTableIdentity(tables[tableIndex], tableIndex);
    try {
        assertStructureEditable(table, '移动列');
    } catch (error) {
        log(error.message, 'error');
        if (typeof toastr !== 'undefined') toastr.error(error.message, '移动列失败');
        return;
    }
    const headers = table.headers;
    const rows = table.rows;

    const targetIndex = direction === 'left' ? colIndex - 1 : colIndex + 1;
    if (targetIndex < 0 || targetIndex >= headers.length) {
        log(`无法移动列：索引 ${colIndex} 已在边界。`, 'warn');
        return;
    }

    const [headerToMove] = headers.splice(colIndex, 1);
    headers.splice(targetIndex, 0, headerToMove);

    rows.forEach(row => {
        const [cellToMove] = row.splice(colIndex, 1);
        row.splice(targetIndex, 0, cellToMove);
    });

    if (table.columnWidths && table.columnWidths.length > colIndex) {
        const [widthToMove] = table.columnWidths.splice(colIndex, 1);
        table.columnWidths.splice(targetIndex, 0, widthToMove);
    }
    const [columnToMove] = table.columns.splice(colIndex, 1);
    table.columns.splice(targetIndex, 0, columnToMove);

    if (!await acceptMutation(tables, '移动列')) return;
    log(`表格 [${table.name}] 的列“${headerToMove}”已向${direction === 'left' ? '左' : '右'}移动。`, 'info');
}

export async function deleteTable(tableIndex) {
    const tables = createMutationDraft();
    if (!tables || !tables[tableIndex]) return;
    try {
        assertStructureEditable(tables[tableIndex], '删除表格');
    } catch (error) {
        log(error.message, 'error');
        if (typeof toastr !== 'undefined') toastr.error(error.message, '删除表格失败');
        return;
    }
    const tableName = tables[tableIndex].name;
    tables.splice(tableIndex, 1);
    const success = !!await acceptMutation(tables, '删除表格');
    if (success) {
        log(`表格 [${tableName}] 已被成功废黜。`, 'success');
        log('废黜表格后的状态已强制写入最新消息并立即保存。', 'success');
    } else {
        log('无法找到可锚定的消息或保存失败，删除操作可能不会被持久化！', 'error');
    }
}

export async function addTable(tableName, options = {}) {
    if (!tableName || !tableName.trim()) {
        log('无法创建表格：名称不能为空。', 'error');
        toastr.error('表格名称不能为空。', '创建失败');
        return;
    }
    let tables = createMutationDraft();
    if (!tables) {
        await loadTables();
        tables = createMutationDraft();
    }

    if (tables.some(table => table.name === tableName.trim())) {
        log(`无法创建表格：名为 "${tableName}" 的表格已存在。`, 'error');
        toastr.error(`名为 "${tableName}" 的表格已存在。`, '创建失败');
        return;
    }

    const targetGroupId = options?.targetGroupId ?? TABLE_GROUP_IDS.AMILY;
    if (!isUserTableCreationGroupId(targetGroupId)) {
        log(`无法创建表格：Group "${String(targetGroupId)}" 不允许由用户新建表格。`, 'error');
        toastr.error('当前表格 Group 不允许新建用户表。', '创建失败');
        return false;
    }

    const newTable = {
        fillProtocolVersion: CURRENT_TABLE_FILL_PROTOCOL_VERSION,
        groupId: targetGroupId,
        name: tableName.trim(),
        headers: ['新列 1'],
        rows: [],
        rowStatuses: [],
        columnWidths: [],
        note: '这是一个新创建的表格。',
        rule_add: '允许',
        rule_delete: '允许',
        rule_update: '允许',
        charLimitRules: {},
        rowLimitRule: 0,
    };

    tables.push(newTable);
    normalizeTableDatabaseState(tables);
    const success = !!await acceptMutation(tables, '创建表格');
    if (success) {
        log(`已成功创建新表格：[${tableName.trim()}]。`, 'success');
        log('新表格状态已强制写入最新消息并立即保存。', 'success');
    } else {
        log('无法找到可锚定的消息或保存失败，新表格可能不会被持久化！', 'error');
    }
    return success;
}

export async function renameTable(tableIndex, newName) {
    const tables = createMutationDraft();
    if (!tables || !tables[tableIndex]) {
        log('重命名失败：表格不存在。', 'error');
        toastr.error('表格不存在。', '重命名失败');
        return;
    }
    const table = normalizeTableIdentity(tables[tableIndex], tableIndex);
    try {
        assertStructureEditable(table, '重命名');
    } catch (error) {
        log(error.message, 'error');
        if (typeof toastr !== 'undefined') toastr.error(error.message, '重命名失败');
        return;
    }
    const trimmedName = newName.trim();
    if (!trimmedName) {
        log('重命名失败：名称不能为空。', 'error');
        toastr.error('表格名称不能为空。', '重命名失败');
        return;
    }
    if (tables.some((table, index) => index !== tableIndex && table.name === trimmedName)) {
        log(`重命名失败：名为 "${trimmedName}" 的表格已存在。`, 'error');
        toastr.error(`名为 "${trimmedName}" 的表格已存在。`, '重命名失败');
        return;
    }

    const oldName = tables[tableIndex].name;
    tables[tableIndex].name = trimmedName;
    if (!await acceptMutation(tables, '重命名表格')) return;
    log(`表格 "${oldName}" 已重命名为 "${trimmedName}"。`, 'success');
}

export async function moveTable(tableIndex, direction) {
    const tables = createMutationDraft();
    if (!tables || !tables[tableIndex]) return;

    const currentGroupId = normalizeTableIdentity(tables[tableIndex], tableIndex).groupId;
    const step = direction === 'up' ? -1 : 1;
    let newIndex = tableIndex + step;
    while (newIndex >= 0
        && newIndex < tables.length
        && normalizeTableIdentity(tables[newIndex], newIndex).groupId !== currentGroupId) {
        newIndex += step;
    }
    if (newIndex < 0 || newIndex >= tables.length) {
        log(`无法移动表格：索引 ${tableIndex} 已在边界。`, 'warn');
        return;
    }

    const temp = tables[tableIndex];
    tables[tableIndex] = tables[newIndex];
    tables[newIndex] = temp;

    const success = !!await acceptMutation(tables, '移动表格');
    if (success) {
        log(`表格 [${temp.name}] 的顺序已调整。`, 'success');
        log('表格顺序调整后的状态已强制写入最新消息并立即保存。', 'success');
    } else {
        log('无法找到可锚定的消息或保存失败，顺序调整可能不会被持久化！', 'error');
    }
}

export async function updateTableRules(tableIndex, newRules) {
    const tables = createMutationDraft();
    if (!tables || !tables[tableIndex]) return;
    const table = normalizeTableIdentity(tables[tableIndex], tableIndex);
    try {
        assertStructureEditable(table, '修改规则');
    } catch (error) {
        log(error.message, 'error');
        if (typeof toastr !== 'undefined') toastr.error(error.message, '更新规则失败');
        return;
    }
    table.note = newRules.note;
    table.rule_add = newRules.rule_add;
    table.rule_delete = newRules.rule_delete;
    table.rule_update = newRules.rule_update;
    table.charLimitRules = newRules.charLimitRules;
    table.rowLimitRule = newRules.rowLimitRule;
    table.simplifyRowThreshold = newRules.simplifyRowThreshold;

    delete table.charLimitRule;

    if (!await acceptMutation(tables, '更新表格规则')) return;
    log(`表格 [${table.name}] 的规则已更新。`, 'info');
}

export async function updateRow(tableIndex, rowIndex, data) {
    const tables = createMutationDraft();
    if (!tables || !tables[tableIndex]) {
        log(`AI指令错误：尝试在不存在的表格索引 ${tableIndex} 中操作。`, 'error');
        return false;
    }
    const table = tables[tableIndex];
    if (isDeletedRow(table, rowIndex)) {
        if (typeof toastr !== 'undefined') toastr.warning('请先恢复已软删除的记录。');
        return false;
    }

    if (rowIndex >= table.rows.length) {
        log(`AI指令意图更新不存在的行 (rowIndex: ${rowIndex})，已智能转换为在表格 [${table.name}] 末尾新增一行。`, 'warn');
        const inserted = await insertRow(tableIndex, data);
        return inserted !== false;
    }

    const row = table.rows[rowIndex];
    const highlightedColumns = [];
    for (const colIndex in data) {
        const cIndex = parseInt(colIndex, 10);
        if (cIndex < row.length) {
            row[cIndex] = data[cIndex];
            highlightedColumns.push(cIndex);
        }
    }

    invalidateSummaryCompactionOwnership(table, rowIndex, { reason: 'ui-row-update' });
    if (!await acceptMutation(tables, '更新行')) return false;
    highlightedColumns.forEach(colIndex => addHighlight(tableIndex, rowIndex, colIndex));
    markTableUpdated(tableIndex);
    dispatchTableUpdate(tableIndex);
    log(`AI 指令更新了表格 [${table.name}] 的第 ${rowIndex + 1} 行。`, 'info');
    return true;
}

async function runTableClearMutation(action, operation) {
    const release = acquireSecondaryFillerProgressMutationLock();
    if (!release) {
        toastr.warning('填表或其他进度操作仍在运行，请等待空闲后再操作。', action);
        return false;
    }
    try {
        return await operation();
    } catch (error) {
        log(`${action}失败: ${error.code || 'TABLE_PERSIST_FAILED'} ${error.message}`, 'error');
        toastr.error(`未能完成${action}：${error.message}`, `${action}失败`);
        return false;
    } finally {
        release();
    }
}

export async function clearAllTables() {
    return runTableClearMutation('清空', clearAllTablesUnlocked);
}

async function clearAllTablesUnlocked() {
    const context = getContext();
    const scope = captureChatScope(context);
    const expectedStateRevision = getStateRevision();
    const tables = scope?.chatId ? deepClone(getMemoryStateForScope(scope)) : null;
    if (!scope?.chatId || !tables) {
        log('无法清空：当前聊天或表格状态为空。', 'error');
        return false;
    }

    let plan;
    try {
        plan = await createTableClearRecoveryPlan(context, tables, { tableDataKey: TABLE_DATA_KEY });
    } catch (error) {
        toastr.warning(error.message, '无法清空');
        return false;
    }
    const cleared = validateTableState(plan.emptyTables);
    const committed = await commitChatTableStateAsync(cleared, undefined, {
        expectedStateRevision,
        expectedChatId: scope.chatId,
        expectedChatScope: scope,
        strictExpectedChatScope: true,
        preservePendingTableClearRecovery: true,
        beforeSave: plan.beforeSave,
        rollback: plan.rollback,
        publish: state => setMemoryState(state, scope),
    });
    if (!committed || !chatScopesMatch(scope, captureChatScope(getContext()))) {
        toastr.error('清空结果未能确认，请回到原聊天检查；仍存在的待删除记录可先导出备份。', '清空失败');
        return false;
    }

    cancelScheduledRowStatusPersistence();
    dispatchAllTablesUpdate();
    notifyTableClearRecoveryChanged({ action: 'created' });
    log('表格内容、当前聊天历史快照和填表游标已移入待删除恢复区。', 'success');
    toastr.warning(
        '表格内容已清空。下一次成功修改表格、模板或游标前仍可从填表记录恢复或导出备份。',
        '清空待确认',
        { timeOut: 12000 },
    );
    return true;
}

export function getPendingTableClearRecoverySummary() {
    return summarizePendingTableClearRecovery(getContext());
}

export function exportPendingTableClearRecovery() {
    return readPendingTableClearRecovery(getContext());
}

export async function restorePendingTableClearRecovery() {
    return runTableClearMutation('恢复', restorePendingTableClearRecoveryUnlocked);
}

async function restorePendingTableClearRecoveryUnlocked() {
    const context = getContext();
    const scope = captureChatScope(context);
    const expectedStateRevision = getStateRevision();
    if (!scope?.chatId) return false;
    const currentTables = getMemoryStateForScope(scope);
    if (!Array.isArray(currentTables)) {
        toastr.warning('当前聊天的表格尚未加载完成，请稍后重试。', '无法恢复');
        return false;
    }
    let plan;
    try {
        plan = await createTableClearRestorePlan(context, { tableDataKey: TABLE_DATA_KEY, currentTables });
    } catch (error) {
        toastr.error(error.message, '恢复失败');
        return false;
    }
    const restored = validateTableState(plan.tables, { requireRegisteredModuleSchemas: false });
    const committed = await commitChatTableStateAsync(restored, undefined, {
        expectedStateRevision,
        expectedChatId: scope.chatId,
        expectedChatScope: scope,
        strictExpectedChatScope: true,
        preservePendingTableClearRecovery: true,
        beforeSave: plan.beforeSave,
        rollback: plan.rollback,
        publish: state => setMemoryState(state, scope),
    });
    if (!committed || !chatScopesMatch(scope, captureChatScope(getContext()))) {
        toastr.error('恢复结果未能确认，请回到原聊天检查；仍存在的待删除记录可先导出备份。', '恢复失败');
        return false;
    }
    cancelScheduledRowStatusPersistence();
    dispatchAllTablesUpdate();
    notifyTableClearRecoveryChanged({ action: 'restored' });
    toastr.success('已恢复清空前的表格、历史快照和填表游标。', '恢复完成');
    return true;
}

export async function discardPendingTableClearRecovery() {
    return runTableClearMutation('永久删除', discardPendingTableClearRecoveryUnlocked);
}

async function discardPendingTableClearRecoveryUnlocked() {
    const context = getContext();
    const scope = captureChatScope(context);
    if (!scope?.chatId || !readPendingTableClearRecovery(context)) return false;
    const committed = await commitAuxiliaryChatMutationAsync({
        expectedChatId: scope.chatId,
        expectedChatScope: scope,
        strictExpectedChatScope: true,
        finalizePendingTableClearRecovery: true,
    });
    if (committed) {
        notifyTableClearRecoveryChanged({ action: 'discarded' });
        toastr.success('待删除恢复包已永久移除。', '清理完成');
    } else {
        toastr.error('永久删除未能保存，待删除恢复包仍然保留。', '删除失败');
    }
    return committed;
}

export async function updateColumnWidth(tableIndex, colIndex, width) {
    const tables = createMutationDraft();
    if (!tables || !tables[tableIndex]) return;
    const table = tables[tableIndex];
    if (!table.columnWidths) table.columnWidths = [];
    while (table.columnWidths.length < table.headers.length) {
        table.columnWidths.push(null);
    }
    table.columnWidths[colIndex] = width;

    await acceptMutation(tables, '更新列宽');
}
