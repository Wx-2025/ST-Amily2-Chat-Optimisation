import { extension_settings } from "/scripts/extensions.js";
import { characters, this_chid } from '/script.js';
import { extensionName, defaultSettings } from "../utils/settings.js";
import { pluginAuthStatus } from "../utils/auth-state.js";
import { configManager } from '../utils/config/ConfigManager.js';
import { clearSecretInput } from './secret-input.js';
import { getLocale, t } from '../utils/i18n/index.js';



let availableModels = [];
let latestUpdateInfo = null;
let newVersionAvailable = false;

export function setUpdateInfo(isNew, updateInfo) {
    newVersionAvailable = isNew;
    latestUpdateInfo = updateInfo;
}


export function applyUpdateIndicator() {
    const $btn = $('#amily2_update_button_new');
    const $dot = $('#amily2_update_indicator');
    if (newVersionAvailable) {
        // updater 尚未接管时先显示紧凑箭头；红点复用 modal 中唯一的 indicator。
        if (!$btn.data('amily2-upgrade-bound') && !$btn.find('i.fa-arrow-up').length) {
            $btn.empty().append($('<i>').addClass('fas fa-arrow-up'));
        }
        $btn.prop('hidden', false).css({ display: '', visibility: 'visible', pointerEvents: 'auto' });
        $dot.show();
    } else {
        $dot.hide();
        $btn.prop('hidden', true).css({ display: 'none' });
    }
}

export function getLatestUpdateInfo() {
    return latestUpdateInfo;
}

export function setAvailableModels(models) {
  availableModels = models;
}


export function populateModelDropdown() {
  const modelSelect = $("#amily2_model");
  const modelNotes = $("#amily2_model_notes");

  modelSelect.empty();
  const currentModel = extension_settings[extensionName]?.model || "";

  if (availableModels.length === 0) {
    modelSelect.append($('<option>').val('').text(t('models.none')));
    modelNotes.empty().append(
      $('<span>').css('color', '#ff9800').text(t('models.refreshHint')),
    );
    return;
  }

  const defaultOption = $("<option></option>").val("").text(t('models.select'));
  modelSelect.append(defaultOption);

  availableModels.forEach((model) => {
    const option = $("<option></option>").val(model).text(model);
    if (model === currentModel) {
      option.attr("selected", "selected");
    }
    modelSelect.append(option);
  });

  if (currentModel && modelSelect.val() === currentModel) {
    modelNotes
      .empty()
      .append(document.createTextNode(`${t('models.selectedLabel')} `))
      .append($('<strong>').text(currentModel));
  } else {
    modelNotes.text(t('models.loaded', { count: availableModels.length }));
  }
}


export function updateUI() {
  document.dispatchEvent(new CustomEvent('amily2-ui-updated'));
  if (!pluginAuthStatus.authorized) {
    $("#auth_panel").show();
    $(".plugin-features, #amily2_chat_optimiser > .amily2-module").hide();
  } else {
    $("#auth_panel").hide();
    if (!$('#amily2_chat_optimiser > .amily2-module').toArray().some(panel => panel.style.display !== 'none')) {
        $(".plugin-features").show();
    }

    const settings = extension_settings[extensionName];
    if (!settings) return; 

    $('.amily2-ui-locale-select').val(getLocale());

    $("#amily2_api_provider").val(settings.apiProvider || 'openai');
    $("#amily2_api_url").val(settings.apiUrl);
    $("#amily2_api_url").attr('type', 'text');
    $("#amily2_model").val(settings.model);
    $("#amily2_preset_selector").val(settings.tavernProfile);

    $("#amily2_api_provider").trigger('change');
    clearSecretInput(document.getElementById('amily2_api_key'), configManager.has('apiKey'));


    $("#amily2_max_tokens").val(settings.maxTokens);
    $("#amily2_max_tokens_value").text(settings.maxTokens);
    $("#amily2_temperature").val(settings.temperature);
    $("#amily2_temperature_value").text(settings.temperature);
    $("#amily2_context_messages").val(settings.contextMessages);
    $("#amily2_context_messages_value").text(settings.contextMessages);
	$("#amily2_optimization_target_tag").val(settings.optimizationTargetTag);


    $("#amily2_optimization_enabled").prop(
      "checked",
      settings.optimizationEnabled,
    );
    $("#amily2_optimization_exclusion_enabled").prop(
      "checked",
      settings.optimizationExclusionEnabled,
    );
    $("#amily2_show_optimization_toast").prop(
      "checked",
      settings.showOptimizationToast,
    );
    $("#amily2_suppress_toast").prop("checked", settings.suppressToast);


    $("#amily2_system_prompt").val(settings.systemPrompt);
    $("#amily2_main_prompt").val(settings.mainPrompt);
    $("#amily2_output_format_prompt").val(settings.outputFormatPrompt);
    $("#amily2_summarization_prompt").val(settings.summarizationPrompt);


    $("#amily2_summarization_enabled").prop(
      "checked",
      settings.summarizationEnabled,
    );
    $(
      `input[name="amily2_lorebook_target"][value="${settings.lorebookTarget}"]`,
    ).prop("checked", true);

    $(`input[name="amily2_icon_location"][value="${settings.iconLocation}"]`).prop("checked", true);
    $("#amily2_auto_hide_enabled").prop("checked", settings.autoHideEnabled);
    $("#amily2_auto_hide_summarized_enabled").prop("checked", settings.autoHideSummarizedEnabled);
    $("#amily2_auto_hide_threshold").val(settings.autoHideThreshold);
    $("#amily2_auto_hide_threshold_value").text(settings.autoHideThreshold);
        $('#amily2_lore_activation_mode').val(settings.loreActivationMode);
        $('#amily2_lore_insertion_position').val(settings.loreInsertionPosition);
        $('#amily2_lore_depth_input').val(settings.loreDepth);
        if (settings.loreInsertionPosition === 'at_depth') {
            $('#amily2_lore_depth_container').show();
        } else {
            $('#amily2_lore_depth_container').hide(); 
        }
    if (settings.historiographySmallAutoEnable !== undefined) {
        $('#amily2_mhb_small_auto_enabled').prop('checked', settings.historiographySmallAutoEnable);
    }
    if (settings.historiographySmallTriggerThreshold !== undefined) {
        $('#amily2_mhb_small_trigger_count').val(settings.historiographySmallTriggerThreshold);
    }
    // 同步渲染器开关状态
    if (settings.amily_render_enabled !== undefined) {
      $('#amily-render-enable-toggle').prop('checked', settings.amily_render_enabled);
  }
  
  // 同步渲染深度设置
  if (settings.render_depth !== undefined) {
      $('#render-depth').val(settings.render_depth);
  }
  
  populateModelDropdown();
  updatePlotOptimizationUI(); 

    // Restore collapsible sections state
    $('.collapsible').each(function() {
        const section = $(this);
        const legend = section.find('.collapsible-legend');
        const content = section.find('.collapsible-content');
        const icon = legend.find('.collapse-icon');
        const stableSectionId = section.attr('data-amily-collapse-key');
        const legacySectionId = section.attr('data-amily-collapse-legacy-label') || legend.text().trim();
        const stableSettingKey = stableSectionId ? `collapsible_${stableSectionId}_collapsed` : null;
        const legacySettingKey = `collapsible_${legacySectionId}_collapsed`;
        let isCollapsed = stableSettingKey
            ? extension_settings[extensionName][stableSettingKey]
            : undefined;
        if (isCollapsed === undefined) {
            isCollapsed = extension_settings[extensionName][legacySettingKey] ?? true;
            if (stableSettingKey) {
                extension_settings[extensionName][stableSettingKey] = isCollapsed;
            }
        }

        if (isCollapsed) {
            content.hide();
            icon.removeClass('fa-chevron-up').addClass('fa-chevron-down');
        } else {
            content.show();
            icon.removeClass('fa-chevron-down').addClass('fa-chevron-up');
        }
    });
}
}


