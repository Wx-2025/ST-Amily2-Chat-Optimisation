/**
 * register-all.js — 集中注册所有 UI 模块
 *
 * 调用 registerAllModules() 后，所有模块工厂被注册到 ModuleRegistry。
 * 随后由 drawer.js 在面板容器就绪后调用 registry.mountAll(ctx) 完成挂载。
 *
 * 注册顺序即挂载顺序 —— DOM 中面板的排列取决于此。
 */

import registry from './ModuleRegistry.js';
import { isLite } from '../../utils/edition.js';

import AdditionalFeaturesModule from './AdditionalFeaturesModule.js';
import HistoriographyModule from './HistoriographyModule.js';
import HanlinyuanModule from './HanlinyuanModule.js';
import TableModule from './TableModule.js';
import PlotOptModule from './PlotOptModule.js';
import CWBModule from './CWBModule.js';
import WorldEditorModule from './WorldEditorModule.js';
import GlossaryModule from './GlossaryModule.js';
import RendererModule from './RendererModule.js';
import SuperMemoryModule from './SuperMemoryModule.js';
import ProgressiveMemoryModule from './ProgressiveMemoryModule.js';
import TimeRiverModule from './TimeRiverModule.js';
import CombatModule from './CombatModule.js';
import ApiConfigModule from './ApiConfigModule.js';
import RuleConfigModule from './RuleConfigModule.js';
import SfiGenModule from './SfiGenModule.js';
import SecurityAuditModule from './SecurityAuditModule.js';

export function registerAllModules() {
    registry.register('AdditionalFeatures', () => new AdditionalFeaturesModule());
    registry.register('Hanlinyuan',          () => new HanlinyuanModule());
    registry.register('Table',               () => new TableModule());
    registry.register('PlotOptimization',    () => new PlotOptModule());
    registry.register('SuperMemory',         () => new SuperMemoryModule());
    registry.register('ApiConfig',           () => new ApiConfigModule());
    registry.register('RuleConfig',          () => new RuleConfigModule());
    if (isLite) return;

    registry.register('Historiography',     () => new HistoriographyModule());
    registry.register('CharacterWorldBook',  () => new CWBModule());
    registry.register('WorldEditor',         () => new WorldEditorModule());
    registry.register('Glossary',            () => new GlossaryModule());
    registry.register('Renderer',            () => new RendererModule());
    registry.register('ProgressiveMemory',   () => new ProgressiveMemoryModule());
    registry.register('TimeRiver',           () => new TimeRiverModule());
    registry.register('Combat',              () => new CombatModule());
    registry.register('SfiGen',              () => new SfiGenModule());
    registry.register('SecurityAudit',       () => new SecurityAuditModule());
}
