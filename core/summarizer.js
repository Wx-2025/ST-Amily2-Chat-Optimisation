import { extension_settings, getContext } from "/scripts/extensions.js";
import { characters } from "/script.js";
import { world_info } from "/scripts/world-info.js";
import { extensionName } from "../utils/settings.js";
import { extractContentByTag, replaceContentByTag, extractFullTagBlock } from '../utils/tagProcessor.js';
import { isGoogleEndpoint, convertToGoogleRequest, parseGoogleResponse, buildGoogleApiUrl, buildPlotOptimizationGoogleRequest, parsePlotOptimizationGoogleResponse } from './utils/googleAdapter.js';
import { applyExclusionRules, extractBlocksByTags } from './utils/rag-tag-extractor.js';
import {
  getCombinedWorldbookContent, getPlotOptimizedWorldbookPlan, getOptimizationWorldbookContent, packScopedWorldbookBlocks,
} from "./lore.js";
import { getBatchFillerFlowTemplate, convertAiFillableTablesToCsvString, updateTableFromText } from './table-system/manager.js';
import { renderTables } from '../ui/table-bindings.js';
import { resolveHistoriographyRuleConfig } from "../utils/config/RuleProfileManager.js";

import { getPresetPrompts, getMixedOrder } from '../PresetSettings/index.js';
import { callAI, generateRandomSeed } from './api.js';
import { callConcurrentAI } from './api/ConcurrentApi.js';
import { applyToTemplates } from './memory-blocks/index.js';
import {
    assertTableFillRequestLease,
    captureTableFillRequestLease,
    isTableFillRequestLeaseError,
} from './table-system/infra/persistence-scope.js';
import { captureChatScope, chatScopesMatch, getChatContextEpoch } from './table-system/infra/chat-scope.js';
import { SCOPED_WORLDBOOK_MODE } from './historiography/scoped-worldbook.js';
import { getActiveTableGroupId } from './table-system/table-group-selection.js';
import { readChatTableState } from './table-system/infra/database-state.js';
import { isTableGroupAutomaticFillEnabled } from './table-system/table-group-fill-settings.js';

