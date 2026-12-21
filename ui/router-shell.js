import { pluginAuthStatus } from '../utils/auth.js';
import { applyTranslations, subscribeLocaleChange, t } from '../utils/i18n/index.js';

const NAV_ID = 'am2_router_nav';

const NAV_GROUPS = [
    {
        id: 'overview',
        labelKey: 'uiRefresh.router.home',
        icon: 'fas fa-house',
        directRoute: { id: 'home', labelKey: 'uiRefresh.router.home', icon: 'fas fa-house', kind: 'view', view: 'home' },
    },
    {
        id: 'memory',
        labelKey: 'main.memoryFeatures',
        icon: 'fas fa-brain',
        items: [
            { id: 'summary', labelKey: 'nav.summary', icon: 'fas fa-landmark-dome', trigger: 'amily2_open_additional_features', panel: 'amily2_additional_features_panel' },
            { id: 'vector', labelKey: 'nav.vector', icon: 'fas fa-brain', trigger: 'amily2_open_rag_palace', panel: 'amily2_hanlinyuan_panel' },
            { id: 'tables', labelKey: 'nav.tables', icon: 'fas fa-table', trigger: 'amily2_open_memorisation_forms', panel: 'amily2_memorisation_forms_panel' },
            { id: 'memoryManager', labelKey: 'nav.memoryManager', icon: 'fas fa-feather-alt', trigger: 'amily2_open_plot_optimization', panel: 'amily2_plot_optimization_panel' },
        ],
    },
    {
        id: 'addons',
        labelKey: 'main.additionalFeatures',
        icon: 'fas fa-puzzle-piece',
        items: [
            { id: 'cwb', labelKey: 'nav.characterWorld', icon: 'fa-solid fa-book-atlas', trigger: 'amily2_open_character_world_book', panel: 'amily2_character_world_book_panel' },
            { id: 'textOpt', labelKey: 'nav.textOptimization', icon: 'fas fa-cogs', trigger: 'amily2_open_text_optimization', panel: 'amily2_text_optimization_panel' },
            { id: 'worldEditor', labelKey: 'nav.worldEditor', icon: 'fas fa-globe', trigger: 'amily2_open_world_editor', panel: 'amily2_world_editor_panel' },
            { id: 'glossary', labelKey: 'nav.glossary', icon: 'fas fa-book', trigger: 'amily2_open_glossary', panel: 'amily2_glossary_panel' },
            { id: 'renderer', labelKey: 'nav.renderer', icon: 'fas fa-paint-brush', trigger: 'amily2_open_renderer', panel: 'amily2_renderer_panel' },
            { id: 'sfigen', labelKey: 'nav.imageGeneration', icon: 'fas fa-image', trigger: 'amily2_open_sfigen', panel: 'amily2_sfigen_panel' },
            { id: 'preset', labelKey: 'nav.promptChain', icon: 'fa-solid fa-scroll', trigger: 'amily2_open_preset_editor', panel: null },
        ],
    },
    {
        id: 'beta',
        labelKey: 'main.internalFeatures',
        icon: 'fas fa-flask',
        items: [
            { id: 'superMemory', labelKey: 'nav.superMemory', icon: 'fas fa-brain', trigger: 'amily2_open_super_memory', panel: 'amily2_super_memory_panel', beta: true },
            { id: 'autoCard', labelKey: 'nav.cardBuilder', icon: 'fas fa-robot', trigger: 'amily2_open_auto_char_card', panel: null, beta: true },
            { id: 'progressive', labelKey: 'nav.progressiveMemory', icon: 'fas fa-layer-group', trigger: 'amily2_open_progressive_memory', panel: 'amily2_progressive_memory_panel', beta: true },
            { id: 'timeRiver', labelKey: 'nav.timeRiver', icon: 'fas fa-water', trigger: 'amily2_open_time_river', panel: 'amily2_time_river_panel', beta: true },
        ],
    },
    {
        id: 'system',
        labelKey: 'uiRefresh.router.systemGroup',
        icon: 'fas fa-sliders-h',
        items: [
            { id: 'apiConfig', labelKey: 'nav.apiConfig', icon: 'fas fa-key', trigger: 'amily2_open_api_config', panel: 'amily2_api_config_panel' },
            { id: 'securityAudit', labelKey: 'nav.cardSecurity', icon: 'fas fa-shield-halved', trigger: 'amily2_open_security_audit', panel: 'amily2_security_audit_panel' },
            { id: 'ruleConfig', labelKey: 'nav.ruleConfig', icon: 'fas fa-list-check', trigger: 'amily2_open_rule_config', panel: 'amily2_rule_config_panel' },
            { id: 'settings', labelKey: 'uiRefresh.router.settingsItem', icon: 'fas fa-palette', kind: 'view', view: 'settings' },
        ],
    },
];

let activeRouteId = 'home';
let activeMobileGroupId = 'memory';
let globalListenersBound = false;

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

function getMainRoot() {
    return document.getElementById('amily2_chat_optimiser');
}

