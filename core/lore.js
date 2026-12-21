import { extension_settings, getContext } from "/scripts/extensions.js";
import { characters, eventSource, event_types } from "/script.js";
import { loadWorldInfo, createNewWorldInfo, createWorldInfoEntry, saveWorldInfo, world_names, updateWorldInfoList } from "/scripts/world-info.js";
import { compatibleWriteToLorebook, safeLorebooks, safeCharLorebooks, safeLorebookEntries } from "./tavernhelper-compatibility.js";
import { extensionName } from "../utils/settings.js";
import { isActiveChatContext } from "./utils/chat-context-state.js";
import { callGenericPopup, POPUP_TYPE, POPUP_RESULT } from '/scripts/popup.js';
import { loadBookFresh, withLoreLock, saveBookStrictUnlocked } from './lore-service.js';
import { captureChatScope, chatScopesMatch } from './table-system/infra/chat-scope.js';
import { t } from '../utils/i18n/index.js';
import { createLegacyWorldbookSwitch, createLegacySwitchFetch, buildLegacySwitchPreview } from './historiography/legacy-worldbook-switch.js';
import { LEGACY_SUMMARY_ARCHIVE_PREFIX } from './historiography/constants.js';
import { chatLedgerIdentity } from './historiography/chat-ledger.js';
import { activeSummaryEntries, isLegacySummaryArchive, isManagedSummary } from './historiography/chat-transfer.js';
import { findActiveLegacyLedger, findActiveSegmentedManifest } from './historiography/segmented-ledger.js';
import { parseLedgerForRefinement } from './historiography-ledger.js';
import {
    SCOPED_WORLDBOOK_MODE, isScopedWorldbookName, scopedWorldbookAlias,
    scopedWorldbookName, scopedWorldbookOriginalName, scopedWorldbookTarget,
} from './historiography/scoped-worldbook.js';
import { loadWorldInfo as loadSummaryWorldInfo, resolveScopedWorldbookTarget } from './historiography/storage.js';


document.addEventListener('amily-lorebook-created', (event) => {
    if (event.detail && event.detail.bookName) {
        console.log(`[Amily2-国史馆] 监听到史书《${event.detail.bookName}》变更，即刻通报工部刷新宫殿。`);
        refreshWorldbookListOnly(event.detail.bookName);
    }
});


export const LOREBOOK_PREFIX = LEGACY_SUMMARY_ARCHIVE_PREFIX;
export const DEDICATED_LOREBOOK_NAME = "Amily2号-国史馆";
export const INTRODUCTORY_TEXT =
  "【Amily2号自动档案】\n此卷宗由Amily2号优化助手自动生成并维护，记录核心事件脉络。\n---\n";

export async function getChatIdentifier() {
  let attempts = 0;
  const maxAttempts = 50;
  const interval = 100;

  if (!isActiveChatContext(getContext())) {
    return "unknown_chat_inactive";
  }

  while (attempts < maxAttempts) {
    try {
      const context = getContext();
      if (!isActiveChatContext(context)) {
        return "unknown_chat_inactive";
      }
      if (context && context.characterId !== undefined && context.characterId !== null) {
        const character = characters[context.characterId];
        if (character && character.avatar) {
          return `char-${character.avatar.replace(/\.(png|webp|jpg|jpeg|gif)$/, "")}`;
        }
        return `char-${context.characterId}`;
      }
      if (context && context.chat_filename) {
        const fileName = context.chat_filename.split(/[\\/]/).pop();
        return fileName.replace(/\.jsonl?$/, "");
      }
    } catch (error) {
      if (isActiveChatContext(getContext())) {
        console.warn(
          `[Amily2-户籍管理处] 等待上下文时发生轻微错误 (尝试次数 ${attempts + 1}):`,
          error.message,
        );
      }
    }
    await new Promise((resolve) => setTimeout(resolve, interval));
    attempts++;
  }

  if (isActiveChatContext(getContext())) {
    console.error("[Amily2-国史馆] 已进入聊天，但户籍管理处仍无法确定户籍。");
    toastr.warning(
      "Amily2号无法确定当前聊天身份，世界书功能将受影响。",
      "上下文错误",
    );
  }
  return "unknown_chat_timeout";
}

