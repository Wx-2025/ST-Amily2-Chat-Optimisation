import { effectiveFillingMode } from '../../utils/edition.js';
import { TABLE_ROUTING_KEY, TABLE_ROUTES, readTableRouting, normalizeTableRouting, resolveTableRoute,
    referenceColumns, routingError } from './injection-routing.js';
import { captureChatScope, chatScopesMatch } from './infra/chat-scope.js';

export function createTableRoutingController(host) {
    const tickets = new WeakMap();
    let busy = false;
    function capture() {
        const context = host.getContext();
        const config = readTableRouting(context);
        if (!config.owner) throw routingError('TABLE_ROUTING_CHAT_REQUIRED');
        return { scope: captureChatScope(context), config, revision: host.getRevision(),
            settings: JSON.stringify(host.getSettings()), tables: host.getTables().map(table => ({ id: table.id,
                name: table.name, groupId: table.groupId, owner: table.owner, columns: table.columns, headers: table.headers })),
            raw: context.chatMetadata[TABLE_ROUTING_KEY] };
    }
    function assertCurrent(before, expected = before.config) {
        const now = capture();
        if (!chatScopesMatch(before.scope, now.scope) || before.revision !== now.revision
            || before.settings !== now.settings || JSON.stringify(now.config) !== JSON.stringify(expected)
            || JSON.stringify(before.tables) !== JSON.stringify(now.tables)) throw routingError('TABLE_ROUTING_STALE');
    }
    function inspect() {
        const captured = capture();
        captured.tables = structuredClone(captured.tables);
        const settings = host.getSettings();
        const ticket = {};
        tickets.set(ticket, captured);
        return { ticket, revision: captured.config.revision, injection: { ...captured.config.injection },
            tables: captured.tables.map(table => {
                const { binding, ...resolved } = resolveTableRoute(table, captured.config, settings);
                resolved.reason = resolved.reason ?? host.channelBlockReason?.(resolved.route) ?? null;
                return { tableId: table.id, groupId: table.groupId, name: table.name, ...resolved,
                    columns: referenceColumns(table).map(column => ({ id: column.id, label: column.label ?? column.id })),
                    columnIds: binding?.columnIds ?? [],
                    mainApiFillInput: !['secondary-api', 'optimized'].includes(effectiveFillingMode(settings)) && !!settings.table_injection_enabled,
                    superMemorySyncEnabled: settings.superMemory_tableSettings?.[table.name]?.sync !== false,
                };
            }) };
    }
    async function save(ticket, draft) {
        if (busy) throw routingError('TABLE_ROUTING_BUSY');
        const captured = tickets.get(ticket);
        if (!captured) throw routingError('TABLE_ROUTING_TICKET_INVALID');
        assertCurrent(captured);
        if (!draft || !Array.isArray(draft.routes) || draft.routes.length > 512) throw routingError('TABLE_ROUTING_CONFIG_INVALID');
        const routes = draft.routes.map(item => {
            const table = captured.tables.find(table => table.id === item.tableId);
            if (!table || !TABLE_ROUTES.includes(item.route)) throw routingError('TABLE_ROUTING_TABLE_DENIED');
            const columns = referenceColumns(table).map(column => column.id);
            if (!Array.isArray(item.columnIds) || item.columnIds.some(id => !columns.includes(id))
                || (item.route === 'reference' && !item.columnIds.length)) throw routingError('TABLE_ROUTING_COLUMNS_REQUIRED');
            const previous = captured.config.routes.find(route => route.tableId === table.id);
            return { tableId: table.id, groupId: table.groupId, route: item.route, columnIds: item.columnIds,
                names: [...new Set([...(previous?.names ?? []), table.name])] };
        });
        // Keep bindings to absent tables dormant, never remap by name or ordinal.
        const absent = captured.config.routes.filter(route => !captured.tables.some(table => table.id === route.tableId));
        const candidate = normalizeTableRouting({ ...captured.config, revision: captured.config.revision + 1,
            routes: [...routes, ...absent], injection: draft.injection ?? captured.config.injection }, captured.config.owner);
        let staged;
        busy = true;
        try {
            await host.invalidate();
            assertCurrent(captured);
            const saved = await host.commit({ expectedChatId: captured.scope.chatId, expectedChatScope: captured.scope,
                strictExpectedChatScope: true, expectedStateRevision: captured.revision,
                retainedCost: JSON.stringify(candidate).length * 2 + 4096,
                beforeSave: ({ context }) => {
                    assertCurrent(captured);
                    staged = structuredClone(candidate);
                    context.chatMetadata[TABLE_ROUTING_KEY] = staged;
                },
                assertStagedCurrent: () => assertCurrent(captured, candidate),
                rollback: ({ context }) => {
                    if (context.chatMetadata === captured.scope.metadataRef && context.chatMetadata[TABLE_ROUTING_KEY] === staged) {
                        if (captured.raw === undefined) delete context.chatMetadata[TABLE_ROUTING_KEY];
                        else context.chatMetadata[TABLE_ROUTING_KEY] = captured.raw;
                    }
                },
            });
            if (saved !== true) throw routingError('TABLE_ROUTING_SAVE_UNCONFIRMED');
            assertCurrent(captured, candidate);
            tickets.delete(ticket);
            // Config is durable even if worldbook cleanup fails. Never ask the UI to resubmit the config.
            try {
                const cleanup = await host.reconcile();
                assertCurrent(captured, candidate);
                return { saved: true, revision: candidate.revision, cleanup: { state: 'complete', ...cleanup } };
            } catch (error) {
                return { saved: true, revision: candidate.revision, cleanup: { state: 'pending', code: 'TABLE_ROUTING_CLEANUP_PENDING' } };
            }
        } finally { busy = false; }
    }
    return { inspect, save, reconcile: () => host.reconcile() };
}
