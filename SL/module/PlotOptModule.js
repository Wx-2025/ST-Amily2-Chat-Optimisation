import { Module, ModuleBuilder } from './Module.js';
import { initializePlotOptimizationBindings } from '../../ui/plot-opt-bindings.js';
import { bindMemoryWorldbookRequestStatus } from '../../ui/memory-worldbook-status.js';
import { eventSource, event_types } from '/script.js';
import { extension_settings, getContext } from '/scripts/extensions.js';
import { extensionName } from '../../utils/settings.js';

const builder = new ModuleBuilder()
    .name('PlotOptimization')
    .view('assets/Amily2-optimization.html')
    .strict(true)
    .required(['mount']);

export default class PlotOptModule extends Module {
    constructor() {
        super(builder);
    }

    async mount() {
        if (this.el) {
            this.el.id = 'amily2_plot_optimization_panel';
            this.el.style.display = 'none';
        }
        this.registerDisposable(initializePlotOptimizationBindings(this.el));
        const status = bindMemoryWorldbookRequestStatus(this.el, {
            eventSource, eventTypes: event_types, getContext, getSettings: () => extension_settings[extensionName],
        });
        if (status) this.registerDisposable(status.dispose);
    }
}
