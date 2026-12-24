import { extension_settings } from '/scripts/extensions.js';
import { pluginAuthStatus } from '../utils/auth.js';
import { isLite } from '../utils/edition.js';
import { extensionName } from '../utils/settings.js';
import { t } from '../utils/i18n/index.js';
import { openSetup, openHelp } from './setup.js';

function fold(key, ...nodes) {
    const group = document.createElement('details');
    group.className = 'am2-fold';
    const label = document.createElement('summary');
    label.dataset.amilyI18n = key;
    nodes[0].before(group);
    group.append(label, ...nodes);
    return group;
}

function action(key, icon, onClick) {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'am2-action';
    button.innerHTML = `<i class="fa-solid fa-${icon}" aria-hidden="true"></i><span data-amily-i18n="${key}"></span>`;
    button.addEventListener('click', onClick);
    return button;
}

function askButton(topic) {
    return action('setup.ask', 'comment-dots', async () => {
        const { openSupport } = await import('./source-support.js');
        openSupport(topic);
    });
}

export function prepareWorkspace(root) {
    root.dataset.edition = isLite ? 'lite' : 'classic';
    const home = root.querySelector('.plugin-features');
    const toolbar = home.querySelector('.am2-center-actions');
    const help = action('setup.help', 'circle-question', () => openHelp(root));
    help.id = 'amily2_help';
    const ask = askButton('Home');
    ask.id = 'amily2_ask_ai';
    toolbar.append(ask, help);
    const about = fold('setup.about', home.querySelector('.disclaimer-box'),
        home.querySelector('#amily2_message_board').closest('fieldset'),
        home.querySelector('.version-info-container').closest('fieldset'));
    about.append(home.querySelector('#amily2_open_tutorial'));
    if (!isLite) {
        home.querySelector('#amily2_quick_jump').after(about);
        toolbar.prepend(action('setup.classic', 'layer-group', () => openSetup('edition')));
        return;
    }
    const main = home.querySelector('.am2-entry-grid');
    main.className = 'am2-start';
    const entries = [
        ['additional_features', 'summary'], ['rag_palace', 'vector'],
        ['plot_optimization', 'memory'], ['memorisation_forms', 'table'],
    ];
    for (const [id, key] of entries) {
        const entry = home.querySelector(`#amily2_open_${id}`);
        entry.className = 'am2-entry';
        if (key === 'table') entry.querySelector('span').dataset.amilyI18n = 'setup.table';
        const description = document.createElement('small');
        description.dataset.amilyI18n = `setup.${key}Sub`;
        entry.append(description);
        main.append(entry);
    }
    const brand = home.querySelector('.am2-center-legend > span');
    brand.innerHTML = 'Amily <span data-amily-i18n="setup.lite"></span>';
    const api = home.querySelector('#amily2_open_api_config');
    api.className = 'am2-action';
    ask.after(api);
    const options = document.createElement('div');
    options.className = 'am2-options';
    home.append(options);
    options.append(action('setup.switch', 'layer-group', () => openSetup('edition')),
        home.querySelector('#amily2_refresh_auth'), home.querySelector('#amily2_reset_auth'));
    const appearance = home.querySelector('[data-am2-view="settings"]');
    appearance.querySelector('#amily2_home_layout').closest('.amily2_settings_block').remove();
    about.querySelector('#amily2_message_board').closest('fieldset').remove();
    fold('setup.more', options, appearance, about);
    home.querySelector('.am2-control-bar').after(main);
    root.append(home.querySelector('#amily2_open_super_memory'));
    home.querySelectorAll('[data-am2-view="entries"], #amily2_live_diagnostics, #amily2_diagnostics, #amily2_quick_jump, .header-divider').forEach(node => node.remove());
}

