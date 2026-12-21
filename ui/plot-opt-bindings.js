/**
 * plot-opt-bindings.js — 剧情优化 + JQYH 面板的所有 UI 事件绑定
 *
 * 从 bindings.js 中拆分而来，由 PlotOptModule.mount() 调用入口函数
 * initializePlotOptimizationBindings()。
 */

import { extension_settings, getContext } from "/scripts/extensions.js";
import { characters, this_chid, getRequestHeaders, saveSettingsDebounced, eventSource, event_types } from "/script.js";
import { defaultSettings, extensionName } from "../utils/settings.js";
import { testConcurrentApiConnection, fetchConcurrentModels } from '../core/api/ConcurrentApi.js';
import { safeLorebooks } from "../core/tavernhelper-compatibility.js";
import { isMemoryEntryChecked, readMemoryWorldbookEntries, resolveMemoryWorldbookSelection } from '../core/lore.js';
import { SCOPED_WORLDBOOK_MODE, isScopedWorldbookName } from '../core/historiography/scoped-worldbook.js';
import { summaryWorldbookLinker } from '../core/historiography/summary-worldbook-link-runtime.js';
import { createDrawer } from '../ui/drawer.js';
import { pluginAuthStatus } from "../utils/auth.js";
import { configManager } from '../utils/config/ConfigManager.js';
import { SENSITIVE_KEYS } from '../utils/config/sensitive-keys.js';
import { showHtmlModal } from './page-window.js';
import { escapeHTML as escapeHtml } from '../utils/utils.js';
import { SLOTS } from '../utils/config/ApiProfileManager.js';
import { clearSecretInput, markSecretInputStored, readSecretInputUpdate } from './secret-input.js';
import {
    listCustomBlocks,
    getCustomBlock,
    addCustomBlock,
    updateCustomBlock,
    deleteCustomBlock,
    syncCustomBlocksFromSettings,
} from '../core/memory-blocks/index.js';
import { watchProfileSliderGuard } from './profile-slider-guard.js';
import { prepareMemoryPromptPresetChoices } from '../utils/memory-prompt-presets.js';
import { applyTranslations, subscribeLocaleChange, t } from '../utils/i18n/index.js';
import { getMemoryBlockInjectionStatus } from '../core/memory-blocks/injection.js';

// Keep translation metadata on text nodes, never on editable controls or their parents.
function opt_memoryText(key, params) {
    const metadata = params ? ` data-memory-ui-params="${escapeHtml(JSON.stringify(params))}"` : '';
    return `<span data-amily-i18n="${key}"${metadata}>${escapeHtml(t(key, params))}</span>`;
}

function opt_setMemoryText(target, key, params) {
    target.attr('data-amily-i18n', key);
    if (params) target.attr('data-memory-ui-params', JSON.stringify(params));
    else target.removeAttr('data-memory-ui-params');
    target.text(t(key, params));
}

function opt_refreshMemoryText(root) {
    applyTranslations(root);
    for (const node of root.querySelectorAll('[data-memory-ui-params]')) {
        node.textContent = t(node.getAttribute('data-amily-i18n'), JSON.parse(node.getAttribute('data-memory-ui-params')));
    }
    for (const attribute of ['title', 'placeholder']) {
        for (const node of root.querySelectorAll(`[data-memory-ui-${attribute}-params]`)) {
            node.setAttribute(attribute, t(node.getAttribute(`data-amily-i18n-${attribute}`), JSON.parse(node.getAttribute(`data-memory-ui-${attribute}-params`))));
        }
    }
}

function opt_renderMemoryBlockStatus(status = getMemoryBlockInjectionStatus()) {
    const target = $('#amily2_opt_memory_block_runtime_status');
    const key = status.state === 'installed' ? 'memoryUi.combatInstalled'
        : status.state === 'building' ? 'memoryUi.combatBuilding'
        : status.state === 'error' ? (status.reason === 'install-failed' ? 'memoryUi.combatInstallFailed' : 'memoryUi.combatClearFailed')
        : status.reason === 'empty' ? 'memoryUi.combatEmpty' : 'memoryUi.combatIdle';
    opt_setMemoryText(target, key, { count: status.contentLength });
}

function opt_handleMemoryBlockStatus(event) {
    opt_renderMemoryBlockStatus(event.detail);
}

let unsubscribeMemoryLocale = () => {};
function opt_bindMemoryLocale(panel) {
    unsubscribeMemoryLocale();
    opt_refreshMemoryText(panel[0]);
    opt_renderMemoryBlockStatus();
    unsubscribeMemoryLocale = subscribeLocaleChange(() => {
        if (!panel[0].isConnected) return;
        opt_refreshMemoryText(panel[0]);
        opt_renderMemoryBlockStatus();
    });
    document.removeEventListener('amily2-memory-block-injection-status', opt_handleMemoryBlockStatus);
    document.addEventListener('amily2-memory-block-injection-status', opt_handleMemoryBlockStatus);
}

// ========== Prompt Cache (module-level state) ==========

const promptCache = {
    main: '',
    system: '',
    final_system: ''
};

// ========== 导出函数 ==========

export function opt_saveAllSettings() {
    const panel = $('#amily2_plot_optimization_panel');
    if (panel.length === 0) return;

    console.log(`[${extensionName}] 手动触发所有剧情优化设置的保存...`);
    panel.find('input[type="checkbox"], input[type="radio"], input[type="text"], input[type="password"], textarea, select')
        .not('#amily2_opt_worldbook_checkbox_list input').trigger('change.amily2_opt');

    panel.find('input[type="range"]').trigger('change.amily2_opt');

    opt_saveEnabledEntries();

    toastr.info(t('memoryUi.settingsSaved'));
}


function opt_toCamelCase(str) {
    return str.replace(/[-_]([a-z])/g, (g) => g[1].toUpperCase());
}

function opt_updateWorldbookSourceVisibility(panel, source) {
    const manualSelectionWrapper = panel.find('#amily2_opt_worldbook_select_wrapper');
    if (source === 'manual') {
        manualSelectionWrapper.show();
        const selectBox = manualSelectionWrapper.find('#amily2_opt_selected_worldbooks');
        selectBox.css({
            'height': 'auto',
            'background-color': 'var(--bg1)',
            'appearance': 'none',
            '-webkit-appearance': 'none'
        });
    } else {
        manualSelectionWrapper.hide();
    }
}


const opt_characterSpecificSettings = [
    'plotOpt_worldbookSource',
    'plotOpt_selectedWorldbooks',
    'plotOpt_autoSelectWorldbooks',
    'plotOpt_enabledWorldbookEntries'
];


async function opt_saveSetting(key, value) {
    if (opt_characterSpecificSettings.includes(key)) {
        try {
            return await summaryWorldbookLinker.savePreference(getContext(), key, value);
        } catch (error) {
            console.error(`[${extensionName}] 保存角色数据失败:`, error);
            toastr.error(t('memoryUi.characterSaveFailed'));
        }
    } else if (SENSITIVE_KEYS.has(key)) {
        // 敏感字段（API Key）经 configManager 写入 localStorage
        configManager.set(key, value);
    } else {
        if (!extension_settings[extensionName]) {
            extension_settings[extensionName] = {};
        }
        extension_settings[extensionName][key] = value;
        saveSettingsDebounced();
    }
}


function opt_getMergedSettings() {
    const character = characters[this_chid];
    const globalSettings = extension_settings[extensionName] || defaultSettings;
    const characterSettings = character?.data?.extensions?.[extensionName] || {};

    return { ...globalSettings, ...characterSettings };
}

function bindInputLikeSave(element, handler) {
    if (!element) return;
    element.oninput = handler;
    element.onchange = handler;
}

function syncModelMirror(inputElement, selectElement) {
    if (!inputElement || !selectElement) return;
    const value = inputElement.value || '';
    if (!value) return;

    let option = Array.from(selectElement.options || []).find(item => item.value === value);
    if (!option) {
        option = new Option(value, value, true, true);
        selectElement.add(option);
    }
    selectElement.value = value;
}



function opt_bindSlider(panel, sliderId, displayId) {
    const slider = panel.find(sliderId);
    const display = panel.find(displayId);

    display.text(slider.val());

    slider.on('input', function() {
        display.text($(this).val());
    });
}

let worldbookListLoadVersion = 0;
let worldbookEntryLoadVersion = 0;
let currentWorldbookEntryView = null;
const worldbookRowOwners = new WeakMap();

function opt_worldbookPickerRows({ bookNames, selectedBooks, summaryBookName, missingSummaryBookName, summaryUnavailable }) {
    const selected = new Set(selectedBooks);
    const names = new Set([...bookNames, ...selectedBooks.filter(name => isScopedWorldbookName(name) || name === missingSummaryBookName)]);
    const rows = [];
    for (const name of names) {
        const aliasOnly = isScopedWorldbookName(name);
        const followsChat = name === summaryBookName && !summaryUnavailable && bookNames.includes(name);
        const removeOnly = name === missingSummaryBookName || (aliasOnly && !followsChat);
        const isChecked = selected.has(name);
        if (removeOnly && !isChecked) continue;
        rows.push({ name, aliasOnly, followsChat, removeOnly, isChecked });
    }
    return rows;
}