export async function findLatestSummaryLore(lorebookName, chatIdentifier) {
  try {
    const bookData = await loadWorldInfo(lorebookName);
    if (!bookData || !bookData.entries) {
      return null;
    }
    const entriesArray = Object.values(bookData.entries);
    const uniqueLoreName = `${LOREBOOK_PREFIX}${chatIdentifier}`;
    return (
      entriesArray.find(
        (entry) => entry.comment === uniqueLoreName && !entry.disable,
      ) || null
    );
  } catch (error) {
    console.error(
      `[Amily2-国史馆] 钦差大臣在 '${lorebookName}' 检索时发生错误:`,
      error,
    );
    return null;
  }
}

export async function getCombinedWorldbookContent(lorebookName) {
  if (!lorebookName) return "";
  try {
    const bookData = await loadWorldInfo(lorebookName);
    if (!bookData || !bookData.entries) {
      return "";
    }
    const activeContents = Object.values(bookData.entries)
      .filter((entry) => !entry.disable)
      .map((entry) => `[条目: ${entry.comment || "无标题"}]\n${entry.content}`);
    return activeContents.join("\n\n---\n\n");
  } catch (error) {
    console.error(
      `[Amily2-国史馆] 钦差大臣在整合 '${lorebookName}' 时发生错误:`,
      error,
    );
    toastr.error(`读取世界书 '${lorebookName}' 失败!`, "档案整合错误");
    return "";
  }
}

export async function refreshWorldbookListOnly(newBookName = null) {
    console.log("[Amily2号-工部-v2.0] 执行SillyTavern核心UI刷新...");
    try {
        await updateWorldInfoList();
        console.log("[Amily2号-工部] SillyTavern核心刷新函数 (updateWorldInfoList) 调用成功。");
    } catch (error) {
        console.error("[Amily2号-工部] 调用核心刷新函数时出错:", error);
        toastr.error("Amily2号调用核心UI刷新函数时失败。", "核心刷新失败");
    }
}

export async function writeSummaryToLorebook(pendingData) {
    if (!pendingData || !pendingData.summary || !pendingData.sourceAiMessageTimestamp || !pendingData.settings) {
        console.warn("[Amily助手-国史馆] 接到一份残缺的待办文书，写入任务已中止。", pendingData);
        return;
    }

    const context = getContext();
    const chat = context.chat;
    let isSourceMessageValid = false;
    let sourceMessageCandidate = null;
    // 寻找最新的 AI 消息以进行时间戳验证
    for (let i = chat.length - 1; i >= 0; i--) {
        if (!chat[i].is_user) {
            sourceMessageCandidate = chat[i];
            break;
        }
    }

    if (sourceMessageCandidate && sourceMessageCandidate.send_date === pendingData.sourceAiMessageTimestamp) {
        isSourceMessageValid = true;
    }

    if (!isSourceMessageValid) {
        console.log("[Amily助手-逆时寻踪] 裁决: 源消息已被修改或删除，遵旨废黜过时总结。");
        return;
    }

    const { summary: summaryToCommit, settings } = pendingData;

    console.groupCollapsed(`[Amily助手-存档任务] ${new Date().toLocaleTimeString()}`);
    console.time("总结写入总耗时");

    try {
        const chatIdentifier = await getChatIdentifier();
        const character = characters[context.characterId];
        let targetLorebookName = null;

        switch (settings.target) {
            case "character_main":
                targetLorebookName = character?.data?.extensions?.world;
                if (!targetLorebookName) {
                    toastr.warning("角色未绑定主世界书，总结写入任务已中止。", "Amily助手");
                    console.groupEnd();
                    return;
                }
                break;
            case "dedicated":
                targetLorebookName = `${DEDICATED_LOREBOOK_NAME}-${chatIdentifier}`;
                break;
            default:
                toastr.error(`收到未知的写入指令: "${settings.target}"`, "Amily助手");
                console.groupEnd();
                return;
        }

        const uniqueLoreName = `${LOREBOOK_PREFIX}${chatIdentifier}`;

        // 定义内容更新的回调函数
        const contentUpdateCallback = (existingContent) => {
            if (existingContent) {
                // 如果条目已存在，追加内容
                const cleanedContent = existingContent.replace(INTRODUCTORY_TEXT, "").trim();
                const lines = cleanedContent ? cleanedContent.split("\n") : [];
                const nextNumber = lines.length + 1;
                return `${existingContent}\n${nextNumber}. ${summaryToCommit}`;
            } else {
                // 如果条目不存在，创建新内容
                return `${INTRODUCTORY_TEXT}1. ${summaryToCommit}`;
            }
        };

        // 定义写入选项
        const options = {
            keys: settings.keywords.split(',').map(k => k.trim()).filter(Boolean),
            isConstant: settings.activationMode === 'always',
            insertion_position: settings.insertionPosition,
            depth: settings.depth,
        };

        // 使用统一的兼容性写入函数
        const success = await compatibleWriteToLorebook(targetLorebookName, uniqueLoreName, contentUpdateCallback, options);

        if (success) {
            toastr.success(`总结已成功写入《${targetLorebookName}》！`, "Amily助手");
        } else {
            toastr.error(`总结写入《${targetLorebookName}》时失败。`, "Amily助手");
        }

    } catch (error) {
        console.error("[Amily助手-写入失败] 写入流程发生意外错误:", error);
        toastr.error("后台写入总结时发生错误。", "Amily助手");
    } finally {
        console.timeEnd("总结写入总耗时");
        console.groupEnd();
    }
}