function simplifySummary(panel) {
    const manual = panel.querySelector('#amily2_manual_historiography_bureau');
    const format = manual.querySelector('[data-amily-i18n="summaryWorkflow.formatMigration"]').closest('fieldset');
    const archive = manual.querySelector('[data-amily-i18n="summaryWorkflow.archiveRestore"]').closest('fieldset');
    const small = manual.querySelector('#amily2_mhb_small_editor').closest('fieldset');
    const large = manual.querySelector('#amily2_mhb_large_editor').closest('fieldset');
    const protocol = manual.querySelector('#historiography_prompt_protocol_selector').closest('.amily2_settings_block');
    const groups = [
        ['summary.small', [small]], ['summary.large', [large]],
        ['setup.storage', [protocol, ...panel.querySelectorAll(':scope > fieldset:not(#amily2_manual_historiography_bureau)')]],
        ['setup.archive', [archive, format]],
    ];
    for (const section of [small, large]) {
        const editor = section.querySelector('.prompt-editor-area');
        section.append(fold('setup.prompt', editor.previousElementSibling, editor));
    }
    const controls = small.querySelector('.mhb-controls-wrapper');
    const auto = small.querySelector('#amily2_mhb_auto_command_block');
    const rule = controls.querySelector('.hly-control-block');
    controls.prepend(auto, controls.querySelector('[data-amily-i18n="summaryWorkflow.autoHelp"]'));
    auto.append(auto.querySelector('#amily2_mhb_small_expedition_execute'));
    auto.querySelector('button span').dataset.amilyI18n = 'setup.summaryNow';
    controls.querySelector('.manual-command-block button span').dataset.amilyI18n = 'setup.manualNow';
    controls.querySelector('[data-amily-i18n="summaryWorkflow.autoHelp"]').dataset.amilyI18n = 'setup.summaryWhy';
    fold('setup.summaryAdvanced', rule, rule.nextElementSibling, auto.querySelector('#historiography_max_retries').closest('.auto-control-pair'));
    const limits = large.querySelectorAll('.amily2-refinement-limit-row');
    fold('setup.lengthLimits', ...Array.from(limits).slice(2), large.querySelector('[data-amily-i18n="summary.budgetHelp"]'),
        large.querySelector('#amily2_vectorize_summary_content').closest('.auto-control-pair'));
    fold('setup.mergeBook', large.querySelector('.mhb-selector-container'), large.querySelector('#amily2_mhb_large_refine_execute'));
    const nav = document.createElement('div');
    nav.className = 'am2-switcher';
    panel.querySelector('.amily2-header').after(nav);
    const select = active => {
        groups.forEach(([, fields], index) => {
            nav.children[index].setAttribute('aria-pressed', String(index === active));
            for (const field of fields) field.classList.toggle('am2-away', index !== active);
        });
    };
    groups.forEach(([key], index) => {
        const tab = document.createElement('button');
        tab.type = 'button';
        tab.dataset.amilyI18n = key;
        tab.addEventListener('click', () => select(index));
        nav.append(tab);
    });
    select(0);
}

export function bindWorkspace(root, content) {
    if (isLite) {
        const query = selector => root.querySelector(selector);
        query('.am2-options').prepend(query('#amily2_open_rule_config'));
        const superMemory = query('#amily2_open_super_memory');
        superMemory.className = 'am2-action';
        query('#amily2_open_table_tutorial')?.after(superMemory);
        const back = query('#amily2_back_to_main_from_super_memory');
        if (back) {
            back.addEventListener('click', event => {
                event.stopPropagation();
                query('#amily2_open_memorisation_forms').click();
            });
            back.innerHTML = '<i class="fas fa-arrow-left"></i><span data-amily-i18n="setup.returnTable"></span>';
        }
        const summary = query('#amily2_additional_features_panel');
        if (summary) simplifySummary(summary);
        const activity = query('#hly-log-container');
        if (activity) {
            query('[data-amily-i18n="vectorUi.module"]').dataset.amilyI18n = 'nav.vector';
            fold('vectorUi.activityLog', activity);
        }
        const concurrent = query('#amily2_plotOpt_concurrentEnabled')?.closest('fieldset');
        if (concurrent) fold('memoryUi.concurrentApi', concurrent, ...Array.from(concurrent.parentElement.children).slice(2));
        const batch = query('label[for="batch-filling-threshold"]');
        if (batch) {
            const grid = batch.parentElement.cloneNode(false);
            grid.append(batch, ...batch.parentElement.querySelectorAll('label[for="batch-filling-threshold"] ~ *'));
            const parallel = query('#table-fill-parallel-enabled').closest('.control-block-with-switch');
            const advanced = fold('setup.batch', parallel, query('#table-fill-omit-random-seed').closest('.control-block-with-switch'));
            parallel.before(grid);
            const injection = query('#sinan-injection-settings-tab');
            const enabled = query('#table-injection-enabled').closest('.control-block-with-switch');
            enabled.querySelector('label').htmlFor = 'table-injection-enabled';
            injection.prepend(enabled);
            injection.append(advanced);
        }
        const tableTitle = query('#upper-controls-wrapper > fieldset > legend span');
        if (tableTitle) tableTitle.dataset.amilyI18n = 'setup.tableSettings';
        const tableSwitch = query('#table-system-master-switch')?.closest('.control-block-with-switch');
        if (tableSwitch) query('#upper-controls-wrapper > fieldset > legend').after(tableSwitch);
    }
    for (const header of root.querySelectorAll('.amily2-module :is(.am2-panel-title-row, .am2-ac-title-row)')) {
        const topic = header.closest('.amily2-module').dataset.module;
        header.append(askButton(topic));
    }
    const settings = extension_settings[extensionName];
    if (settings.amilySetupDone) return;
    const observer = new MutationObserver(offerGuide);
    function offerGuide() {
        if (!pluginAuthStatus.authorized || !content.getClientRects().length) return;
        observer.disconnect();
        document.removeEventListener('amily2-ui-updated', offerGuide);
        if (!settings.amilySetupDone) openSetup('first');
    }
    observer.observe(content, { attributes: true, attributeFilter: ['class', 'style'] });
    document.addEventListener('amily2-ui-updated', offerGuide);
    offerGuide();
}