async function opt_loadWorldbooks(panel) {
    const version = ++worldbookListLoadVersion;
    const container = panel.find('#amily2_opt_worldbook_checkbox_list');
    const linkControls = panel.find('#amily2_opt_summary_worldbook_link_controls');
    const linkButton = panel.find('#amily2_opt_link_summary_worldbook');
    const context = getContext();
    const avatar = context?.characters?.[context.characterId]?.avatar;
    const settings = opt_getMergedSettings();
    linkControls.prop('hidden', settings.historiographyStorageMode !== SCOPED_WORLDBOOK_MODE
        || context?.groupId != null || !context?.characters?.[context?.characterId]);
    linkButton.prop('disabled', true);
    container.empty();

    // 移除旧的搜索框以防重复
    panel.find('#amily2_opt_worldbook_search').remove();
    const searchBox = $(`<input type="text" id="amily2_opt_worldbook_search" class="text_pole" data-amily-i18n-placeholder="memoryUi.searchBooks" placeholder="${escapeHtml(t('memoryUi.searchBooks'))}" style="width: 100%; margin-bottom: 10px;">`);
    container.before(searchBox);

    searchBox.on('input', function() {
        const searchTerm = $(this).val().toLowerCase();
        container.find('.amily2_opt_worldbook_list_item').each(function() {
            const bookName = $(this).find('label').text().toLowerCase();
            if (bookName.includes(searchTerm)) {
                $(this).show();
            } else {
                $(this).hide();
            }
        });
    });

    try {
        const names = await safeLorebooks();
        const selection = await resolveMemoryWorldbookSelection(
            context, settings.plotOpt_selectedWorldbooks, names || [],
        );
        if (version !== worldbookListLoadVersion) return false;
        const { bookNames, summaryBookName, summaryUnavailable } = selection;
        linkButton.prop('disabled', summaryUnavailable || !summaryBookName || !bookNames.includes(summaryBookName));
        const rows = opt_worldbookPickerRows(selection);
        if (!rows.length) {
            container.html(`<p class="notes">${opt_memoryText('memoryUi.noBooks')}</p>`);
            return true;
        }

        rows.forEach(({ name, aliasOnly, followsChat, removeOnly, isChecked }) => {
            const bookId = `amily2-opt-wb-check-${name.replace(/[^a-zA-Z0-9]/g, '-')}`;

            // Auto Select Logic
            const autoId = `amily2-opt-wb-auto-${name.replace(/[^a-zA-Z0-9]/g, '-')}`;
            const isAuto = (settings.plotOpt_autoSelectWorldbooks || []).includes(name);

            const item = $(`
                <div class="amily2_opt_worldbook_list_item" style="display: flex; align-items: center; justify-content: space-between; padding-right: 5px;">
                    <div style="display: flex; align-items: center;">
                        <input type="checkbox" id="${escapeHtml(bookId)}" value="${escapeHtml(name)}" ${isChecked ? 'checked' : ''} ${removeOnly ? 'data-remove-only' : ''} style="margin-right: 5px;">
                        <label for="${escapeHtml(bookId)}" style="margin-bottom: 0;">${escapeHtml(name)}</label>
                    </div>
                     ${followsChat ? `<small class="notes">${opt_memoryText('memoryUi.scopedSummarySource')}</small>` : ''}
                     ${removeOnly ? `<small class="notes">${opt_memoryText('memoryUi.unavailableScopedBookSelection')}</small>` : ''}
                     ${aliasOnly || removeOnly ? '' : `<div style="display: flex; align-items: center;" data-amily-i18n-title="memoryUi.autoSelectTip" title="${escapeHtml(t('memoryUi.autoSelectTip'))}">
                        <input type="checkbox" class="amily2_opt_wb_auto_check" id="${escapeHtml(autoId)}" data-book="${escapeHtml(name)}" ${isAuto ? 'checked' : ''} style="margin-right: 5px;">
                        <label for="${escapeHtml(autoId)}" style="margin-bottom: 0; font-size: 0.9em; opacity: 0.8; cursor: pointer;">${opt_memoryText('memoryUi.selectAll')}</label>
                     </div>`}
                </div>
            `);
            worldbookRowOwners.set(item[0], avatar);
            container.append(item);
        });
    } catch (error) {
        if (version !== worldbookListLoadVersion) return false;
        console.error(`[${extensionName}] 加载世界书失败:`, error);
        container.html(`<p class="notes" style="color:red;">${opt_memoryText('memoryUi.booksFailed')}</p>`);
        toastr.error(t('memoryUi.booksFailedToast'));
    }
    return true;
}

function opt_beginWorldbookEntryLoad(panel) {
    currentWorldbookEntryView = null;
    panel.find('#amily2_opt_worldbook_entry_select_all, #amily2_opt_worldbook_entry_deselect_all').prop('disabled', true);
    const container = panel.find('#amily2_opt_worldbook_entry_list_container');
    const countDisplay = panel.find('#amily2_opt_worldbook_entry_count');
    container.html(`<p>${opt_memoryText('memoryUi.loadingEntries')}</p>`);
    countDisplay.removeAttr('data-amily-i18n data-memory-ui-params').text('');
    panel.find('#amily2_opt_worldbook_entry_search').remove();
    return ++worldbookEntryLoadVersion;
}

async function opt_loadWorldbookEntries(panel, version = opt_beginWorldbookEntryLoad(panel)) {
    const container = panel.find('#amily2_opt_worldbook_entry_list_container');
    const countDisplay = panel.find('#amily2_opt_worldbook_entry_count');
    const searchBox = $(`<input type="text" id="amily2_opt_worldbook_entry_search" class="text_pole" data-amily-i18n-placeholder="memoryUi.searchEntries" placeholder="${escapeHtml(t('memoryUi.searchEntries'))}" style="width: 100%; margin-bottom: 10px;">`);
    container.before(searchBox);

    searchBox.on('input', function() {
        const searchTerm = $(this).val().toLowerCase();
        let visibleCount = 0;
        container.find('.amily2_opt_worldbook_entry_item').each(function() {
            const entryName = $(this).find('label, .amily2-opt-entry-name').text().toLowerCase();
            if (entryName.includes(searchTerm)) {
                $(this).show();
                visibleCount++;
            } else {
                $(this).hide();
            }
        });
        const totalEntries = container.find('.amily2_opt_worldbook_entry_item').length;
        opt_setMemoryText(countDisplay, 'memoryUi.entryCount', { visible: visibleCount, total: totalEntries });
    });

    const settings = opt_getMergedSettings();
    const currentSource = settings.plotOpt_worldbookSource || 'character';
    const context = getContext();
    const avatar = context?.characters?.[context.characterId]?.avatar;
    if (currentSource !== 'manual' && this_chid === -1 && context?.groupId == null) {
        container.html(`<p class="notes">${opt_memoryText('memoryUi.noCharacter')}</p>`);
        return;
    }

    try {
        const read = await readMemoryWorldbookEntries(context, {
            source: currentSource, selectedBooks: settings.plotOpt_selectedWorldbooks,
        });
        const isCurrent = () => {
            const live = getContext();
            return version === worldbookEntryLoadVersion && avatar === live?.characters?.[live.characterId]?.avatar
                && read?.isCurrent();
        };
        if (!isCurrent()) return;
        if (!read.hasBooks) {
            container.html(`<p class="notes">${opt_memoryText('memoryUi.chooseBooksHelp')}</p>`);
            return;
        }

        // 根据用户要求，只显示默认启用的条目
        const enabledOnlyEntries = read.entries.filter(entry => entry.enabled);
        const enabledEntries = settings.plotOpt_enabledWorldbookEntries || {};

        container.empty();
        const { scopedBook } = read;
        if (scopedBook) {
            const key = scopedBook.unavailable ? 'memoryUi.scopedSummaryUnavailable'
                : scopedBook.count ? 'memoryUi.scopedSummaryReady' : 'memoryUi.scopedSummaryEmpty';
            container.append(`<p class="notes">${opt_memoryText(key, { name: scopedBook.name, count: scopedBook.count })}</p>`);
        }

        const totalEntries = enabledOnlyEntries.length;

        if (totalEntries === 0) {
            if (!scopedBook) container.html(`<p class="notes">${opt_memoryText('memoryUi.noEntries')}</p>`);
            opt_setMemoryText(countDisplay, 'memoryUi.zeroEntries');
            return;
        }

        enabledOnlyEntries.sort((a, b) => (a.comment || '').localeCompare(b.comment || '')).forEach(entry => {
            const label = entry.comment ? escapeHtml(entry.comment) : opt_memoryText('memoryUi.untitledEntry');
            if (entry.scopedSummary) {
                container.append(`<div class="amily2_opt_worldbook_entry_item"><span class="amily2-opt-entry-name">${label}</span></div>`);
                return;
            }
            const entryId = `amily2-opt-entry-${entry.bookName.replace(/[^a-zA-Z0-9]/g, '-')}-${entry.uid}`;

            const isAuto = (settings.plotOpt_autoSelectWorldbooks || []).includes(entry.bookName);
            // If auto is enabled, the entry is forced enabled in logic, so show checked and disabled
            const isChecked = isAuto || isMemoryEntryChecked(entry, enabledEntries, true);
            const isDisabled = isAuto;

            const item = $(`
                <div class="amily2_opt_worldbook_entry_item" style="display: flex; align-items: center;">
                    <input type="checkbox" id="${escapeHtml(entryId)}" data-book="${escapeHtml(entry.bookName)}" data-uid="${escapeHtml(String(entry.uid))}" ${isChecked ? 'checked' : ''} ${isDisabled ? 'disabled' : ''} style="margin-right: 5px;">
                     <label for="${escapeHtml(entryId)}" data-amily-i18n-title="memoryUi.entryTip" data-memory-ui-title-params="${escapeHtml(JSON.stringify({ name: entry.bookName, uid: entry.uid }))}" title="${escapeHtml(t('memoryUi.entryTip', { name: entry.bookName, uid: entry.uid }))}" style="margin-bottom: 0; ${isDisabled ? 'opacity:0.7;' : ''}">${label} ${isAuto ? `<span style="font-size:0.8em; opacity:0.6;">${opt_memoryText('memoryUi.autoSelected')}</span>` : ''}</label>
                </div>
            `);
            container.append(item);
        });

        opt_setMemoryText(countDisplay, 'memoryUi.entryCount', { visible: totalEntries, total: totalEntries });
        if (avatar && container.find('input[type="checkbox"]').length) {
            currentWorldbookEntryView = isCurrent;
            panel.find('#amily2_opt_worldbook_entry_select_all, #amily2_opt_worldbook_entry_deselect_all').prop('disabled', false);
        }

    } catch (error) {
        if (version !== worldbookEntryLoadVersion) return;
        console.error(`[${extensionName}] 加载世界书条目失败:`, error);
        container.html(`<p class="notes" style="color:red;">${opt_memoryText('memoryUi.entriesFailed')}</p>`);
    }
}