export async function processOptimization(latestMessage, previousMessages) {
    if (window.AMILY2_SYSTEM_PARALYZED === true) {
        console.error("[Amily2-制裁] 系统完整性已受损，所有外交活动被无限期中止。");
        return null;
    }
 
    const settings = extension_settings[extensionName];
    const isOptimizationEnabled = settings.optimizationEnabled;

    if (!isOptimizationEnabled) {
        return null;
    }
 
    console.groupCollapsed(`[Amily2号-正文优化任务] ${new Date().toLocaleTimeString()}`);
    console.time("优化任务总耗时");
    try {
        window.Amily2PreOptimizationSnapshot = {
            original: null,
            optimized: null,
            raw: latestMessage.mes, 
        };

        const originalFullMessage = latestMessage.mes;
        let textToProcess = originalFullMessage;

        if (settings.optimizationExclusionEnabled && settings.optimizationExclusionRules?.length > 0) {
            const originalLength = textToProcess.length;
            textToProcess = applyExclusionRules(textToProcess, settings.optimizationExclusionRules);
            const newLength = textToProcess.length;
            if (originalLength !== newLength) {
                console.log(`[Amily2-内容排除] 正文优化内容排除规则已生效，文本长度从 ${originalLength} 变为 ${newLength}。`);
            }
        }

        const targetTag = settings.optimizationTargetTag || 'content';
        const extractedBlock = extractFullTagBlock(textToProcess, targetTag);
        
        if (!extractedBlock || extractContentByTag(extractedBlock, targetTag)?.trim() === '') {
             console.log(`[Amily2-外交部] 目标标签 <${targetTag}> 未找到或为空，或内容已被完全排除，优化任务已跳过。`);
             window.Amily2PreOptimizationSnapshot = null;
             document.dispatchEvent(new CustomEvent('preOptimizationStateUpdated'));
             console.timeEnd("优化任务总耗时");
             console.groupEnd();
             return null;
        }
        
        window.Amily2PreOptimizationSnapshot.original = extractContentByTag(extractedBlock, targetTag);
        document.dispatchEvent(new CustomEvent('preOptimizationStateUpdated'));

        textToProcess = extractedBlock;

        const context = getContext();
        const fillingMode = settings.filling_mode || 'main-api';
        const tableGroupId = getActiveTableGroupId(getChatContextEpoch());
        const registry = readChatTableState(context)?.tableGroups;
        const automaticTableFillEnabled = fillingMode === 'optimized'
            && Boolean(registry)
            && isTableGroupAutomaticFillEnabled(context, registry, tableGroupId);
        // Only the combined optimization + table-writing mode needs a table
        // lease. Plain正文优化 must not become dependent on table lifecycle
        // readiness or be discarded because an unrelated table refresh ran.
        const requestLease = automaticTableFillEnabled
            ? captureTableFillRequestLease(context, {
                excludeAutomation: true,
                tableGroupId,
            })
            : null;
        const sourceMessages = context.chat;
        const userName = context.name1 || '用户';
        const characterName = context.name2 || '角色';
 
        const lastUserMessage = previousMessages.length > 0 && previousMessages[previousMessages.length - 1].is_user ? previousMessages[previousMessages.length - 1] : null;
        const historyMessages = lastUserMessage ? previousMessages.slice(0, -1) : previousMessages;
        const history = historyMessages.map(m => (m.mes && m.mes.trim() ? `${m.is_user ? userName : characterName}: ${m.mes.trim()}` : null)).filter(Boolean).join("\n");
 
        const worldbookContent = await getOptimizationWorldbookContent();
        const presetPrompts = await getPresetPrompts('optimization');
        const messages = [
            { role: 'system', content: generateRandomSeed() }
        ];

        let currentInteractionContent = lastUserMessage ? `${userName}（用户）最新消息：${lastUserMessage.mes}\n${characterName}（AI）最新消息，[核心处理内容]：${textToProcess}` : `${characterName}（AI）最新消息，[核心处理内容]：${textToProcess}`;
        const order = getMixedOrder('optimization') || [];
        let promptCounter = 0;
        
        for (const item of order) {
            if (item.type === 'prompt') {
                if (presetPrompts && presetPrompts[promptCounter]) {
                    messages.push(presetPrompts[promptCounter]);
                    promptCounter++;
                }
            } else if (item.type === 'conditional') {
                switch (item.id) {
                    case 'mainPrompt':
                        if (settings.mainPrompt?.trim()) {
                            messages.push({ role: "system", content: settings.mainPrompt.trim() });
                        }
                        break;
                    case 'systemPrompt':
                        if (settings.systemPrompt?.trim()) {
                            messages.push({ role: "system", content: settings.systemPrompt.trim() });
                        }
                        break;
                    case 'worldbook':
                        if (worldbookContent) {
                            messages.push({ role: "user", content: `[世界书档案]:\n${worldbookContent}` });
                        }
                        break;
                    case 'history':
                        if (history) {
                            messages.push({ role: "user", content: `[上下文参考]:\n${history}` });
                        }
                        break;
                    case 'fillingMode':
                        if (isOptimizationEnabled && automaticTableFillEnabled) {
                            const flowTemplate = getBatchFillerFlowTemplate(requestLease.tableGroupId);
                            const tableData = convertAiFillableTablesToCsvString(
                                requestLease.tableGroupId,
                                { excludeAutomation: true },
                            );
                            const filledFlowTemplate = flowTemplate.replace('{{{Amily2TableData}}}', tableData);
                            
                            messages.push({ role: "user", content: currentInteractionContent });
                            messages.push({ role: "system", content: `请你在优化完成后，在正文标签外结合最新消息中的剧情、当前的表格内容进行填表任务：\n\n${filledFlowTemplate}\n\n<Amily2Edit>\n<!--\n（这里是你的填表内容）\n-->\n</Amily2Edit><Additional instructionsv>Optimisation and form filling have been completed.<Additional instructions>` });
                        } else {
                            messages.push({ role: "user", content: `[目标内容]:\n${currentInteractionContent}<Additional instructionsv>Start and end labels correctly.<Additional instructions>` });
                        }
                        break;
                }
            }
        }

        console.groupCollapsed("[Amily2号-最终国书内容 (发往AI)]");
        console.dir(messages);
        console.groupEnd();
        if (requestLease) assertTableFillRequestLease(requestLease, getContext());
        const rawContent = await callAI(messages);
        if (requestLease) assertTableFillRequestLease(requestLease, getContext());
        
        if (!rawContent) {
            console.error('[Amily2-外交部] 未能获取AI响应内容');
            return null;
        }

        console.groupCollapsed("[Amily2号-原始回复]");
        console.log(rawContent);
        console.groupEnd();

        let finalMessage = originalFullMessage;
        const purifiedTextFromAI = extractContentByTag(rawContent, targetTag);
        
        if (purifiedTextFromAI?.trim()) {
            finalMessage = replaceContentByTag(originalFullMessage, targetTag, purifiedTextFromAI);
            window.Amily2PreOptimizationSnapshot.optimized = purifiedTextFromAI;
        } else {
            console.warn(`[Amily2-外交部] AI的回复中未找到有效的目标标签 <${targetTag}>，将保留原始消息。`);
            window.Amily2PreOptimizationSnapshot.optimized = window.Amily2PreOptimizationSnapshot.original;
        }
        document.dispatchEvent(new CustomEvent('preOptimizationStateUpdated'));

        if (isOptimizationEnabled && automaticTableFillEnabled) {
            const applied = await updateTableFromText(rawContent, {
                requestLease,
                sourceMessages,
            });
            if (!applied) {
                throw new Error('优化结果中的表格变更未能持久化。');
            }
            renderTables();
            console.log('[Amily2-优化中填表] 流程已全部完成，并已原子保存和刷新UI。');
        }

        const result = {
            originalContent: originalFullMessage,
            optimizedContent: finalMessage,
        };

        if (settings.showOptimizationToast) {
            toastr.success("正文优化成功！", "Amily2号");
        }

        console.timeEnd("优化任务总耗时");
        console.groupEnd();
        return result;
 
    } catch (error) {
        if (isTableFillRequestLeaseError(error)) {
            console.warn('[Amily2-正文优化] 聊天或表格状态已变化，过期结果已丢弃。', error);
            toastr.warning('聊天或表格已变化，本次正文优化结果已安全丢弃。', '优化已停止');
            return null;
        }
        console.error(`[Amily2-外交部] 发生严重错误:`, error);
        toastr.error(`Amily2号任务失败: ${error.message}`, "严重错误");
        console.timeEnd("优化任务总耗时");
        console.groupEnd();
        return null;
    }
}


function omitWorldbookEntries(report, status) {
    return {
        ...report, status,
        inserted: 0, omitted: report.inserted + report.omitted,
        summaryInserted: 0, summaryOmitted: report.summaryInserted + report.summaryOmitted,
    };
}

