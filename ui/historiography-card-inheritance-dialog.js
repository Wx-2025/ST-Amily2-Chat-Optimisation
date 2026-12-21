import { applyTranslations, subscribeLocaleChange, t } from '../utils/i18n/index.js';

const TRANSFER_NOTICE_KEYS = new Map([
    ['Message hashes prove equality with the selected snapshot, not stable host identity or summary authorship.', 'summaryWorkflow.transferWarningMessageHashes'],
    ['Host persistence has no cross-window compare-and-swap; do not edit this chat in another window.', 'summaryWorkflow.transferWarningOtherWindows'],
    ['Background text may describe another branch; no processing cursor is imported.', 'summaryWorkflow.transferWarningBackgroundBranch'],
    ['The target already has a summary; it will not be overwritten.', 'summaryWorkflow.transferConflictTargetSummary'],
    ['The copied target metadata is not the selected source revision.', 'summaryWorkflow.transferConflictSourceRevision'],
    ['Source messages are missing; only a background snapshot is available.', 'summaryWorkflow.transferConflictMissingMessages'],
    ['Coverage must end at a verified complete summary boundary within the target chat.', 'summaryWorkflow.transferConflictCoverage'],
    ['Rename requires the entire source chat and summary coverage to match.', 'summaryWorkflow.transferConflictRename'],
    ['A branch requires a different target identity.', 'summaryWorkflow.transferConflictBranchIdentity'],
    ['A retained segment has unknown archive coverage; export a background snapshot instead.', 'summaryWorkflow.transferConflictArchiveCoverage'],
    ['Matching card names do not prove continuity; confirm the selected source belongs to the previous card version.', 'summaryWorkflow.transferWarningCardNames'],
    ['Card update continuation requires a source and target character chat.', 'summaryWorkflow.transferConflictCardChats'],
    ['Card update continuation requires a different target chat identity.', 'summaryWorkflow.transferConflictCardIdentity'],
    ['Card update continuation requires all source messages as an unchanged prefix and the complete source summary progress.', 'summaryWorkflow.transferConflictCardCoverage'],
]);

function formatPreviewNotice(preview, item) {
    const text = String(item ?? '');
    if (
        preview?.sameCharacterName === true &&
        preview?.characterVersionChanged === true &&
        text === `Same-name card version differs: ${preview.sourceCharacterVersion} -> ${preview.targetCharacterVersion}. Confirm the selected source; versions do not prove chat continuity.`
    ) {
        return t('summaryWorkflow.transferWarningCardVersion', {
            sourceVersion: preview.sourceCharacterVersion,
            targetVersion: preview.targetCharacterVersion,
        });
    }
    const key = TRANSFER_NOTICE_KEYS.get(text);
    return key ? t(key) : text;
}

function createEl(doc, tag, className = '', text = null) {
    const el = doc.createElement(tag);
    if (className) el.className = className;
    if (text !== null && text !== undefined) el.textContent = String(text);
    return el;
}

function i18nSpan(doc, key, className = '') {
    const span = createEl(doc, 'span', className, t(key));
    span.setAttribute('data-amily-i18n', key);
    return span;
}

function captureContextScope(getContext, destination) {
    if (typeof getContext !== 'function') return `dest:${destination}`;
    try {
        const ctx = getContext() || {};
        const chatKey = String(ctx.chatId ?? ctx.groupId ?? '');
        const charKey = String(ctx.characterId ?? '');
        return `${destination}|${charKey}|${chatKey}`;
    } catch {
        return `dest:${destination}`;
    }
}