async function opt_refreshWorldbooks(panel) {
    const version = opt_beginWorldbookEntryLoad(panel);
    if (await opt_loadWorldbooks(panel) && version === worldbookEntryLoadVersion) {
        await opt_loadWorldbookEntries(panel, version);
    }
}


function opt_saveEnabledEntries(checkAll) {
    if (!currentWorldbookEntryView?.()) return;
    const panel = $('#amily2_plot_optimization_panel');
    const settings = opt_getMergedSettings();
    const scoped = extension_settings[extensionName]?.historiographyStorageMode === SCOPED_WORLDBOOK_MODE;
    // Filtering a legacy summary from the current view must not erase its stored selection.
    const previous = scoped ? structuredClone(settings.plotOpt_enabledWorldbookEntries || {}) : {};
    const enabledEntries = new Map(Object.entries(previous));
    const selectedBooks = !scoped && settings.plotOpt_worldbookSource === 'manual'
        ? new Set(settings.plotOpt_selectedWorldbooks || []) : null;

    const checkboxes = panel.find('#amily2_opt_worldbook_entry_list_container input[type="checkbox"]');
    if (typeof checkAll === 'boolean') checkboxes.prop('checked', checkAll);
    const changesByBook = new Map();
    checkboxes.each(function() {
        const bookName = this.getAttribute('data-book');
        if (selectedBooks && !selectedBooks.has(bookName)) return;
        const uid = parseInt(this.getAttribute('data-uid'), 10);
        if (!changesByBook.has(bookName)) changesByBook.set(bookName, new Map());
        const changes = changesByBook.get(bookName);
        changes.set(String(uid), this.checked ? uid : null);
    });

    for (const [bookName, changes] of changesByBook) {
        const retained = (enabledEntries.get(bookName) || []).filter(uid => !changes.has(String(uid)));
        for (const uid of changes.values()) {
            if (uid !== null) retained.push(uid);
        }
        enabledEntries.set(bookName, retained);
    }

    opt_saveSetting('plotOpt_enabledWorldbookEntries', Object.fromEntries(enabledEntries));
}


function opt_loadPromptPresets(panel) {
    const presets = extension_settings[extensionName]?.promptPresets || [];
    const select = panel.find('#amily2_opt_prompt_preset_select');
    const settings = opt_getMergedSettings();
    const lastUsedPresetName = settings.plotOpt_lastUsedPresetName;

    const placeholder = new Option(t('memoryUi.choosePreset'), '');
    placeholder.setAttribute('data-amily-i18n', 'memoryUi.choosePreset');
    select.empty().append(placeholder);

    presets.forEach(preset => {
        const option = new Option(preset.name, preset.name);
        if (preset.name === lastUsedPresetName) {
            option.selected = true;
        }
        select.append(option);
    });
}


function opt_saveCurrentPromptsAsPreset(panel) {
    const selectedPresetName = panel.find('#amily2_opt_prompt_preset_select').val();
    let presetName;
    let isOverwriting = false;

    if (selectedPresetName) {
        if (confirm(t('memoryUi.overwriteConfirm', { name: selectedPresetName }))) {
            presetName = selectedPresetName;
            isOverwriting = true;
        } else {
            toastr.info(t('memoryUi.saveCancelled'));
            return;
        }
    } else {
        presetName = prompt(t('memoryUi.presetNamePrompt'));
        if (!presetName) {
            toastr.info(t('memoryUi.saveCancelled'));
            return;
        }
    }

    const presets = extension_settings[extensionName]?.promptPresets || [];
    const existingPresetIndex = presets.findIndex(p => p.name === presetName);

    // Ensure the cache is up-to-date before saving
    const currentEditorPromptKey = panel.find('#amily2_opt_prompt_selector').val();
    promptCache[currentEditorPromptKey] = panel.find('#amily2_opt_prompt_editor').val();

    const currentSettings = extension_settings[extensionName] || {};
    const newPresetData = {
        name: presetName,
        mainPrompt: promptCache.main,
        systemPrompt: promptCache.system,
        finalSystemDirective: promptCache.final_system,
        concurrentMainPrompt: currentSettings.plotOpt_concurrentMainPrompt || '',
        concurrentSystemPrompt: currentSettings.plotOpt_concurrentSystemPrompt || '',
        rateMain: parseFloat(panel.find('#amily2_opt_rate_main').val()),
        ratePersonal: parseFloat(panel.find('#amily2_opt_rate_personal').val()),
        rateErotic: parseFloat(panel.find('#amily2_opt_rate_erotic').val()),
        rateCuckold: parseFloat(panel.find('#amily2_opt_rate_cuckold').val())
    };

    if (existingPresetIndex !== -1) {
        presets[existingPresetIndex] = newPresetData;
        toastr.success(t('memoryUi.presetOverwritten', { name: escapeHtml(presetName) }));
    } else {
        presets.push(newPresetData);
        toastr.success(t('memoryUi.presetCreated', { name: escapeHtml(presetName) }));
    }
    opt_saveSetting('promptPresets', presets);

    opt_loadPromptPresets(panel);
    setTimeout(() => {
        panel.find('#amily2_opt_prompt_preset_select').val(presetName).trigger('change', { isAutomatic: false });
    }, 0);
}

function opt_deleteSelectedPreset(panel) {
    const select = panel.find('#amily2_opt_prompt_preset_select');
    const selectedName = select.val();

    if (!selectedName) {
        toastr.warning(t('memoryUi.noPreset'));
        return;
    }

    if (!confirm(t('memoryUi.deletePresetConfirm', { name: selectedName }))) {
        return;
    }

    const presets = extension_settings[extensionName]?.promptPresets || [];
    const indexToDelete = presets.findIndex(p => p.name === selectedName);

    if (indexToDelete > -1) {
        presets.splice(indexToDelete, 1);
        opt_saveSetting('promptPresets', presets);
        toastr.success(t('memoryUi.presetDeleted', { name: escapeHtml(selectedName) }));
    } else {
        toastr.error(t('memoryUi.presetDeleteMissing'));
    }

    opt_loadPromptPresets(panel);
    select.trigger('change');
}

function opt_exportPromptPresets() {
    const select = $('#amily2_opt_prompt_preset_select');
    const selectedName = select.val();

    if (!selectedName) {
        toastr.info(t('memoryUi.selectExportPreset'));
        return;
    }

    const presets = extension_settings[extensionName]?.promptPresets || [];
    const selectedPreset = presets.find(p => p.name === selectedName);

    if (!selectedPreset) {
        toastr.error(t('memoryUi.presetMissing'));
        return;
    }

    const dataToExport = [selectedPreset];
    const dataStr = JSON.stringify(dataToExport, null, 2);
    const blob = new Blob([dataStr], { type: 'application/json' });
    const url = URL.createObjectURL(blob);

    const a = document.createElement('a');
    a.href = url;
    a.download = `amily2_opt_preset_${selectedName.replace(/[^a-z0-9]/gi, '_')}.json`;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);

    toastr.success(t('memoryUi.presetExported', { name: escapeHtml(selectedName) }));
}


function opt_importPromptPresets(file, panel) {
    if (!file) return;

    const reader = new FileReader();
    reader.onload = function(e) {
        try {
            const importedPresets = JSON.parse(e.target.result);

            if (!Array.isArray(importedPresets)) {
                throw new Error(t('memoryUi.presetFormat'));
            }

            let currentPresets = extension_settings[extensionName]?.promptPresets || [];
            let importedCount = 0;
            let overwrittenCount = 0;

            importedPresets.forEach(preset => {
                if (preset && typeof preset.name === 'string' && preset.name.length > 0) {
                    const presetData = {
                        name: preset.name,
                        mainPrompt: preset.mainPrompt || '',
                        systemPrompt: preset.systemPrompt || '',
                        finalSystemDirective: preset.finalSystemDirective || '',
                        concurrentMainPrompt: preset.concurrentMainPrompt || '',
                        concurrentSystemPrompt: preset.concurrentSystemPrompt || '',
                        rateMain: preset.rateMain ?? 1.0,
                        ratePersonal: preset.ratePersonal ?? 1.0,
                        rateErotic: preset.rateErotic ?? 1.0,
                        rateCuckold: preset.rateCuckold ?? 1.0
                    };

                    const existingIndex = currentPresets.findIndex(p => p.name === preset.name);

                    if (existingIndex !== -1) {
                        currentPresets[existingIndex] = presetData;
                        overwrittenCount++;
                    } else {
                        currentPresets.push(presetData);
                        importedCount++;
                    }
                }
            });

            if (importedCount > 0 || overwrittenCount > 0) {
                const selectedPresetBeforeImport = panel.find('#amily2_opt_prompt_preset_select').val();

                opt_saveSetting('promptPresets', currentPresets);
                opt_loadPromptPresets(panel);
                panel.find('#amily2_opt_prompt_preset_select').val(selectedPresetBeforeImport);
                panel.find('#amily2_opt_prompt_preset_select').trigger('change');

                let messages = [];
                if (importedCount > 0) messages.push(t('memoryUi.presetsImported', { count: importedCount }));
                if (overwrittenCount > 0) messages.push(t('memoryUi.presetsOverwritten', { count: overwrittenCount }));
                toastr.success(messages.join(' '));
            } else {
                toastr.warning(t('memoryUi.noValidPresets'));
            }

        } catch (error) {
            console.error(`[${extensionName}] 导入预设失败:`, error);
            toastr.error(t('memoryUi.importFailed', { error: escapeHtml(error.message) }), t('memoryUi.error'));
        } finally {
            panel.find('#amily2_opt_preset_file_input').val('');
        }
    };
    reader.readAsText(file);
}

