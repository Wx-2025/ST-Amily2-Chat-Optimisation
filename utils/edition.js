// Select once per page so all event handlers use the same edition.
export let isLite = false;

export function selectEdition(settings) {
    isLite = settings?.amilyEdition !== 'classic';
}

export function effectiveFillingMode(settings) {
    const mode = settings?.filling_mode || 'main-api';
    return isLite && mode === 'optimized' ? 'main-api' : mode;
}
