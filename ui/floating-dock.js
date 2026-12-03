import { extension_settings, getContext } from '/scripts/extensions.js';
import { eventSource, event_types, saveSettingsDebounced } from '/script.js';
import { extensionName } from '../utils/settings.js';
import { startBatchFilling } from '../core/table-system/batch-filler.js';
import {
    getSecondaryFillerCursorState,
    isSecondaryFillerRunning,
} from '../core/table-system/secondary-filler.js';
import { configManager } from '../utils/config/ConfigManager.js';
import { applyTranslations, subscribeLocaleChange, t } from '../utils/i18n/index.js';

const DOCK_ID = 'amily2_floating_dock';
const POS_STORAGE_KEY = 'amily2_floating_dock_pos';
const EXPANDED_STORAGE_KEY = 'amily2_floating_dock_expanded';

let eventsBound = false;

function el(tag, className = '', text = null) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== null && text !== undefined) node.textContent = String(text);
    return node;
}

function i18nSpan(key, className = '') {
    const span = el('span', className, t(key));
    span.setAttribute('data-amily-i18n', key);
    return span;
}

function isDockEnabled() {
    const settings = extension_settings[extensionName];
    if (settings && typeof settings.floatingDockEnabled === 'boolean') {
        return settings.floatingDockEnabled;
    }
    try {
        const stored = localStorage.getItem('amily2_floating_dock_enabled');
        if (stored !== null) return stored === 'true';
    } catch {
        // ignore storage errors
    }
    return false;
}

export function setFloatingDockEnabled(enabled) {
    const flag = Boolean(enabled);
    if (!extension_settings[extensionName]) {
        extension_settings[extensionName] = {};
    }
    extension_settings[extensionName].floatingDockEnabled = flag;
    try {
        localStorage.setItem('amily2_floating_dock_enabled', String(flag));
    } catch {
        // ignore storage errors
    }
    saveSettingsDebounced();

    if (flag) {
        const dock = ensureFloatingDockMounted();
        if (dock) dock.style.display = 'block';
        refreshFloatingDockStatus();
    } else {
        const dock = document.getElementById(DOCK_ID);
        if (dock) dock.style.display = 'none';
    }
}

export function getFloatingDockEnabled() {
    return isDockEnabled();
}

function clampPosition(left, top, node) {
    const rect = node.getBoundingClientRect();
    const width = rect.width || 160;
    const height = rect.height || 40;
    const maxLeft = Math.max(8, window.innerWidth - width - 8);
    const maxTop = Math.max(8, window.innerHeight - height - 8);
    return {
        left: Math.min(Math.max(8, left), maxLeft),
        top: Math.min(Math.max(8, top), maxTop),
    };
}

function restorePosition(node) {
    try {
        const raw = localStorage.getItem(POS_STORAGE_KEY);
        if (!raw) return;
        const parsed = JSON.parse(raw);
        if (Number.isFinite(parsed?.left) && Number.isFinite(parsed?.top)) {
            const clamped = clampPosition(parsed.left, parsed.top, node);
            node.style.left = `${clamped.left}px`;
            node.style.top = `${clamped.top}px`;
            node.style.right = 'auto';
            node.style.bottom = 'auto';
        }
    } catch {
        // ignore invalid saved position
    }
}

function savePosition(left, top) {
    try {
        localStorage.setItem(POS_STORAGE_KEY, JSON.stringify({ left, top }));
    } catch {
        // ignore storage errors
    }
}