// =====================================================================
// ======== 【剧情优化】 - UI状态管理 ========
// =====================================================================

function getMergedPlotOptSettings() {
    const character = (characters && typeof this_chid !== 'undefined' && characters[this_chid]) ? characters[this_chid] : null;
    const globalSettings = extension_settings[extensionName] || defaultSettings;
    const characterSettings = character?.data?.extensions?.[extensionName] || {};
    
    return { ...globalSettings, ...characterSettings };
}


export function updatePlotOptimizationUI() {
    const settings = getMergedPlotOptSettings();
    if (!settings) return;

    const contextLimit = settings.plotOpt_contextLimit ?? settings.plotOpt_contextTurnCount ?? defaultSettings.plotOpt_contextLimit;
    const worldbookCharLimit = settings.plotOpt_worldbookCharLimit ?? defaultSettings.plotOpt_worldbookCharLimit;
    const worldbookEnabled = settings.plotOpt_worldbookEnabled ?? settings.plotOpt_worldbook_enabled ?? defaultSettings.plotOpt_worldbookEnabled;
    let tableEnabledValue = settings.plotOpt_tableEnabled;
    if (tableEnabledValue === true) {
        tableEnabledValue = 'main';
    } else if (tableEnabledValue === false || tableEnabledValue === undefined) {
        tableEnabledValue = 'disabled';
    }

    $('#amily2_opt_enabled').prop('checked', settings.plotOpt_enabled);
    $('#amily2_opt_ejs_enabled').prop('checked', settings.plotOpt_ejsEnabled);
    $('#amily2_opt_worldbook_enabled').prop('checked', worldbookEnabled);
    $('#amily2_opt_table_enabled').val(tableEnabledValue);

    $('#amily2_opt_main_prompt').val(settings.plotOpt_mainPrompt);
    $('#amily2_opt_system_prompt').val(settings.plotOpt_systemPrompt);
    $('#amily2_opt_final_system_directive').val(settings.plotOpt_finalSystemDirective);

    $('#amily2_opt_rate_main').val(settings.plotOpt_rateMain);
    $('#amily2_opt_rate_personal').val(settings.plotOpt_ratePersonal);
    $('#amily2_opt_rate_erotic').val(settings.plotOpt_rateErotic);
    $('#amily2_opt_rate_cuckold').val(settings.plotOpt_rateCuckold);

    const sliders = {
        '#amily2_opt_context_limit': contextLimit,
        '#amily2_opt_worldbook_char_limit': worldbookCharLimit,
    };

    for (const sliderId in sliders) {
        const value = sliders[sliderId];
        const valueDisplayId = `${sliderId}_value`;

        if (value !== undefined) {
            $(sliderId).val(value);
            $(valueDisplayId).text(value);
        }
    }

    const worldbookSource = settings.plotOpt_worldbookSource || 'character';
    $(`input[name="amily2_opt_worldbook_source"][value="${worldbookSource}"]`).prop('checked', true);

    const lastUsedPresetName = settings.plotOpt_lastUsedPresetName;
    if (lastUsedPresetName && $('#amily2_opt_prompt_preset_select option[value="' + lastUsedPresetName + '"]').length > 0) {
        $('#amily2_opt_prompt_preset_select').val(lastUsedPresetName);
    }
    
    console.log(`[${extensionName}] (state.js) 剧情优化UI已根据合并设置更新。`);
}