function formatErrorMessage(error) {
    const code = error?.code ? String(error.code) : '';
    const msg = error?.message ? String(error.message) : t('summaryWorkflow.cardInherit.errGeneric');
    if (code === 'HISTORIOGRAPHY_INHERITANCE_GROUP_SOURCE_REQUIRED') {
        return t('summaryWorkflow.cardInherit.errGroupedSource');
    }
    if (code === 'HISTORIOGRAPHY_INHERITANCE_SOURCE_CHANGED') {
        return t('summaryWorkflow.cardInherit.errSourceChanged', { error: msg });
    }
    if (code === 'HISTORIOGRAPHY_INHERITANCE_TARGET_CHANGED') {
        return t('summaryWorkflow.cardInherit.errTargetChanged', { error: msg });
    }
    return code ? `[${code}] ${msg}` : msg;
}

function formatSourceSummary(source) {
    if (!source) return '-';
    if (typeof source === 'string') return source;
    if (source.kind === 'chat') {
        return t('summaryWorkflow.cardInherit.sourceChatSummary', {
            chatId: source.chatId || '-',
            avatar: source.avatar || '-',
        });
    }
    if (source.kind === 'worldbook') {
        return t('summaryWorkflow.cardInherit.sourceWorldbookSummary', {
            worldbook: source.worldbook || '-',
        });
    }
    return String(source.chatId || source.worldbook || source.avatar || '-');
}