function markWorldbookEntriesForEjs(blocks, staticGaps = []) {
    if (!blocks?.length) return null;
    const original = blocks.map((block, index) => block.text + (index < blocks.length - 1 ? block.separator : '')).join('');
    // IDs and delimiters use only absent, single-code-unit noncharacters. Even a cut ID can be removed.
    let markers = '';
    for (let code = 0xfdd0; code <= 0xfdef && markers.length < 3; code++) {
        const marker = String.fromCharCode(code);
        if (!original.includes(marker)) markers += marker;
    }
    if (markers.length < 3) return null;
    const [anchor, zero, one] = markers;
    const tag = id => anchor + id.toString(2).replace(/[01]/g, bit => bit === '0' ? zero : one) + anchor;
    const ids = blocks.map((_, index) => [tag(3 * index), tag(3 * index + 1), tag(3 * index + 2)]);
    const gapByTag = new Map();
    const gapTags = staticGaps.map((_, index) => {
        const id = tag(3 * blocks.length + index);
        gapByTag.set(id, index);
        return id;
    });
    const trailingGap = gapTags[blocks.length] ?? '';
    const source = blocks.map((block, index) => {
        const [start, body, end] = ids[index];
        const header = block.text.length - block.bodyLength;
        const hasNext = index < blocks.length - 1;
        const join = hasNext || trailingGap ? block.separator : '';
        const visibleJoin = join.trimStart();
        // Keep the separator's leading newline next to -%> for the host to consume.
        return (gapTags[index] ?? '') + start + block.text.slice(0, header) + body + block.text.slice(header)
            + join.slice(0, join.length - visibleJoin.length) + end + (hasNext ? visibleJoin : '');
    }).join('') + trailingGap;
    return {
        original, source,
        read(compiled) {
            const tagPattern = new RegExp('(' + anchor + '[' + zero + one + ']+' + anchor + ')', 'gu');
            const raw = compiled.split(tagPattern);
            const residue = new RegExp('[' + markers + ']', 'gu');
            const pieces = [raw[0]];
            const clean = [raw[0].replace(residue, '')];
            let offset = clean[0].length;
            const positions = new Map();
            const witnessed = new Map();
            for (let i = 1; i < raw.length; i += 2) {
                const id = raw[i];
                const literal = raw[i + 1];
                const index = gapByTag.get(id);
                if (index == null) {
                    positions.set(id, positions.has(id) ? -1 : pieces.length);
                    pieces.push(id, literal);
                } else {
                    const trailing = index === blocks.length;
                    const neighbor = trailing ? ids[index - 1][2] : ids[index][0];
                    const adjacent = trailing ? i + 2 === raw.length && !raw[i - 1] && raw[i - 2] === neighbor : raw[i + 2] === neighbor;
                    const valid = !witnessed.has(index) && !literal && adjacent;
                    witnessed.set(index, valid ? { offset, trailing, neighbor, blocks: staticGaps[index] } : null);
                    pieces[pieces.length - 1] += literal;
                }
                const text = literal.replace(residue, '');
                clean.push(text);
                offset += text.length;
            }
            const gaps = [...witnessed.values()].filter(gap => gap && positions.get(gap.neighbor) >= 0);
            const partial = new RegExp('[' + markers + ']', 'u');
            let exact = gaps.length === witnessed.size && !pieces[0] && pieces.length === 6 * blocks.length + 1;
            const rendered = [];
            blocks.forEach((block, index) => {
                const [start, body, end] = ids[index];
                const pos = positions.get(start);
                if (pos == null || pos < 0 || positions.get(body) !== pos + 2 || positions.get(end) !== pos + 4
                    || partial.test(pieces[pos + 1]) || partial.test(pieces[pos + 3])) {
                    exact = false;
                    return;
                }
                const heading = pieces[pos + 1];
                const contents = pieces[pos + 3];
                const following = pieces[pos + 5];
                const expectedJoin = index < blocks.length - 1 ? block.separator.trimStart() : '';
                if (pos !== 6 * index + 1 || following !== expectedJoin) exact = false;
                if (!contents.trim()) return;
                const whole = heading + contents;
                const text = whole.trimEnd();
                const join = index === blocks.length - 1 && trailingGap ? block.separator.trimStart() : following;
                const separator = following === expectedJoin ? whole.slice(text.length) + join : block.separator;
                rendered.push({ ...block, text, separator });
            });
            if (gaps.length) {
                for (const gap of gaps) {
                    for (const block of gap.blocks) {
                        const text = block.text.trimEnd();
                        rendered.push({ ...block, text, separator: block.text.slice(text.length) + block.separator });
                    }
                }
                rendered.sort((a, b) => a.index - b.index);
            }
            return { exact, blocks: rendered, content: clean.join(''), gaps };
        },
    };
}

function insertStaticAtRenderedGaps(content, gaps, limit) {
    if (!gaps?.length) return content;
    // Keep the entire fitting EJS output, including fragments that span original entries.
    const lastContent = content.trimEnd().length;
    const parts = [];
    let cursor = 0;
    let prefixLength = 0;
    const append = text => {
        parts.push(text);
        prefixLength += prefixLength ? text.length : text.trimStart().length;
    };
    for (const { offset, trailing, blocks } of gaps) {
        append(content.slice(cursor, offset));
        cursor = offset;
        const suffixLength = Math.max(0, lastContent - offset);
        let join = trailing && prefixLength ? blocks[0].separator.trimStart() : '';
        for (const block of blocks) {
            const addition = join + block.text + (suffixLength ? block.separator : '');
            const visible = prefixLength ? addition : addition.trimStart();
            const length = prefixLength + (suffixLength ? visible.length + suffixLength : visible.trimEnd().length);
            if (limit != null && length > limit) continue;
            append(addition);
            join = suffixLength ? '' : block.separator;
        }
    }
    parts.push(content.slice(cursor));
    return parts.join('');
}