export async function getOptimizationWorldbookContent() {
    const settings = extension_settings[extensionName];
    if (!settings || !settings.modal_wbEnabled) {
        return '';
    }

    try {
        let bookNames = [];
        if (settings.modal_wbSource === 'manual') {
            bookNames = settings.modal_amily2_wb_selected_worldbooks || [];
        } else { // 'character' source
            const charLorebooks = await safeCharLorebooks({ type: 'all' });
            if (charLorebooks.primary) bookNames.push(charLorebooks.primary);
            if (charLorebooks.additional?.length) bookNames.push(...charLorebooks.additional);
        }

        if (bookNames.length === 0) {
            console.log('[Amily2-正文优化] No world books selected or linked for optimization.');
            return '';
        }

        let allEntries = [];
        for (const bookName of bookNames) {
            if (bookName) {
                const entries = await safeLorebookEntries(bookName);
                if (entries?.length) {
                    entries.forEach(entry => allEntries.push({ ...entry, bookName }));
                }
            }
        }

        const selectedEntriesConfig = settings.modal_amily2_wb_selected_entries || {};

        const userEnabledEntries = allEntries.filter(entry => {
            // Entry must be enabled in the lorebook itself
            if (!entry.enabled) return false;
            
            // Check against our UI selection
            const bookConfig = selectedEntriesConfig[entry.bookName];
            return bookConfig ? bookConfig.includes(String(entry.uid)) : false;
        });

        if (userEnabledEntries.length === 0) {
            console.log('[Amily2-正文优化] No entries are selected for optimization in the chosen world books.');
            return '';
        }

        const finalContent = userEnabledEntries.map(entry => entry.content).filter(Boolean);
        const combinedContent = finalContent.join('\n\n---\n\n');
        
        console.log(`[Amily2-正文优化] Loaded ${userEnabledEntries.length} world book entries, total length: ${combinedContent.length}`);
        return combinedContent;

    } catch (error) {
        console.error(`[Amily2-正文优化] Processing world book content failed:`, error);
        return '';
    }
}


const getSummaryStorageMode = () => extension_settings[extensionName]?.historiographyStorageMode;

export function isMemoryEntryChecked(entry, selections, defaultChecked) {
    if (!selections || !Object.hasOwn(selections, entry.bookName)) return defaultChecked;
    const uids = selections[entry.bookName];
    if (!Array.isArray(uids)) return false;
    const uid = entry.uid;
    if (uids.includes(uid)) return true;
    if (typeof uid === 'number') return uids.includes(String(uid));
    const numericUid = Number(uid);
    return String(numericUid) === uid && uids.includes(numericUid);
}

export async function resolveMemoryWorldbookSelection(context, selectedBooks, availableBooks = world_names) {
    let target = null;
    let summaryUnavailable = false;
    if (getSummaryStorageMode() === SCOPED_WORLDBOOK_MODE) {
        try {
            target = await resolveScopedWorldbookTarget(context, availableBooks);
        } catch (error) {
            summaryUnavailable = true;
            console.warn('[Amily2] 无法定位当前聊天总结:', error?.code || 'unavailable');
        }
    }
    const books = Array.isArray(availableBooks) ? availableBooks : (world_names ?? []);
    // The names remain useful to the picker while the chat group is unavailable.
    if (summaryUnavailable) target = await scopedWorldbookTarget(context, books);
    const original = scopedWorldbookOriginalName(target);
    const alias = scopedWorldbookAlias(target);
    const physical = scopedWorldbookName(target);
    const summaryBookName = [original, physical].find(name => name && books.includes(name)) ?? null;
    const isOwnBook = name => Boolean(name) && (name === alias || name === original || name === physical);
    const saved = Array.isArray(selectedBooks) ? selectedBooks : [];
    // One remove-only row also clears older settings that saved both names.
    const missingSummaryBookName = summaryBookName ? null : saved.find(isOwnBook) ?? null;
    const displayName = summaryBookName ?? missingSummaryBookName;
    const normalize = names => [...new Set((Array.isArray(names) ? names : [])
        .filter(Boolean).map(name => displayName && isOwnBook(name) ? displayName : name))];
    const selected = normalize(saved);
    const readableBooks = selected.filter(name => name !== missingSummaryBookName);
    return { bookNames: normalize(books), selectedBooks: selected, readableBooks, summaryBookName, missingSummaryBookName, target, summaryUnavailable };
}

