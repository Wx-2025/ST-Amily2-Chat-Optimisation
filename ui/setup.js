import { eventSource, event_types, saveSettings } from '/script.js';
import { extension_settings } from '/scripts/extensions.js';
import { extensionName, firstInstallation } from '../utils/settings.js';
import { isLite } from '../utils/edition.js';
import { getLocale, getLocaleOptions, t } from '../utils/i18n/index.js';
import { applyLocalePreference, dismissInitialLocaleChoice } from '../utils/i18n/onboarding.js';
import { pluginAuthStatus } from '../utils/auth.js';
import { hasSuperMemoryAccess } from '../core/super-memory/access-policy.js';
import { getSettings as getVectorSettings } from '../core/rag-processor.js';
import { createConnectionPlan } from './connection-tools.js';
import { createSetupAssistant } from './setup-assistant.js';

export function openDialog(id, title) {
    const dialog = document.createElement('dialog');
    dialog.id = id;
    dialog.className = 'popup am2-dialog';
    dialog.setAttribute('aria-labelledby', id + '-title');
    dialog.innerHTML = `<header><h3 id="${id}-title"></h3><button type="button" aria-label="${t('setup.close')}"><i class="fa-solid fa-xmark"></i></button></header><section></section>`;
    dialog.querySelector('h3').textContent = title;
    dialog.querySelector('header button').onclick = () => dialog.close();
    dialog.addEventListener('keydown', event => event.stopPropagation());
    dialog.addEventListener('close', () => dialog.remove(), { once: true });
    document.body.append(dialog);
    dialog.showModal();
    return dialog;
}

export function openHelp(root) {
    const dialog = openDialog('am2-help', t('setup.help'));
    const actions = [
        ['setup.support', 'comment-dots', async () => (await import('./source-support.js')).openSupport()],
        ['setup.guide', 'compass', () => openSetup('manual')],
        ['setup.switch', 'layer-group', () => openSetup('edition')],
        ['setup.assistantHelp', 'wand-magic-sparkles', () => openSetup('assistant')],
        ['actions.tutorial', 'book-open', () => root.querySelector('#amily2_open_tutorial').click()],
    ];
    for (const [key, icon, run] of actions) {
        const button = document.createElement('button');
        button.type = 'button';
        button.innerHTML = `<i class="fa-solid fa-${icon}"></i>${t(key)}<i class="fa-solid fa-chevron-right"></i>`;
        button.onclick = () => { dialog.close(); run(); };
        dialog.querySelector('section').append(button);
    }
}