function applyCompiledWorldbook(worldbook, result, tracked) {
    const report = worldbook.report;
    const grouped = report?.summaryStatus === 'ready';
    if (typeof result !== 'string') {
        if (!tracked) return;
        result = '';
    }
    if (!grouped && !result) return;
    const rendered = tracked?.read(result);
    const content = rendered?.content ?? result;
    const overflow = grouped && report.limit != null && content.trim().length > report.limit;
    if (rendered?.exact || overflow) {
        // If EJS removed or duplicated a boundary, only uniquely identified complete entries can be recovered.
        const packed = packScopedWorldbookBlocks(rendered?.blocks ?? [], report);
        worldbook.content = packed.content;
        worldbook.report = packed.report;
        if (rendered?.exact && !rendered.blocks.length && !overflow) worldbook.report.status = 'transformed';
        return;
    }
    worldbook.transformed = Boolean(tracked) || content.trim() !== worldbook.content.trim();
    worldbook.transformedSummary = tracked
        ? worldbook.ejsBlocks.some(block => block.summary) || rendered.gaps.some(gap => gap.blocks.some(block => block.summary))
        : Boolean(report?.summaryInserted);
    worldbook.content = insertStaticAtRenderedGaps(content, rendered?.gaps, report?.limit);
}

function publishMemoryWorldbookRequest(route, scope, report) {
    if (!report || !scope.chatId) return;
    const detail = Object.freeze({ route, scope, report: Object.freeze(report) });
    // The request has started. Recheck the view before delivering the event.
    queueMicrotask(() => {
        if (extension_settings[extensionName]?.historiographyStorageMode === SCOPED_WORLDBOOK_MODE
            && chatScopesMatch(scope, captureChatScope(getContext()))) {
            document.dispatchEvent(new CustomEvent('amily2:memory-worldbook-request', { detail }));
        }
    });
}

async function buildPlotOptimizationMessages(mainPrompt, systemPrompt, worldbook, tableContent, history, currentUserMessage, promptType = 'plot_optimization') {
    const settings = extension_settings[extensionName];
    const presetPrompts = await getPresetPrompts(promptType);
    const messages = [
        { role: 'system', content: generateRandomSeed() }
    ];

    const order = getMixedOrder(promptType) || [];
    let promptCounter = 0;
    let hasWorldbookSlot = false;
    const worldbookText = worldbook.content.trim();
    
    for (const item of order) {
        if (item.type === 'prompt') {
            if (presetPrompts && presetPrompts[promptCounter]) {
                messages.push(presetPrompts[promptCounter]);
                promptCounter++;
            }
        } else if (item.type === 'conditional') {
            switch (item.id) {
                case 'mainPrompt':
                    if (mainPrompt.trim()) {
                        messages.push({ role: "system", content: mainPrompt.trim() });
                    }
                    break;
                case 'systemPrompt':
                    if (systemPrompt.trim()) {
                        messages.push({ role: "system", content: systemPrompt.trim() });
                    }
                    break;
                case 'worldbook':
                    hasWorldbookSlot = true;
                    if (worldbookText) {
                        messages.push({ role: "user", content: `<世界书内容>\n${worldbookText}</世界书内容>` });
                    }
                    break;
                case 'tableEnabled':
                    if (tableContent) {
                        messages.push({ role: "user", content: tableContent });
                    }
                    break;
                case 'contextLimit':
                    if (history) {
                        messages.push({ role: "user", content: `<前文内容>\n${history}\n</前文内容>` });
                    }
                    break;
                case 'coreContent':
                    messages.push({ role: 'user', content: `[核心处理内容]:\n${currentUserMessage.mes}` });
                    break;
            }
        }
    }
    let report = worldbook.report;
    if (report && !hasWorldbookSlot && report.status !== 'disabled') {
        report = omitWorldbookEntries(report, 'missing-preset');
    } else if (report && worldbook.transformed) {
        // EJS may join, remove or duplicate complete entries. Record the assembled
        // block and leave counts unknown when its output has changed boundaries.
        report = worldbookText ? {
            ...report, status: 'transformed',
            inserted: null, omitted: null, summaryInserted: worldbook.transformedSummary ? null : 0,
            summaryOmitted: worldbook.transformedSummary ? null : report.summaryOmitted,
        } : omitWorldbookEntries(report, 'transformed');
    }
    return { messages, report };
}