export async function readMemoryWorldbookEntries(context, { source, selectedBooks }) {
    const mode = getSummaryStorageMode();
    const scoped = mode === SCOPED_WORLDBOOK_MODE;
    const scope = captureChatScope(context);
    const identity = scoped ? chatLedgerIdentity(context) : null;
    const isCurrent = () => {
        if (getSummaryStorageMode() !== mode) return false;
        if (!scoped) return true;
        const current = getContext();
        return chatScopesMatch(scope, captureChatScope(current)) && identity === chatLedgerIdentity(current);
    };
    if (!isCurrent()) return null;

    let bookNames = Array.isArray(selectedBooks) ? selectedBooks : [];
    if (source !== 'manual') {
        const { primary, additional } = await safeCharLorebooks({ type: 'all' });
        bookNames = [primary, ...(additional || [])];
    }
    const selection = await resolveMemoryWorldbookSelection(context, bookNames);
    const entries = [];
    let scopedBook = null;
    for (const bookName of selection.readableBooks) {
        if (!isCurrent()) return null;
        if (selection.summaryUnavailable && bookName === selection.summaryBookName) {
            scopedBook = { name: bookName, unavailable: true };
        } else if (selection.target && bookName === selection.summaryBookName) {
            try {
                const book = await loadSummaryWorldInfo(selection.target);
                const summaries = (await activeSummaryEntries(book)).filter(entry => typeof entry.content === 'string' && entry.content.trim());
                const manifest = findActiveSegmentedManifest(book)?.manifest;
                const legacy = manifest ? null : findActiveLegacyLedger(book);
                const latestSegment = manifest?.segments?.reduce((latest, segment) =>
                    segment.loaded && (!latest || segment.endFloor > latest.endFloor) ? segment : latest, null);
                const latestUid = manifest?.tail.batches?.length ? manifest.tail.entryUid : latestSegment?.entryUid;
                const latest = latestUid == null ? legacy?.entry : Object.entries(book.entries).find(([key, entry]) =>
                    String(entry?.uid ?? key) === String(latestUid))?.[1];
                const legacyProgress = legacy ? parseLedgerForRefinement(legacy.entry.content) : null;
                const floor = manifest?.lastSummarizedFloor ?? (legacyProgress?.progressSeal ? legacyProgress.totalFloors : null);
                scopedBook = { name: bookName, count: summaries.length, floor };
                entries.push(...summaries.map(entry => ({
                    ...entry, bookName, enabled: true, constant: true, scopedSummary: true, scopedLatest: entry === latest,
                })));
            } catch (error) {
                if (!isCurrent()) return null;
                scopedBook = { name: bookName, unavailable: true };
                console.warn('[Amily2] 无法读取当前聊天总结:', error?.code || 'invalid-ledger');
            }
        }
        if (isScopedWorldbookName(bookName) || !isCurrent()) continue;
        const bookEntries = await safeLorebookEntries(bookName);
        for (const entry of bookEntries || []) {
            if (scoped && (isManagedSummary(entry) || isLegacySummaryArchive(entry))) continue;
            entries.push({ ...entry, bookName });
        }
    }
    return isCurrent() ? { entries, scopedBook, hasBooks: selection.readableBooks.length > 0, isCurrent } : null;
}

const memoryEntrySeparator = '\n\n---\n\n';

function formatMemoryWorldbookEntry(entry) {
    const keys = [...new Set([...(entry.key || []), ...(entry.keys || [])])].filter(Boolean).join('、');
    const name = entry.comment || `Entry ${entry.uid}`;
    return `【世界书条目：${name}。绿灯触发关键词：${keys}】\n内容：${entry.content}`;
}