function opt_loadSettings(panel) {
    const settings = opt_getMergedSettings();

    panel.find('#amily2_opt_enabled').prop('checked', settings.plotOpt_enabled);

    // Handle table enabled setting which can be boolean (legacy) or string
    let tableEnabledValue = settings.plotOpt_tableEnabled;
    if (tableEnabledValue === true) {
        tableEnabledValue = 'main';
    } else if (tableEnabledValue === false || tableEnabledValue === undefined) {
        tableEnabledValue = 'disabled';
    }
    panel.find('#amily2_opt_table_enabled').val(tableEnabledValue);

    panel.find('#amily2_opt_ejs_enabled').prop('checked', settings.plotOpt_ejsEnabled);
    panel.find(`input[name="amily2_opt_worldbook_source"][value="${settings.plotOpt_worldbookSource || 'character'}"]`).prop('checked', true);
    panel.find('#amily2_opt_worldbook_enabled').prop('checked', settings.plotOpt_worldbookEnabled);
    panel.find('#amily2_opt_auto_link_summary_worldbook').prop('checked',
        extension_settings[extensionName]?.plotOpt_autoLinkSummaryWorldbook === true);
    panel.find('#amily2_opt_new_memory_logic_enabled').prop('checked', settings.plotOpt_newMemoryLogicEnabled);
    // T-013：top_p / presence / frequency 死配置移除（UI 控件早已不存在、请求路径从未消费；
    // 要调这些参数请用 API 连接配置的自定义参数）。存量旧值由 clearLegacyConfig 清理。
    const contextLimit = settings.plotOpt_contextLimit ?? settings.plotOpt_contextTurnCount ?? defaultSettings.plotOpt_contextLimit;
    panel.find('#amily2_opt_worldbook_char_limit').val(settings.plotOpt_worldbookCharLimit);
    panel.find('#amily2_opt_context_limit').val(contextLimit);

    panel.find('#amily2_opt_rate_main').val(settings.plotOpt_rateMain);
    panel.find('#amily2_opt_rate_personal').val(settings.plotOpt_ratePersonal);
    panel.find('#amily2_opt_rate_erotic').val(settings.plotOpt_rateErotic);
    panel.find('#amily2_opt_rate_cuckold').val(settings.plotOpt_rateCuckold);
    panel.find('#amily2_opt_combat_report_enabled')
        .prop('checked', settings.plotOpt_combatReportEnabled === true);

    opt_loadPromptPresets(panel);

    const lastUsedPresetName = settings.plotOpt_lastUsedPresetName;

    const initFunc = panel.data('initAmily2PromptEditor');
    if (initFunc) {
        initFunc();
    }

    // After loading presets and initializing the editor, trigger a "light" change event
    // to update UI elements like the delete button, without reloading all the data.
    if (lastUsedPresetName && panel.find('#amily2_opt_prompt_preset_select').val() === lastUsedPresetName) {
        setTimeout(() => {
            panel.find('#amily2_opt_prompt_preset_select').trigger('change', { isAutomatic: true, noLoad: true });
        }, 0);
    }

    opt_updateWorldbookSourceVisibility(panel, settings.plotOpt_worldbookSource || 'character');

    opt_bindSlider(panel, '#amily2_opt_top_p', '#amily2_opt_top_p_value');
    opt_bindSlider(panel, '#amily2_opt_presence_penalty', '#amily2_opt_presence_penalty_value');
    opt_bindSlider(panel, '#amily2_opt_frequency_penalty', '#amily2_opt_frequency_penalty_value');
    opt_bindSlider(panel, '#amily2_opt_worldbook_char_limit', '#amily2_opt_worldbook_char_limit_value');
    opt_bindSlider(panel, '#amily2_opt_context_limit', '#amily2_opt_context_limit_value');

    void opt_refreshWorldbooks(panel);

}


function bindConcurrentApiEvents() {
    const concurrentToggle = document.getElementById('amily2_plotOpt_concurrentEnabled');
    const concurrentContent = document.getElementById('amily2_concurrent_content');

    if (!concurrentToggle || !concurrentContent) return;

    // plotOptConc 槽分配 profile 后，maxTokens 由 profile 权威控制（T-006 informational 化）
    watchProfileSliderGuard('plotOptConc', ['#amily2_plotOpt_concurrentMaxTokens']);

    const settings = extension_settings[extensionName] || {};

    // Initial Load
    concurrentToggle.checked = settings.plotOpt_concurrentEnabled ?? false;
    concurrentContent.style.display = concurrentToggle.checked ? 'grid' : 'none';

    const fields = [
        { id: 'amily2_plotOpt_concurrentApiProvider', key: 'plotOpt_concurrentApiProvider' },
        { id: 'amily2_plotOpt_concurrentApiUrl', key: 'plotOpt_concurrentApiUrl' },
        { id: 'amily2_plotOpt_concurrentApiKey', key: 'plotOpt_concurrentApiKey', sensitive: true },
        { id: 'amily2_plotOpt_concurrentModel', key: 'plotOpt_concurrentModel' }
    ];

    fields.forEach(field => {
        const element = document.getElementById(field.id);
        if (element) {
            if (field.sensitive) {
                clearSecretInput(element, configManager.has(field.key));
            } else {
                element.value = settings[field.key] || '';
            }
        }
    });

    // Button Listeners
    const testButton = document.getElementById('amily2_plotOpt_concurrent_test_connection');
    if (testButton) {
        testButton.addEventListener('click', async () => {
            const button = $(testButton);
            const originalHtml = button.html();
            button.prop('disabled', true).html(`<i class="fas fa-spinner fa-spin"></i> ${opt_memoryText('memoryUi.testing')}`);
            try {
                await testConcurrentApiConnection();
            } finally {
                button.prop('disabled', false).html(originalHtml);
                opt_refreshMemoryText(button[0]);
            }
        });
    }

    const fetchButton = document.getElementById('amily2_plotOpt_concurrent_fetch_models');
    const modelInput = document.getElementById('amily2_plotOpt_concurrentModel');
    const modelSelect = document.getElementById('amily2_plotOpt_concurrentModel_select');

    if (fetchButton && modelInput && modelSelect) {
        fetchButton.addEventListener('click', async () => {
            const button = $(fetchButton);
            const originalHtml = button.html();
            button.prop('disabled', true).html(`<i class="fas fa-spinner fa-spin"></i> ${opt_memoryText('memoryUi.fetching')}`);
            try {
                const models = await fetchConcurrentModels();
                if (models && models.length > 0) {
                    modelSelect.innerHTML = `<option value="" data-amily-i18n="memoryUi.chooseModel">${escapeHtml(t('memoryUi.chooseModel'))}</option>`;
                    models.forEach(model => {
                        const option = document.createElement('option');
                        option.value = model.id;
                        option.textContent = model.name;
                        if (model.id === modelInput.value) {
                            option.selected = true;
                        }
                        modelSelect.appendChild(option);
                    });
                    modelSelect.style.display = 'block';
                    modelInput.style.display = 'none';
                    toastr.success(t('memoryUi.modelsFetched', { count: models.length }), t('memoryUi.modelsFetchedTitle'));
                } else {
                    toastr.warning(t('memoryUi.noModels'), t('memoryUi.fetchModels'));
                }
            } catch (error) {
                toastr.error(t('memoryUi.modelsFailed', { error: escapeHtml(error.message) }), t('memoryUi.modelsFailedTitle'));
            } finally {
                button.prop('disabled', false).html(originalHtml);
                opt_refreshMemoryText(button[0]);
            }
        });

        modelSelect.addEventListener('change', function() {
            const selectedModel = this.value;
            if (selectedModel) {
                modelInput.value = selectedModel;
                 if (!extension_settings[extensionName]) extension_settings[extensionName] = {};
                extension_settings[extensionName].plotOpt_concurrentModel = selectedModel;
                saveSettingsDebounced();
            }
        });
    }


    // Event Listeners
    concurrentToggle.addEventListener('change', function() {
        const isEnabled = this.checked;
        if (!extension_settings[extensionName]) extension_settings[extensionName] = {};
        extension_settings[extensionName].plotOpt_concurrentEnabled = isEnabled;
        saveSettingsDebounced();
        concurrentContent.style.display = isEnabled ? 'grid' : 'none';
    });

    fields.forEach(field => {
        const element = document.getElementById(field.id);
        if (element) {
            const saveField = function() {
                if (field.sensitive) {
                    const update = readSecretInputUpdate(this);
                    if (!update.changed) return;
                    configManager.set(field.key, update.value);
                } else {
                    if (!extension_settings[extensionName]) extension_settings[extensionName] = {};
                    extension_settings[extensionName][field.key] = this.value;
                    saveSettingsDebounced();
                    if (field.key === 'plotOpt_concurrentModel') {
                        syncModelMirror(
                            document.getElementById('amily2_plotOpt_concurrentModel'),
                            document.getElementById('amily2_plotOpt_concurrentModel_select')
                        );
                    }
                }
            };
            bindInputLikeSave(element, saveField);
            if (field.sensitive) {
                element.addEventListener('blur', () => markSecretInputStored(element, configManager.has(field.key)));
            }
        }
    });

    // Slider Bindings
    const sliderFields = [
        { id: 'amily2_plotOpt_concurrentMaxTokens', key: 'plotOpt_concurrentMaxTokens', defaultValue: 8100 }
    ];

    sliderFields.forEach(field => {
        const slider = document.getElementById(field.id);
        const display = document.getElementById(field.id + '_value');
        if (slider && display) {
            const value = settings[field.key] || field.defaultValue;
            slider.value = value;
            display.textContent = value;

            slider.addEventListener('input', function() {
                const newValue = parseInt(this.value, 10);
                display.textContent = newValue;
                if (!extension_settings[extensionName]) extension_settings[extensionName] = {};
                extension_settings[extensionName][field.key] = newValue;
                saveSettingsDebounced();
            });
        }
    });
}