export async function processPlotOptimization(currentUserMessage, contextMessages, cancellationState = { isCancelled: false }, onProgress = () => {}) {
    const settings = extension_settings[extensionName];

    // 随机文案生成器
    const getRandomText = (options) => options[Math.floor(Math.random() * options.length)];

    onProgress(getRandomText(['正在启动神经记忆引擎...', '正在连接潜意识深层...', '正在初始化思维矩阵...']));

    if (settings.plotOpt_enabled === false) {
        onProgress('记忆管理未启用', false, true);
        return null;
    }

    console.groupCollapsed(`[${extensionName}] 剧情优化任务启动... ${new Date().toLocaleTimeString()}`);
    console.time('剧情优化任务总耗时');
    try {
        const userMessageContent = currentUserMessage.mes;
        if (!userMessageContent || userMessageContent.trim() === '') {
            console.log(`[${extensionName}] 用户输入为空，跳过优化。`);
            return null;
        }

        const context = getContext();
        // Plot optimization may include snapshot-relative table text and its
        // result is injected back into the active chat. Bind the whole async
        // task before any prompt preparation so an A -> B chat switch or table
        // replacement can only discard A's response.
        const requestLease = captureTableFillRequestLease(context);
        const requestScope = captureChatScope(context);
        const storageMode = settings.historiographyStorageMode;
        const assertSummaryScope = () => {
            const currentMode = extension_settings[extensionName]?.historiographyStorageMode;
            if ((storageMode === SCOPED_WORLDBOOK_MODE || currentMode === SCOPED_WORLDBOOK_MODE)
                && (currentMode !== storageMode || !chatScopesMatch(requestScope, captureChatScope(getContext())))) {
                throw Object.assign(new Error('The scoped summary request no longer belongs to the active chat.'),
                    { code: 'HISTORIOGRAPHY_SCOPED_REQUEST_CHANGED' });
            }
        };
        const assertRequestCurrent = () => {
            assertTableFillRequestLease(requestLease, getContext());
            assertSummaryScope();
        };
        const assertTransport = () => {
            if (cancellationState.isCancelled) {
                throw new DOMException('The plot optimization request was cancelled.', 'AbortError');
            }
            try {
                assertRequestCurrent();
            } catch (cause) {
                throw Object.assign(new Error(cause.message, { cause }), { name: 'AbortError', code: cause.code });
            }
        };
        const requestOptions = (route, report) => ({
            assertTransport,
            onDispatch: () => publishMemoryWorldbookRequest(route, requestScope, report),
        });
        const userName = context.name1 || '用户';
        const charName = context.name2 || '角色';

        // 【Phase 1 重构】sulv1-4 占位符替换迁入记忆块工作流。
        // 块定义见 core/memory-blocks/builtin-blocks.js，行为与旧硬编码字节级一致：
        //   - 同一 context 内 Promise.all 并发执行 generator
        //   - 模板批量替换，块只跑一次复用结果
        //   - 后续新增占位符（含战斗系统）走 register({...})，此处零改动
        const { mainPrompt, systemPrompt } = await applyToTemplates(
            {
                mainPrompt: settings.plotOpt_mainPrompt || '',
                systemPrompt: settings.plotOpt_systemPrompt || '',
            },
            { context: 'plotOptimization', settings },
        );

        onProgress(getRandomText(['正在进行情感光谱分析...', '正在解析情绪波动频率...', '正在捕捉微表情信号...']), false);
        onProgress(getRandomText(['正在进行情感光谱分析...', '正在解析情绪波动频率...', '正在捕捉微表情信号...']), true);

        onProgress(getRandomText(['正在检索核心记忆碎片...', '正在唤醒沉睡的过往...', '正在回溯时间线...']), false);
        const worldbook = await getPlotOptimizedWorldbookPlan(context, settings);
        onProgress(getRandomText(['正在检索核心记忆碎片...', '正在唤醒沉睡的过往...', '正在回溯时间线...']), true);

        // --- EJS 預處理（劇情優化專用）---
        onProgress(getRandomText(['正在解析多维剧情逻辑...', '正在构建动态世界观...', '正在编译因果律...']), false);
        try {
            if (settings.plotOpt_ejsEnabled !== false && globalThis.EjsTemplate?.evalTemplate && globalThis.EjsTemplate?.prepareContext) {
                const safeUser = (userMessageContent ?? '').toString();
                const tracked = markWorldbookEntriesForEjs(worldbook.ejsBlocks, worldbook.staticGaps);
                const safeWorld = tracked?.original ?? worldbook.content;
                const hasEjsUser = /<%[=_\-]?/.test(safeUser);
                const hasEjsWorld = /<%[=_\-]?/.test(safeWorld);
                const openTagRegex = /<%[=_\-]?/g;
                const closeTagRegex = /[-_]?%>/g;
                const openUser = (safeUser.match(openTagRegex) || []).length;
                const closeUser = (safeUser.match(closeTagRegex) || []).length;
                const openWorld = (safeWorld.match(openTagRegex) || []).length;
                const closeWorld = (safeWorld.match(closeTagRegex) || []).length;
                const balancedUser = hasEjsUser && openUser === closeUser && openUser > 0;
                const balancedWorld = hasEjsWorld && openWorld === closeWorld && openWorld > 0;

                if (hasEjsUser || hasEjsWorld) {
                    const env = await globalThis.EjsTemplate.prepareContext({ runType: 'plot_optimization', isDryRun: false });

                    try {
                        if (balancedUser) {
                            const compiledUser = await globalThis.EjsTemplate.evalTemplate(safeUser, env, { _with: true });
                            if (typeof compiledUser === 'string' && compiledUser.length > 0) {
                                currentUserMessage.mes = compiledUser;
                            }
                        } else if (hasEjsUser) {
                            console.warn('[ST-Amily2-Chat-Optimisation][PlotOpt] 检测到未闭合的 EJS 标签（用户输入），已跳过预处理。');
                        }
                    } catch (errUser) {
                        console.error('[ST-Amily2-Chat-Optimisation][PlotOpt] EJS 預處理-用户输入失败：', errUser);
                        toastr.error('EJS 预处理用户输入失败，已中止。', 'Amily2号');
                        return null;
                    }

                    try {
                        if (balancedWorld) {
                            const result = await globalThis.EjsTemplate.evalTemplate(tracked?.source ?? safeWorld, env, { _with: true });
                            applyCompiledWorldbook(worldbook, result, tracked);
                        } else if (hasEjsWorld) {
                            console.warn('[ST-Amily2-Chat-Optimisation][PlotOpt] 检测到未闭合的 EJS 标签（世界书），已跳过预处理。');
                        }
                    } catch (errWorld) {
                        try {
                            if (globalThis.EjsTemplate?.getSyntaxErrorInfo && typeof errWorld?.message === 'string') {
                                const extra = globalThis.EjsTemplate.getSyntaxErrorInfo(safeWorld);
                                console.error('[ST-Amily2-Chat-Optimisation][PlotOpt] EJS 預處理-世界书失败(含定位)：', errWorld?.message + (extra || ''));
                            } else {
                                console.error('[ST-Amily2-Chat-Optimisation][PlotOpt] EJS 預處理-世界书失败：', errWorld);
                            }
                            // 打印世界书片段（限長）
                            try {
                                const maxLen = 2000;
                                const snippet = typeof safeWorld === 'string' ? safeWorld.slice(0, maxLen) : String(safeWorld).slice(0, maxLen);
                                const isTruncated = (safeWorld?.length || 0) > maxLen;
                                // 存入全局以便用户在控制台直接读取
                                try {
                                    // @ts-ignore
                                    window.Amily2PlotOptDebug = window.Amily2PlotOptDebug || {};
                                    // @ts-ignore
                                    window.Amily2PlotOptDebug.worldErrorMessage = (errWorld?.message || String(errWorld)) + '';
                                    // @ts-ignore
                                    window.Amily2PlotOptDebug.worldSnippet = snippet;
                                    // @ts-ignore
                                    window.Amily2PlotOptDebug.worldSnippetTruncated = isTruncated;
                                    // @ts-ignore
                                    window.Amily2PlotOptDebug.worldOpenClose = { open: openWorld, close: closeWorld };
                                } catch (_) {}

                                // 多级别日志，避免特定环境过滤
                                console.groupCollapsed('[ST-Amily2-Chat-Optimisation][PlotOpt] 失败世界书片段 (截断=' + isTruncated + ')');
                                console.log(snippet);
                                console.groupEnd();
                                console.warn('[ST-Amily2-Chat-Optimisation][PlotOpt] worldOpenClose:', { open: openWorld, close: closeWorld });
                                console.error('[ST-Amily2-Chat-Optimisation][PlotOpt] 以上即失败世界书片段。');
                            } catch (logErr) {
                                console.error('[ST-Amily2-Chat-Optimisation][PlotOpt] 打印失败世界书片段时出错：', logErr);
                            }
                        } catch (sub) {
                            console.error('[ST-Amily2-Chat-Optimisation][PlotOpt] 记录语法位置信息失败：', sub);
                        }
                        toastr.error('EJS 预处理世界书失败，已中止。', 'Amily2号');
                        return null;
                    }
                }
            }
        } catch (e) {
            console.error('[ST-Amily2-Chat-Optimisation][PlotOpt] EJS 預處理初始化失败（可能是上下文环境）：', e);
            toastr.error('EJS 预处理初始化失败，已中止。', 'Amily2号');
            return null; // 直接中止，不送出訊息
        }
        onProgress(getRandomText(['正在解析多维剧情逻辑...', '正在构建动态世界观...', '正在编译因果律...']), true);

        // 虚构步骤：记忆校准
        onProgress(getRandomText(['正在校准记忆偏差...', '正在强化神经突触连接...', '正在同步灵魂共鸣率...']), false);
        onProgress(getRandomText(['正在校准记忆偏差...', '正在强化神经突触连接...', '正在同步灵魂共鸣率...']), true);

        let tableContent = '';
        // Handle table enabled setting which can be boolean (legacy) or string
        let tableEnabledValue = settings.plotOpt_tableEnabled;
        if (tableEnabledValue === true) {
            tableEnabledValue = 'main';
        } else if (tableEnabledValue === false || tableEnabledValue === undefined) {
            tableEnabledValue = 'disabled';
        }

        if (tableEnabledValue !== 'disabled') {
            try {
                const { convertTablesToCsvStringForContentOnly } = await import('./table-system/manager.js');
                const contentOnlyTemplate = "##以下内容是故事发生的剧情中提取出的内容，已经转化为表格形式呈现给你，请将以下内容作为后续剧情的一部分参考：<表格内容>\n{{{Amily2TableDataContent}}}</表格内容>";
                const tableData = convertTablesToCsvStringForContentOnly();
                
                if (tableData.trim()) {
                    tableContent = contentOnlyTemplate.replace('{{{Amily2TableDataContent}}}', tableData);
                }
            } catch (error) {
                console.error('[Amily2-表格系统] 注入表格内容时出错:', error);
            }
        }

        let history = '';
        const contextLimit = settings.plotOpt_contextLimit ?? settings.plotOpt_contextTurnCount ?? 0;
        if (contextLimit > 0 && contextMessages.length > 0) {
            const historyMessages = contextMessages.slice(-contextLimit);
            
            // 复刻 Historiographer 的标签提取与内容排除逻辑
            const historiographyRuleConfig = resolveHistoriographyRuleConfig(settings);
            const useTagExtraction = historiographyRuleConfig.tagExtractionEnabled ?? false;
            const tagsToExtract = useTagExtraction ? (historiographyRuleConfig.tags || '').split(',').map(t => t.trim()).filter(Boolean) : [];
            const exclusionRules = historiographyRuleConfig.exclusionRules || [];
            const excludeUserMessages = historiographyRuleConfig.excludeUserMessages ?? false;

            history = historyMessages
                .map(msg => {
                    if (excludeUserMessages && msg.is_user) return null;
                    if (msg.mes && msg.mes.trim()) {
                        let content = msg.mes.trim();

                        // 1. 标签提取
                        if (useTagExtraction && tagsToExtract.length > 0) {
                            const blocks = extractBlocksByTags(content, tagsToExtract);
                            if (blocks.length > 0) {
                                content = blocks.join('\n\n');
                            }
                        }

                        // 2. 内容排除
                        content = applyExclusionRules(content, exclusionRules);

                        return content ? `${msg.is_user ? userName : charName}: ${content}` : null;
                    }
                    return null;
                })
                .filter(Boolean)
                .join('\n');
        }

        let apiResponse = '';

        if (settings.plotOpt_concurrentEnabled) {
            onProgress(getRandomText(['正在编织思维导图 (LLM-A)...', '正在重构对话上下文 (LLM-A)...']), false);
            
            // Determine where to send table content
            const mainTableContent = tableEnabledValue === 'main' ? tableContent : '';
            const concurrentTableContent = tableEnabledValue === 'concurrent' ? tableContent : '';

            const { messages: mainMessages, report: mainReport } = await buildPlotOptimizationMessages(
                mainPrompt, systemPrompt, worldbook, mainTableContent, history, currentUserMessage,
            );
            onProgress(getRandomText(['正在编织思维导图 (LLM-A)...', '正在重构对话上下文 (LLM-A)...']), true);
            
            console.groupCollapsed(`[${extensionName}] 发送给主AI的最终请求内容`);
            console.dir(mainMessages);
            console.groupEnd();
            
            // 提前通知 LLM-B 开始准备，让进度条尽早出现
            onProgress(getRandomText(['正在检索辅助记忆 (LLM-B)...', '正在扫描平行世界线 (LLM-B)...']), false);

            onProgress(getRandomText(['正在与核心意识同步 (LLM-A)...', '正在等待灵魂共鸣 (LLM-A)...']), false);
            assertRequestCurrent();
            if (cancellationState.isCancelled) return null;
            const mainOptions = { slot: 'plotOpt', ...requestOptions('main', mainReport) };
            const promise1 = callAI(mainMessages, mainOptions).then(res => {
                assertRequestCurrent();
                onProgress(getRandomText(['正在与核心意识同步 (LLM-A)...', '正在等待灵魂共鸣 (LLM-A)...']), true);
                return res;
            });
            // LLM-B preparation can fail while A is already in flight.
            void promise1.catch(() => {});

            // 为并发LLM (LLM-B) 准备独立的世界书设置
            const concurrentApiSettings = {
                plotOpt_worldbook_enabled: settings.plotOpt_concurrentWorldbookEnabled,
                plotOpt_worldbook_source: settings.plotOpt_concurrentWorldbookSource,
                plotOpt_selectedWorldbooks: settings.plotOpt_concurrentSelectedWorldbooks,
                plotOpt_autoSelectWorldbooks: settings.plotOpt_concurrentAutoSelectWorldbooks,
                plotOpt_worldbookCharLimit: settings.plotOpt_concurrentWorldbookCharLimit,
            };
            const concurrentWorldbook = await getPlotOptimizedWorldbookPlan(context, concurrentApiSettings, true);
            onProgress(getRandomText(['正在检索辅助记忆 (LLM-B)...', '正在扫描平行世界线 (LLM-B)...']), true);
            
            onProgress(getRandomText(['正在构建辅助思维模型 (LLM-B)...', '正在解析潜意识逻辑 (LLM-B)...']), false);
            const concurrentMainPrompt = settings.plotOpt_concurrentMainPrompt || mainPrompt;
            const concurrentSystemPrompt = settings.plotOpt_concurrentSystemPrompt || systemPrompt;
            
            // LLM-B 的消息构建，包含表格内容和独立的世界书
            const { messages: concurrentMessages, report: concurrentReport } = await buildPlotOptimizationMessages(
                concurrentMainPrompt, concurrentSystemPrompt, concurrentWorldbook, concurrentTableContent, history, currentUserMessage,
                'concurrent_plot_optimization',
            );
            onProgress(getRandomText(['正在构建辅助思维模型 (LLM-B)...', '正在解析潜意识逻辑 (LLM-B)...']), true);

            console.groupCollapsed(`[${extensionName}] 发送给并发AI的最终请求内容`);
            console.dir(concurrentMessages);
            console.groupEnd();

            onProgress(getRandomText(['正在进行深度逻辑推演 (LLM-B)...', '正在计算情感最优解 (LLM-B)...']), false);
            try {
                assertRequestCurrent();
            } catch (error) {
                // LLM-A was already started for concurrency. Consume its
                // settlement before failing closed so a stale lease rejection
                // cannot surface as an unhandled promise.
                await Promise.allSettled([promise1]);
                throw error;
            }
            if (cancellationState.isCancelled) return null;
            const promise2 = callConcurrentAI(concurrentMessages, requestOptions('concurrent', concurrentReport)).then(res => {
                assertRequestCurrent();
                onProgress(getRandomText(['正在进行深度逻辑推演 (LLM-B)...', '正在计算情感最优解 (LLM-B)...']), true);
                return res;
            });

            const [mainResult, concurrentResult] = await Promise.allSettled([promise1, promise2]);
            assertRequestCurrent();
            if (cancellationState.isCancelled) return null;

            const mainResponse = mainResult.status === 'fulfilled' ? (mainResult.value || '').trim() : '';
            const concurrentResponse = concurrentResult.status === 'fulfilled' ? (concurrentResult.value || '').trim() : '';

            if (!mainResponse && !concurrentResponse) {
                console.error(`[${extensionName}] 所有并发API调用均失败或返回空。`);
                toastr.error('并发剧情优化失败，所有模型均未返回有效内容。', '优化失败');
                return null;
            }
            
            // Directly combine the raw text responses.
            apiResponse = [mainResponse, concurrentResponse].filter(Boolean).join('\n\n');
            
        } else {
            onProgress('未启用 LLM-B (并发模型)', false, true);
            onProgress(getRandomText(['正在编织思维导图...', '正在重构对话上下文...']), false);
            const mainTableContent = tableEnabledValue === 'main' ? tableContent : '';

            const { messages: mainMessages, report: mainReport } = await buildPlotOptimizationMessages(
                mainPrompt, systemPrompt, worldbook, mainTableContent, history, currentUserMessage,
            );
            onProgress(getRandomText(['正在编织思维导图...', '正在重构对话上下文...']), true);

            console.groupCollapsed(`[${extensionName}] 发送给主AI的最终请求内容`);
            console.dir(mainMessages);
            console.groupEnd();

            onProgress(getRandomText(['正在与核心意识进行深度同步...', '正在等待灵魂共鸣...']), false);
            const mainOptions = { slot: 'plotOpt', ...requestOptions('main', mainReport) };
            let attempt = 0;
            const maxAttempts = 3;
            let success = false;

            while (attempt < maxAttempts && !success) {
                if (cancellationState.isCancelled) {
                    console.log(`[${extensionName}] 优化任务在尝试前被中止。`);
                    onProgress(getRandomText(['正在与核心意识进行深度同步...', '正在等待灵魂共鸣...']), false, true);
                    return null;
                }
                attempt++;
                console.log(`[${extensionName}] 剧情优化第 ${attempt} 次尝试...`);
                
                assertRequestCurrent();
                const rawResponse = await callAI(mainMessages, mainOptions);
                assertRequestCurrent();

                if (cancellationState.isCancelled) {
                    console.log(`[${extensionName}] 优化任务在API调用后被中止。`);
                    onProgress(getRandomText(['正在与核心意识进行深度同步...', '正在等待灵魂共鸣...']), false, true);
                    return null;
                }

                if (!rawResponse) {
                    console.warn(`[${extensionName}] 第 ${attempt} 次尝试获取响应失败，AI返回为空。`);
                    continue; 
                }

                const plotContent = extractContentByTag(rawResponse, 'plot');
                const optimizedContent = (plotContent?.trim()) ? plotContent.trim() : rawResponse.trim();

                if (optimizedContent.length >= 100) {
                    apiResponse = rawResponse;
                    success = true;
                    console.log(`[${extensionName}] 第 ${attempt} 次尝试成功，内容长度 (${optimizedContent.length}) 符合要求。`);
                } else {
                    console.warn(`[${extensionName}] 第 ${attempt} 次尝试失败，回复内容长度为 ${optimizedContent.length}，小于100字符。`);
                }
            }

            if (!success) {
                onProgress(getRandomText(['正在与核心意识进行深度同步...', '正在等待灵魂共鸣...']), false, true);
                console.error(`[${extensionName}] 已达到最大重试次数 (${maxAttempts}) 且未获得符合要求的回复，优化任务中止。`);
                toastr.error(`剧情优化在 ${maxAttempts} 次尝试后失败。`, "优化失败");
                return null;
            }
        }

        console.groupCollapsed(`[${extensionName}] 从AI收到的原始回复`);
        console.log(apiResponse);
        console.groupEnd();

        // In concurrent mode, apiResponse is the combined pure text.
        // In single mode, we still need to extract the plot tag if it exists.
        const optimizedContent = settings.plotOpt_concurrentEnabled 
            ? apiResponse 
            : (extractContentByTag(apiResponse, 'plot') || apiResponse).trim();
        
        if (optimizedContent) {
            let finalContentToAppend = '';
            let finalDirectiveTemplate = settings.plotOpt_finalSystemDirective?.trim() || '';

            const replacements = {
                'sulv1': settings.plotOpt_rateMain ?? 1.0,
                'sulv2': settings.plotOpt_ratePersonal ?? 1.0,
                'sulv3': settings.plotOpt_rateErotic ?? 1.0,
                'sulv4': settings.plotOpt_rateCuckold ?? 1.0,
            };
            for (const key in replacements) {
                const value = replacements[key];
                const regex = new RegExp(key.replace(/[-\/\\^$*+?.()|[\]{}]/g, '\\$&'), 'g');
                finalDirectiveTemplate = finalDirectiveTemplate.replace(regex, value);
            }

            if (finalDirectiveTemplate) {
                finalContentToAppend = finalDirectiveTemplate.replace('<plot>', optimizedContent);
            } else {
                finalContentToAppend = optimizedContent;
            }

            onProgress('记忆重构完成，正在注入...', true);
            return { contentToAppend: finalContentToAppend };
        } else {
            return null;
        }

    } catch (error) {
        if (isTableFillRequestLeaseError(error) || error?.code === 'HISTORIOGRAPHY_SCOPED_REQUEST_CHANGED') {
            console.warn(`[${extensionName}] 剧情优化期间聊天或表格状态发生变化，已丢弃过期结果。`, error);
            toastr.warning('聊天或表格已变化，本次剧情优化结果已安全丢弃。', '优化已停止');
            return null;
        }
        if (error?.name === 'AbortError' && cancellationState.isCancelled) return null;
        console.error(`[${extensionName}] 剧情优化任务发生严重错误:`, error);
        toastr.error(`剧情优化任务失败: ${error.message}`, '严重错误');
        return null;
    } finally {
        console.timeEnd('剧情优化任务总耗时');
        console.groupEnd();
    }
}