export function openCardSummaryInheritanceDialog({
    service,
    root = globalThis.document,
    getDestination = () => 'worldbook',
    getContext = null,
    eventSource = null,
    event_types = null,
    onSaved = () => {},
} = {}) {
    const doc = root?.ownerDocument || root || globalThis.document;
    if (!doc?.body || !service) return { close() {} };

    const existing = doc.getElementById('amily2_card_inheritance_overlay');
    if (existing) existing.remove();

    const destination = getDestination() ?? 'worldbook';
    const initialScope = captureContextScope(getContext, destination);

    const overlay = createEl(doc, 'dialog', 'am2-inherit-overlay amily2-modal');
    overlay.id = 'amily2_card_inheritance_overlay';
    overlay.setAttribute('role', 'dialog');
    overlay.setAttribute('aria-modal', 'true');

    const modal = createEl(doc, 'div', 'am2-inherit-modal');

    // Header
    const header = createEl(doc, 'div', 'am2-inherit-header');
    const titleWrap = createEl(doc, 'div', 'am2-inherit-title');
    titleWrap.append(createEl(doc, 'i', 'fas fa-code-branch'), i18nSpan(doc, 'summaryWorkflow.cardInherit.open'));
    const closeBtn = createEl(doc, 'button', 'am2-inherit-close', '×');
    closeBtn.type = 'button';
    closeBtn.setAttribute('aria-label', t('summaryWorkflow.close'));
    closeBtn.setAttribute('data-amily-i18n-aria-label', 'summaryWorkflow.close');
    header.append(titleWrap, closeBtn);

    // Body
    const body = createEl(doc, 'div', 'am2-inherit-body');

    const destBanner = createEl(doc, 'div', 'am2-inherit-banner');
    const destBannerLabel = i18nSpan(doc, 'summaryWorkflow.cardInherit.destBannerLabel', 'am2-inherit-banner-label');
    const destKey = destination === 'chat'
        ? 'summaryWorkflow.cardInherit.destChat'
        : destination === 'scoped-worldbook'
            ? 'summaryWorkflow.cardInherit.destScopedWorldbook'
            : 'summaryWorkflow.cardInherit.destWorldbook';
    const destStrong = createEl(doc, 'strong', '', t(destKey));
    destStrong.setAttribute('data-amily-i18n', destKey);
    destBanner.append(destBannerLabel, destStrong);
    body.append(destBanner);

    // Step 1: Character selector
    const cardField = createEl(doc, 'div', 'am2-inherit-field');
    const cardLabel = createEl(doc, 'label', '', t('summaryWorkflow.cardInherit.stepCard'));
    cardLabel.setAttribute('data-amily-i18n', 'summaryWorkflow.cardInherit.stepCard');
    const cardSelect = createEl(doc, 'select', 'text_pole');
    cardField.append(cardLabel, cardSelect);
    body.append(cardField);

    // Step 2: Source selector
    const sourceField = createEl(doc, 'div', 'am2-inherit-field');
    const sourceLabel = createEl(doc, 'label', '', t('summaryWorkflow.cardInherit.stepSource'));
    sourceLabel.setAttribute('data-amily-i18n', 'summaryWorkflow.cardInherit.stepSource');
    const sourceSelect = createEl(doc, 'select', 'text_pole');
    sourceSelect.disabled = true;
    const sourceHint = createEl(doc, 'small', 'am2-inherit-hint', t('summaryWorkflow.cardInherit.selectCardFirstHint'));
    sourceField.append(sourceLabel, sourceSelect, sourceHint);
    body.append(sourceField);

    // Step 3: Mode selector
    const modeField = createEl(doc, 'div', 'am2-inherit-field');
    const modeLabel = createEl(doc, 'label', '', t('summaryWorkflow.cardInherit.stepMode'));
    modeLabel.setAttribute('data-amily-i18n', 'summaryWorkflow.cardInherit.stepMode');
    const modeSelect = createEl(doc, 'select', 'text_pole');
    const optSnapshot = createEl(doc, 'option', '', t('summaryWorkflow.cardInherit.modeSnapshot'));
    optSnapshot.value = 'snapshot';
    optSnapshot.setAttribute('data-amily-i18n', 'summaryWorkflow.cardInherit.modeSnapshot');
    const optResume = createEl(doc, 'option', '', t('summaryWorkflow.cardInherit.modeResume'));
    optResume.value = 'resume';
    optResume.setAttribute('data-amily-i18n', 'summaryWorkflow.cardInherit.modeResume');
    modeSelect.append(optSnapshot, optResume);
    const modeHint = createEl(doc, 'small', 'am2-inherit-hint', t('summaryWorkflow.cardInherit.modeHintDefault'));
    modeField.append(modeLabel, modeSelect, modeHint);
    body.append(modeField);

    // Preview action bar
    const previewBar = createEl(doc, 'div', 'am2-inherit-preview-bar');
    const previewBtn = createEl(doc, 'button', 'menu_button primary small_button', t('summaryWorkflow.cardInherit.previewBtn'));
    previewBtn.type = 'button';
    previewBtn.disabled = true;
    previewBar.append(previewBtn);
    body.append(previewBar);

    // Error / Status banner
    const errorBox = createEl(doc, 'div', 'am2-inherit-alert is-error');
    errorBox.setAttribute('role', 'alert');
    errorBox.hidden = true;
    body.append(errorBox);

    // Preview result container
    const previewBox = createEl(doc, 'div', 'am2-inherit-preview-box');
    previewBox.hidden = true;
    body.append(previewBox);

    // Footer
    const footer = createEl(doc, 'div', 'am2-inherit-footer');
    const cancelBtn = createEl(doc, 'button', 'menu_button secondary small_button', t('actions.cancel'));
    cancelBtn.type = 'button';
    const confirmBtn = createEl(doc, 'button', 'menu_button primary small_button', t('summaryWorkflow.cardInherit.confirmBtn'));
    confirmBtn.type = 'button';
    confirmBtn.disabled = true;
    footer.append(cancelBtn, confirmBtn);

    modal.append(header, body, footer);
    overlay.append(modal);
    doc.body.appendChild(overlay);
    if (typeof overlay.showModal === 'function') {
        try {
            overlay.showModal();
        } catch {
            overlay.setAttribute('open', '');
        }
    } else {
        overlay.setAttribute('open', '');
    }

    // In-memory state (never persisted to localStorage or serialized)
    let cardsCache = [];
    let loadedSourcesData = null; // { chats, worldbooks } | null
    let sourcePlaceholderKey = 'summaryWorkflow.cardInherit.selectCardFirstPlaceholder';
    let sourceHintKey = 'summaryWorkflow.cardInherit.selectCardFirstHint';
    let modeHintKey = 'summaryWorkflow.cardInherit.modeHintDefault';
    let sourceRegistry = new Map();
    let activePreview = null;
    let confirmCheckbox = null;
    let activeErrorResolver = null;
    let busy = false;
    let previewing = false;
    let confirming = false;
    let closed = false;
    let contextInvalidated = false;
    let sessionEpoch = 0;
    let sourceReqSeq = 0;
    let previewReqSeq = 0;

    const isScopeCurrent = () => {
        if (closed || contextInvalidated) return false;
        const currentDest = getDestination() ?? 'worldbook';
        return captureContextScope(getContext, currentDest) === initialScope;
    };

    const showError = (resolver) => {
        activeErrorResolver = typeof resolver === 'function'
            ? resolver
            : resolver ? () => String(resolver) : null;
        if (!activeErrorResolver) {
            errorBox.hidden = true;
            errorBox.textContent = '';
            return;
        }
        errorBox.textContent = String(activeErrorResolver());
        errorBox.hidden = false;
    };

    const invalidatePreview = () => {
        activePreview = null;
        confirmCheckbox = null;
        previewBox.hidden = true;
        previewBox.replaceChildren();
        confirmBtn.disabled = true;
    };

    const syncControlsDisabled = () => {
        const hasSource = Boolean(sourceRegistry.get(sourceSelect.value));
        cardSelect.disabled = confirming || contextInvalidated;
        sourceSelect.disabled = confirming || contextInvalidated || sourceRegistry.size === 0;
        modeSelect.disabled = confirming || contextInvalidated;
        previewBtn.disabled = busy || confirming || contextInvalidated || !hasSource;
        cancelBtn.disabled = confirming;
        closeBtn.disabled = confirming;
        confirmBtn.disabled = busy || confirming || contextInvalidated || !activePreview?.canConfirm || !confirmCheckbox?.checked;
        previewBtn.textContent = t(previewing
            ? 'summaryWorkflow.cardInherit.previewingBtn'
            : 'summaryWorkflow.cardInherit.previewBtn');
        confirmBtn.textContent = t(confirming
            ? 'summaryWorkflow.cardInherit.confirmingBtn'
            : 'summaryWorkflow.cardInherit.confirmBtn');
        cancelBtn.textContent = t('actions.cancel');
    };

    const renderCardOptions = () => {
        const selectedAvatar = cardSelect.value;
        cardSelect.replaceChildren();
        const defaultCardOpt = createEl(doc, 'option', '', t('summaryWorkflow.cardInherit.selectCardPlaceholder'));
        defaultCardOpt.value = '';
        cardSelect.append(defaultCardOpt);

        for (const card of cardsCache) {
            if (!card || !card.avatar) continue;
            const opt = doc.createElement('option');
            opt.value = card.avatar;
            const versionPart = card.version ? ` v${card.version}` : '';
            opt.textContent = `${card.name || t('summaryWorkflow.cardInherit.unnamedCard')}${versionPart} (${card.avatar})`;
            cardSelect.append(opt);
        }
        if (selectedAvatar && [...cardSelect.options].some(o => o.value === selectedAvatar)) {
            cardSelect.value = selectedAvatar;
        }
    };

    const renderSourceOptions = ({ preserveSelection = false } = {}) => {
        const previousValue = preserveSelection ? sourceSelect.value : '';
        sourceRegistry = new Map();
        sourceSelect.replaceChildren();

        if (!loadedSourcesData) {
            const opt = createEl(doc, 'option', '', t(sourcePlaceholderKey));
            opt.value = '';
            sourceSelect.append(opt);
            sourceHint.textContent = t(sourceHintKey);
            syncControlsDisabled();
            return;
        }

        const chats = Array.isArray(loadedSourcesData.chats) ? loadedSourcesData.chats : [];
        const worldbooks = Array.isArray(loadedSourcesData.worldbooks) ? loadedSourcesData.worldbooks : [];

        const defaultOpt = createEl(doc, 'option', '', t('summaryWorkflow.cardInherit.selectSourcePlaceholder'));
        defaultOpt.value = '';
        sourceSelect.append(defaultOpt);

        let idx = 0;
        if (chats.length > 0) {
            const chatGroup = doc.createElement('optgroup');
            chatGroup.label = t('summaryWorkflow.cardInherit.chatGroupLabel', { count: chats.length });
            for (const chat of chats) {
                const key = `src_${idx++}`;
                sourceRegistry.set(key, chat);
                const opt = doc.createElement('option');
                opt.value = key;
                opt.textContent = t('summaryWorkflow.cardInherit.chatOption', {
                    chatId: chat.chatId || t('summaryWorkflow.cardInherit.unnamedChat'),
                });
                chatGroup.append(opt);
            }
            sourceSelect.append(chatGroup);
        }

        if (worldbooks.length > 0) {
            const wbGroup = doc.createElement('optgroup');
            wbGroup.label = t('summaryWorkflow.cardInherit.worldbookGroupLabel', { count: worldbooks.length });
            for (const wb of worldbooks) {
                const key = `src_${idx++}`;
                sourceRegistry.set(key, wb);
                const opt = doc.createElement('option');
                opt.value = key;
                const tag = wb.linkedToCard ? t('summaryWorkflow.cardInherit.worldbookLinkedTag') : '';
                opt.textContent = t('summaryWorkflow.cardInherit.worldbookOption', {
                    worldbook: wb.worldbook || '',
                    tag,
                });
                wbGroup.append(opt);
            }
            sourceSelect.append(wbGroup);
        }

        if (previousValue && sourceRegistry.has(previousValue)) {
            sourceSelect.value = previousValue;
        }

        sourceHintKey = idx === 0
            ? 'summaryWorkflow.cardInherit.emptySourcesHint'
            : 'summaryWorkflow.cardInherit.loadedSourcesHint';
        sourceHint.textContent = t(sourceHintKey);
        syncControlsDisabled();
    };

    const renderPreview = (preview, { preserveChecked = false } = {}) => {
        const wasChecked = preserveChecked && Boolean(confirmCheckbox?.checked);
        previewBox.replaceChildren();
        confirmCheckbox = null;

        const dl = createEl(doc, 'dl', 'am2-inherit-dl');
        const addRow = (labelKey, value) => {
            dl.append(createEl(doc, 'dt', '', t(labelKey)), createEl(doc, 'dd', '', value ?? '-'));
        };

        const srcCardText = [preview.sourceCharacterName, preview.sourceCharacterVersion]
            .filter(Boolean).join(' · ') || '-';
        const dstCardText = [preview.targetCharacterName, preview.targetCharacterVersion]
            .filter(Boolean).join(' · ') || '-';

        addRow('summaryWorkflow.cardInherit.fieldSource', formatSourceSummary(preview.source));
        addRow('summaryWorkflow.cardInherit.fieldSourceCard', srcCardText);
        addRow(
            'summaryWorkflow.cardInherit.fieldDestination',
            t(preview.destination === 'chat'
                ? 'summaryWorkflow.cardInherit.fieldDestinationChat'
                : preview.destination === 'scoped-worldbook'
                    ? 'summaryWorkflow.cardInherit.fieldDestinationScopedWorldbook'
                    : 'summaryWorkflow.cardInherit.fieldDestinationWorldbook'),
        );
        addRow('summaryWorkflow.cardInherit.fieldTarget', preview.target || preview.targetIdentity || '-');
        addRow('summaryWorkflow.cardInherit.fieldTargetCard', dstCardText);
        addRow(
            'summaryWorkflow.cardInherit.fieldMode',
            t(preview.mode === 'resume'
                ? 'summaryWorkflow.cardInherit.fieldModeResume'
                : 'summaryWorkflow.cardInherit.fieldModeSnapshot'),
        );
        addRow(
            'summaryWorkflow.cardInherit.fieldCoverage',
            `${preview.sourceFloor ?? '-'} / ${preview.commonPrefix ?? '-'} / ${preview.keepThroughFloor ?? '-'}`,
        );
        previewBox.append(dl);

        const warnings = Array.isArray(preview.warnings) ? preview.warnings : [];
        if (warnings.length > 0) {
            const warnWrap = createEl(doc, 'div', 'am2-inherit-alert is-warn');
            warnWrap.append(createEl(doc, 'strong', '', t('summaryWorkflow.cardInherit.warningsTitle')));
            const ul = createEl(doc, 'ul', 'am2-inherit-list');
            for (const item of warnings) {
                ul.append(createEl(doc, 'li', '', formatPreviewNotice(preview, item)));
            }
            warnWrap.append(ul);
            previewBox.append(warnWrap);
        }

        const conflicts = Array.isArray(preview.conflicts) ? preview.conflicts : [];
        if (conflicts.length > 0) {
            const confWrap = createEl(doc, 'div', 'am2-inherit-alert is-error');
            confWrap.append(createEl(doc, 'strong', '', t('summaryWorkflow.cardInherit.conflictsTitle')));
            const ul = createEl(doc, 'ul', 'am2-inherit-list');
            for (const item of conflicts) {
                ul.append(createEl(doc, 'li', '', formatPreviewNotice(preview, item)));
            }
            confWrap.append(ul);
            previewBox.append(confWrap);
        }

        if (preview.canConfirm) {
            const consentLabel = createEl(doc, 'label', 'am2-inherit-consent');
            const cb = doc.createElement('input');
            cb.type = 'checkbox';
            cb.checked = wasChecked;
            cb.disabled = confirming || contextInvalidated;
            confirmCheckbox = cb;
            cb.addEventListener('change', () => {
                syncControlsDisabled();
            });
            consentLabel.append(
                cb,
                createEl(doc, 'span', '', t('summaryWorkflow.cardInherit.consent')),
            );
            previewBox.append(consentLabel);
        }

        previewBox.hidden = false;
        syncControlsDisabled();
    };

    let unsubscribeLocale = () => {};
    const chatChangedEvent = event_types?.CHAT_CHANGED;
    const onChatChanged = () => {
        if (closed) return;
        sessionEpoch += 1;
        contextInvalidated = true;
        if (!confirming) {
            invalidatePreview();
            showError(() => t('summaryWorkflow.cardInherit.errContextChanged'));
            syncControlsDisabled();
        }
    };

    const cleanupListeners = () => {
        unsubscribeLocale();
        unsubscribeLocale = () => {};
        if (eventSource && chatChangedEvent) {
            if (typeof eventSource.off === 'function') eventSource.off(chatChangedEvent, onChatChanged);
            else eventSource.removeListener?.(chatChangedEvent, onChatChanged);
        }
    };

    const forceCloseModal = () => {
        if (closed) return;
        closed = true;
        sessionEpoch += 1;
        cleanupListeners();
        invalidatePreview();
        if (typeof overlay.close === 'function' && overlay.open) {
            try {
                overlay.close();
            } catch {
                // ignore if already closed
            }
        }
        overlay.remove();
    };

    const closeModal = () => {
        if (confirming) return;
        forceCloseModal();
    };

    if (eventSource && chatChangedEvent && typeof eventSource.on === 'function') {
        eventSource.on(chatChangedEvent, onChatChanged);
    }

    unsubscribeLocale = subscribeLocaleChange(() => {
        if (closed) return;
        applyTranslations(overlay);
        renderCardOptions();
        renderSourceOptions({ preserveSelection: true });
        modeHint.textContent = t(modeHintKey);
        if (activeErrorResolver) {
            errorBox.textContent = String(activeErrorResolver());
        }
        if (activePreview) {
            renderPreview(activePreview, { preserveChecked: true });
        } else {
            syncControlsDisabled();
        }
    });

    closeBtn.addEventListener('click', closeModal);
    cancelBtn.addEventListener('click', closeModal);
    overlay.addEventListener('cancel', (e) => {
        e.preventDefault();
        closeModal();
    });
    overlay.addEventListener('click', (e) => {
        if (e.target === overlay) closeModal();
    });

    // Populate characters
    try {
        cardsCache = Array.isArray(service.listCharacters()) ? service.listCharacters() : [];
        if (cardsCache.length === 0) {
            sourceHintKey = 'summaryWorkflow.cardInherit.noCardsHint';
        }
        renderCardOptions();
    } catch (error) {
        renderCardOptions();
        showError(() => formatErrorMessage(error));
    }

    renderSourceOptions({ preserveSelection: false });

    cardSelect.addEventListener('change', async () => {
        if (confirming || contextInvalidated) return;
        previewReqSeq += 1;
        invalidatePreview();
        showError(null);
        const avatar = cardSelect.value;
        loadedSourcesData = null;

        if (!avatar) {
            sourceReqSeq += 1;
            sourcePlaceholderKey = 'summaryWorkflow.cardInherit.selectCardFirstPlaceholder';
            sourceHintKey = cardsCache.length === 0
                ? 'summaryWorkflow.cardInherit.noCardsHint'
                : 'summaryWorkflow.cardInherit.selectCardFirstHint';
            renderSourceOptions({ preserveSelection: false });
            return;
        }

        const reqId = ++sourceReqSeq;
        const reqEpoch = sessionEpoch;
        sourcePlaceholderKey = 'summaryWorkflow.cardInherit.loadingSourcesPlaceholder';
        sourceHintKey = 'summaryWorkflow.cardInherit.loadingSourcesHint';
        renderSourceOptions({ preserveSelection: false });

        try {
            const sources = await service.listSources(avatar);
            if (closed || reqId !== sourceReqSeq || reqEpoch !== sessionEpoch || !isScopeCurrent()) {
                return;
            }
            loadedSourcesData = {
                chats: Array.isArray(sources?.chats) ? sources.chats : [],
                worldbooks: Array.isArray(sources?.worldbooks) ? sources.worldbooks : [],
            };
            renderSourceOptions({ preserveSelection: false });
        } catch (error) {
            if (closed || reqId !== sourceReqSeq || reqEpoch !== sessionEpoch) return;
            loadedSourcesData = null;
            sourcePlaceholderKey = 'summaryWorkflow.cardInherit.loadSourcesFailedPlaceholder';
            sourceHintKey = 'summaryWorkflow.cardInherit.selectCardFirstHint';
            renderSourceOptions({ preserveSelection: false });
            showError(() => formatErrorMessage(error));
        }
    });

    sourceSelect.addEventListener('change', () => {
        if (confirming || contextInvalidated) return;
        previewReqSeq += 1;
        invalidatePreview();
        showError(null);
        const selected = sourceRegistry.get(sourceSelect.value);
        if (!selected) {
            modeHintKey = 'summaryWorkflow.cardInherit.modeHintDefault';
            modeHint.textContent = t(modeHintKey);
            syncControlsDisabled();
            return;
        }

        if (selected.kind === 'worldbook') {
            modeSelect.value = 'snapshot';
            optResume.disabled = true;
            modeHintKey = 'summaryWorkflow.cardInherit.modeHintWorldbook';
        } else {
            optResume.disabled = false;
            modeHintKey = 'summaryWorkflow.cardInherit.modeHintChat';
        }
        modeHint.textContent = t(modeHintKey);
        syncControlsDisabled();
    });

    modeSelect.addEventListener('change', () => {
        if (confirming || contextInvalidated) return;
        previewReqSeq += 1;
        invalidatePreview();
        showError(null);
        syncControlsDisabled();
    });

    previewBtn.addEventListener('click', async () => {
        if (busy || confirming || contextInvalidated) return;
        if (!isScopeCurrent()) {
            contextInvalidated = true;
            invalidatePreview();
            showError(() => t('summaryWorkflow.cardInherit.errContextChanged'));
            syncControlsDisabled();
            return;
        }
        const source = sourceRegistry.get(sourceSelect.value);
        if (!source) return;

        const reqId = ++previewReqSeq;
        const reqEpoch = sessionEpoch;
        busy = true;
        previewing = true;
        invalidatePreview();
        showError(null);
        syncControlsDisabled();

        try {
            const mode = source.kind === 'worldbook' ? 'snapshot' : modeSelect.value;
            const preview = await service.preview({ source, mode, destination });
            if (closed || reqId !== previewReqSeq || reqEpoch !== sessionEpoch || !isScopeCurrent()) {
                if (!closed && !isScopeCurrent()) {
                    contextInvalidated = true;
                    showError(() => t('summaryWorkflow.cardInherit.errContextChanged'));
                }
                return;
            }
            activePreview = preview;
            renderPreview(preview);
        } catch (error) {
            if (closed || reqId !== previewReqSeq || reqEpoch !== sessionEpoch) return;
            showError(() => formatErrorMessage(error));
        } finally {
            if (!closed && reqId === previewReqSeq) {
                busy = false;
                previewing = false;
                syncControlsDisabled();
            }
        }
    });

    confirmBtn.addEventListener('click', async () => {
        if (busy || confirming || contextInvalidated || !activePreview || !activePreview.canConfirm) return;
        if (!isScopeCurrent()) {
            contextInvalidated = true;
            invalidatePreview();
            showError(() => t('summaryWorkflow.cardInherit.errContextChanged'));
            syncControlsDisabled();
            return;
        }
        if (!confirmCheckbox?.checked) {
            showError(() => t('summaryWorkflow.cardInherit.mustCheckConsent'));
            return;
        }

        const reqEpoch = sessionEpoch;
        const oneTimePreview = activePreview;
        activePreview = null; // One-time preview credential: never reuse on retry

        busy = true;
        confirming = true;
        showError(null);
        if (confirmCheckbox) confirmCheckbox.disabled = true;
        syncControlsDisabled();

        try {
            const result = await service.confirm(oneTimePreview, { confirmed: true });
            const changedDuringSave = closed || reqEpoch !== sessionEpoch || !isScopeCurrent();
            forceCloseModal();
            if (changedDuringSave) {
                if (typeof toastr !== 'undefined') {
                    toastr.warning(t('summaryWorkflow.cardInherit.errCommittedContextChanged'));
                }
                return;
            }
            if (typeof toastr !== 'undefined') {
                toastr.success(t('summaryWorkflow.cardInherit.savedToast'));
            }
            void Promise.resolve().then(() => onSaved(result)).catch(() => {});
        } catch (error) {
            busy = false;
            confirming = false;
            if (closed) return;
            invalidatePreview();
            if (!isScopeCurrent()) {
                contextInvalidated = true;
            }
            showError(() => formatErrorMessage(error));
            syncControlsDisabled();
        }
    });

    return { close: forceCloseModal };
}

export function bindCardSummaryInheritanceControl({
    root = globalThis.document,
    service,
    getDestination = () => 'worldbook',
    getContext = null,
    eventSource = null,
    event_types = null,
    onSaved = () => {},
} = {}) {
    const button = root?.querySelector?.('#historiography_card_inherit_open');
    let activeDialog = null;
    if (!button || button.dataset.cardInheritBound === 'true') {
        return {
            dispose() {
                activeDialog?.close?.();
                activeDialog = null;
            },
        };
    }

    const onClick = () => {
        activeDialog = openCardSummaryInheritanceDialog({
            service,
            root,
            getDestination,
            getContext,
            eventSource,
            event_types,
            onSaved,
        });
    };
    button.addEventListener('click', onClick);
    button.dataset.cardInheritBound = 'true';

    return {
        dispose() {
            activeDialog?.close?.();
            activeDialog = null;
            button.removeEventListener('click', onClick);
            delete button.dataset.cardInheritBound;
        },
    };
}