function readCursorSummary() {
    try {
        const context = getContext();
        const chatLen = Array.isArray(context?.chat) ? context.chat.length : 0;
        if (chatLen === 0) {
            return {
                hasChat: false,
                running: false,
                pillText: t('uiRefresh.dock.noChatPill'),
                badgeClass: 'idle',
                latestText: '-',
                pendingText: '-',
                totalText: '0',
                statusText: t('uiRefresh.dock.noChatStatus'),
            };
        }

        const running = isSecondaryFillerRunning();
        const state = getSecondaryFillerCursorState(context);
        const latest = Number.isSafeInteger(state?.latestCompletedFloor)
            ? `#${state.latestCompletedFloor}`
            : t('uiRefresh.dock.unfilled');
        const maxFloor = Number.isSafeInteger(state?.maxFloor)
            ? state.maxFloor
            : Math.max(0, chatLen - 1);
        const runnable = Number.isFinite(state?.counts?.runnable)
            ? state.counts.runnable
            : 0;

        if (running) {
            return {
                hasChat: true,
                running: true,
                pillText: t('uiRefresh.dock.runningPill', { latest }),
                badgeClass: 'running',
                latestText: latest,
                pendingText: `#${state.nextPendingFloor ?? '-'}`,
                totalText: `#${maxFloor}`,
                statusText: t('uiRefresh.dock.runningStatus'),
            };
        }

        if (state?.caughtUp) {
            return {
                hasChat: true,
                running: false,
                pillText: t('uiRefresh.dock.caughtUpPill', { maxFloor }),
                badgeClass: 'ok',
                latestText: latest,
                pendingText: t('uiRefresh.dock.caughtUpBadge'),
                totalText: `#${maxFloor}`,
                statusText: t('uiRefresh.dock.caughtUpStatus'),
            };
        }

        const pendingFloor = Number.isSafeInteger(state?.nextPendingFloor)
            ? `#${state.nextPendingFloor}`
            : '-';

        return {
            hasChat: true,
            running: false,
            pillText: t('uiRefresh.dock.cursorPill', { latest, maxFloor }),
            badgeClass: runnable > 0 ? 'pending' : 'idle',
            latestText: latest,
            pendingText: pendingFloor,
            totalText: `#${maxFloor}`,
            statusText: runnable > 0
                ? t('uiRefresh.dock.pendingStatus', { count: runnable })
                : t('uiRefresh.dock.waitingThreshold'),
        };
    } catch {
        return {
            hasChat: false,
            running: false,
            pillText: t('uiRefresh.dock.defaultPill'),
            badgeClass: 'idle',
            latestText: '-',
            pendingText: '-',
            totalText: '-',
            statusText: t('uiRefresh.dock.refreshHint'),
        };
    }
}

export function refreshFloatingDockStatus() {
    const dock = document.getElementById(DOCK_ID);
    if (!dock || dock.style.display === 'none') return;

    const info = readCursorSummary();
    const pillLabel = dock.querySelector('.am2-dock-pill-text');
    const dot = dock.querySelector('.am2-dock-dot');
    const latestEl = dock.querySelector('[data-dock-latest]');
    const pendingEl = dock.querySelector('[data-dock-pending]');
    const totalEl = dock.querySelector('[data-dock-total]');
    const noteEl = dock.querySelector('[data-dock-note]');
    const fillBtn = dock.querySelector('[data-dock-fill]');

    if (pillLabel) pillLabel.textContent = info.pillText;
    if (dot) dot.className = `am2-dock-dot is-${info.badgeClass}`;
    if (latestEl) latestEl.textContent = info.latestText;
    if (pendingEl) pendingEl.textContent = info.pendingText;
    if (totalEl) totalEl.textContent = info.totalText;
    if (noteEl) noteEl.textContent = info.statusText;
    if (fillBtn) fillBtn.disabled = info.running || !info.hasChat;
}

function triggerImmediateFill() {
    const existingBtn = document.getElementById('fill-table-now-btn');
    if (existingBtn) {
        existingBtn.click();
        setTimeout(refreshFloatingDockStatus, 400);
        return;
    }

    const enabled = Boolean(configManager?.get?.('table_system_enabled', true));
    if (!enabled) {
        if (typeof toastr !== 'undefined') {
            toastr.warning(t('uiRefresh.dock.tableDisabled'));
        }
        return;
    }

    startBatchFilling({});
    setTimeout(refreshFloatingDockStatus, 400);
}

function triggerFloorJump(inputEl) {
    const floorVal = String(inputEl?.value ?? '').trim();
    if (!floorVal) {
        if (typeof toastr !== 'undefined') {
            toastr.warning(t('uiRefresh.dock.enterFloor'));
        }
        return;
    }

    const homeInput = document.getElementById('amily2_jump_to_message_id');
    const homeBtn = document.getElementById('amily2_jump_to_message_btn');
    if (homeInput && homeBtn) {
        homeInput.value = floorVal;
        homeBtn.click();
        return;
    }

    const targetId = parseInt(floorVal, 10);
    if (Number.isNaN(targetId)) return;
    const targetElement = document.querySelector(`.mes[mesid="${targetId}"]`);
    if (targetElement) {
        targetElement.style.removeProperty('display');
        targetElement.scrollIntoView({ behavior: 'smooth', block: 'center' });
        targetElement.classList.add('highlight_message');
        setTimeout(() => targetElement.classList.remove('highlight_message'), 2000);
    } else if (typeof toastr !== 'undefined') {
        toastr.warning(t('uiRefresh.dock.floorNotFound', { floor: targetId }));
    }
}

