// Match against the shipped sources so fixes and line numbers travel together.
const topics = [
    ['AdditionalFeatures', '小总结 总结 自动总结 微言录 阈值 保留楼层 没触发 不触发 楼数 没有自动 触发条件 summary summaries summarize', 'core/historiographer.js', 'function checkAndTriggerAutoSummary(', 35],
    ['AdditionalFeatures', '大总结 宏史卷 合并 提醒 精炼 重铸 refine merge', 'core/historiographer.js', 'function maybeNotifyRefinementThreshold(', 20],
    ['AdditionalFeatures', '大总结 合并 精炼 压缩 重铸 分段 refine', 'core/historiographer.js', 'function executeActiveLedgerRefinement(', 30],
    ['AdditionalFeatures', '手动总结 总结失败 补齐 总结范围 楼层 总结出错', 'core/historiographer.js', 'function executeManualSummary(', 30],
    ['AdditionalFeatures', '总结 史册 总结世界书 写入位置 总结保存 聊天内 内置存储 存哪', 'core/historiographer.js', 'function getTargetLorebookName(', 25],
    ['AdditionalFeatures', '总结 向量重建 向量失败 重试向量 索引 重建', 'core/historiographer.js', 'function retryActiveSegmentVectors(', 24],
    ['AdditionalFeatures', '自动隐藏 隐藏消息 隐藏楼层 取消隐藏 hide', 'core/autoHideManager.js', 'function executeAutoHide(', 30],
    ['AdditionalFeatures', '向量记忆 同步到向量 写入向量 向量化失败 向量记忆失败 向量模型没', 'core/historiographer.js', 'const shouldIngestToRag =', 23],
    ['AdditionalFeatures', '总结接口 总结提示 总结模型 ngms 总结连接 总结api 总结失败', 'core/api/Ngms_api.js', 'function getNgmsApiSettings(', 21],
    ['Hanlinyuan', '向量 向量记忆 检索 召回 想不起来 rag vector retrieval', 'core/rag-processor.js', 'function rearrangeChat(', 32],
    ['Hanlinyuan', '查不到 没搜到 相似度 命中 阈值 知识库 检索 召回 search', 'core/rag-processor.js', 'function queryVectors(', 31],
    ['Hanlinyuan', '向量模型 向量连接 embedding 向量接口 向量api 向量化 ragembed', 'core/rag-api.js', 'function getEmbedRetrievalSettings(', 19],
    ['Hanlinyuan', '向量化 向量报错 向量失败 维度 embedding 批量向量', 'core/rag-api.js', 'function getEmbeddings(', 27],
    ['Hanlinyuan', '导入 录入 入库 知识库 分块 文本 ingest', 'core/rag-processor.js', 'function ingestTextToHanlinyuan(', 28],
    ['Hanlinyuan', '重排 排序 rerank', 'core/rag-processor.js', 'function rerankResults(', 30],
    ['Hanlinyuan', '凝识 自动录入 聊天入库 凝练', 'core/rag-processor.js', 'function handleAutoCondensation(', 25],
    ['PlotOptimization', '记忆管理 剧情优化 没有记忆 记忆不生效 jqyh plotopt memory', 'core/summarizer.js', 'function processPlotOptimization(', 32],
    ['PlotOptimization', '记忆管理 记忆块 记忆提示词 指令 记忆世界书 上下文', 'core/summarizer.js', 'function buildPlotOptimizationMessages(', 25],
    ['TableModule', '表格 填表 填表失败 不填表 立即填表 自动填表 没更新 异常 table fill', 'core/table-system/secondary-filler.js', 'function fillWithSecondaryApi(', 32],
    ['TableModule', '检查填表问题 填表报错 填表错误 人工审查 错误审查 暂停 重试', 'core/table-system/secondary-filler.js', 'const pauseMessage = reviewResult', 20],
    ['TableModule', '填表接口 填表模型 副api 独立api 填表失败 nccs tablefilling', 'core/table-system/secondary-filler.js', 'function callSecondaryModel(', 22],
    ['TableModule', '表格 填表游标 游标 楼层进度 跳楼 重复填表 cursor', 'core/table-system/secondary-filler.js', 'function getSecondaryFillerCursorState(', 26],
    ['TableModule', '回滚 回退 重填 滑动 撤回 rollback', 'core/table-system/manager.js', 'function rollbackAndRefill(', 27],
    ['TableModule', '分流 表格注入 重复注入 按表 渐进记忆 表格路由 注入 routing', 'core/table-system/injection-routing.js', 'function resolveTableRoute(', 20],
    ['TableModule', '填表模式 正文填表 主api 填表设置 表格开关 填表开关', 'ui/table-bindings.js', 'masterSwitchCheckbox.checked =', 31],
    ['SuperMemory', '超级记忆权限 超级记忆需要 权限不足 每日码 解锁 正式授权 权限 type1 access', 'core/super-memory/access-policy.js', 'function getSuperMemoryAccessDecision(', 23],
    ['SuperMemory', '超级记忆 长期记忆 权限不足 初始化 supermemory super', 'core/super-memory/manager.js', 'function initializeSuperMemory(', 29],
    ['SuperMemory', '超级记忆 同步 没同步 目录 刷新 全量同步 sync', 'core/super-memory/manager.js', 'function forceSyncAll(', 28],
    ['SuperMemory', '归档 自动归档 归档复制 总结表 archive', 'core/super-memory/bindings.js', "if (id === 'sm-archive-enabled')", 22],
    ['ApiConfig', '授权 权限 每日码 type1 type2 type3 不能用 无权 access permission', 'utils/module-access-policy.js', 'const RAW_MODULE_ACCESS_DECLARATIONS', 19],
    ['ApiConfig', 'api 连接 分配 配置 模型 密钥 key profile api连接 槽位 连接失败', 'utils/config/ApiProfileManager.js', 'export const SLOTS =', 22],
    ['ApiConfig', '连接分配 profile 分配 连接配置 配置丢失', 'utils/config/ApiProfileManager.js', '    setAssignment(slot, profileId)', 27],
    ['ApiConfig', '聊天模型 测试连接 兼容接口 模型名称 api地址 接口地址 api密钥 连接测试 客服连接', 'ui/connection-tools.js', 'const read = () => {', 21],
    ['ApiConfig', '连接报错 接口报错 连接失败 没有回复 报错 401 403 404 429 500 502 503', 'ui/model-feedback.js', 'function connectionMessage(', 11],
    ['RuleConfig', '规则 提取 排除规则 提取规则 rule', 'ui/rule-config-bindings.js', 'function collectProfile(', 19],
    ['Setup', 'ai助手 助手模式 助手配置 自动配置 配置精简 用助手 获取模型 助手推荐 ai-assisted assistant', 'ui/setup-assistant.js', 'async recommend(locale, useDefault)', 29],
    ['Setup', '密钥 多个key 共用一个key 共用密钥 分组 全部独立 共享密钥 复用助手 地址和密钥 分步填表与重整 助手配置 自动分配', 'ui/connection-tools.js', 'configure(selected, ai)', 32],
    ['ApiConfig', '模型列表 向量模型 重排模型 获取模型 筛选 embedding bge reranker rerank', 'core/rag-api.js', 'export function filterModels(ids, type)', 9],
    ['Setup', '总结保存位置 当前聊天 角色主世界书 独立世界书 角色专用世界书 保留配置 常用设置', 'ui/setup.js', "for (const id of ['chat', 'scoped-worldbook'", 18],
    ['Setup', 'ai客服 问ai 问 ai 源码 读取代码 聊天记录 发送哪些 隐私', 'ui/source-support.js', 'const sources = await findSources(', 35],
    ['Setup', '引导 配置向导 新手 怎么用 上手 预设 推荐配置 切换版本 setup', 'ui/setup.js', "if (selected('summary')) Object.assign", 16],
    ['Setup', '精简版 经典版 功能版本 入口 在哪 找不到 lite classic', 'SL/module/register-all.js', 'function registerAllModules(', 24],
    ['Setup', '在哪里 入口 帮助 超级记忆 精简版 切换版本 导航 首页', 'ui/workspace.js', 'function bindWorkspace(', 21],
    ['Historiography', '正文优化 润色 改写', 'core/summarizer.js', 'function processOptimization(', 26],
    ['CharacterWorldBook', '角色世界书 自动更新角色 批量生成 cwb', 'CharacterWorldBook/src/cwb_core.js', 'function triggerAutomaticUpdate(', 25],
    ['WorldEditor', '世界编辑 编辑世界书 词条编辑 worldeditor', 'WorldEditor/WorldEditor.js', 'async loadAvailableWorldBooks(', 22],
    ['Glossary', '术语表 词汇表 glossary', 'glossary/executor.js', 'function executeNovelProcessing(', 26],
    ['Renderer', '渲染器 前端渲染 代码块 renderer', 'core/tavern-helper/renderer.js', 'function initializeRenderer(', 24],
    ['SfiGen', '生图 绘图 画图 硅基 sfigen', 'SL/module/SfiGenModule.js', 'async _generateImage(', 29],
    ['Preset', '提示词链 预设编辑 切换预设', 'PresetSettings/prese_state.js', 'function switchPreset(', 26],
    ['AutoCard', '生卡 写卡 生成角色卡 角色卡生成', 'core/auto-char-card/agent-manager.js', 'async handleUserMessage(', 25],
    ['ProgressiveMemory', '渐进记忆 远带 近带 渐进式 压缩记忆 progressive', 'core/progressive-memory/engine.js', 'function injectProgressiveMemory(', 26],
    ['TimeRiver', '时间河 时之河 时间线 游标预览 timeriver', 'core/time-river/bindings.js', 'function previewInjection(', 26],
    ['Combat', '战报 战斗 战斗系统 combat', 'core/combat/CombatService.js', 'startEncounterFromTableSelection(', 23],
    ['SecurityAudit', '审卡 角色卡安检 卡片安检 安全检查', 'core/security-audit/flow.js', 'async prepare(file)', 20],
];

export async function findSources(question, moduleName, signal) {
    const text = question.toLowerCase();
    const candidates = topics.map(([topic, keywords, file, marker, count]) => {
        const matches = keywords.split(' ').filter(word => text.includes(word));
        const score = matches.reduce((sum, word) => sum + Math.min(word.length, 6), 0) + (matches.length && topic === moduleName ? 2 : 0);
        return { topic, file, marker, count, score };
    }).filter(item => item.score > 0).sort((a, b) => b.score - a.score).slice(0, 3);
    const files = new Map();
    for (const { file } of candidates) {
        if (files.has(file)) continue;
        const response = await fetch(new URL('../' + file, import.meta.url), { signal, cache: 'no-cache' });
        if (response.ok) files.set(file, (await response.text()).split(/\r?\n/));
    }
    const sources = [];
    for (const { topic, file, marker, count } of candidates) {
        const lines = files.get(file);
        if (!lines) continue;
        const start = lines.findIndex(line => line.includes(marker));
        if (start < 0) continue;
        const code = lines.slice(start, start + count).join('\n').slice(0, 2000).trimEnd();
        sources.push({ topic, label: `${file}:${start + 1}–${start + code.split('\n').length}`, code });
    }
    return sources;
}