export function packScopedWorldbookBlocks(blocks, report) {
    // Reserve the newest summary first, then serialize in ledger order.
    const latest = blocks.find(block => block.latest);
    const priority = latest ? [latest, ...blocks.filter(block => block !== latest)] : blocks;
    const included = new Set();
    let length = 0;
    let last = null;
    for (const block of priority) {
        // EJS can consume whitespace in the join following an entry.
        const join = last ? (block.index > last.index ? last.separator : block.separator) : '';
        const next = length + block.text.length + join.length;
        if (report.limit !== null && next > report.limit) continue;
        included.add(block);
        length = next;
        if (!last || block.index > last.index) last = block;
    }
    const selected = blocks.filter(block => included.has(block));
    const summaryInserted = selected.filter(block => block.summary).length;
    const total = report.inserted + report.omitted;
    return {
        included,
        content: selected.map(block => block.text + (block === last ? '' : block.separator)).join(''),
        report: {
            ...report, status: selected.length ? 'included' : total ? 'budget' : report.status,
            inserted: selected.length, omitted: total - selected.length, summaryInserted,
            summaryOmitted: report.summaryInserted + report.summaryOmitted - summaryInserted,
        },
    };
}

function packScopedWorldbook(entries, report) {
    const blocks = entries.map((entry, index) => ({
        index, text: formatMemoryWorldbookEntry(entry), bodyLength: entry.content.length, separator: memoryEntrySeparator,
        summary: entry.scopedSummary === true, latest: entry.scopedLatest === true,
    }));
    const packed = packScopedWorldbookBlocks(blocks, {
        ...report, omitted: blocks.length, summaryOmitted: blocks.filter(block => block.summary).length,
    });
    // The main EJS request alone may also evaluate an oversized latest template that could shrink.
    const ejsBlocks = blocks.filter(block => packed.included.has(block) || (report.limit > 0 && block.latest
        && block.text.includes('<%') && block.text.match(/<%/g).length === (block.text.match(/%>/g) || []).length));
    if (!ejsBlocks.some(block => block.text.includes('<%'))) return { content: packed.content, report: packed.report };
    // Consecutive skipped literals share a position in EJS. Their text stays out of the template.
    const staticGaps = [];
    if (report.limit > 0 && packed.report.omitted) {
        let next = 0;
        for (const block of blocks) {
            if (block === ejsBlocks[next]) next++;
            else if (block.text.trimEnd().length <= report.limit && !block.text.includes('<%')) {
                (staticGaps[next] ??= []).push(block);
            }
        }
    }
    return { content: packed.content, report: packed.report, ejsBlocks, staticGaps };
}

