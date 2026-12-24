import { isLite } from '../../utils/edition.js';
import { applyTranslations, subscribeLocaleChange, t } from '../../utils/i18n/index.js';

const ROUTE_OPTION_DEFS = [
    { value: 'auto', key: 'uiRefresh.routing.routeAuto' },
    { value: 'reference', key: 'uiRefresh.routing.routeReference' },
    { value: 'super-memory', key: 'uiRefresh.routing.routeSuperMemory' },
    { value: 'progressive', key: 'uiRefresh.routing.routeProgressive' },
    { value: 'off', key: 'uiRefresh.routing.routeOff' },
];

const RESOLVED_ROUTE_KEYS = {
    legacy: 'uiRefresh.routing.resolvedLegacy',
    reference: 'uiRefresh.routing.resolvedReference',
    'super-memory': 'uiRefresh.routing.resolvedSuperMemory',
    progressive: 'uiRefresh.routing.resolvedProgressive',
    off: 'uiRefresh.routing.resolvedOff',
};

const REASON_KEYS = {
    'progressive-source-not-configured': 'uiRefresh.routing.reasonProgressiveNotConfigured',
    'super-memory-disabled': 'uiRefresh.routing.reasonSuperMemoryDisabled',
    'table-system-disabled': 'uiRefresh.routing.reasonTableSystemDisabled',
    'progressive-access-denied': 'uiRefresh.routing.reasonProgressiveDenied',
    'super-memory-access-denied': 'uiRefresh.routing.reasonSuperMemoryDenied',
};

const ERROR_CODE_KEYS = {
    TABLE_ROUTING_CHAT_REQUIRED: 'uiRefresh.routing.errChatRequired',
    TABLE_ROUTING_ACCESS_DENIED: 'uiRefresh.routing.errAccessDenied',
    TABLE_ROUTING_TABLE_DENIED: 'uiRefresh.routing.errTableDenied',
    TABLE_ROUTING_COLUMNS_REQUIRED: 'uiRefresh.routing.errColumnsRequired',
    TABLE_ROUTING_STALE: 'uiRefresh.routing.errStale',
    TABLE_ROUTING_TICKET_INVALID: 'uiRefresh.routing.errTicketInvalid',
    TABLE_ROUTING_BUSY: 'uiRefresh.routing.errBusy',
    TABLE_ROUTING_CONFIG_INVALID: 'uiRefresh.routing.errConfigInvalid',
    TABLE_ROUTING_SAVE_UNCONFIRMED: 'uiRefresh.routing.errSaveUnconfirmed',
    TABLE_ROUTING_CLEANUP_PENDING: 'uiRefresh.routing.errCleanupPending',
    TABLE_ROUTING_AMBIGUOUS_LEGACY_NAME: 'uiRefresh.routing.errAmbiguousLegacy',
};

function el(doc, tag, className = '', text = null) {
    const node = doc.createElement(tag);
    if (className) node.className = className;
    if (text !== null && text !== undefined) node.textContent = String(text);
    return node;
}

function i18nEl(doc, tag, key, className = '') {
    const node = el(doc, tag, className, t(key));
    node.setAttribute('data-amily-i18n', key);
    return node;
}

function mapErrorCode(error) {
    const code = typeof error?.code === 'string' ? error.code : '';
    if (code && ERROR_CODE_KEYS[code]) {
        return t(ERROR_CODE_KEYS[code]);
    }
    if (/^TABLE_[A-Z0-9_]+$/u.test(code)) {
        return t('uiRefresh.routing.errTableCode', { code });
    }
    return t('uiRefresh.routing.errGeneric');
}

function clampDepth(val) {
    const num = Number.parseInt(String(val ?? '4'), 10);
    if (!Number.isFinite(num)) return 4;
    return Math.min(100, Math.max(0, num));
}