function bindDrag(dock, handleEl) {
    let dragging = false;
    let moved = false;
    let startX = 0;
    let startY = 0;
    let origLeft = 0;
    let origTop = 0;

    const onPointerDown = (e) => {
        if (e.button !== undefined && e.button !== 0) return;
        if (e.target.closest('button, input, select')) return;
        dragging = true;
        moved = false;
        const rect = dock.getBoundingClientRect();
        startX = e.clientX;
        startY = e.clientY;
        origLeft = rect.left;
        origTop = rect.top;
        dock.classList.add('is-dragging');
        handleEl.setPointerCapture?.(e.pointerId);
    };

    const onPointerMove = (e) => {
        if (!dragging) return;
        const dx = e.clientX - startX;
        const dy = e.clientY - startY;
        if (Math.abs(dx) > 4 || Math.abs(dy) > 4) moved = true;
        if (!moved) return;
        const clamped = clampPosition(origLeft + dx, origTop + dy, dock);
        dock.style.left = `${clamped.left}px`;
        dock.style.top = `${clamped.top}px`;
        dock.style.right = 'auto';
        dock.style.bottom = 'auto';
    };

    const onPointerUp = (e) => {
        if (!dragging) return;
        dragging = false;
        dock.classList.remove('is-dragging');
        handleEl.releasePointerCapture?.(e.pointerId);
        if (moved) {
            const rect = dock.getBoundingClientRect();
            savePosition(Math.round(rect.left), Math.round(rect.top));
            dock.dataset.justDragged = 'true';
            setTimeout(() => delete dock.dataset.justDragged, 120);
        }
    };

    handleEl.addEventListener('pointerdown', onPointerDown);
    handleEl.addEventListener('pointermove', onPointerMove);
    handleEl.addEventListener('pointerup', onPointerUp);
    handleEl.addEventListener('pointercancel', onPointerUp);
}

