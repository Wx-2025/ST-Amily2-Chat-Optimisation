import { captureChatScope, chatScopesMatch } from '../core/table-system/infra/chat-scope.js';
import { subscribeLocaleChange, t } from '../utils/i18n/index.js';

const REPORT_EVENT = 'amily2:memory-worldbook-request';
const requestStates = {
    budget: 'memoryUi.worldbookReportBudget',
    empty: 'memoryUi.worldbookReportEmpty',
    disabled: 'memoryUi.worldbookReportSourceOff',
    'missing-preset': 'memoryUi.worldbookReportMissingPreset',
    unavailable: 'memoryUi.worldbookReportReadFailed',
    transformed: 'memoryUi.worldbookReportTransformed',
};
const summaryStates = {
    unselected: 'memoryUi.worldbookReportUnselected',
    empty: 'memoryUi.worldbookReportSummaryEmpty',
    unavailable: 'memoryUi.worldbookReportSummaryFailed',
};
const mounted = new WeakMap();

function formatReport(report) {
    const parts = [];
    if (Number.isSafeInteger(report.floor) && report.floor > 0) {
        parts.push(t('memoryUi.worldbookReportFloor', { floor: report.floor }));
    }
    if (Object.hasOwn(requestStates, report.status)) parts.push(t(requestStates[report.status]));
    if (Object.hasOwn(summaryStates, report.summaryStatus)) parts.push(t(summaryStates[report.summaryStatus]));
    const { inserted, omitted, summaryInserted: summary, summaryOmitted } = report;
    if ([inserted, omitted, summary, summaryOmitted].every(value => Number.isSafeInteger(value) && value >= 0)) {
        parts.push(t('memoryUi.worldbookReportCounts', { inserted, omitted, summary, summaryOmitted }));
        if (report.status === 'included' && omitted > 0) parts.push(t('memoryUi.worldbookReportBudget'));
    }
    return parts.join(' · ') || t('memoryUi.worldbookReportIdle');
}

export function bindMemoryWorldbookRequestStatus(panel, { eventSource, eventTypes, getContext, getSettings }) {
    if (!panel) return null;
    if (mounted.has(panel)) return mounted.get(panel);
    const fieldset = panel.querySelector('#amily2_opt_worldbook_source_manual')?.closest('fieldset');
    if (!fieldset) return null;
    const document = panel.ownerDocument;
    const view = document.createElement('div');
    view.className = 'notes';
    view.setAttribute('role', 'status');
    fieldset.querySelector('legend')?.after(view);
    if (!view.parentNode) fieldset.prepend(view);

    const reports = new Map();
    let native = null;
    const isCurrent = scope => chatScopesMatch(scope, captureChatScope(getContext()));
    const scoped = () => getSettings()?.historiographyStorageMode === 'scoped-worldbook';
    const addRow = (label, details) => {
        const row = document.createElement('div');
        const title = document.createElement('strong');
        title.textContent = t(label);
        row.append(title, ' · ', details);
        view.append(row);
    };

    function render() {
        view.hidden = !scoped();
        if (view.hidden) return;
        view.replaceChildren();
        const settings = getSettings();
        const getReport = route => {
            const found = reports.get(route);
            return found && isCurrent(found.scope) ? formatReport(found.report) : null;
        };
        addRow('memoryUi.worldbookReportMain', getReport('main')
            ?? t(settings.plotOpt_enabled === false ? 'memoryUi.worldbookReportMemoryOff' : 'memoryUi.worldbookReportIdle'));
        const concurrent = getReport('concurrent');
        if (settings.plotOpt_concurrentEnabled || concurrent) {
            addRow('memoryUi.worldbookReportConcurrent', concurrent ?? t('memoryUi.worldbookReportIdle'));
        }
        let nativeText = t('memoryUi.worldbookReportNativeIdle');
        if (settings.historiographyChatInjection === 'off') {
            nativeText = t('memoryUi.worldbookReportNativeOff');
        } else if (native && isCurrent(native.scope)) {
            if (native.count !== null) nativeText = t('memoryUi.worldbookReportNativeCount', { count: native.count });
            else if (native.ended) nativeText = t('memoryUi.worldbookReportNativeUnconfirmed');
        }
        addRow('memoryUi.worldbookReportNative', nativeText);
    }

    function onReport({ detail }) {
        if (!scoped() || !detail?.report || !['main', 'concurrent'].includes(detail.route) || !isCurrent(detail.scope)) return;
        reports.set(detail.route, detail);
        render();
    }
    function clear() {
        reports.clear();
        native = null;
        render();
    }
    function onGenerationStart(_type, _params, dryRun) {
        if (dryRun || !scoped()) return;
        reports.clear();
        native = { scope: captureChatScope(getContext()), count: null, ended: false };
        render();
    }
    function onActivation(entries) {
        if (!native || native.ended || !isCurrent(native.scope) || !Array.isArray(entries)) return;
        native.count = entries.filter(entry => entry?.amily2ChatSummaryCopy === true).length;
        render();
    }
    function onGenerationEnd() {
        if (!native || !isCurrent(native.scope)) return;
        native.ended = true;
        render();
    }
    const hostEvents = [
        [eventTypes.CHAT_CHANGED, clear],
        [eventTypes.GENERATION_STARTED, onGenerationStart],
        [eventTypes.WORLD_INFO_ACTIVATED, onActivation],
        [eventTypes.GENERATION_ENDED, onGenerationEnd],
        [eventTypes.GENERATION_STOPPED, onGenerationEnd],
    ].filter(([type]) => Boolean(type));
    hostEvents.forEach(([type, listener]) => eventSource.on(type, listener));
    document.addEventListener(REPORT_EVENT, onReport);
    const onPanelOpen = event => {
        if (event.target?.closest?.('#amily2_open_plot_optimization')) render();
    };
    document.addEventListener('click', onPanelOpen);
    const unsubscribeLocale = subscribeLocaleChange(render);
    const binding = {
        dispose() {
            hostEvents.forEach(([type, listener]) => {
                if (typeof eventSource.off === 'function') eventSource.off(type, listener);
                else eventSource.removeListener?.(type, listener);
            });
            document.removeEventListener(REPORT_EVENT, onReport);
            document.removeEventListener('click', onPanelOpen);
            unsubscribeLocale();
            view.remove();
            mounted.delete(panel);
        },
    };
    mounted.set(panel, binding);
    render();
    return binding;
}