export function openSetup(source) {
    if (!pluginAuthStatus.authorized || document.getElementById('am2-setup')) return;
    const settings = extension_settings[extensionName];
    const switching = source === 'edition';
    const currentEdition = isLite ? 'lite' : 'classic';
    const dialog = openDialog('am2-setup', t(switching ? 'setup.switch' : 'setup.guide'));
    if (source === 'first') {
        dismissInitialLocaleChoice(settings);
        settings.amilySetupDone = true;
        void saveSettings();
    }
    const body = dialog.querySelector('section');
    const steps = ['startMode', 'choice', 'connections', 'confirm', 'assistantApi'];
    const modes = switching ? ['lite', 'classic'] : ['lite', 'classic', 'assistant'];
    const canUseSuper = hasSuperMemoryAccess();
    const tablePlan = () => settings.filling_mode === 'secondary-api' ? 'tableSecondary'
        : settings.filling_mode === 'optimized' && edition() === 'classic' ? 'tableOptimized' : 'tablePlan';
    const fresh = firstInstallation && source === 'first';
    const vector = getVectorSettings();
    const offerRerank = !vector.retrieval.enabled || vector.rerank.enabled;
    const location = settings.historiographyStorageMode === 'worldbook' ? settings.lorebookTarget : settings.historiographyStorageMode;
    const enabled = [settings.historiographySmallAutoEnable && t('setup.currentSummary', { every: settings.historiographySmallTriggerThreshold }),
        settings.table_system_enabled && settings.table_injection_enabled && t('nav.tables'),
        settings.plotOpt_enabled && t('nav.memoryManager'), vector.retrieval.enabled && t('nav.vector'),
        vector.rerank.enabled && t('setup.rerank'), settings.super_memory_enabled && t('nav.superMemory')].filter(Boolean);
    const current = t(enabled.length ? 'setup.currentOn' : 'setup.currentOff', { items: enabled.join(' · ') })
        + ' ' + t('setup.currentLocation', { place: t('setup.place.' + location) });
    const choices = [
        ['summary', 'setup.auto', 'summaryPlan'], ['tables', 'nav.tables', 'tablePlan'],
        ['memory', 'nav.memoryManager', 'managePlan'], ['vector', 'nav.vector', 'vectorPlan'],
        ['super', 'nav.superMemory', canUseSuper ? 'superPlan' : 'typeOne'],
        ['rerank', 'setup.rerank', 'rerankPlan'],
    ];
    body.innerHTML = `<div class="am2-steps"></div>
        <div class="am2-step">
            ${modes.map(id => `<label class="am2-choice"><input type="radio" name="edition" value="${id}"><span>${t('setup.' + id)}<small>${t('setup.' + id + 'Info')}</small></span></label>`).join('')}
            <label class="am2-language">${t('settings.language.label')}<select name="locale"></select></label>
            <small>${t(switching ? 'setup.keepEdition' : 'setup.remember')}</small>
        </div>
        <div class="am2-step" hidden>
            <div class="am2-presets">
                <label class="am2-choice"><input type="radio" name="preset" value="default"><span>${t('setup.recommended')}<small>${t('setup.pickInfo')}</small></span></label>
                <label class="am2-choice"><input type="radio" name="preset" value="keep"><span>${t('setup.keep')}<small>${t('setup.keepInfo')}</small><small class="am2-current"></small></span></label>
            </div><div class="am2-features">
                ${choices.map(([id, key, note]) => `<label class="am2-choice"><input type="checkbox" name="${id}"><span>${t(key)}<small>${t('setup.' + note)}</small></span></label>`).join('')}
                <label class="am2-inline" hidden><input type="checkbox" name="tableExtra">${t('setup.tableExtra')}</label>
                <label class="am2-inline" hidden><input type="checkbox" name="indexSummary">${t('setup.indexSummary')}</label>
                <label class="am2-destination">${t('setup.summaryLocation')}<select name="destination"></select><small></small></label>
            </div>
        </div>
        <div class="am2-step" hidden><div class="am2-assigned"></div></div>
        <div class="am2-step" hidden><ul></ul><small></small></div>
        <div class="am2-error" role="alert"></div>
        <footer><button class="am2-skip">${t(source === 'first' ? 'setup.skip' : 'setup.close')}</button><button class="am2-prev">${t('setup.back')}</button><button class="am2-primary"></button></footer>`;
    const input = name => body.querySelector(`[name="${name}"]`);
    const assisted = () => body.querySelector('[name="edition"]:checked').value === 'assistant';
    const edition = () => body.querySelector('[name="edition"]:checked').value === 'classic' ? 'classic' : 'lite';
    const pages = body.querySelectorAll('.am2-step');
    const next = body.querySelector('.am2-primary');
    const previous = body.querySelector('.am2-prev');
    const errorBox = body.querySelector('[role="alert"]');
    dialog.append(errorBox, body.querySelector('footer'));
    body.addEventListener('input', () => { errorBox.textContent = ''; });
    const locale = input('locale');
    const presets = body.querySelector('.am2-presets');
    presets.querySelector('.am2-current').textContent = current;
    presets.querySelector(fresh ? '[value=default]' : '[value=keep]').checked = true;
    const keep = () => !assisted() && presets.querySelector('[value=keep]').checked;
    const assigned = pages[2].querySelector('.am2-assigned');
    const helper = switching ? null : createSetupAssistant(settings, canUseSuper);
    const connections = helper && createConnectionPlan(assigned, settings, helper.assistant);
    if (helper) {
        body.append(helper.page);
        pages[1].prepend(helper.introduction);
    }
    body.querySelector(`[name="edition"][value="${source === 'assistant' ? 'assistant' : currentEdition}"]`).checked = true;
    for (const option of getLocaleOptions()) locale.add(new Option(option.label, option.value));
    locale.value = firstInstallation && source === 'first' && getLocale() !== 'en-US' ? 'zh-CN-plain' : getLocale();
    body.querySelector('.am2-language').hidden = switching;
    input('summary').checked = true;
    input('tables').checked = true;
    const destination = input('destination');
    for (const id of ['chat', 'scoped-worldbook', 'character_main', 'dedicated']) {
        const label = t('setup.place.' + id);
        destination.add(new Option(id === location ? t('setup.currentChoice', { label }) : label, id));
    }
    destination.value = fresh ? 'chat' : location;
    input('summary').parentElement.after(destination.parentElement);
    input('tables').parentElement.after(input('tableExtra').parentElement);
    input('vector').parentElement.after(input('rerank').parentElement, input('indexSummary').parentElement);
    input('rerank').checked = offerRerank;
    input('indexSummary').checked = fresh || settings.historiographyIngestToRag;
    const updateFeatures = () => {
        body.querySelector('.am2-features').hidden = keep();
        destination.parentElement.hidden = !input('summary').checked;
        destination.nextElementSibling.textContent = t('setup.placeInfo.' + destination.value)
            + (destination.value !== location && !fresh ? ' ' + t('setup.noMove') : '');
        input('tableExtra').parentElement.hidden = assisted() || !input('tables').checked || settings.filling_mode === 'secondary-api';
        input('rerank').parentElement.hidden = !input('vector').checked;
        input('indexSummary').parentElement.hidden = !input('vector').checked || !input('summary').checked || destination.value === 'scoped-worldbook';
    };
    pages[1].addEventListener('change', updateFeatures);
    input('super').disabled = !canUseSuper;
    input('super').onchange = () => { if (input('super').checked) input('tables').checked = true; };
    input('tables').onchange = () => { if (!input('tables').checked) input('super').checked = false; };
    const selected = id => !switching && !keep() && !input(id).parentElement.hidden && input(id).checked;
    const summaryPlan = () => assisted() ? t('setup.aiSummary', helper.plan) : t('setup.summaryPlan');
    const closeButton = dialog.querySelector('header button');
    const skip = dialog.querySelector('.am2-skip');
    skip.onclick = () => dialog.close();
    dialog.oncancel = event => { if (closeButton.disabled) event.preventDefault(); };
    dialog.addEventListener('close', () => {
        connections?.dispose();
        helper?.assistant.dispose();
    });
    async function askAssistant(useDefault) {
        errorBox.textContent = '';
        dialog.focus({ preventScroll: true });
        previous.disabled = next.disabled = helper.preference.disabled = true;
        helper.page.querySelector('[name=goal]').disabled = true;
        try {
            const features = await helper.recommend(locale.value, useDefault);
            if (!dialog.open) return;
            if (!features) {
                helper.page.querySelector('[role=status]').scrollIntoView({ block: 'nearest' });
                return;
            }
            for (const [id] of choices) input(id).checked = features.includes(id);
            if (input('super').checked) input('tables').checked = true;
            if (input('rerank').checked) input('vector').checked = true;
            if (input('vector').checked && offerRerank) input('rerank').checked = true;
            show(1);
        } catch {
            errorBox.textContent = t('setup.planFailed');
            helper.preference.scrollIntoView({ block: 'nearest' });
        } finally {
            previous.disabled = next.disabled = helper.preference.disabled = false;
            helper.page.querySelector('[name=goal]').disabled = false;
        }
    }
    function show(step) {
        errorBox.textContent = '';
        const ai = assisted();
        pages.forEach((page, i) => { page.hidden = step !== i; });
        if (helper) {
            if (ai && !helper.page.isConnected) body.append(helper.page);
            if (!ai) helper.page.remove();
            helper.page.hidden = step !== 4;
            helper.introduction.hidden = !ai;
        }
        const route = ai ? [0, 4, 1, 2, 3] : [0, 1, 2, 3];
        const progress = body.querySelector('.am2-steps');
        progress.textContent = switching ? t('setup.edition') : `${route.indexOf(step) + 1} / ${route.length}　${t('setup.' + steps[step])}`;
        previous.hidden = !step;
        const reload = edition() !== currentEdition || (!switching && !keep());
        const action = step === 4 ? 'setup.connectAssistant' : ai && step === 2 ? 'setup.verify'
            : step === 3 || switching ? (reload ? 'setup.apply' : 'setup.finish') : 'setup.next';
        next.textContent = t(action);
        if (step === 1) {
            presets.hidden = ai;
            choices[1][2] = tablePlan();
            input('tables').parentElement.querySelector('small').textContent = t('setup.' + choices[1][2]);
            input('summary').parentElement.querySelector('small').textContent = summaryPlan();
            input('vector').parentElement.querySelector('small').textContent = t(ai ? 'setup.vectorAuto' : 'setup.vectorPlan');
            updateFeatures();
        }
        if (step === 2) connections.configure(selected, ai);
        if (step === 3) {
            const lines = [t('setup.' + edition()) + ' · ' + locale.selectedOptions[0].textContent];
            if (keep()) lines.push(t('setup.keepInfo'), current);
            if (ai) lines.push(...helper.assistant.describe());
            for (const [id, key, note] of choices) {
                if (!selected(id) || ['memory', 'vector', 'rerank'].includes(id)) continue;
                lines.push(t(key) + '　' + (id === 'summary' ? summaryPlan() : t('setup.' + note)));
            }
            if (selected('summary')) lines.push(t('setup.currentLocation', { place: t('setup.place.' + destination.value) }));
            if (selected('indexSummary')) lines.push(t('setup.indexSummary'));
            if (!keep()) lines.push(...connections.describe());
            pages[3].querySelector('ul').replaceChildren(...lines.map(text => {
                const item = document.createElement('li');
                item.textContent = text;
                return item;
            }));
            pages[3].querySelector('small').textContent = reload ? t('setup.refreshInfo') : '';
        }
        previous.onclick = () => show(step === 3 && keep() ? 1 : route[route.indexOf(step) - 1]);
        next.onclick = async () => {
            errorBox.textContent = '';
            if (!switching && step === 0) return show(assisted() ? 4 : 1);
            if (step === 4) return askAssistant(false);
            if (step === 1) {
                if (keep()) return show(3);
                if (!choices.some(([id]) => selected(id))) {
                    errorBox.textContent = t(ai ? 'setup.chooseFeature' : 'setup.chooseOne');
                    return;
                }
                return show(2);
            }
            if (step === 2) {
                if (assigned.querySelector('fieldset:disabled')) {
                    errorBox.textContent = t('setup.pending');
                    return;
                }
                dialog.focus({ preventScroll: true });
                previous.disabled = next.disabled = assigned.inert = true;
                if (ai) next.textContent = t('setup.pending');
                try {
                    if (!await connections.verify(ai)) return;
                } finally {
                    previous.disabled = next.disabled = assigned.inert = false;
                    next.textContent = t(action);
                }
                if (dialog.open) show(3);
                return;
            }
            if (!pluginAuthStatus.authorized || (selected('super') && !hasSuperMemoryAccess())) {
                errorBox.textContent = t('setup.changed');
                return;
            }
            dialog.focus({ preventScroll: true });
            const controls = [next, previous, skip, closeButton];
            controls.forEach(button => { button.disabled = true; });
            next.textContent = t('setup.saving');
            try {
                if (ai) settings.amilyAssistantProfile = (await helper.assistant.save()).get('assistant');
                if (!switching && !keep()) await connections.save();
                const worldbook = ['character_main', 'dedicated'].includes(destination.value);
                if (selected('summary')) Object.assign(settings, {
                    ngmsEnabled: true, historiographySmallAutoEnable: true, historiographyWriteToLorebook: true,
                    historiographyStorageMode: worldbook ? 'worldbook' : destination.value,
                    lorebookTarget: worldbook ? destination.value : settings.lorebookTarget,
                    historiographySmallTriggerThreshold: ai ? helper.plan.every : 30,
                    historiographyRetentionCount: ai ? helper.plan.keep : 5,
                    historiographyRefineReminderBlocks: ai ? helper.plan.merge : 40,
                });
                if (selected('tables')) Object.assign(settings, { table_system_enabled: true, table_injection_enabled: true });
                if (selected('memory')) settings.plotOpt_enabled = true;
                if (selected('super')) settings.super_memory_enabled = true;
                if (selected('vector')) {
                    vector.retrieval.enabled = true;
                    vector.rerank.enabled = selected('rerank');
                    if (!input('indexSummary').parentElement.hidden) settings.historiographyIngestToRag = input('indexSummary').checked;
                }
                settings.amilyEdition = edition();
                settings.amilySetupDone = true;
                if (!switching) applyLocalePreference(settings, locale.value);
                let saved = false;
                const confirmSave = () => { saved = true; };
                eventSource.on(event_types.SETTINGS_UPDATED, confirmSave);
                try {
                    await saveSettings();
                } finally {
                    eventSource.removeListener(event_types.SETTINGS_UPDATED, confirmSave);
                }
                if (!saved) {
                    errorBox.textContent = t('setup.saveFailed');
                    return;
                }
                dialog.close();
                if (reload) window.location.reload();
            } catch {
                errorBox.textContent = t('setup.saveConnectionFailed');
            } finally {
                controls.forEach(button => { button.disabled = false; });
                next.textContent = t(action);
            }
        };
        body.scrollTop = 0;
    }
    if (helper) helper.preference.onclick = () => askAssistant(true);
    body.querySelectorAll('[name="edition"]').forEach(radio => {
        radio.onchange = () => {
            for (const [id] of choices) input(id).checked = ['summary', 'tables'].includes(id);
            input('rerank').checked = offerRerank;
            show(0);
        };
    });
    show(source === 'assistant' ? 4 : 0);
}