function buildDockElement() {
    const dock = el('div', 'am2-floating-dock');
    dock.id = DOCK_ID;

    // Collapsed pill (div[role=button] so drag handle works cleanly)
    const pill = el('div', 'am2-dock-pill');
    pill.setAttribute('role', 'button');
    pill.tabIndex = 0;
    pill.title = t('uiRefresh.dock.pillTitle');
    pill.setAttribute('data-amily-i18n-title', 'uiRefresh.dock.pillTitle');
    pill.append(
        el('span', 'am2-dock-dot is-idle'),
        el('i', 'fas fa-table am2-dock-pill-icon'),
        el('span', 'am2-dock-pill-text', t('uiRefresh.dock.defaultPill')),
    );

    // Expanded card
    const card = el('div', 'am2-dock-card');

    const head = el('div', 'am2-dock-head');
    head.title = t('uiRefresh.dock.dragHint');
    head.setAttribute('data-amily-i18n-title', 'uiRefresh.dock.dragHint');
    const title = el('span', 'am2-dock-title');
    title.append(el('i', 'fas fa-compass'), document.createTextNode(' '), i18nSpan('uiRefresh.dock.cardTitle'));

    const headActions = el('div', 'am2-dock-head-actions');
    const refreshBtn = el('button', 'am2-dock-mini-btn');
    refreshBtn.type = 'button';
    refreshBtn.setAttribute('data-dock-refresh', '');
    refreshBtn.title = t('uiRefresh.dock.refreshTitle');
    refreshBtn.setAttribute('data-amily-i18n-title', 'uiRefresh.dock.refreshTitle');
    refreshBtn.append(el('i', 'fas fa-sync-alt'));

    const collapseBtn = el('button', 'am2-dock-mini-btn');
    collapseBtn.type = 'button';
    collapseBtn.setAttribute('data-dock-collapse', '');
    collapseBtn.title = t('uiRefresh.dock.collapseTitle');
    collapseBtn.setAttribute('data-amily-i18n-title', 'uiRefresh.dock.collapseTitle');
    collapseBtn.append(el('i', 'fas fa-minus'));

    headActions.append(refreshBtn, collapseBtn);
    head.append(title, headActions);

    const stats = el('div', 'am2-dock-stats');
    const makeStat = (labelKey, attr) => {
        const box = el('div', 'am2-dock-stat');
        const val = el('strong', '', '-');
        val.setAttribute(attr, '');
        box.append(i18nSpan(labelKey), val);
        return box;
    };
    stats.append(
        makeStat('uiRefresh.dock.statLatest', 'data-dock-latest'),
        makeStat('uiRefresh.dock.statPending', 'data-dock-pending'),
        makeStat('uiRefresh.dock.statTotal', 'data-dock-total'),
    );

    const note = el('div', 'am2-dock-note', t('uiRefresh.dock.waitingNote'));
    note.setAttribute('data-dock-note', '');

    const actions = el('div', 'am2-dock-actions');
    const fillBtn = el('button', 'am2-dock-btn primary');
    fillBtn.type = 'button';
    fillBtn.setAttribute('data-dock-fill', '');
    fillBtn.append(el('i', 'fas fa-bolt'), document.createTextNode(' '), i18nSpan('uiRefresh.dock.fillNow'));

    const openTableBtn = el('button', 'am2-dock-btn');
    openTableBtn.type = 'button';
    openTableBtn.setAttribute('data-dock-open-table', '');
    openTableBtn.append(el('i', 'fas fa-table'), document.createTextNode(' '), i18nSpan('uiRefresh.dock.openTables'));

    actions.append(fillBtn, openTableBtn);

    const jump = el('div', 'am2-dock-jump');
    const floorInput = el('input', 'am2-dock-input');
    floorInput.type = 'number';
    floorInput.min = '0';
    floorInput.step = '1';
    floorInput.placeholder = t('uiRefresh.dock.floorPlaceholder');
    floorInput.setAttribute('data-amily-i18n-placeholder', 'uiRefresh.dock.floorPlaceholder');
    floorInput.setAttribute('data-dock-floor', '');

    const jumpBtn = el('button', 'am2-dock-btn');
    jumpBtn.type = 'button';
    jumpBtn.setAttribute('data-dock-jump', '');
    jumpBtn.title = t('uiRefresh.dock.jumpTitle');
    jumpBtn.setAttribute('data-amily-i18n-title', 'uiRefresh.dock.jumpTitle');
    jumpBtn.append(el('i', 'fas fa-share'), document.createTextNode(' '), i18nSpan('uiRefresh.dock.jump'));

    jump.append(floorInput, jumpBtn);
    card.append(head, stats, note, actions, jump);
    dock.append(pill, card);

    bindDrag(dock, pill);
    bindDrag(dock, head);

    let expanded = false;
    try {
        expanded = localStorage.getItem(EXPANDED_STORAGE_KEY) === 'true';
    } catch {
        expanded = false;
    }
    dock.classList.toggle('is-expanded', expanded);

    const hasSavedUserPosition = () => {
        try {
            return Boolean(localStorage.getItem(POS_STORAGE_KEY));
        } catch {
            return false;
        }
    };

    const clampDockIntoViewport = () => {
        const rect = dock.getBoundingClientRect();
        if (rect.width <= 0 || rect.height <= 0) return;
        const clamped = clampPosition(rect.left, rect.top, dock);
        if (clamped.top !== rect.top || clamped.left !== rect.left) {
            dock.style.left = `${clamped.left}px`;
            dock.style.top = `${clamped.top}px`;
            dock.style.right = 'auto';
            dock.style.bottom = 'auto';
        }
    };

    const openCard = () => {
        if (dock.dataset.justDragged === 'true') return;
        dock.classList.add('is-expanded');
        try { localStorage.setItem(EXPANDED_STORAGE_KEY, 'true'); } catch {}
        clampDockIntoViewport();
        refreshFloatingDockStatus();
    };

    pill.addEventListener('click', openCard);
    pill.addEventListener('keydown', (e) => {
        if (e.key === 'Enter' || e.key === ' ') {
            e.preventDefault();
            openCard();
        }
    });

    collapseBtn.addEventListener('click', () => {
        dock.classList.remove('is-expanded');
        try { localStorage.setItem(EXPANDED_STORAGE_KEY, 'false'); } catch {}
        if (!hasSavedUserPosition()) {
            dock.style.left = '';
            dock.style.top = '';
            dock.style.right = '';
            dock.style.bottom = '';
        }
    });

    refreshBtn.addEventListener('click', () => refreshFloatingDockStatus());
    fillBtn.addEventListener('click', () => triggerImmediateFill());

    openTableBtn.addEventListener('click', () => {
        const btn = document.getElementById('amily2_open_memorisation_forms');
        if (btn) btn.click();
    });

    jumpBtn.addEventListener('click', () => triggerFloorJump(floorInput));
    floorInput.addEventListener('keydown', (e) => {
        if (e.key === 'Enter') {
            e.preventDefault();
            triggerFloorJump(floorInput);
        }
    });

    return dock;
}

