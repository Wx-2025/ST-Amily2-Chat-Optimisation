import { t } from '../utils/i18n/index.js';

export function connectionMessage(error) {
    const status = error.status;
    if (status === 401 || status === 403 || error.code === 'EXPLICIT_CONNECTION_KEY_MISSING') return t('setup.keyError');
    if (status === 400) return t('setup.requestFormat');
    if (status === 404) return t('setup.invalid');
    if (status === 429) return t('setup.busy');
    if (status >= 500) return t('setup.service');
    if (['MODEL_PROFILE_UNAVAILABLE', 'EXPLICIT_CONNECTION_GUARD_REJECTED', 'EXPLICIT_CONNECTION_PROFILE_CHANGED', 'EXPLICIT_CONNECTION_PROFILE_INVALID'].includes(error.code)) return t('setup.changed');
    return t('setup.failed');
}

export function showModelHelp(topic, message, example) {
    toastr.error(message, t('setup.seeHelp'), {
        escapeHtml: true,
        onclick: async () => {
            const { openSupport } = await import('./source-support.js');
            openSupport(topic, t('setup.' + example));
        },
    });
}