export function bindTableInjectionRoutingControls(panel, {
    service = null,
    eventSource = null,
    event_types = null,
} = {}) {
    const host = panel?.querySelector?.('#sinan-injection-routing-tab');
    if (!host || !service || host.dataset.routingBound === 'true') {
        return { refresh() {}, dispose() {} };
    }
    const doc = panel.ownerDocument || globalThis.document;
    host.dataset.routingBound = 'true';

    let activeTicket = null;
    let busy = false;
    let saving = false;
    let reconciling = false;
    let draftState = null;
    let currentTablesView = [];
    let currentRevisionState = { mode: 'empty', revision: 0 };
    let bannerState = null; // { kind, resolve: () => string } | null
    let chatEpoch = 0;
    let disposed = false;

    // Build static skeleton
    const root = el(doc, 'div', 'am2-tr-root');

    const intro = el(doc, 'details', 'am2-tr-intro');
    const introSummary = el(doc, 'summary', 'am2-tr-intro-summary');
    introSummary.append(
        i18nEl(doc, 'span', 'uiRefresh.routing.introSummary'),
        el(doc, 'i', 'fas fa-chevron-down'),
    );
    const introBody = el(doc, 'ul', 'am2-tr-intro-list');
    [
        'uiRefresh.routing.introLine1',
        'uiRefresh.routing.introLine2',
        'uiRefresh.routing.introLine3',
        'uiRefresh.routing.introLine4',
    ].forEach((key) => introBody.append(i18nEl(doc, 'li', key)));
    intro.append(introSummary, introBody);

    // Banner for status / errors
    const banner = el(doc, 'div', 'am2-tr-banner');
    banner.hidden = true;
    banner.setAttribute('role', 'status');
    banner.setAttribute('aria-live', 'polite');

    // Toolbar
    const toolbar = el(doc, 'div', 'am2-tr-toolbar');
    const revBadge = el(doc, 'span', 'am2-tr-rev', t('uiRefresh.routing.revEmpty'));
    const toolbarActions = el(doc, 'div', 'am2-tr-toolbar-actions');
    const reloadBtn = el(doc, 'button', 'menu_button secondary small_button');
    reloadBtn.type = 'button';
    reloadBtn.append(i18nEl(doc, 'span', 'uiRefresh.routing.reload'));

    const reconcileBtn = el(doc, 'button', 'menu_button secondary small_button');
    reconcileBtn.type = 'button';
    const reconcileBtnLabel = el(doc, 'span', '', t('uiRefresh.routing.reconcile'));
    reconcileBtn.append(reconcileBtnLabel);

    const saveBtn = el(doc, 'button', 'menu_button primary small_button');
    saveBtn.type = 'button';
    const saveBtnLabel = el(doc, 'span', '', t('uiRefresh.routing.save'));
    saveBtn.append(saveBtnLabel);

    toolbarActions.append(reloadBtn, reconcileBtn, saveBtn);
    toolbar.append(revBadge, toolbarActions);

    // Reference injection position bar
    const injCard = el(doc, 'div', 'am2-tr-inj-card');
    injCard.append(i18nEl(doc, 'div', 'uiRefresh.routing.injTitle', 'am2-tr-inj-title'));
    const injGrid = el(doc, 'div', 'am2-tr-inj-grid');

    const posWrap = el(doc, 'label', 'am2-tr-field');
    posWrap.append(i18nEl(doc, 'span', 'uiRefresh.routing.injPosition'));
    const posSelect = el(doc, 'select', 'text_pole');
    const optBefore = i18nEl(doc, 'option', 'uiRefresh.routing.injPosBefore');
    optBefore.value = '0';
    const optInChat = i18nEl(doc, 'option', 'uiRefresh.routing.injPosInChat');
    optInChat.value = '1';
    posSelect.append(optBefore, optInChat);
    posWrap.append(posSelect);

    const depthWrap = el(doc, 'label', 'am2-tr-field');
    depthWrap.append(i18nEl(doc, 'span', 'uiRefresh.routing.injDepth'));
    const depthInput = el(doc, 'input', 'text_pole');
    depthInput.type = 'number';
    depthInput.min = '0';
    depthInput.max = '100';
    depthInput.step = '1';
    depthInput.value = '4';
    depthWrap.append(depthInput);

    const roleWrap = el(doc, 'label', 'am2-tr-field');
    roleWrap.append(i18nEl(doc, 'span', 'uiRefresh.routing.injRole'));
    const roleSelect = el(doc, 'select', 'text_pole');
    [
        { value: '0', key: 'uiRefresh.routing.injRoleSystem' },
        { value: '1', key: 'uiRefresh.routing.injRoleUser' },
        { value: '2', key: 'uiRefresh.routing.injRoleAi' },
    ].forEach((r) => {
        const o = i18nEl(doc, 'option', r.key);
        o.value = r.value;
        roleSelect.append(o);
    });
    roleWrap.append(roleSelect);

    injGrid.append(posWrap, depthWrap, roleWrap);
    injCard.append(injGrid);

    const listWrap = el(doc, 'div', 'am2-tr-list');

    root.append(intro, banner, toolbar, injCard, listWrap);
    host.replaceChildren(root);

    const syncRevBadgeText = () => {
        if (currentRevisionState.mode === 'value') {
            revBadge.textContent = t('uiRefresh.routing.revValue', { revision: currentRevisionState.revision });
        } else if (currentRevisionState.mode === 'unavailable') {
            revBadge.textContent = t('uiRefresh.routing.revUnavailable');
        } else {
            revBadge.textContent = t('uiRefresh.routing.revEmpty');
        }
    };

    const showBanner = (kind, resolver) => {
        if (!resolver) {
            bannerState = null;
            banner.hidden = true;
            banner.textContent = '';
            banner.className = 'am2-tr-banner';
            return;
        }
        const resolveFn = typeof resolver === 'function' ? resolver : () => String(resolver);
        bannerState = { kind, resolve: resolveFn };
        banner.className = `am2-tr-banner is-${kind}`;
        banner.textContent = String(resolveFn());
        banner.hidden = false;
    };

    const syncButtonsDisabled = () => {
        reloadBtn.disabled = busy;
        reconcileBtn.disabled = busy;
        saveBtn.disabled = busy || !activeTicket || !draftState;
        posSelect.disabled = busy || !draftState;
        depthInput.disabled = busy || !draftState || posSelect.value !== '1';
        roleSelect.disabled = busy || !draftState;
        saveBtnLabel.textContent = t(saving ? 'uiRefresh.routing.saving' : 'uiRefresh.routing.save');
        reconcileBtnLabel.textContent = t(reconciling ? 'uiRefresh.routing.reconciling' : 'uiRefresh.routing.reconcile');
    };

    posSelect.addEventListener('change', () => {
        if (draftState) {
            draftState.injection.position = posSelect.value === '0' ? 0 : 1;
        }
        syncButtonsDisabled();
    });

    depthInput.addEventListener('change', () => {
        const d = clampDepth(depthInput.value);
        depthInput.value = String(d);
        if (draftState) {
            draftState.injection.depth = d;
        }
    });

    roleSelect.addEventListener('change', () => {
        const r = Number.parseInt(roleSelect.value, 10);
        const validRole = [0, 1, 2].includes(r) ? r : 0;
        if (draftState) {
            draftState.injection.role = validRole;
        }
    });

    const formatBadgeText = (tbl) => {
        if (tbl.reason) {
            const reasonKey = REASON_KEYS[tbl.reason];
            return reasonKey
                ? t(reasonKey)
                : t('uiRefresh.routing.reasonBlockedFallback', { reason: tbl.reason });
        }
        const routeKey = RESOLVED_ROUTE_KEYS[tbl.route];
        const resolvedText = routeKey ? t(routeKey) : String(tbl.route || '-');
        return t('uiRefresh.routing.resolvedPrefix', { route: resolvedText });
    };

    const renderTableList = (tables) => {
        listWrap.replaceChildren();
        if (!Array.isArray(tables) || tables.length === 0) {
            listWrap.append(i18nEl(doc, 'div', 'uiRefresh.routing.emptyTables', 'am2-tr-empty'));
            return;
        }

        tables.forEach((tbl, idx) => {
            const draftRow = draftState.routes[idx];
            const card = el(doc, 'div', 'am2-tr-card');
            card.dataset.tableId = String(tbl.tableId ?? '');

            const head = el(doc, 'div', 'am2-tr-card-head');
            const titleGroup = el(doc, 'div', 'am2-tr-card-title');
            const titleStrong = tbl.name
                ? el(doc, 'strong', '', tbl.name)
                : i18nEl(doc, 'strong', 'uiRefresh.routing.unnamedTable');
            titleGroup.append(
                titleStrong,
                el(doc, 'code', 'am2-tr-id', tbl.tableId),
            );

            // Status badge: never show "enabled" if reason !== null
            const statusBadge = el(doc, 'span', 'am2-tr-badge');
            statusBadge.classList.add(tbl.reason ? 'is-blocked' : 'is-resolved');
            statusBadge.textContent = formatBadgeText(tbl);

            const routeSelect = el(doc, 'select', 'text_pole am2-tr-select');
            ROUTE_OPTION_DEFS.forEach((opt) => {
                const classicOnly = isLite && opt.value === 'progressive';
                if (classicOnly && draftRow.route !== opt.value) return;
                const o = i18nEl(doc, 'option', opt.key);
                o.disabled = classicOnly;
                o.value = opt.value;
                routeSelect.append(o);
            });
            routeSelect.value = ROUTE_OPTION_DEFS.some((o) => o.value === draftRow.route) ? draftRow.route : 'auto';
            routeSelect.disabled = busy;

            head.append(titleGroup, routeSelect);
            card.append(head);

            const metaRow = el(doc, 'div', 'am2-tr-meta');
            metaRow.append(statusBadge);
            if (tbl.mainApiFillInput) {
                metaRow.append(
                    i18nEl(doc, 'span', 'uiRefresh.routing.mainApiFillHint', 'am2-tr-hint-tag'),
                );
            }
            const syncOverrideTag = i18nEl(doc, 'span', 'uiRefresh.routing.syncOverrideHint', 'am2-tr-hint-tag');
            syncOverrideTag.hidden = !(draftRow.route === 'super-memory' && tbl.superMemorySyncEnabled === false);
            metaRow.append(syncOverrideTag);
            card.append(metaRow);

            // Reference columns picker
            const colPanel = el(doc, 'div', 'am2-tr-cols');
            colPanel.hidden = draftRow.route !== 'reference';

            const cols = Array.isArray(tbl.columns) ? tbl.columns : [];
            const colWarn = i18nEl(doc, 'div', 'uiRefresh.routing.selectColumnsPrompt', 'am2-tr-col-warn');
            const updateColWarn = () => {
                colWarn.classList.toggle(
                    'is-missing',
                    draftRow.route === 'reference' && draftRow.columnIds.length === 0,
                );
            };
            colPanel.append(colWarn);

            if (cols.length === 0) {
                colPanel.append(i18nEl(doc, 'small', 'uiRefresh.routing.noPublicColumns'));
            } else {
                const colGrid = el(doc, 'div', 'am2-tr-col-grid');
                const selectedSet = new Set(draftRow.columnIds);
                cols.forEach((col) => {
                    const lbl = el(doc, 'label', 'am2-tr-col-item');
                    const cb = doc.createElement('input');
                    cb.type = 'checkbox';
                    cb.dataset.columnId = String(col.id ?? '');
                    cb.checked = selectedSet.has(col.id);
                    cb.disabled = busy;
                    cb.addEventListener('change', () => {
                        if (cb.checked) {
                            selectedSet.add(col.id);
                        } else {
                            selectedSet.delete(col.id);
                        }
                        draftRow.columnIds = cols
                            .filter((c) => selectedSet.has(c.id))
                            .map((c) => c.id);
                        updateColWarn();
                    });
                    lbl.append(cb, el(doc, 'span', '', col.label || col.id));
                    colGrid.append(lbl);
                });
                colPanel.append(colGrid);
            }
            updateColWarn();
            card.append(colPanel);

            routeSelect.addEventListener('change', () => {
                draftRow.route = routeSelect.value;
                colPanel.hidden = draftRow.route !== 'reference';
                syncOverrideTag.hidden = !(draftRow.route === 'super-memory' && tbl.superMemorySyncEnabled === false);
                updateColWarn();
            });

            listWrap.append(card);
        });
    };

    const clearChatView = () => {
        activeTicket = null;
        draftState = null;
        currentTablesView = [];
        currentRevisionState = { mode: 'empty', revision: 0 };
        syncRevBadgeText();
        listWrap.replaceChildren();
        showBanner('', null);
        syncButtonsDisabled();
    };

    const inspectAndRender = ({ clearBanner = true } = {}) => {
        if (busy || disposed) return;
        if (clearBanner) showBanner('', null);

        try {
            const view = service.inspect();
            activeTicket = view.ticket;
            const pos = view.injection?.position === 0 ? 0 : 1;
            const depth = clampDepth(view.injection?.depth ?? 4);
            const role = [0, 1, 2].includes(view.injection?.role) ? view.injection.role : 0;

            posSelect.value = String(pos);
            depthInput.value = String(depth);
            roleSelect.value = String(role);
            currentRevisionState = { mode: 'value', revision: view.revision ?? 0 };
            syncRevBadgeText();

            const tables = Array.isArray(view.tables) ? view.tables : [];
            currentTablesView = tables;
            draftState = {
                injection: { position: pos, depth, role },
                routes: tables.map((tbl) => ({
                    tableId: tbl.tableId,
                    route: ROUTE_OPTION_DEFS.some((o) => o.value === tbl.requested) ? tbl.requested : 'auto',
                    columnIds: Array.isArray(tbl.columnIds) ? [...tbl.columnIds] : [],
                })),
            };

            renderTableList(tables);
        } catch (error) {
            activeTicket = null;
            draftState = null;
            currentTablesView = [];
            currentRevisionState = { mode: 'unavailable', revision: 0 };
            syncRevBadgeText();
            listWrap.replaceChildren();
            showBanner('error', () => mapErrorCode(error));
        } finally {
            syncButtonsDisabled();
        }
    };

    reloadBtn.addEventListener('click', () => {
        inspectAndRender({ clearBanner: true });
    });

    saveBtn.addEventListener('click', async () => {
        if (busy || !activeTicket || !draftState) return;

        // Validate reference columns upfront without auto-selecting
        const missingCol = draftState.routes.some(
            (r) => r.route === 'reference' && (!Array.isArray(r.columnIds) || r.columnIds.length === 0),
        );
        if (missingCol) {
            showBanner('error', () => t('uiRefresh.routing.errColumnsRequired'));
            return;
        }

        const opEpoch = chatEpoch;
        busy = true;
        saving = true;
        const ticketToUse = activeTicket;
        activeTicket = null; // One-time ticket
        syncButtonsDisabled();

        try {
            const payload = {
                routes: draftState.routes.map((r) => ({
                    tableId: r.tableId,
                    route: r.route,
                    columnIds: [...r.columnIds],
                })),
                injection: {
                    position: draftState.injection.position,
                    depth: clampDepth(draftState.injection.depth),
                    role: draftState.injection.role,
                },
            };

            const result = await service.save(ticketToUse, payload);
            busy = false;
            saving = false;

            if (disposed) return;
            if (opEpoch !== chatEpoch) {
                if (host.classList.contains('active')) inspectAndRender({ clearBanner: true });
                else clearChatView();
                return;
            }

            // Refresh state with a fresh inspect after save
            inspectAndRender({ clearBanner: false });

            if (
                result?.cleanup?.state === 'pending' ||
                result?.cleanup?.code === 'TABLE_ROUTING_CLEANUP_PENDING' ||
                result?.cleanup?.code === 'TABLE_ROUTING_AMBIGUOUS_LEGACY_NAME'
            ) {
                const isAmbiguous = result?.cleanup?.code === 'TABLE_ROUTING_AMBIGUOUS_LEGACY_NAME';
                showBanner('warn', () => t(
                    isAmbiguous
                        ? 'uiRefresh.routing.errAmbiguousLegacy'
                        : 'uiRefresh.routing.cleanupPendingSaved',
                ));
                return;
            }

            const disabledCount = Number.isFinite(result?.cleanup?.disabled) ? result.cleanup.disabled : 0;
            const syncState = result?.cleanup?.sync;
            const rev = result?.revision ?? '-';
            showBanner('ok', () => {
                let syncNote = '';
                if (syncState === 'requested') {
                    syncNote = t('uiRefresh.routing.syncNoteRequested');
                } else if (syncState === 'disabled' || syncState === 'access-denied') {
                    syncNote = t('uiRefresh.routing.syncNoteSkipped');
                }
                return t('uiRefresh.routing.savedOk', {
                    revision: rev,
                    disabled: disabledCount,
                    syncNote,
                });
            });
        } catch (error) {
            busy = false;
            saving = false;
            if (disposed) return;
            if (opEpoch !== chatEpoch) {
                if (host.classList.contains('active')) inspectAndRender({ clearBanner: true });
                else clearChatView();
                return;
            }
            const code = error?.code;
            if (code === 'TABLE_ROUTING_ACCESS_DENIED' || code === 'TABLE_ROUTING_TABLE_DENIED') {
                inspectAndRender({ clearBanner: false });
            }
            // Keep draft intact on TABLE_ROUTING_STALE / TICKET_INVALID so user can review before clicking reload
            showBanner('error', () => mapErrorCode(error));
            syncButtonsDisabled();
        }
    });

    reconcileBtn.addEventListener('click', async () => {
        if (busy) return;
        const opEpoch = chatEpoch;
        busy = true;
        reconciling = true;
        syncButtonsDisabled();

        try {
            const cleanup = await service.reconcile();
            busy = false;
            reconciling = false;
            if (disposed) return;
            if (opEpoch !== chatEpoch) {
                if (host.classList.contains('active')) inspectAndRender({ clearBanner: true });
                else clearChatView();
                return;
            }
            inspectAndRender({ clearBanner: false });

            if (cleanup?.code === 'TABLE_ROUTING_AMBIGUOUS_LEGACY_NAME' || cleanup?.committed === false) {
                showBanner('warn', () => t('uiRefresh.routing.errAmbiguousLegacy'));
                return;
            }
            const disabledCount = Number.isFinite(cleanup?.disabled) ? cleanup.disabled : 0;
            showBanner('ok', () => t('uiRefresh.routing.reconciledOk', { disabled: disabledCount }));
        } catch (error) {
            busy = false;
            reconciling = false;
            if (disposed) return;
            if (opEpoch !== chatEpoch) {
                if (host.classList.contains('active')) inspectAndRender({ clearBanner: true });
                else clearChatView();
                return;
            }
            showBanner('error', () => mapErrorCode(error));
            syncButtonsDisabled();
        }
    });

    // Auto re-inspect when switching to the routing tab or when chat changes while visible
    const navBtn = panel.querySelector('.sinan-nav-item[data-tab="injection-routing"]');
    const onNavClick = () => {
        inspectAndRender({ clearBanner: true });
    };
    navBtn?.addEventListener('click', onNavClick);

    const jumpBtn = panel.querySelector('#amily2-open-injection-routing-tab');
    const onJumpClick = () => {
        navBtn?.click();
    };
    jumpBtn?.addEventListener('click', onJumpClick);

    const chatChangedEvent = event_types?.CHAT_CHANGED;
    const onChatChanged = () => {
        chatEpoch += 1;
        activeTicket = null;
        draftState = null;
        if (busy) return;
        if (host.classList.contains('active')) {
            inspectAndRender({ clearBanner: true });
        } else {
            clearChatView();
        }
    };
    if (eventSource && chatChangedEvent && typeof eventSource.on === 'function') {
        eventSource.on(chatChangedEvent, onChatChanged);
    }

    const unsubscribeLocale = subscribeLocaleChange(() => {
        if (disposed) return;
        applyTranslations(root);
        syncRevBadgeText();
        syncButtonsDisabled();
        if (bannerState) {
            banner.textContent = String(bannerState.resolve());
        }
        if (draftState && currentTablesView.length > 0) {
            renderTableList(currentTablesView);
        }
    });

    return {
        refresh: () => {
            activeTicket = null;
            if (!busy && host.classList.contains('active')) {
                inspectAndRender({ clearBanner: false });
            }
        },
        dispose: () => {
            if (disposed) return;
            disposed = true;
            chatEpoch += 1;
            unsubscribeLocale();
            navBtn?.removeEventListener('click', onNavClick);
            jumpBtn?.removeEventListener('click', onJumpClick);
            if (eventSource && chatChangedEvent) {
                if (typeof eventSource.off === 'function') eventSource.off(chatChangedEvent, onChatChanged);
                else eventSource.removeListener?.(chatChangedEvent, onChatChanged);
            }
            delete host.dataset.routingBound;
        },
    };
}
