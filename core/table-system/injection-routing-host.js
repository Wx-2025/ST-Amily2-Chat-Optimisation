import { effectiveFillingMode } from '../../utils/edition.js';
import { getContext, extension_settings } from '/scripts/extensions.js';
import { setExtensionPrompt, eventSource, event_types, getRequestHeaders } from '/script.js';
import { extensionName } from '../../utils/settings.js';
import { getModuleAccessDecision } from '../../utils/module-access-policy.js';
import { getMemoryStateForScope } from './manager.js';
import { captureChatScope, chatScopesMatch, getChatContextEpoch } from './infra/chat-scope.js';
import { getStateRevision } from './infra/store.js';
import { commitAuxiliaryChatMutationAsync } from './infra/persistence.js';
import { captureChatSaveTarget, saveCapturedChatTarget, readCapturedChatTarget } from './infra/chat-save-target.js';
import { getActiveTableGroupId } from './table-group-selection.js';
import { projectLegacyFillTables } from './fill-automation/integration/legacy-scope.js';
import { resolveTableGroupRegistryForState, isUserTableCreationGroupId } from './table-groups.js';
import { TABLE_ROUTING_KEY, readTableRouting, permitsTableChannel, renderTableReferences, matchSuperMemoryTable, matchSuperMemoryTables, routingError } from './injection-routing.js';
import { createTableRoutingController } from './injection-routing-controller.js';
import { getMemoryBookName } from '../super-memory/lorebook-bridge.js';
import { mutateBookStrict, loadBookFresh } from '../lore-service.js';
import { endCurrentMemoryGeneration } from '../progressive-memory/generation-host.js';
import { hasSuperMemoryAccess } from '../super-memory/access-policy.js';

export const TABLE_REFERENCE_PROMPT_KEY = 'AMILY2_TABLE_REFERENCES';
const settings = () => extension_settings[extensionName] || {};
function tables() {
    if (!getModuleAccessDecision('Table').allowed) throw routingError('TABLE_ROUTING_ACCESS_DENIED');
    const context = getContext();
    const state = getMemoryStateForScope(captureChatScope(context)) ?? [];
    const registry = resolveTableGroupRegistryForState(state, context.chatMetadata?.amily2_table_state?.tableGroups);
    return state.filter(table => table.owner === 'user' && isUserTableCreationGroupId(table.groupId)
        && registry.groups.some(group => group.id === table.groupId && group.owner === 'user' && group.aiAccess !== 'none'));
}
const clear = () => setExtensionPrompt(TABLE_REFERENCE_PROMPT_KEY, '', 1, 4, false, 0);

export function injectTableReferences(type) {
    clear();
    if (type === 'quiet' || settings().table_system_enabled === false || !captureChatScope(getContext()).chatId
        || !getModuleAccessDecision('Table').allowed) return;
    const config = readTableRouting(getContext());
    const state = tables();
    const content = renderTableReferences(state, config, { ...settings(), activeTableGroupId: getActiveTableGroupId(getChatContextEpoch()),
        mainApiFillTableIds: !['secondary-api', 'optimized'].includes(effectiveFillingMode(settings()))
            ? projectLegacyFillTables(state, getContext()).map(table => table.id) : [] });
    if (content) setExtensionPrompt(TABLE_REFERENCE_PROMPT_KEY, content, config.injection.position, config.injection.depth, false, config.injection.role);
}