function bindConcurrentPromptEvents() {
    const panel = $('#sinan-prompt-settings-tab');
    if (panel.length === 0) return;

    const selector = panel.find('#amily2_concurrent_prompt_selector');
    const editor = panel.find('#amily2_concurrent_prompt_editor');
    const resetButton = panel.find('#amily2_opt_reset_concurrent_prompt');

    const promptMap = {
        main: 'plotOpt_concurrentMainPrompt',
        system: 'plotOpt_concurrentSystemPrompt'
    };

    function updateConcurrentEditor() {
        const settings = extension_settings[extensionName] || {};
        const selectedKey = selector.val();
        const settingKey = promptMap[selectedKey];
        editor.val(settings[settingKey] || '');
    }

    // Initial load
    updateConcurrentEditor();

    // Event Listeners
    selector.on('change', updateConcurrentEditor);

    editor.on('input', function() {
        const selectedKey = selector.val();
        const settingKey = promptMap[selectedKey];
        if (!extension_settings[extensionName]) extension_settings[extensionName] = {};
        extension_settings[extensionName][settingKey] = $(this).val();
        saveSettingsDebounced();
    });

    resetButton.on('click', function() {
        const selectedKey = selector.val();
        const settingKey = promptMap[selectedKey];
        const defaultValue = defaultSettings[settingKey] || '';

        if (confirm(t('memoryUi.resetPromptConfirm', { name: selector.find('option:selected').text() }))) {
            editor.val(defaultValue);
            if (!extension_settings[extensionName]) extension_settings[extensionName] = {};
            extension_settings[extensionName][settingKey] = defaultValue;
            saveSettingsDebounced();
            toastr.success(t('memoryUi.concurrentReset'));
        }
    });
}

function opt_loadConcurrentWorldbookSettings() {
    const panel = $('#amily2_plot_optimization_panel');
    if (panel.length === 0) return;

    const settings = extension_settings[extensionName] || {};
    const enabledCheckbox = panel.find('#amily2_plotOpt_concurrentWorldbookEnabled');
    const sourceRadios = panel.find('input[name="amily2_plotOpt_concurrentWorldbook_source"]');
    const charLimitSlider = panel.find('#amily2_plotOpt_concurrentWorldbookCharLimit');
    const charLimitValue = panel.find('#amily2_plotOpt_concurrentWorldbookCharLimit_value');

    enabledCheckbox.prop('checked', settings.plotOpt_concurrentWorldbookEnabled ?? true);
    const currentSource = settings.plotOpt_concurrentWorldbookSource || 'character';
    panel.find(`input[name="amily2_plotOpt_concurrentWorldbook_source"][value="${currentSource}"]`).prop('checked', true);
    charLimitSlider.val(settings.plotOpt_concurrentWorldbookCharLimit || 60000);
    charLimitValue.text(charLimitSlider.val());

    // This will also trigger the visibility update
    enabledCheckbox.trigger('change');
}

function bindConcurrentWorldbookEvents(panel) {
    if (panel.length === 0) return;

    const settings = extension_settings[extensionName] || {};
    const enabledCheckbox = panel.find('#amily2_plotOpt_concurrentWorldbookEnabled');
    const contentDiv = panel.find('#amily2_concurrent_worldbook_content');
    const sourceRadios = panel.find('input[name="amily2_plotOpt_concurrentWorldbook_source"]');
    const manualSelectWrapper = panel.find('#amily2_plotOpt_concurrent_worldbook_select_wrapper');
    const refreshButton = panel.find('#amily2_plotOpt_concurrent_refresh_worldbooks');
    const bookListContainer = panel.find('#amily2_plotOpt_concurrent_worldbook_checkbox_list');
    const charLimitSlider = panel.find('#amily2_plotOpt_concurrentWorldbookCharLimit');
    const charLimitValue = panel.find('#amily2_plotOpt_concurrentWorldbookCharLimit_value');

    function updateVisibility() {
        const isEnabled = enabledCheckbox.is(':checked');
        contentDiv.css('display', isEnabled ? 'block' : 'none');
        if (isEnabled) {
            const source = panel.find('input[name="amily2_plotOpt_concurrentWorldbook_source"]:checked').val();
            manualSelectWrapper.css('display', source === 'manual' ? 'block' : 'none');
        }
    }

    let loadVersion = 0;
    async function loadConcurrentWorldbooks() {
        const version = ++loadVersion;
        bookListContainer.html(`<p class="notes">${opt_memoryText('memoryUi.loading')}</p>`);
        try {
            const names = await safeLorebooks();
            const selection = await resolveMemoryWorldbookSelection(
                getContext(), settings.plotOpt_concurrentSelectedWorldbooks, names || [],
            );
            if (version !== loadVersion) return;
            bookListContainer.empty();
            const rows = opt_worldbookPickerRows(selection);
            if (!rows.length) {
                bookListContainer.html(`<p class="notes">${opt_memoryText('memoryUi.noBooks')}</p>`);
                return;
            }
            const autoSelectedBooks = settings.plotOpt_concurrentAutoSelectWorldbooks || [];
            rows.forEach(({ name, aliasOnly, followsChat, removeOnly, isChecked }) => {
                const bookId = `amily2-opt-concurrent-wb-check-${name.replace(/[^a-zA-Z0-9]/g, '-')}`;
                const autoId = `amily2-opt-concurrent-wb-auto-${name.replace(/[^a-zA-Z0-9]/g, '-')}`;
                const isAuto = autoSelectedBooks.includes(name);
                const item = $(`
                    <div class="amily2_opt_worldbook_list_item" style="display: flex; align-items: center; justify-content: space-between; padding-right: 5px;">
                        <div style="display: flex; align-items: center;">
                            <input type="checkbox" id="${escapeHtml(bookId)}" value="${escapeHtml(name)}" ${isChecked ? 'checked' : ''} ${removeOnly ? 'data-remove-only' : ''} style="margin-right: 5px;">
                            <label for="${escapeHtml(bookId)}" style="margin-bottom: 0;">${escapeHtml(name)}</label>
                        </div>
                        ${followsChat ? `<small class="notes">${opt_memoryText('memoryUi.scopedSummarySource')}</small>` : ''}
                        ${removeOnly ? `<small class="notes">${opt_memoryText('memoryUi.unavailableScopedBookSelection')}</small>` : ''}
                        ${aliasOnly || removeOnly ? '' : `<div style="display: flex; align-items: center;" data-amily-i18n-title="memoryUi.autoSelectTip" title="${escapeHtml(t('memoryUi.autoSelectTip'))}">
                            <input type="checkbox" class="amily2_opt_concurrent_wb_auto_check" id="${escapeHtml(autoId)}" data-book="${escapeHtml(name)}" ${isAuto ? 'checked' : ''} style="margin-right: 5px;">
                            <label for="${escapeHtml(autoId)}" style="margin-bottom: 0; font-size: 0.9em; opacity: 0.8; cursor: pointer;">${opt_memoryText('memoryUi.selectAll')}</label>
                        </div>`}
                    </div>
                `);
                bookListContainer.append(item);
            });
        } catch (error) {
            if (version !== loadVersion) return;
            console.error(`[${extensionName}] 加载并发世界书失败:`, error);
            bookListContainer.html(`<p class="notes" style="color:red;">${opt_memoryText('memoryUi.booksFailed')}</p>`);
        }
    }

    // Initial State is now handled by opt_loadConcurrentWorldbookSettings
    updateVisibility();
    if (panel.find('input[name="amily2_plotOpt_concurrentWorldbook_source"]:checked').val() === 'manual') {
        loadConcurrentWorldbooks();
    }

    // Event Listeners
    enabledCheckbox.on('change', function() {
        if (!extension_settings[extensionName]) extension_settings[extensionName] = {};
        extension_settings[extensionName].plotOpt_concurrentWorldbookEnabled = this.checked;
        saveSettingsDebounced();
        updateVisibility();
    });

    sourceRadios.on('change', function() {
        if (this.checked) {
            const source = $(this).val();
            if (!extension_settings[extensionName]) extension_settings[extensionName] = {};
            extension_settings[extensionName].plotOpt_concurrentWorldbookSource = source;
            saveSettingsDebounced();
            updateVisibility();
            if (source === 'manual') {
                loadConcurrentWorldbooks();
            }
        }
    });

    refreshButton.on('click', loadConcurrentWorldbooks);

    bookListContainer.on('change', 'input[type="checkbox"]:not(.amily2_opt_concurrent_wb_auto_check)', function() {
        const selected = [];
        bookListContainer.find('input[type="checkbox"]:not(.amily2_opt_concurrent_wb_auto_check):checked').each(function() {
            selected.push($(this).val());
        });
        if (!extension_settings[extensionName]) extension_settings[extensionName] = {};
        extension_settings[extensionName].plotOpt_concurrentSelectedWorldbooks = selected;
        saveSettingsDebounced();
        if (this.hasAttribute('data-remove-only')) void loadConcurrentWorldbooks();
    });

    bookListContainer.on('change', '.amily2_opt_concurrent_wb_auto_check', function() {
        const autoSelected = [];
        bookListContainer.find('.amily2_opt_concurrent_wb_auto_check:checked').each(function() {
            autoSelected.push($(this).data('book'));
        });
        if (!extension_settings[extensionName]) extension_settings[extensionName] = {};
        extension_settings[extensionName].plotOpt_concurrentAutoSelectWorldbooks = autoSelected;
        saveSettingsDebounced();
    });

    charLimitSlider.on('input', function() {
        const value = $(this).val();
        charLimitValue.text(value);
        if (!extension_settings[extensionName]) extension_settings[extensionName] = {};
        extension_settings[extensionName].plotOpt_concurrentWorldbookCharLimit = parseInt(value, 10);
        saveSettingsDebounced();
    });
    return () => {
        if (sourceRadios.filter(':checked').val() === 'manual') void loadConcurrentWorldbooks();
    };
}