export async function getPlotOptimizedWorldbookPlan(context, apiSettings, isConcurrent = false) {
    const panel = $('#amily2_plot_optimization_panel');
    let liveSettings = {};

    const scoped = getSummaryStorageMode() === SCOPED_WORLDBOOK_MODE;
    const isPanelReady = !scoped && panel.length > 0 && panel.find('#amily2_opt_worldbook_entry_list_container input[type="checkbox"]').length > 0;

    if (isConcurrent) {
        // This is a concurrent call, force use of passed apiSettings
        console.log('[剧情优化大师] 检测到并发调用，强制使用传入的并发世界书设置。');
        liveSettings = {
            worldbookEnabled: apiSettings.plotOpt_worldbook_enabled,
            worldbookSource: apiSettings.plotOpt_worldbook_source || 'character',
            selectedWorldbooks: apiSettings.plotOpt_selectedWorldbooks || [],
            autoSelectWorldbooks: apiSettings.plotOpt_autoSelectWorldbooks || [],
            worldbookCharLimit: apiSettings.plotOpt_worldbookCharLimit,
            enabledWorldbookEntries: null, // Let the logic below handle it based on selected books.
        };
    } else if (isPanelReady) {
        // This is a main call and the panel is ready, read from UI.
        liveSettings.worldbookEnabled = panel.find('#amily2_opt_worldbook_enabled').is(':checked');
        liveSettings.newMemoryLogicEnabled = panel.find('#amily2_opt_new_memory_logic_enabled').is(':checked');
        liveSettings.worldbookSource = panel.find('input[name="amily2_opt_worldbook_source"]:checked').val() || 'character';
        
        liveSettings.selectedWorldbooks = [];
        if (liveSettings.worldbookSource === 'manual') {
            panel.find('#amily2_opt_worldbook_checkbox_list input[type="checkbox"]:not(.amily2_opt_wb_auto_check):checked').each(function() {
                liveSettings.selectedWorldbooks.push($(this).val());
            });
        }

        liveSettings.autoSelectWorldbooks = [];
        panel.find('#amily2_opt_worldbook_checkbox_list input.amily2_opt_wb_auto_check:checked').each(function() {
            liveSettings.autoSelectWorldbooks.push($(this).data('book'));
        });

        liveSettings.worldbookCharLimit = parseInt(panel.find('#amily2_opt_worldbook_char_limit').val(), 10) || 60000;
        liveSettings.contextLimit = parseInt(panel.find('#amily2_opt_context_limit').val(), 10) || 5;

        let enabledEntries = {};
        panel.find('#amily2_opt_worldbook_entry_list_container input[type="checkbox"]:checked').each(function() {
            const bookName = $(this).data('book');
            const uid = parseInt($(this).data('uid'));
            if (!enabledEntries[bookName]) {
                enabledEntries[bookName] = [];
            }
            enabledEntries[bookName].push(uid);
        });
        liveSettings.enabledWorldbookEntries = enabledEntries;
    } else {
        // Fallback for main call when panel is not ready.
        if (!scoped && panel.length > 0) {
            console.warn('[剧情优化大师] 检测到UI面板但内容未完全加载，回退到使用已保存的设置。');
        } else if (!scoped) {
            console.warn('[剧情优化大师] 未找到设置面板，世界书功能将使用已保存的设置。');
        }

        // The new mode resolves before-generation settings from the active card,
        // even while the UI is still showing a previously opened chat.
        const cardSettings = scoped ? characters[context?.characterId]?.data?.extensions?.[extensionName] : null;
        liveSettings = {
            worldbookEnabled: apiSettings.plotOpt_worldbookEnabled,
            newMemoryLogicEnabled: apiSettings.plotOpt_newMemoryLogicEnabled,
            worldbookSource: cardSettings?.plotOpt_worldbookSource ?? (apiSettings.plotOpt_worldbookSource || 'character'),
            selectedWorldbooks: cardSettings?.plotOpt_selectedWorldbooks ?? apiSettings.plotOpt_selectedWorldbooks,
            autoSelectWorldbooks: cardSettings?.plotOpt_autoSelectWorldbooks ?? apiSettings.plotOpt_autoSelectWorldbooks ?? [],
            worldbookCharLimit: apiSettings.plotOpt_worldbookCharLimit,
            contextLimit: apiSettings.plotOpt_contextLimit ?? apiSettings.plotOpt_contextTurnCount ?? 5,
            enabledWorldbookEntries: cardSettings?.plotOpt_enabledWorldbookEntries ?? apiSettings.plotOpt_enabledWorldbookEntries,
        };
    }

    const limit = liveSettings.worldbookCharLimit;
    const numericLimit = scoped && limit != null ? Number(limit) : NaN;
    const report = scoped ? {
        status: 'empty', summaryStatus: null, floor: null,
        inserted: 0, omitted: 0, summaryInserted: 0, summaryOmitted: 0,
        limit: Number.isFinite(numericLimit) ? Math.max(0, Math.trunc(numericLimit)) : null,
    } : null;
    const result = (content = '') => ({ content, report });
    if (!liveSettings.worldbookEnabled) {
        if (report) report.status = 'disabled';
        return result();
    }

    if (!context) {
        console.warn('[剧情优化大师] context 未提供，无法获取世界书内容。');
        if (report) report.status = 'unavailable';
        return result();
    }

    try {
        const read = await readMemoryWorldbookEntries(context, {
            source: liveSettings.worldbookSource, selectedBooks: liveSettings.selectedWorldbooks,
        });
        if (!read?.isCurrent()) {
            if (report) report.status = 'unavailable';
            return result();
        }
        if (report) {
            const summary = read.scopedBook;
            report.summaryStatus = !summary ? 'unselected' : summary.unavailable ? 'unavailable' : summary.count ? 'ready' : 'empty';
            report.floor = summary?.floor ?? null;
            if (summary?.unavailable) report.status = 'unavailable';
        }
        if (!read.entries.length) return result();
        
        const enabledEntriesMap = liveSettings.enabledWorldbookEntries; // Can be null for concurrent
        const autoSelectedBooks = liveSettings.autoSelectWorldbooks || [];

        const userEnabledEntries = read.entries.filter(entry => {
            if (!entry.enabled) return false;
            if (entry.scopedSummary) return true;

            // New Memory Logic
            if (liveSettings.newMemoryLogicEnabled) {
                const character = characters[context.characterId];
                const charName = character ? (character.data?.name || character.name) : null;
                
                if (charName && entry.bookName === `Amily2_Memory_${charName}`) {
                    const keywords = [...new Set([...(entry.key || []), ...(entry.keys || [])])];
                    if (keywords.some(k => k.includes('索引'))) {
                        entry.constant = true; // Blue Light (Constant)
                        entry.prevent_recursion = true; // Prevent Index from triggering other entries
                    } else {
                        // Ensure it's not constant unless it was already constant in ST (which we might want to respect, or override?)
                        // The requirement says: "其余的绿灯条目，则依照SittlyTavern原本的绿灯关键词的触发逻辑"
                        // This implies we should treat them as potential Green Lights.
                        // In my logic, if entry.constant is false, it becomes a Green Light candidate.
                        // However, ST entries have a `constant` property. `safeLorebookEntries` returns it.
                        // If the entry was originally constant in ST, should we keep it constant?
                        // The requirement says "原逻辑转换...".
                        // "只要关键词里面包含索引，则将所有索引条目发送给我们的模型。"
                        // "而其余的绿灯条目..."
                        // This implies we are redefining what is constant/triggered based on this logic.
                        // So I will force constant=false if it doesn't have "索引".
                        entry.constant = false;
                    }
                    return true; // Always include as candidate
                }
            }

            // For concurrent calls where enabledWorldbookEntries is null, or for books marked as "auto-select",
            // we consider all enabled entries within that book as selected.
            const isAuto = autoSelectedBooks.includes(entry.bookName);
            if (isConcurrent || isAuto) {
                entry.constant = true; // Force as constant if auto-selected or concurrent
                return true;
            }

            // For main calls with manual entry selection
            if (scoped || enabledEntriesMap) {
                const isChecked = isMemoryEntryChecked(entry, enabledEntriesMap, scoped);
                
                if (isChecked) {
                    entry.constant = true; // Force as constant if checked in UI
                }
                // If not checked, it relies on its own constant/green-light status.
                return true; 
            }
            
            // Default case if something goes wrong (should not be reached)
            return false;
        });

        if (userEnabledEntries.length === 0) return result();
        
        let messagesToScan = context.chat;
        if (liveSettings.contextLimit > 0) {
            messagesToScan = context.chat.slice(-liveSettings.contextLimit);
        }
        const chatHistory = messagesToScan.map(message => message.mes).join('\n').toLowerCase();
        const getEntryKeywords = (entry) => [...new Set([...(entry.key || []), ...(entry.keys || [])])]
            .filter(k => k && k.trim().length > 0)
            .map(k => k.toLowerCase());

        const blueLightEntries = userEnabledEntries.filter(entry => entry.constant);
        let pendingGreenLights = userEnabledEntries.filter(entry => !entry.constant);
        
        const triggeredEntries = new Set([...blueLightEntries]);

        // 禁用递归扫描，防止总结/索引条目触发所有内容。
        // 仅扫描聊天记录。
        for (const entry of pendingGreenLights) {
            const keywords = getEntryKeywords(entry);
            const secondaryKeys = (entry.secondary_keys || []).filter(k => k && k.trim().length > 0).map(k => k.toLowerCase());
            const selectiveKeys = (entry.selective || []).filter(k => k && k.trim().length > 0).map(k => k.toLowerCase());
            
            // 仅检查聊天记录，忽略其他条目的内容（防止递归触发）
            const checkText = chatHistory;
            
            const hasPrimary = keywords.length > 0 && keywords.some(k => checkText.includes(k));
            const hasSecondary = secondaryKeys.length === 0 || secondaryKeys.some(k => checkText.includes(k));
            const hasSelective = selectiveKeys.length > 0 && selectiveKeys.some(k => checkText.includes(k));

            let isTriggered = hasPrimary && hasSecondary && !hasSelective;

            if (isTriggered) {
                triggeredEntries.add(entry);
            }
        }

        const finalEntries = Array.from(triggeredEntries);
        
        // 当前聊天总结优先，其余条目沿用索引、触发、常驻的顺序。
        finalEntries.sort((a, b) => {
            const isIndex = (e) => e.constant && e.prevent_recursion;
            const isTriggered = (e) => !e.constant;
            
            const getPriority = (e) => {
                if (e.scopedSummary) return 0;
                if (isIndex(e)) return 1;
                if (isTriggered(e)) return 2;
                return 3; // 其他常驻
            };

            return getPriority(a) - getPriority(b);
        });

        if (report?.summaryStatus === 'ready') {
            return packScopedWorldbook(finalEntries.filter(entry => typeof entry.content === 'string' && entry.content.trim()), report);
        }

        const finalContent = finalEntries.map(formatMemoryWorldbookEntry).filter(Boolean);
        if (finalContent.length === 0) return result();

        const combinedContent = finalContent.join(memoryEntrySeparator);
        
        const truncated = combinedContent.length > limit;
        const content = truncated ? combinedContent.substring(0, limit) : combinedContent;
        if (truncated) {
            console.log(`[剧情优化大师] 世界书内容 (${combinedContent.length} chars) 超出限制 (${limit} chars)，将被截断。`);
        }
        if (report) {
            // A partial ordinary entry still contributes text to the request.
            let start = 0;
            for (const block of finalContent) {
                if (start >= content.length) break;
                report.inserted++;
                start += block.length + memoryEntrySeparator.length;
            }
            report.omitted = finalContent.length - report.inserted;
            report.status = truncated ? 'budget' : 'included';
        }
        return result(content);

    } catch (error) {
        console.error(`[剧情优化大师] 处理世界书逻辑时出错:`, error);
        if (report) report.status = 'unavailable';
        return result();
    }
}

