/**
 * Guarded asynchronous cell-edit controller for manual table editing.
 *
 * Prevents stale-DOM bounce-back when persistence is asynchronous:
 * 1. Tracks focus baseline + real `input` edits so focus/blur without changes never writes.
 * 2. Waits for `TableManager.updateRow` to confirm persistence (`=== true`) before rendering.
 * 3. Serializes commits and protects active focus/drafts in sibling cells during continuous edits.
 * 4. Preserves failed drafts with an explicit retry bar instead of overwriting with stale memory.
 * 5. Discards late async callbacks after chat switches or table changes.
 */

function makeCellKey(tableIndex, rowIndex, colIndex) {
    return `${tableIndex}:${rowIndex}:${colIndex}`;
}

function findCellElement(container, tableIndex, rowIndex, colIndex) {
    if (!container?.querySelector) return null;
    const table = container.querySelector(`#amily2-table-${tableIndex}`)
        || container.querySelector(`table[data-table-index="${tableIndex}"]`);
    if (!table) return null;
    return table.querySelector(`tr[data-row-index="${rowIndex}"] td[data-col-index="${colIndex}"]`);
}

function getEditableCellMeta(target) {
    if (!target || target.tagName !== 'TD') return null;
    if (target.getAttribute('contenteditable') !== 'true') return null;
    const tableElement = target.closest('table');
    if (!tableElement || tableElement.dataset.groupEditable !== 'true') return null;
    const rowElement = target.closest('tr');
    if (!rowElement) return null;
    const tableIndex = Number.parseInt(tableElement.dataset.tableIndex, 10);
    const rowIndex = Number.parseInt(rowElement.dataset.rowIndex, 10);
    const colIndex = Number.parseInt(target.dataset.colIndex, 10);
    if (!Number.isInteger(tableIndex) || !Number.isInteger(rowIndex) || !Number.isInteger(colIndex)) {
        return null;
    }
    return { tableElement, rowElement, tableIndex, rowIndex, colIndex };
}