function opt_purgeGarbageKeys() {
    const store = extension_settings[extensionName];
    if (!store) return;
    let removed = 0;
    for (const key of Object.keys(store)) {
        // 历史 bug 造成的污染 key：handleSettingChange 误把世界书/条目复选框当作设置项，
        // 生成形如 plotOpt_amily2-opt-wb-*、plotOpt_amily2-opt-entry-*、plotOpt_amily2-opt-concurrent-wb-* 的键
        if (/^plotOpt_amily2-opt-/.test(key)) {
            delete store[key];
            removed++;
        }
    }
    if (removed > 0) {
        console.log(`[${extensionName}] 清理残留的 ${removed} 条无效 plotOpt_* 设置键。`);
        saveSettingsDebounced();
    }
}

// ========== 自定义记忆块（memory-blocks Phase 2） ==========

// 该面板管理的块固定挂在剧情优化流水线；其他 context（如战斗系统）由各自模块注册
const MEMORY_BLOCK_CONTEXT = 'plotOptimization';

function opt_renderCustomBlocks(panel) {
    const list = panel.find('#amily2_opt_custom_blocks_list');
    if (list.length === 0) return;

    const blocks = listCustomBlocks(MEMORY_BLOCK_CONTEXT);
    if (blocks.length === 0) {
        list.html(`<div style="opacity: 0.6; font-style: italic; padding: 4px 0;">${opt_memoryText('memoryUi.noBlocks')}</div>`);
        return;
    }

    const rows = blocks.map(b => {
        const typeBadge = b.generator?.type === 'ai_call'
            ? `<span style="font-size: 0.8em; padding: 1px 6px; border-radius: 3px; background: rgba(88,166,255,0.25);">${opt_memoryText('memoryUi.aiCall')}</span>`
            : `<span style="font-size: 0.8em; padding: 1px 6px; border-radius: 3px; background: rgba(120,200,120,0.25);">${opt_memoryText('memoryUi.static')}</span>`;
        return `
        <div class="amily2-custom-block-row" data-id="${escapeHtml(b.id)}" style="display: flex; align-items: center; gap: 8px; padding: 6px 8px; margin-bottom: 4px; background: rgba(0,0,0,0.15); border-radius: 4px;">
            <input type="checkbox" class="mb-enabled" ${b.enabled !== false ? 'checked' : ''} data-amily-i18n-title="memoryUi.blockEnabledTip" title="${escapeHtml(t('memoryUi.blockEnabledTip'))}">
            <span style="flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap;">
                <b>${b.name ? escapeHtml(b.name) : opt_memoryText('memoryUi.unnamed')}</b>
                <code style="margin-left: 6px;">${escapeHtml(b.placeholder)}</code>
            </span>
            ${typeBadge}
            <button class="menu_button mb-edit" data-amily-i18n-title="memoryUi.edit" title="${escapeHtml(t('memoryUi.edit'))}" style="padding: 2px 8px;"><i class="fa-solid fa-pen"></i></button>
            <button class="menu_button mb-delete" data-amily-i18n-title="memoryUi.delete" title="${escapeHtml(t('memoryUi.delete'))}" style="padding: 2px 8px;"><i class="fa-solid fa-trash-alt"></i></button>
        </div>`;
    });
    list.html(rows.join(''));
}

function opt_showCustomBlockModal(panel, blockId) {
    const existing = blockId ? getCustomBlock(blockId) : null;
    const gen = existing?.generator || {};
    const isAiCall = gen.type === 'ai_call';

    // API 槽下拉：仅列出 chat 类型功能槽
    const slotOptions = Object.entries(SLOTS)
        .filter(([, def]) => def.type === 'chat')
        .map(([key, def]) => `<option value="${key}" ${key === (gen.apiSlot || 'main') ? 'selected' : ''}>${escapeHtml(def.label)} (${key})</option>`)
        .join('');

    const formHtml = `
    <div class="amily2-mb-form" style="display: flex; flex-direction: column; gap: 12px;">
        <label>${opt_memoryText('memoryUi.blockName')}
            <input id="mb_name" class="text_pole" type="text" value="${escapeHtml(existing?.name || '')}" data-amily-i18n-placeholder="memoryUi.blockNameExample" placeholder="${escapeHtml(t('memoryUi.blockNameExample'))}">
        </label>
        <label>${opt_memoryText('memoryUi.blockPlaceholder')}
            <input id="mb_placeholder" class="text_pole" type="text" value="${escapeHtml(existing?.placeholder || '')}" data-amily-i18n-placeholder="memoryUi.placeholderExample" data-memory-ui-placeholder-params="${escapeHtml(JSON.stringify({ macro: '{{combat_state}}', name: 'myBlock1' }))}" placeholder="${escapeHtml(t('memoryUi.placeholderExample', { macro: '{{combat_state}}', name: 'myBlock1' }))}">
        </label>
        <label>${opt_memoryText('memoryUi.generatorType')}
            <select id="mb_type" class="text_pole">
                <option value="static" ${!isAiCall ? 'selected' : ''} data-amily-i18n="memoryUi.staticContent">${escapeHtml(t('memoryUi.staticContent'))}</option>
                <option value="ai_call" ${isAiCall ? 'selected' : ''} data-amily-i18n="memoryUi.aiCall">${escapeHtml(t('memoryUi.aiCall'))}</option>
            </select>
        </label>
        <div id="mb_static_fields" style="${isAiCall ? 'display: none;' : ''}">
            <label>${opt_memoryText('memoryUi.staticContent')}
                <textarea id="mb_static_value" class="text_pole" rows="4">${escapeHtml(gen.value !== undefined ? String(gen.value) : '')}</textarea>
            </label>
        </div>
        <div id="mb_ai_fields" style="display: ${isAiCall ? 'flex' : 'none'}; flex-direction: column; gap: 12px;">
            <label>${opt_memoryText('memoryUi.apiSlot')}
                <select id="mb_api_slot" class="text_pole">${slotOptions}</select>
            </label>
            <label>${opt_memoryText('memoryUi.systemPromptOptional')}
                <textarea id="mb_system_prompt" class="text_pole" rows="3">${escapeHtml(gen.systemPrompt || '')}</textarea>
            </label>
            <label>${opt_memoryText('memoryUi.userPromptRequired')}
                <textarea id="mb_prompt_template" class="text_pole" rows="5">${escapeHtml(gen.promptTemplate || '')}</textarea>
            </label>
            <label>${opt_memoryText('memoryUi.extractTag', { example: '<标签>...</标签>' })}
                <input id="mb_extract_tag" class="text_pole" type="text" value="${escapeHtml(gen.extractTag || '')}" data-amily-i18n-placeholder="memoryUi.tagExample" placeholder="${escapeHtml(t('memoryUi.tagExample'))}">
            </label>
        </div>
    </div>`;

    showHtmlModal(opt_memoryText(existing ? 'memoryUi.editBlock' : 'memoryUi.addBlock'), formHtml, {
        okText: opt_memoryText('memoryUi.save'),
        cancelText: opt_memoryText('actions.cancel'),
        onShow: (dialog) => {
            opt_refreshMemoryText(dialog[0]);
            const unsubscribe = subscribeLocaleChange(() => {
                if (dialog[0].isConnected) opt_refreshMemoryText(dialog[0]);
                else unsubscribe();
            });
            dialog[0].addEventListener('close', unsubscribe, { once: true });
            dialog.find('#mb_type').on('change', function () {
                const aiMode = $(this).val() === 'ai_call';
                dialog.find('#mb_static_fields').toggle(!aiMode);
                dialog.find('#mb_ai_fields').css('display', aiMode ? 'flex' : 'none');
            });
        },
        onOk: (dialog) => {
            const placeholder = String(dialog.find('#mb_placeholder').val() || '').trim();
            if (!placeholder) {
                toastr.warning(t('memoryUi.emptyPlaceholder'));
                return false;
            }
            const conflict = listCustomBlocks(MEMORY_BLOCK_CONTEXT)
                .find(b => b.placeholder === placeholder && b.id !== blockId);
            if (conflict) {
                toastr.warning(t('memoryUi.placeholderConflict', { placeholder: escapeHtml(placeholder), name: escapeHtml(conflict.name || conflict.id) }));
                return false;
            }

            const type = dialog.find('#mb_type').val();
            let generator;
            if (type === 'ai_call') {
                const promptTemplate = String(dialog.find('#mb_prompt_template').val() || '');
                if (!promptTemplate.trim()) {
                    toastr.warning(t('memoryUi.emptyAiPrompt'));
                    return false;
                }
                generator = {
                    type: 'ai_call',
                    apiSlot: dialog.find('#mb_api_slot').val() || 'main',
                    promptTemplate,
                };
                const systemPrompt = String(dialog.find('#mb_system_prompt').val() || '');
                if (systemPrompt.trim()) generator.systemPrompt = systemPrompt;
                const extractTag = String(dialog.find('#mb_extract_tag').val() || '').trim();
                if (extractTag) generator.extractTag = extractTag;
            } else {
                generator = { type: 'static', value: String(dialog.find('#mb_static_value').val() || '') };
            }

            const patch = {
                name: String(dialog.find('#mb_name').val() || '').trim(),
                placeholder,
                context: MEMORY_BLOCK_CONTEXT,
                generator,
            };

            try {
                if (existing) {
                    updateCustomBlock(blockId, patch);
                    toastr.success(t('memoryUi.blockUpdated'));
                } else {
                    addCustomBlock(patch);
                    toastr.success(t('memoryUi.blockCreated'));
                }
            } catch (error) {
                toastr.error(t('memoryUi.saveFailed', { error: escapeHtml(error.message) }));
                return false;
            }
            opt_renderCustomBlocks(panel);
        },
    });
}