export async function reconcileTableRouting() {
    const context = getContext(), scope = captureChatScope(context);
    const config = readTableRouting(context), state = tables(), currentSettings = settings();
    const bookName = getMemoryBookName(), revision = getStateRevision();
    const image = JSON.stringify([config, currentSettings.progressive_memory, currentSettings.superMemory_tableSettings]);
    const assertCurrent = () => {
        if (!chatScopesMatch(scope, captureChatScope(getContext())) || revision !== getStateRevision()
            || bookName !== getMemoryBookName() || !getModuleAccessDecision('Table').allowed
            || image !== JSON.stringify([readTableRouting(getContext()), settings().progressive_memory, settings().superMemory_tableSettings])) {
            throw routingError('TABLE_ROUTING_STALE');
        }
    };
    const { awaitSync, forceSyncAll } = await import('../super-memory/manager.js');
    await awaitSync();
    assertCurrent();
    let disabled = 0;
    const result = !state.some(table => !permitsTableChannel(table, config, currentSettings, 'super-memory'))
        ? { committed: false } : await mutateBookStrict(bookName, (draft, source) => {
        assertCurrent();
        if (!source) return { changed: false };
        for (const entry of Object.values(draft.entries ?? {})) {
            const matches = matchSuperMemoryTables(entry, state, config);
            if (matches.length > 1 && matches.some(table => !permitsTableChannel(table, config, currentSettings, 'super-memory'))) {
                throw routingError('TABLE_ROUTING_AMBIGUOUS_LEGACY_NAME');
            }
            const table = matchSuperMemoryTable(entry, state, config);
            if (!table || permitsTableChannel(table, config, currentSettings, 'super-memory') || entry.disable === true) continue;
            entry.disable = true;
            disabled++;
        }
        return { changed: disabled > 0 };
    }, { fetchImpl: async (url, options) => {
        assertCurrent();
        const response = await fetch(url, options);
        assertCurrent();
        return response;
    } });
    assertCurrent();
    if (result.committed) {
        const saved = await loadBookFresh(bookName);
        assertCurrent();
        if (!saved || Object.values(saved.entries ?? {}).some(entry => {
            const table = matchSuperMemoryTable(entry, state, config);
            return table && !permitsTableChannel(table, config, currentSettings, 'super-memory') && entry.disable !== true;
        })) throw routingError('TABLE_ROUTING_CLEANUP_UNCONFIRMED');
    }
    let sync = 'disabled';
    if (currentSettings.super_memory_enabled !== false) {
        sync = 'access-denied';
        if (hasSuperMemoryAccess()) {
            await forceSyncAll({ strict: true });
            assertCurrent();
            sync = 'requested';
        }
    }
    return { disabled, committed: result.committed, sync };
}

async function commitRouting(transaction) {
    return commitAuxiliaryChatMutationAsync({ ...transaction, save: async ({ context }) => {
        transaction.assertStagedCurrent();
        const target = captureChatSaveTarget(context, transaction.expectedChatId);
        const expected = JSON.stringify(context.chatMetadata[TABLE_ROUTING_KEY]);
        const adapter = { headers: getRequestHeaders(), fetchImpl: (url, options) => fetch(url,
            { ...options, redirect: 'error', credentials: 'same-origin' }) };
        await saveCapturedChatTarget(target, adapter);
        transaction.assertStagedCurrent();
        const saved = await readCapturedChatTarget(target, adapter);
        transaction.assertStagedCurrent();
        if (JSON.stringify(saved[0]?.chat_metadata?.[TABLE_ROUTING_KEY]) !== expected) throw routingError('TABLE_ROUTING_SAVE_UNCONFIRMED');
    } });
}

export const tableInjectionRouting = createTableRoutingController({ getContext, getTables: tables, getSettings: settings,
    getRevision: getStateRevision, commit: commitRouting,
    channelBlockReason: route => {
        if (route === 'reference' && settings().table_system_enabled === false) return 'table-system-disabled';
        if (route === 'progressive' && !getModuleAccessDecision('ProgressiveMemory').allowed) return 'progressive-access-denied';
        if (route === 'super-memory' && !hasSuperMemoryAccess()) return 'super-memory-access-denied';
        return null;
    },
    invalidate: async () => { clear(); await endCurrentMemoryGeneration(); }, reconcile: reconcileTableRouting });

let initialized = false;
export function initializeTableInjectionRouting() {
    if (initialized) return;
    initialized = true;
    eventSource.on(event_types.CHAT_CHANGED, clear);
    // Filter the actual host scan as well: old generated entries cannot leak back if a durable cleanup failed.
    eventSource.on(event_types.WORLDINFO_ENTRIES_LOADED, payload => {
        if (!captureChatScope(getContext()).chatId) return;
        if (!getModuleAccessDecision('Table').allowed) return;
        const config = readTableRouting(getContext());
        const state = tables(), bookName = getMemoryBookName();
        for (const key of ['globalLore', 'characterLore', 'chatLore', 'personaLore']) {
            const entries = payload?.[key];
            if (!Array.isArray(entries)) continue;
            for (let i = entries.length - 1; i >= 0; i--) {
                if (entries[i]?.world !== bookName) continue;
                if (matchSuperMemoryTables(entries[i], state, config).some(table =>
                    !permitsTableChannel(table, config, settings(), 'super-memory'))) entries.splice(i, 1);
            }
        }
    });
}