function showMainHomeView(root, viewName) {
    const mainFeatures = root.querySelector('.plugin-features');
    if (!mainFeatures) return;

    // Hide all mounted sub-panels inside #amily2_chat_optimiser
    Array.from(root.children).forEach((child) => {
        if (
            child.id &&
            child.id !== 'auth_panel' &&
            child.id !== NAV_ID &&
            child.id !== 'amily2_hidden_prompts' &&
            !child.classList.contains('plugin-features')
        ) {
            child.style.display = 'none';
        }
    });

    for (const group of NAV_GROUPS) {
        if (!Array.isArray(group.items)) continue;
        for (const item of group.items) {
            if (!item.panel) continue;
            const panelEl = document.getElementById(item.panel);
            if (panelEl) panelEl.style.display = 'none';
        }
    }

    mainFeatures.style.display = '';
    root.setAttribute('data-amily2-route-view', viewName === 'settings' ? 'settings' : 'home');
}

function updateActiveNavUI(navEl) {
    if (!navEl) return;
    navEl.querySelectorAll('[data-am2-route-id]').forEach((btn) => {
        const isActive = btn.dataset.am2RouteId === activeRouteId;
        btn.classList.toggle('is-active', isActive);
        if (isActive) {
            btn.setAttribute('aria-current', 'page');
        } else {
            btn.removeAttribute('aria-current');
        }
    });

    navEl.querySelectorAll('[data-am2-mobile-group]').forEach((btn) => {
        const isActive = btn.dataset.am2MobileGroup === activeMobileGroupId;
        btn.classList.toggle('is-active', isActive);
    });

    navEl.querySelectorAll('[data-am2-mobile-sublist]').forEach((list) => {
        list.hidden = list.dataset.am2MobileSublist !== activeMobileGroupId;
    });
}

function activateRoute(item, groupId, navEl) {
    const root = getMainRoot();
    if (!root) return;

    if (item.kind === 'view') {
        activeRouteId = item.id;
        if (groupId && groupId !== 'overview') activeMobileGroupId = groupId;
        showMainHomeView(root, item.view);
        updateActiveNavUI(navEl);
        return;
    }

    if (item.trigger) {
        const triggerBtn = document.getElementById(item.trigger);
        if (!triggerBtn) {
            if (typeof toastr !== 'undefined') {
                toastr.info(t('uiRefresh.router.moduleUnavailable'));
            }
            return;
        }
        // Trigger existing handler to preserve all auth checks & module refresh hooks
        triggerBtn.click();

        // Modal-style modules (e.g. Auto Char Card / Preset Editor) don't switch the right pane
        if (item.panel) {
            const panelEl = document.getElementById(item.panel);
            if (panelEl && panelEl.style.display !== 'none') {
                activeRouteId = item.id;
                if (groupId) activeMobileGroupId = groupId;
                root.setAttribute('data-amily2-route-view', 'module');
                updateActiveNavUI(navEl);
            }
        }
    }
}

function buildNavElement() {
    const nav = el('nav', 'am2-router-nav');
    nav.id = NAV_ID;
    nav.setAttribute('aria-label', t('uiRefresh.router.navAria'));
    nav.setAttribute('data-amily-i18n-aria-label', 'uiRefresh.router.navAria');

    // Desktop Sidebar Tree
    const sidebar = el('div', 'am2-router-sidebar');
    const brand = el('div', 'am2-router-brand');
    const brandMark = el('span', 'am2-router-brand-mark', 'Am');
    const brandName = i18nSpan('main.controlCenter', 'am2-router-brand-name');
    brand.append(brandMark, brandName);
    sidebar.append(brand);

    const tree = el('div', 'am2-router-tree');
    for (const group of NAV_GROUPS) {
        if (group.directRoute) {
            const btn = el('button', 'am2-router-item am2-router-top-item');
            btn.type = 'button';
            btn.dataset.am2RouteId = group.directRoute.id;
            btn.append(el('i', group.directRoute.icon), i18nSpan(group.directRoute.labelKey));
            btn.addEventListener('click', () => activateRoute(group.directRoute, group.id, nav));
            tree.append(btn);
            continue;
        }

        const details = el('details', 'am2-router-group');
        details.open = group.id === 'memory' || group.id === 'system';

        const summary = el('summary', 'am2-router-group-head');
        const headLeft = el('span', 'am2-router-group-label');
        headLeft.append(el('i', group.icon), i18nSpan(group.labelKey));
        summary.append(headLeft, el('i', 'fas fa-chevron-down am2-router-chevron'));
        details.append(summary);

        const list = el('div', 'am2-router-sublist');
        for (const item of group.items) {
            const btn = el('button', 'am2-router-item');
            btn.type = 'button';
            btn.dataset.am2RouteId = item.id;
            btn.append(el('i', item.icon), i18nSpan(item.labelKey));
            if (item.beta) {
                btn.append(el('em', 'am2-router-beta', 'Beta'));
            }
            btn.addEventListener('click', () => activateRoute(item, group.id, nav));
            list.append(btn);
        }
        details.append(list);
        tree.append(details);
    }
    sidebar.append(tree);

    // Mobile Top Bar (Level-1 tabs + Level-2 horizontal pills)
    const mobileBar = el('div', 'am2-router-mobile');
    const l1Row = el('div', 'am2-router-mobile-l1');
    const l2Wrap = el('div', 'am2-router-mobile-l2-wrap');

    for (const group of NAV_GROUPS) {
        const l1Btn = el('button', 'am2-router-m-tab');
        l1Btn.type = 'button';
        l1Btn.append(el('i', group.icon), i18nSpan(group.labelKey));

        if (group.directRoute) {
            l1Btn.dataset.am2RouteId = group.directRoute.id;
            l1Btn.addEventListener('click', () => {
                activeMobileGroupId = 'overview';
                activateRoute(group.directRoute, 'overview', nav);
            });
        } else {
            l1Btn.dataset.am2MobileGroup = group.id;
            l1Btn.addEventListener('click', () => {
                activeMobileGroupId = group.id;
                updateActiveNavUI(nav);
            });

            const l2Row = el('div', 'am2-router-mobile-l2');
            l2Row.dataset.am2MobileSublist = group.id;
            for (const item of group.items) {
                const subBtn = el('button', 'am2-router-m-pill');
                subBtn.type = 'button';
                subBtn.dataset.am2RouteId = item.id;
                subBtn.append(el('i', item.icon), i18nSpan(item.labelKey));
                subBtn.addEventListener('click', () => activateRoute(item, group.id, nav));
                l2Row.append(subBtn);
            }
            l2Wrap.append(l2Row);
        }
        l1Row.append(l1Btn);
    }

    mobileBar.append(l1Row, l2Wrap);
    nav.append(sidebar, mobileBar);
    return nav;
}