function bindCustomBlockEvents(panel) {
    // settings → registry 重放一次，确保面板与执行器看到同一份块清单
    syncCustomBlocksFromSettings();
    opt_renderCustomBlocks(panel);

    panel.on('click', '#amily2_opt_add_custom_block', () => opt_showCustomBlockModal(panel, null));

    panel.on('click', '.amily2-custom-block-row .mb-edit', function () {
        opt_showCustomBlockModal(panel, $(this).closest('[data-id]').attr('data-id'));
    });

    panel.on('click', '.amily2-custom-block-row .mb-delete', function () {
        const row = $(this).closest('[data-id]');
        const id = row.attr('data-id');
        const block = getCustomBlock(id);
        if (!confirm(t('memoryUi.deleteBlockConfirm', { name: block?.name || id }))) return;
        deleteCustomBlock(id);
        opt_renderCustomBlocks(panel);
        toastr.success(t('memoryUi.blockDeleted'));
    });

    panel.on('change', '.amily2-custom-block-row .mb-enabled', function () {
        const id = $(this).closest('[data-id]').attr('data-id');
        updateCustomBlock(id, { enabled: this.checked });
    });
}

export function initializePlotOptimizationBindings(panelElement = '#amily2_plot_optimization_panel') {
    const panel = $(panelElement);
    if (panel.length === 0) return;
    if (!panel.data('events-bound')) bindPlotOptimizationPanel(panel);
    return panel.data('bindWorldbookEvents')?.();
}