function ensureFloatingDockMounted() {
    const existing = document.getElementById(DOCK_ID);
    if (existing && existing.querySelector('.am2-dock-pill')) {
        if (document.body && existing.parentElement !== document.body) {
            document.body.appendChild(existing);
        }
        applyTranslations(existing);
        return existing;
    }
    if (existing) {
        existing.remove();
    }

    const dock = buildDockElement();
    document.body.appendChild(dock);
    restorePosition(dock);
    if (dock.classList.contains('is-expanded')) {
        requestAnimationFrame(() => {
            const rect = dock.getBoundingClientRect();
            if (rect.width > 0 && rect.height > 0) {
                const clamped = clampPosition(rect.left, rect.top, dock);
                if (clamped.top !== rect.top || clamped.left !== rect.left) {
                    dock.style.left = `${clamped.left}px`;
                    dock.style.top = `${clamped.top}px`;
                    dock.style.right = 'auto';
                    dock.style.bottom = 'auto';
                }
            }
        });
    }
    return dock;
}

function syncDrawerCoverState() {
    const node = document.getElementById(DOCK_ID);
    if (!node) return;
    const drawer = document.getElementById('amily2_drawer_content');
    const covered = Boolean(drawer && drawer.classList.contains('openDrawer'));
    node.classList.toggle('is-behind-drawer', covered);
}

export function initFloatingDock() {
    if (!eventsBound) {
        if (eventSource && event_types) {
            const refreshHandler = () => setTimeout(refreshFloatingDockStatus, 250);
            ['MESSAGE_RECEIVED', 'MESSAGE_SENT', 'CHAT_CHANGED', 'MESSAGE_DELETED', 'MESSAGE_SWIPED'].forEach((evt) => {
                if (event_types[evt]) {
                    eventSource.on(event_types[evt], refreshHandler);
                }
            });
        }
        subscribeLocaleChange(() => {
            const node = document.getElementById(DOCK_ID);
            if (node) {
                applyTranslations(node);
                refreshFloatingDockStatus();
            }
        });
        window.addEventListener('resize', () => {
            const node = document.getElementById(DOCK_ID);
            if (!node) return;
            let hasSaved = false;
            try { hasSaved = Boolean(localStorage.getItem(POS_STORAGE_KEY)); } catch {}
            if (!hasSaved) {
                node.style.left = '';
                node.style.top = '';
                node.style.right = '';
                node.style.bottom = '';
                if (!node.classList.contains('is-expanded')) return;
            }
            const rect = node.getBoundingClientRect();
            if (rect.width <= 0 || rect.height <= 0) return;
            const clamped = clampPosition(rect.left, rect.top, node);
            if (hasSaved || clamped.top !== rect.top || clamped.left !== rect.left) {
                node.style.left = `${clamped.left}px`;
                node.style.top = `${clamped.top}px`;
                node.style.right = 'auto';
                node.style.bottom = 'auto';
            }
        });
        document.addEventListener('click', () => {
            setTimeout(syncDrawerCoverState, 60);
        });
        const drawerEl = document.getElementById('amily2_drawer_content');
        if (drawerEl && typeof MutationObserver === 'function') {
            const obs = new MutationObserver(syncDrawerCoverState);
            obs.observe(drawerEl, { attributes: true, attributeFilter: ['class'] });
        }
        eventsBound = true;
    }
    syncDrawerCoverState();

    if (isDockEnabled()) {
        const dock = ensureFloatingDockMounted();
        if (dock) dock.style.display = 'block';
        refreshFloatingDockStatus();
    } else {
        const dock = document.getElementById(DOCK_ID);
        if (dock) dock.style.display = 'none';
    }
}