export async function getPlotOptimizedWorldbookContent(context, apiSettings, isConcurrent = false) {
    return (await getPlotOptimizedWorldbookPlan(context, apiSettings, isConcurrent)).content;
}

let legacyWorldbookChatEpoch = 0;
eventSource.on(event_types.CHAT_CHANGED, () => { legacyWorldbookChatEpoch += 1; });

function legacyWorldbookScope() {
    if (getSummaryStorageMode() === SCOPED_WORLDBOOK_MODE) return null;
    const context = getContext();
    if (!context || context.characterId == null || context.characterId === ''
        || (context.groupId != null && context.groupId !== '')) return null;
    const character = characters[context.characterId];
    if (!character) return null;
    return { ...captureChatScope(context), switchEpoch: legacyWorldbookChatEpoch,
        characterId: context.characterId, avatar: character.avatar,
        primaryBook: character.data?.extensions?.world,
        books: JSON.stringify(world_names) };
}

const switchLegacyWorldbooks = createLegacyWorldbookSwitch({
    prefix: LOREBOOK_PREFIX,
    getScope: legacyWorldbookScope,
    resolveTargets: async () => {
        const marker = await getChatIdentifier();
        if (!marker || marker.startsWith('unknown_chat')) throw new Error('Missing legacy marker');
        const linked = await safeCharLorebooks({ type: 'all' });
        return { marker: `${LOREBOOK_PREFIX}${marker}`,
            books: [linked.primary, ...(linked.additional || []), `${DEDICATED_LOREBOOK_NAME}-${marker}`]
                .filter(book => book && world_names.includes(book)) };
    },
    readBook: book => loadBookFresh(book, { cache: null }),
    withLock: action => withLoreLock('legacy-worldbook-switch', action),
    saveBook: (book, draft, guard) => saveBookStrictUnlocked(book, draft, {
        fetchImpl: createLegacySwitchFetch(globalThis.fetch, book, draft, guard.beforeDispatch),
    }),
    confirm: async preview => {
        const result = await callGenericPopup(buildLegacySwitchPreview(preview, { document, t }),
            POPUP_TYPE.CONFIRM, '', {
                okButton: t(preview.changes ? 'summaryWorkflow.legacyWorldbookSwitch.apply' : 'summaryWorkflow.legacyWorldbookSwitch.keep'),
                cancelButton: t('actions.cancel'), wider: true,
            });
        return result === true || (typeof result === 'number' && result === POPUP_RESULT.AFFIRMATIVE);
    },
});

export async function manageLorebookEntriesForChat() {
    const result = await switchLegacyWorldbooks();
    if (['inactive', 'empty', 'unchanged'].includes(result.status)) return result;
    const message = t(`summaryWorkflow.legacyWorldbookSwitch.${result.status}`, {
        count: result.written.length,
    });
    const notify = result.status === 'saved' ? toastr.success : toastr.warning;
    // Notifications render HTML in some hosts; never include book names or raw errors.
    notify(message, t('summaryWorkflow.legacyWorldbookSwitch.title'));
    return result;
}