function bindPlotOptimizationPanel(panel) {
    opt_purgeGarbageKeys();
    try {
        const settings = extension_settings[extensionName];
        const update = prepareMemoryPromptPresetChoices(settings, defaultSettings);
        if (update) {
            Object.assign(settings, update);
            saveSettingsDebounced();
            toastr.info(t('memoryUi.newPresetNotice'));
        }
    } catch (error) {
        console.warn('[Amily2] Could not add the new memory prompt preset:', error);
    }

    // Tab switching logic
    panel.find('.sinan-navigation-deck').on('click', '.sinan-nav-item', function() {
        const tabButton = $(this);
        const tabName = tabButton.data('tab');
        const contentWrapper = panel.find('.sinan-content-wrapper');

        // Deactivate all tabs and panes
        panel.find('.sinan-nav-item').removeClass('active');
        contentWrapper.find('.sinan-tab-pane').removeClass('active');

        // Activate the clicked tab and corresponding pane
        tabButton.addClass('active');
        contentWrapper.find(`#sinan-${tabName}-tab`).addClass('active');
    });

    // Unified prompt editor logic
    function updateEditorFromCache() {
        const selectedPrompt = panel.find('#amily2_opt_prompt_selector').val();
        if (selectedPrompt) {
            panel.find('#amily2_opt_prompt_editor').val(promptCache[selectedPrompt]);
        }
    }

    // Make it available for opt_loadSettings
    panel.data('initAmily2PromptEditor', function() {
        const settings = opt_getMergedSettings();
        const lastUsedPresetName = settings.plotOpt_lastUsedPresetName;
        const presets = settings.promptPresets || [];
        const lastUsedPreset = presets.find(p => p.name === lastUsedPresetName);

        if (lastUsedPreset) {
            // If a valid preset was last used, load its data into the cache
            promptCache.main = lastUsedPreset.mainPrompt || defaultSettings.plotOpt_mainPrompt;
            promptCache.system = lastUsedPreset.systemPrompt || defaultSettings.plotOpt_systemPrompt;
            promptCache.final_system = lastUsedPreset.finalSystemDirective || defaultSettings.plotOpt_finalSystemDirective;
        } else {
            // Otherwise, load from the base settings (non-preset values)
            promptCache.main = settings.plotOpt_mainPrompt || defaultSettings.plotOpt_mainPrompt;
            promptCache.system = settings.plotOpt_systemPrompt || defaultSettings.plotOpt_systemPrompt;
            promptCache.final_system = settings.plotOpt_finalSystemDirective || defaultSettings.plotOpt_finalSystemDirective;
        }

        updateEditorFromCache();
        panel.find('#amily2_opt_prompt_editor').data('current-prompt', panel.find('#amily2_opt_prompt_selector').val());
    });

    panel.on('change', '#amily2_opt_prompt_selector', function() {
        const previousPromptKey = panel.find('#amily2_opt_prompt_editor').data('current-prompt');
        if (previousPromptKey) {
            const previousValue = panel.find('#amily2_opt_prompt_editor').val();
            promptCache[previousPromptKey] = previousValue;
            const keyMap = {
                main: 'plotOpt_mainPrompt',
                system: 'plotOpt_systemPrompt',
                final_system: 'plotOpt_finalSystemDirective'
            };
            opt_saveSetting(keyMap[previousPromptKey], previousValue);
        }

        const selectedPrompt = $(this).val();
        panel.find('#amily2_opt_prompt_editor').val(promptCache[selectedPrompt]);
        panel.find('#amily2_opt_prompt_editor').data('current-prompt', selectedPrompt);
    });

    panel.on('input', '#amily2_opt_prompt_editor', function() {
        const currentPrompt = panel.find('#amily2_opt_prompt_selector').val();
        const currentValue = $(this).val();
        promptCache[currentPrompt] = currentValue;

        const keyMap = {
            main: 'plotOpt_mainPrompt',
            system: 'plotOpt_systemPrompt',
            final_system: 'plotOpt_finalSystemDirective'
        };
        opt_saveSetting(keyMap[currentPrompt], currentValue);
    });

    panel.on('click', '#amily2_opt_reset_main_prompt', function() {
        const defaultValue = defaultSettings.plotOpt_mainPrompt;
        promptCache.main = defaultValue;
        updateEditorFromCache();
        opt_saveSetting('plotOpt_mainPrompt', defaultValue);
        toastr.info(t('memoryUi.mainReset'));
    });

    panel.on('click', '#amily2_opt_reset_system_prompt', function() {
        const defaultValue = defaultSettings.plotOpt_systemPrompt;
        promptCache.system = defaultValue;
        updateEditorFromCache();
        opt_saveSetting('plotOpt_systemPrompt', defaultValue);
        toastr.info(t('memoryUi.taskReset'));
    });

    panel.on('click', '#amily2_opt_reset_final_system_directive', function() {
        const defaultValue = defaultSettings.plotOpt_finalSystemDirective;
        promptCache.final_system = defaultValue;
        updateEditorFromCache();
        opt_saveSetting('plotOpt_finalSystemDirective', defaultValue);
        toastr.info(t('memoryUi.finalReset'));
    });

    opt_loadSettings(panel);
    bindCustomBlockEvents(panel);
    bindJqyhApiEvents();
    bindConcurrentApiEvents();
    bindConcurrentPromptEvents();
    opt_loadConcurrentWorldbookSettings(); // Load settings
    const refreshConcurrentBooks = bindConcurrentWorldbookEvents(panel);

    const refreshBookLists = () => {
        void opt_refreshWorldbooks(panel);
        refreshConcurrentBooks?.();
    };
    const refreshWorldbookUI = () => {
        if (panel.is(':visible')) {
            console.log(`[${extensionName}] 检测到世界书变更，正在刷新列表...`);
            refreshBookLists();
        }
    };

    const onLorebookCreated = event => {
        if (event.detail?.scopedSummary) refreshBookLists();
        else refreshWorldbookUI();
    };
    let disposeWorldbookEvents;
    panel.data('bindWorldbookEvents', () => {
        disposeWorldbookEvents?.();
        let active = true;
        const onChatChanged = () => {
            if (!active) return;
            console.log(`[${extensionName}] 检测到角色/聊天切换，正在刷新剧情优化设置UI...`);
            opt_loadSettings(panel);
            refreshConcurrentBooks?.();
        };
        const onWorldInfoUpdated = () => {
            if (active) refreshWorldbookUI();
        };
        eventSource.on(event_types.CHAT_CHANGED, onChatChanged);
        eventSource.on(event_types.WORLDINFO_UPDATED, onWorldInfoUpdated);
        document.addEventListener('amily-lorebook-created', onLorebookCreated);
        document.addEventListener('amily2-historiography-storage-mode-changed', refreshBookLists);
        disposeWorldbookEvents = () => {
            if (!active) return;
            active = false;
            eventSource.removeListener(event_types.CHAT_CHANGED, onChatChanged);
            eventSource.removeListener(event_types.WORLDINFO_UPDATED, onWorldInfoUpdated);
            document.removeEventListener('amily-lorebook-created', onLorebookCreated);
            document.removeEventListener('amily2-historiography-storage-mode-changed', refreshBookLists);
        };
        return disposeWorldbookEvents;
    });

    const handleSettingChange = async function(element) {
        const el = $(element);
        const rawName = element.name || element.id || '';
        // 仅处理下划线前缀的真实设置项；动态生成的世界书/条目复选框用连字符命名（amily2-opt-wb-*、amily2-opt-entry-*），
        // 它们有自己的专属 handler，若被此处捕获会生成 plotOpt_amily2-opt-... 的垃圾 key 污染 settings
        if (!rawName.startsWith('amily2_opt_')) return;
        if (element.type === 'radio' && !element.checked) return;
        const key_part = rawName.replace('amily2_opt_', '');
        const key = 'plotOpt_' + key_part.replace(/_([a-z])/g, (g) => g[1].toUpperCase());

        let value = element.type === 'checkbox' ? element.checked : el.val();

        if (key === 'plotOpt_selected_worldbooks' && !Array.isArray(value)) {
            value = el.val() || [];
        }

        const floatKeys = ['plotOpt_temperature', 'plotOpt_rateMain', 'plotOpt_ratePersonal', 'plotOpt_rateErotic', 'plotOpt_rateCuckold'];
        if (floatKeys.includes(key) && value !== '') {
            value = parseFloat(value);
        } else if (element.type === 'range' || element.type === 'number') {
            if (value !== '') value = parseInt(value, 10);
        }

        if (element.name === 'amily2_opt_worldbook_source') {
            if (await opt_saveSetting(key, value) === 'saved') {
                opt_updateWorldbookSourceVisibility(panel, opt_getMergedSettings().plotOpt_worldbookSource || 'character');
                await opt_refreshWorldbooks(panel);
            } else {
                const source = opt_getMergedSettings().plotOpt_worldbookSource || 'character';
                panel.find(`input[name="amily2_opt_worldbook_source"][value="${source}"]`).prop('checked', true);
            }
        } else if (value !== '' || element.type === 'checkbox') {
            void opt_saveSetting(key, value);
        }
    };
    const allInputSelectors = [
        'input[type="checkbox"]', 'input[type="radio"]', 'select',
        'input[type="text"]', 'input[type="password"]', 'textarea',
        'input[type="range"]', 'input[type="number"]'
    ].join(', ');

    panel.on('input.amily2_opt change.amily2_opt', allInputSelectors, function(event) {
        if (event.type === 'input' && (this.type === 'checkbox' || this.type === 'radio')) return;
        void handleSettingChange(this);
    });


    panel.find('#amily2_opt_import_prompt_presets').on('click', () => panel.find('#amily2_opt_preset_file_input').click());
    panel.find('#amily2_opt_export_prompt_presets').on('click', () => opt_exportPromptPresets());
    panel.find('#amily2_opt_save_prompt_preset').on('click', () => opt_saveCurrentPromptsAsPreset(panel));
    panel.find('#amily2_opt_delete_prompt_preset').on('click', () => opt_deleteSelectedPreset(panel));

    panel.on('change.amily2_opt', '#amily2_opt_preset_file_input', function(e) {
        opt_importPromptPresets(e.target.files[0], panel);
    });

    panel.on('change.amily2_opt', '#amily2_opt_prompt_preset_select', function(event, data) {
        const selectedName = $(this).val();
        const deleteBtn = panel.find('#amily2_opt_delete_prompt_preset');
        const isAutomatic = data && data.isAutomatic;
        const noLoad = data && data.noLoad;

        console.log('[Amily2-Debug] Preset select changed:', selectedName, 'isAutomatic:', isAutomatic, 'noLoad:', noLoad);
        opt_saveSetting('plotOpt_lastUsedPresetName', selectedName);
        console.log('[Amily2-Debug] After saving, extension_settings contains:', extension_settings[extensionName]?.plotOpt_lastUsedPresetName);

        // On initial load, we might not need to reload all the data, just update the UI state.
        if (noLoad) {
            if (selectedName) deleteBtn.show();
            else deleteBtn.hide();
            return;
        }

        if (!selectedName) {
            deleteBtn.hide();
            opt_saveSetting('lastUsedPresetName', '');
            return;
        }

        const presets = extension_settings[extensionName]?.promptPresets || [];
        const selectedPreset = presets.find(p => p.name === selectedName);

        if (selectedPreset) {
            // Update cache with preset values
            promptCache.main = selectedPreset.mainPrompt || defaultSettings.plotOpt_mainPrompt;
            promptCache.system = selectedPreset.systemPrompt || defaultSettings.plotOpt_systemPrompt;
            promptCache.final_system = selectedPreset.finalSystemDirective || defaultSettings.plotOpt_finalSystemDirective;

            // Update the editor to show the content of the currently selected prompt type
            const initFunc = panel.data('initAmily2PromptEditor');
            if (initFunc) {
                initFunc();
            }

            // Save the new prompt values to the main settings
            opt_saveSetting('plotOpt_mainPrompt', promptCache.main);
            opt_saveSetting('plotOpt_systemPrompt', promptCache.system);
            opt_saveSetting('plotOpt_finalSystemDirective', promptCache.final_system);

            // Also load and save concurrent prompts
            const concurrentMain = selectedPreset.concurrentMainPrompt || defaultSettings.plotOpt_concurrentMainPrompt;
            const concurrentSystem = selectedPreset.concurrentSystemPrompt || defaultSettings.plotOpt_concurrentSystemPrompt;
            opt_saveSetting('plotOpt_concurrentMainPrompt', concurrentMain);
            opt_saveSetting('plotOpt_concurrentSystemPrompt', concurrentSystem);

            // Trigger UI update for concurrent editor
            const concurrentEditor = panel.find('#amily2_concurrent_prompt_editor');
            const concurrentSelector = panel.find('#amily2_concurrent_prompt_selector');
            if (concurrentSelector.val() === 'main') {
                concurrentEditor.val(concurrentMain);
            } else {
                concurrentEditor.val(concurrentSystem);
            }

            panel.find('#amily2_opt_rate_main').val(selectedPreset.rateMain ?? 1.0).trigger('change');
            panel.find('#amily2_opt_rate_personal').val(selectedPreset.ratePersonal ?? 1.0).trigger('change');
            panel.find('#amily2_opt_rate_erotic').val(selectedPreset.rateErotic ?? 1.0).trigger('change');
            panel.find('#amily2_opt_rate_cuckold').val(selectedPreset.rateCuckold ?? 1.0).trigger('change');

            if (!isAutomatic) {
                toastr.success(t('memoryUi.presetLoaded', { name: escapeHtml(selectedName) }));
            }
            deleteBtn.show();
        } else {
            deleteBtn.hide();
        }
    });

    opt_bindMemoryLocale(panel);
    panel.data('events-bound', true);
    console.log(`[${extensionName}] 剧情优化UI事件已成功绑定，自动保存已激活。`);

    panel.on('click.amily2_opt', '#amily2_opt_refresh_worldbooks', () => opt_refreshWorldbooks(panel));

    panel.on('click.amily2_opt', '#amily2_opt_link_summary_worldbook', async function() {
        try {
            const status = await summaryWorldbookLinker.linkExisting(getContext());
            if (status === 'linked' || status === 'already-linked') {
                toastr.success(t('memoryUi.linkSummaryBookDone'));
                await opt_refreshWorldbooks(panel);
            } else if (status === 'unavailable') {
                toastr.info(t('memoryUi.linkSummaryBookUnavailable'));
            }
        } catch {
            toastr.error(t('memoryUi.characterSaveFailed'));
        }
    });

    // Manual Selection Change
    panel.on('change.amily2_opt', '#amily2_opt_worldbook_checkbox_list input[type="checkbox"]:not(.amily2_opt_wb_auto_check)', async function() {
        const context = getContext();
        const avatar = context?.characters?.[context.characterId]?.avatar;
        if (!avatar || avatar !== worldbookRowOwners.get(this.closest('.amily2_opt_worldbook_list_item'))) {
            await opt_refreshWorldbooks(panel);
            return;
        }
        const version = worldbookListLoadVersion;
        const removeOnly = this.hasAttribute('data-remove-only');
        if (removeOnly) this.disabled = true;
        let status;
        try {
            status = await summaryWorldbookLinker.setBookSelected(context, this.value, this.checked);
        } catch {
            toastr.error(t('memoryUi.characterSaveFailed'));
        }
        const current = getContext();
        if (avatar !== current?.characters?.[current.characterId]?.avatar) return;
        if (status === 'saved' && version === worldbookListLoadVersion && !removeOnly) {
            await opt_loadWorldbookEntries(panel);
        } else {
            await opt_refreshWorldbooks(panel);
        }
    });

    // Auto Selection Change
    panel.on('change.amily2_opt', '#amily2_opt_worldbook_checkbox_list input.amily2_opt_wb_auto_check', async function() {
        const context = getContext();
        const avatar = context?.characters?.[context.characterId]?.avatar;
        if (!avatar || avatar !== worldbookRowOwners.get(this.closest('.amily2_opt_worldbook_list_item'))) {
            await opt_refreshWorldbooks(panel);
            return;
        }
        const autoSelected = [];
        panel.find('#amily2_opt_worldbook_checkbox_list input.amily2_opt_wb_auto_check:checked').each(function() {
            autoSelected.push($(this).data('book'));
        });

        await opt_saveSetting('plotOpt_autoSelectWorldbooks', autoSelected);
        const live = getContext();
        if (avatar === live?.characters?.[live.characterId]?.avatar) await opt_loadWorldbookEntries(panel);
    });

    panel.on('change.amily2_opt', '#amily2_opt_worldbook_entry_list_container input[type="checkbox"]', () => {
        opt_saveEnabledEntries();
    });

    panel.on('click.amily2_opt', '#amily2_opt_worldbook_entry_select_all', () => {
        opt_saveEnabledEntries(true);
    });

    panel.on('click.amily2_opt', '#amily2_opt_worldbook_entry_deselect_all', () => {
        opt_saveEnabledEntries(false);
    });
}

// ========== Jqyh API 事件绑定函数（已迁移至 plotOpt 槽位，此处仅保留空壳） ==========
function bindJqyhApiEvents() {
    // Jqyh 直连配置已移除，剧情优化统一走 ApiProfile plotOpt 槽位
}

// ========== 图标位置切换（跨模块通用事件） ==========
$(document).on('change', 'input[name="amily2_icon_location"]', function() {
    if (!pluginAuthStatus.authorized) return;
    const newLocation = $(this).val();
    extension_settings[extensionName]['iconLocation'] = newLocation;
    saveSettingsDebounced();
    console.log(`[Amily-禁卫军] 收到迁都指令 -> ${newLocation}。圣意已存档。`);
    toastr.info(t('memoryUi.movingIcon', { location: newLocation === 'topbar' ? t('memoryUi.topbar') : t('memoryUi.extensions') }), t('memoryUi.moveIconTitle'), { timeOut: 2000 });
    $('#amily2_main_drawer').remove();
    $(document).off("mousedown.amily2Drawer");
    $('#amily2_extension_frame').remove();

    setTimeout(createDrawer, 50);
});