function syncActiveRouteFromDOM() {
    const root = getMainRoot();
    const navEl = document.getElementById(NAV_ID);
    if (!root || !navEl) return;

    for (const group of NAV_GROUPS) {
        if (!Array.isArray(group.items)) continue;
        for (const item of group.items) {
            if (!item.panel) continue;
            const panelEl = document.getElementById(item.panel);
            if (panelEl && panelEl.style.display !== 'none') {
                // Browsing another mobile category does not change the open panel.
                // A delayed click sync must not pull the user back to its category.
                if (activeRouteId !== item.id) activeMobileGroupId = group.id;
                activeRouteId = item.id;
                root.setAttribute('data-amily2-route-view', 'module');
                updateActiveNavUI(navEl);
                return;
            }
        }
    }

    const mainFeatures = root.querySelector('.plugin-features');
    if (mainFeatures && mainFeatures.style.display !== 'none') {
        const currentView = root.getAttribute('data-amily2-route-view');
        if (currentView === 'settings') {
            if (activeRouteId !== 'settings') activeMobileGroupId = 'system';
            activeRouteId = 'settings';
        } else {
            activeRouteId = 'home';
            root.setAttribute('data-amily2-route-view', 'home');
        }
        updateActiveNavUI(navEl);
    }
}

export function syncRouterAuthState() {
    const root = getMainRoot();
    if (!root) return;
    root.setAttribute('data-amily2-authed', pluginAuthStatus.authorized ? 'true' : 'false');
}

export function initRouterShell() {
    const root = getMainRoot();
    if (!root) return;

    let nav = document.getElementById(NAV_ID);
    if (!nav) {
        nav = buildNavElement();
        const firstFeature = root.querySelector('.plugin-features');
        if (firstFeature) {
            root.insertBefore(nav, firstFeature);
        } else {
            root.prepend(nav);
        }
    } else {
        applyTranslations(nav);
    }

    if (!root.getAttribute('data-amily2-route-view')) {
        root.setAttribute('data-amily2-route-view', 'home');
    }

    syncRouterAuthState();
    updateActiveNavUI(nav);

    if (!globalListenersBound) {
        document.addEventListener('amily2-ui-updated', syncRouterAuthState);
        subscribeLocaleChange(() => {
            const currentNav = document.getElementById(NAV_ID);
            if (currentNav) applyTranslations(currentNav);
        });

        // Sync active sidebar highlight across back buttons, async warning modals, and cross-panel jumps
        document.addEventListener('click', (event) => {
            if (event.target?.closest?.('[data-am2-mobile-group]')) return;
            const backBtn = event.target?.closest?.('[id^="amily2_back_to_main"], #amily2_renderer_back_button, #amily2_sfigen_back_to_main');
            if (backBtn) {
                activeRouteId = 'home';
                const r = getMainRoot();
                if (r) r.setAttribute('data-amily2-route-view', 'home');
                updateActiveNavUI(document.getElementById(NAV_ID));
                return;
            }
            if (event.target?.closest?.('#amily2_chat_optimiser, .amily2-modal, #amily2_floating_dock')) {
                setTimeout(syncActiveRouteFromDOM, 30);
            }
        });
        globalListenersBound = true;
    }
}