export function createTableCellEditController({
    container,
    TableManager,
    renderAll,
    getContext,
    captureChatScope,
    chatScopesMatch,
    isTouchDevice = () => false,
    notifyError = (msg) => { if (typeof toastr !== 'undefined') toastr.error(msg); },
    t = null,
} = {}) {
    if (!container || !TableManager || typeof renderAll !== 'function') {
        return {
            dispose() {},
            resetForChatChange() {},
            getPendingCount: () => 0,
            getFailedDraftCount: () => 0,
            retryFailedDrafts: async () => {},
        };
    }

    const doc = container.ownerDocument || globalThis.document;
    const sessions = new WeakMap();
    const pendingCommits = new Map();
    const failedDrafts = new Map();
    let commitSeq = 0;
    let commitChain = Promise.resolve();
    let disposed = false;

    const getScope = () => {
        if (typeof captureChatScope !== 'function' || typeof getContext !== 'function') return null;
        return captureChatScope(getContext());
    };

    const isSameScope = (savedScope) => {
        if (!savedScope || typeof chatScopesMatch !== 'function') return true;
        return chatScopesMatch(savedScope, getScope());
    };

    const isAnyCellFocused = () => {
        const active = doc?.activeElement;
        return Boolean(
            active
            && container.contains(active)
            && active.tagName === 'TD'
            && active.getAttribute('contenteditable') === 'true',
        );
    };

    const removeErrorBar = () => {
        const bar = container.querySelector('.am2-cell-edit-error-bar');
        if (bar) bar.remove();
    };

    const renderErrorBar = () => {
        if (disposed || !doc) return;
        if (failedDrafts.size === 0) {
            removeErrorBar();
            return;
        }
        let bar = container.querySelector('.am2-cell-edit-error-bar');
        if (!bar) {
            bar = doc.createElement('div');
            bar.className = 'am2-cell-edit-error-bar';
            bar.setAttribute('role', 'alert');
            container.prepend(bar);
        }
        bar.replaceChildren();
        const text = doc.createElement('span');
        text.className = 'am2-cell-edit-error-text';
        const fallbackMsg = `有 ${failedDrafts.size} 处单元格修改尚未保存成功，已保留草稿。`;
        text.textContent = typeof t === 'function'
            ? (t('apiTableUi.table.cellSaveFailedBar', { count: failedDrafts.size }) || fallbackMsg)
            : fallbackMsg;
        if (text.textContent === 'apiTableUi.table.cellSaveFailedBar') {
            text.textContent = fallbackMsg;
        }
        const retryBtn = doc.createElement('button');
        retryBtn.type = 'button';
        retryBtn.className = 'menu_button small_button am2-cell-edit-retry-btn';
        retryBtn.textContent = '重试保存';
        retryBtn.addEventListener('click', () => {
            void retryFailedDrafts();
        });
        bar.append(text, retryBtn);
    };

    const renderAllPreservingScroll = (tableIndex) => {
        const currentTable = doc?.getElementById?.(`amily2-table-${tableIndex}`)
            || container.querySelector(`table[data-table-index="${tableIndex}"]`);
        const tableWrapper = currentTable?.closest?.('.amily2-table-wrapper');
        const hScroll = tableWrapper ? tableWrapper.scrollLeft : 0;
        const vScroll = container.scrollTop;

        renderAll();

        const newTable = doc?.getElementById?.(`amily2-table-${tableIndex}`)
            || container.querySelector(`table[data-table-index="${tableIndex}"]`);
        const newTableWrapper = newTable?.closest?.('.amily2-table-wrapper');
        if (newTableWrapper) {
            newTableWrapper.scrollLeft = hScroll;
        }
        container.scrollTop = vScroll;
    };

    const runCommit = async (entry) => {
        const cellKey = makeCellKey(entry.tableIndex, entry.rowIndex, entry.colIndex);
        if (disposed || !isSameScope(entry.scope)) {
            if (pendingCommits.get(cellKey)?.seq === entry.seq) pendingCommits.delete(cellKey);
            return false;
        }

        const tablesBefore = TableManager.getMemoryState?.();
        const targetTable = tablesBefore?.[entry.tableIndex];
        if (!targetTable || (entry.tableId != null && targetTable.id != null && targetTable.id !== entry.tableId)) {
            if (pendingCommits.get(cellKey)?.seq === entry.seq) pendingCommits.delete(cellKey);
            return false;
        }

        let committed = false;
        try {
            const result = await TableManager.updateRow(
                entry.tableIndex,
                entry.rowIndex,
                { [entry.colIndex]: entry.newValue },
            );
            committed = result === true;
        } catch {
            committed = false;
        }

        // Guard late completion after dispose or chat switch.
        if (disposed || !isSameScope(entry.scope)) {
            if (pendingCommits.get(cellKey)?.seq === entry.seq) pendingCommits.delete(cellKey);
            return false;
        }

        const isLatestPending = pendingCommits.get(cellKey)?.seq === entry.seq;
        if (isLatestPending) {
            pendingCommits.delete(cellKey);
        }

        if (committed) {
            const existingFail = failedDrafts.get(cellKey);
            if (existingFail && existingFail.seq <= entry.seq) {
                failedDrafts.delete(cellKey);
            }
            renderErrorBar();

            // If a newer edit for the same cell is already queued, do not clobber it.
            if (!isLatestPending && pendingCommits.has(cellKey)) {
                return true;
            }

            if (isAnyCellFocused() || pendingCommits.size > 0 || failedDrafts.size > 0) {
                const liveCell = findCellElement(container, entry.tableIndex, entry.rowIndex, entry.colIndex);
                if (liveCell && liveCell !== doc?.activeElement && !pendingCommits.has(cellKey) && !failedDrafts.has(cellKey)) {
                    const committedRow = TableManager.getMemoryState?.()?.[entry.tableIndex]?.rows?.[entry.rowIndex];
                    if (committedRow) {
                        liveCell.textContent = String(committedRow[entry.colIndex] ?? '');
                    }
                    liveCell.classList.remove('am2-cell-saving', 'am2-cell-save-failed');
                    delete liveCell.dataset.am2CellPending;
                }
            } else {
                renderAllPreservingScroll(entry.tableIndex);
            }
            return true;
        }

        // Save failed or was rejected: preserve user's draft in DOM and expose explicit retry.
        const currentFail = failedDrafts.get(cellKey);
        if (!currentFail || currentFail.seq <= entry.seq) {
            failedDrafts.set(cellKey, entry);
        }
        const liveCell = findCellElement(container, entry.tableIndex, entry.rowIndex, entry.colIndex) || entry.cellElement;
        if (liveCell && liveCell.isConnected) {
            if (liveCell !== doc?.activeElement) {
                liveCell.textContent = entry.newValue;
            }
            liveCell.classList.remove('am2-cell-saving');
            liveCell.classList.add('am2-cell-save-failed');
            delete liveCell.dataset.am2CellPending;
        }
        notifyError('单元格保存未确认，已保留当前输入，请检查后重试。');
        renderErrorBar();
        return false;
    };

    const enqueueCommit = (entry) => {
        const cellKey = makeCellKey(entry.tableIndex, entry.rowIndex, entry.colIndex);
        entry.seq = ++commitSeq;
        pendingCommits.set(cellKey, entry);
        if (entry.cellElement?.isConnected) {
            entry.cellElement.dataset.am2CellPending = 'true';
            entry.cellElement.classList.remove('am2-cell-save-failed');
            entry.cellElement.classList.add('am2-cell-saving');
        }
        commitChain = commitChain.then(() => runCommit(entry));
        return commitChain;
    };

    const retryFailedDrafts = async () => {
        if (disposed || failedDrafts.size === 0) return;
        const currentScope = getScope();
        const drafts = Array.from(failedDrafts.values()).filter(item => isSameScope(item.scope));
        if (drafts.length === 0) {
            failedDrafts.clear();
            renderErrorBar();
            return;
        }
        for (const draft of drafts) {
            const cellKey = makeCellKey(draft.tableIndex, draft.rowIndex, draft.colIndex);
            if (pendingCommits.has(cellKey)) continue;
            const liveCell = findCellElement(container, draft.tableIndex, draft.rowIndex, draft.colIndex);
            enqueueCommit({
                ...draft,
                scope: currentScope,
                cellElement: liveCell || draft.cellElement,
            });
        }
        await commitChain;
    };

    const onFocusIn = (event) => {
        const meta = getEditableCellMeta(event.target);
        if (!meta) return;
        const tables = TableManager.getMemoryState?.();
        const tableId = tables?.[meta.tableIndex]?.id ?? null;
        sessions.set(event.target, {
            scope: getScope(),
            tableIndex: meta.tableIndex,
            tableId,
            rowIndex: meta.rowIndex,
            colIndex: meta.colIndex,
            initialText: event.target.textContent ?? '',
            dirty: false,
        });
    };

    const onInput = (event) => {
        const meta = getEditableCellMeta(event.target);
        if (!meta) return;
        const existing = sessions.get(event.target);
        if (existing) {
            existing.dirty = true;
        } else {
            const tables = TableManager.getMemoryState?.();
            sessions.set(event.target, {
                scope: getScope(),
                tableIndex: meta.tableIndex,
                tableId: tables?.[meta.tableIndex]?.id ?? null,
                rowIndex: meta.rowIndex,
                colIndex: meta.colIndex,
                initialText: null,
                dirty: true,
            });
        }
        event.target.classList.remove('am2-cell-save-failed');
    };

    const onBlur = (event) => {
        const target = event.target;
        const meta = getEditableCellMeta(target);
        if (!meta) return;

        if (isTouchDevice()) {
            target.setAttribute('contenteditable', 'false');
        }

        const session = sessions.get(target);
        sessions.delete(target);

        const { tableIndex, rowIndex, colIndex } = meta;
        const newValue = target.textContent ?? '';
        const cellKey = makeCellKey(tableIndex, rowIndex, colIndex);
        const currentScope = getScope();

        // If chat changed while this cell was focused, discard stale edit.
        if (session?.scope && !isSameScope(session.scope)) {
            return;
        }

        // Pure focus + blur without real user edit must never write stale DOM back to memory.
        if (session && !session.dirty && newValue === session.initialText && !failedDrafts.has(cellKey)) {
            return;
        }

        const currentRow = TableManager.getMemoryState?.()?.[tableIndex]?.rows?.[rowIndex];
        if (pendingCommits.get(cellKey)?.newValue === newValue) {
            return;
        }
        if (!pendingCommits.has(cellKey) && !failedDrafts.has(cellKey)
            && currentRow && String(currentRow[colIndex] ?? '') === newValue) {
            return;
        }

        const tableId = session?.tableId ?? TableManager.getMemoryState?.()?.[tableIndex]?.id ?? null;
        void enqueueCommit({
            scope: currentScope,
            tableIndex,
            tableId,
            rowIndex,
            colIndex,
            newValue,
            cellElement: target,
        });
    };

    container.addEventListener('focusin', onFocusIn, true);
    container.addEventListener('input', onInput, true);
    container.addEventListener('blur', onBlur, true);

    return {
        dispose() {
            disposed = true;
            pendingCommits.clear();
            failedDrafts.clear();
            removeErrorBar();
            container.removeEventListener('focusin', onFocusIn, true);
            container.removeEventListener('input', onInput, true);
            container.removeEventListener('blur', onBlur, true);
        },
        resetForChatChange() {
            pendingCommits.clear();
            failedDrafts.clear();
            removeErrorBar();
        },
        getPendingCount: () => pendingCommits.size,
        getFailedDraftCount: () => failedDrafts.size,
        retryFailedDrafts,
    };
}
