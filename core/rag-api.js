'use strict';

import {
    extension_settings
} from '/scripts/extensions.js';
import {
    buildGoogleEmbeddingRequest,
    parseGoogleEmbeddingResponse,
    buildGoogleEmbeddingApiUrl
} from './utils/googleAdapter.js';
import { acquireProfileRequestPermit, bindSlotProfileRateLimit, getSlotProfile } from './api/api-resolver.js';
import { extensionName } from '../utils/settings.js';
import { getRequestHeaders } from '/script.js';
import { embeddingEndpointForProvider, embeddingRequestUrl } from './api/embedding-transport.js';

const MODULE_NAME = 'hanlinyuan-rag-core';
const GOOGLE_API_BASE_URL = 'https://generativelanguage.googleapis.com';

// profile-sync 在 UI 隐藏字段时填入的掩码占位符（const MASKED_KEY = '••••••••'）。
// 历史上 saveSettingsFromUI 曾把这个占位符写回 settings.{rerank,retrieval}.apiKey，
// 导致取消 Profile 分配后实际请求带占位符 token 被 401。这里做防御性还原。
const PROFILE_MASKED_KEY = '••••••••';

function sanitizeMaskedKey(key) {
    return key === PROFILE_MASKED_KEY ? '' : key;
}

function getSettings() {
    const root = extension_settings[extensionName];
    const nested = root && root[MODULE_NAME];
    if (nested) return nested;
    // 读侧兼容：若迁移尚未触发（极早期调用），回退至旧顶层位置，避免空配置。
    const legacy = extension_settings[MODULE_NAME];
    if (legacy) return legacy;
    console.error('[翰林院-API] 无法获取设置，API调用可能失败。');
    return { retrieval: {}, rerank: {} };
}

/**
 * 获取 Embedding 配置，优先从 ragEmbed 槽位 Profile 读取。
 * Profile 存在时映射为 custom endpoint，覆盖旧 settings。
 */
export async function getEmbedRetrievalSettings() {
    const profile = await getSlotProfile('ragEmbed');
    if (profile) {
        const apiKey = sanitizeMaskedKey(profile.apiKey ?? '');
        return bindSlotProfileRateLimit({
            apiEndpoint:    embeddingEndpointForProvider(profile.provider),
            customApiUrl:   profile.apiUrl,
            apiKey,
            embeddingModel: profile.model,
            batchSize:      getSettings().retrieval?.batchSize ?? 5,
            // Key 存储是设备本地的（ApiKeyStore local/cloud 模式均不跨设备），
            // 换设备/浏览器后 profile 同步而 Key 缺失——标记出来供报错说明
            _keyMissingFromProfile: !apiKey,
            _profileName: profile.name || profile.id,
        }, profile);
    }
    const fallback = getSettings().retrieval || {};
    return { ...fallback, apiKey: sanitizeMaskedKey(fallback.apiKey ?? '') };
}

/** Key 缺失时的统一文案：区分"profile 在本设备无 Key"与"未配置" */
export function describeMissingKey(resolved, plainMessage) {
    if (resolved?._keyMissingFromProfile) {
        return `连接配置「${resolved._profileName}」在本设备上没有可用的 API Key。` +
            `Key 仅保存在最初填写它的设备/浏览器上，不随云端设置同步。` +
            `请在「API 连接配置」面板编辑该配置并重新填写 Key。`;
    }
    return plainMessage;
}

/**
 * 获取 Rerank 配置，优先从 ragRerank 槽位 Profile 读取。
 */
export async function getRerankSettings() {
    const profile = await getSlotProfile('ragRerank');
    if (profile) {
        if (profile.provider === 'sillytavern_preset') {
            throw new Error('Rerank 不支持聊天预设转发，请使用后端代理或兼容接口连接。');
        }
        const manualSettings = getSettings().rerank || {};
        const apiKey = sanitizeMaskedKey(profile.apiKey ?? '');
        return bindSlotProfileRateLimit({
            url:     profile.apiUrl,
            apiKey,
            model:   profile.model,
            top_n:   profile.topN ?? manualSettings.top_n ?? 10,
            return_documents: profile.returnDocuments ?? false,
            apiMode: profile.provider === 'sillytavern_backend' ? 'st_backend' : 'custom',
            _keyMissingFromProfile: !apiKey,
            _profileName: profile.name || profile.id,
        }, profile);
    }
    const fallback = getSettings().rerank || {};
    return { ...fallback, apiKey: sanitizeMaskedKey(fallback.apiKey ?? '') };
}

function normalizeApiResponse(responseData) {
    let data = responseData;
    if (typeof data === 'string') {
        try {
            data = JSON.parse(data);
        } catch (e) {
            console.error(`[翰林院-API] API响应JSON解析失败:`, e);
            return { error: { message: 'Invalid JSON response' } };
        }
    }
    if (data && typeof data.data === 'object' && data.data !== null && !Array.isArray(data.data)) {
        if (Object.hasOwn(data.data, 'data')) {
            data = data.data;
        }
    }
    if (data && data.data) { // for /v1/models
        return { data: data.data };
    }
    if (data && data.error) {
        return { error: data.error };
    }
    return data;
}

export function getSanitizedBaseUrl(rawApiUrl) {
    let baseUrl = rawApiUrl.trim();
    if (baseUrl.endsWith('/')) {
        baseUrl = baseUrl.slice(0, -1);
    }
    if (baseUrl.endsWith('/v1')) {
        baseUrl = baseUrl.slice(0, -3);
    }
    // 兼容处理 /embeddings
    if (baseUrl.endsWith('/embeddings')) {
        baseUrl = baseUrl.slice(0, -11);
    }
    return baseUrl;
}

export async function fetchEmbeddingModels(overrideSettings = null) {
    const settings = overrideSettings || await getEmbedRetrievalSettings();
    const { apiEndpoint, apiKey, customApiUrl } = settings;

    let modelsUrl;
    let headers = {};
    let responseParser;

    switch (apiEndpoint) {
        case 'google_direct':
            if (!apiKey) throw new Error(describeMissingKey(settings, "Google直连模式需要API Key。"));

            const fetchGoogleModels = async (version) => {
                const url = `${GOOGLE_API_BASE_URL}/${version}/models`;
                console.log(`[翰林院] 正在从 Google API (${version}) 获取模型列表: ${url}`);
                const response = await fetch(url, {
                    headers: { 'x-goog-api-key': apiKey },
                });
                if (!response.ok) {
                    console.warn(`获取 Google API (${version}) 模型列表失败: ${response.status}`);
                    return [];
                }
                const json = await response.json();
                if (!json.models || !Array.isArray(json.models)) {
                    return [];
                }
                return json.models
                    .filter(model => model.supportedGenerationMethods?.includes('embedContent') || model.supportedGenerationMethods?.includes('batchEmbedContents'))
                    .map(model => model.name.replace('models/', ''));
            };

            const [v1Models, v1betaModels] = await Promise.all([
                fetchGoogleModels('v1'),
                fetchGoogleModels('v1beta')
            ]);

            const allModels = [...new Set([...v1Models, ...v1betaModels])].sort();
            return filterModels(allModels, 'embedding');

        case 'custom':
            if (!customApiUrl) throw new Error("自定义模式需要API URL。");
            if (!apiKey) throw new Error("自定义模式需要API Key。");
            const customBaseUrl = getSanitizedBaseUrl(customApiUrl);
            modelsUrl = `${customBaseUrl}/v1/models`;
            headers = getApiHeaders(settings); // 这些模式需要认证头
            console.log(`[翰林院] 正在从 ${modelsUrl} 获取模型列表 (需要认证)...`);
            responseParser = (json) => {
                if (!json.data || !Array.isArray(json.data)) {
                    throw new Error("模型API的响应格式无效: 未找到 'data' 数组。");
                }
                return json.data.map(m => m.id).sort();
            };
            // 对于custom模式，需要继续执行下面的fetch
            break;
        
        case 'local_proxy':
        default:
            if (!customApiUrl) throw new Error("本地代理模式需要API URL。");
            const proxyBaseUrl = getSanitizedBaseUrl(customApiUrl);
            modelsUrl = `${proxyBaseUrl}/v1/models`;
            // 本地代理通常不需要认证头
            headers = { 'Content-Type': 'application/json' };
            console.log(`[翰林院] 正在从 ${modelsUrl} 获取模型列表 (无需认证)...`);
            responseParser = (json) => {
                if (!json.data || !Array.isArray(json.data)) {
                    throw new Error("模型API的响应格式无效: 未找到 'data' 数组。");
                }
                return json.data.map(m => m.id).sort();
            };
            break;
    }

    // 注意：st_backend case 和 google_direct case 已经提前返回，不会执行到这里
    if (!modelsUrl) {
        // 这个分支理论上不应该被执行，因为所有case都处理了
        throw new Error('无法确定获取模型的有效路径。');
    }

    const response = await fetch(modelsUrl, {
        method: 'GET',
        headers: headers,
    });

    if (!response.ok) {
        throw new Error(`获取模型列表失败 (${response.status}).`);
    }

    const data = await response.json();
    return filterModels(responseParser(data), 'embedding');
}

export function getRerankBaseUrl(rawApiUrl) {
    let baseUrl = rawApiUrl.trim();
    if (baseUrl.endsWith('/')) {
        baseUrl = baseUrl.slice(0, -1);
    }
    // 兼容处理 /rerank
    if (baseUrl.endsWith('/rerank')) {
        baseUrl = baseUrl.slice(0, -7);
    }
    if (baseUrl.endsWith('/v1')) {
        baseUrl = baseUrl.slice(0, -3);
    }
    return baseUrl;
}

export function filterModels(ids, type) {
    return [...new Set(ids)].filter(id => {
        if (type === 'rerank') return /rerank/i.test(id);
        if (/re[-_ ]?rank/i.test(id)) return false;
        const embedding = /embedding|bge/i.test(id);
        if (type === 'embedding') return embedding;
        return !embedding && !/embed|\be5-|\bgte-|whisper|tts|image|dall-e|moderation/i.test(id);
    });
}

function rerankRequestUrl(apiMode, url) {
    if (apiMode !== 'st_backend') return url;
    const target = new URL(url);
    if (!['http:', 'https:'].includes(target.protocol) || target.username || target.password) {
        throw new Error('无效的 Rerank 后端代理地址。');
    }
    return `/proxy/${target.href}`;
}

function rerankRequestHeaders(apiMode, apiKey) {
    const headers = { ...(apiMode === 'st_backend' ? getRequestHeaders() : {}), 'Content-Type': 'application/json' };
    if (apiMode === 'custom' || (apiMode === 'st_backend' && apiKey)) {
        headers.Authorization = `Bearer ${apiKey}`;
    }
    return headers;
}

export async function fetchRerankModels() {
    const settings = await getRerankSettings();
    const { url, apiKey, apiMode = 'custom' } = settings;

    if (!url) {
        throw new Error("Rerank API URL 未提供。");
    }
    if (apiMode === 'custom' && !apiKey) {
        throw new Error(describeMissingKey(settings, "自定义模式下，Rerank API Key 未提供。"));
    }

    const baseUrl = getRerankBaseUrl(url);
    const modelsUrl = rerankRequestUrl(apiMode, `${baseUrl}/v1/models`);
    const headers = rerankRequestHeaders(apiMode, apiKey);

    console.log(`[翰林院-Rerank] 正在从 ${modelsUrl} 获取模型列表 (模式: ${apiMode})...`);

    const response = await fetch(modelsUrl, {
        method: 'GET',
        headers: headers,
    });

    if (!response.ok) {
        throw new Error(`获取Rerank模型列表失败 (${response.status}).`);
    }

    const data = await response.json();

    if (!data.data || !Array.isArray(data.data)) {
        throw new Error("Rerank模型API的响应格式无效: 未找到 'data' 数组。");
    }

    return filterModels(data.data.map(m => m.id), 'rerank').sort();
}

export async function executeRerank(query, documents, rerankSettings = null, signal) {
    const resolved = rerankSettings || await getRerankSettings();
    const { url, apiKey, model, top_n, apiMode = 'custom' } = resolved;

    if (!url) throw new Error("Rerank API URL 未提供。");
    if (apiMode === 'custom' && !apiKey) throw new Error(describeMissingKey(resolved, "自定义模式下，Rerank API Key 未提供。"));

    const baseUrl = getRerankBaseUrl(url);
    const rerankUrl = rerankRequestUrl(apiMode, `${baseUrl}/v1/rerank`);
    const headers = rerankRequestHeaders(apiMode, apiKey);

    const body = JSON.stringify({
        query: query,
        documents: documents,
        model: model,
        top_n: top_n,
        ...(resolved.return_documents !== undefined ? { return_documents: resolved.return_documents } : {}),
    });

    console.log(`[翰林院-Rerank] 正在向 ${rerankUrl} 发送请求 (模式: ${apiMode})...`);

    await acquireProfileRequestPermit(resolved, signal);
    const response = await fetch(rerankUrl, {
        signal,
        method: 'POST',
        headers: headers,
        body: body,
    });

    if (!response.ok) {
        if (apiMode === 'st_backend' && response.status === 404) {
            throw new Error('酒馆 Rerank 代理不可用（404）；请检查 enableCorsProxy 与反向代理路由。未回退前端直连。');
        }
        throw Object.assign(new Error(`Rerank API 请求失败 (${response.status}).`), { status: response.status });
    }

    const data = await response.json();
    const indices = new Set();
    if (!Array.isArray(data?.results) || data.results.some(result => {
        if (!Number.isInteger(result?.index) || result.index < 0 || result.index >= documents.length
            || !Number.isFinite(result.relevance_score) || indices.has(result.index)) return true;
        indices.add(result.index);
        return false;
    })) {
        throw new Error('Rerank 返回了无效的排序结果。');
    }
    return data;
}


export function getApiEndpointUrl(raw = false, overrideRetrieval = null) {
    const {
        apiEndpoint,
        customApiUrl
    } = overrideRetrieval || getSettings().retrieval;
    let url;
    switch (apiEndpoint) {
        case 'openai':
            url = 'https://api.openai.com';
            break;
        case 'azure':
        case 'custom':
        case 'local_proxy': // 本地代理（LM Studio/Ollama）同样使用用户填写的地址，此前漏掉落入 default 被错误定向到 openai.com
            url = customApiUrl;
            break;
        default:
            // apiEndpoint 为空/非法（历史 profile-sync 污染）时，customApiUrl 比硬编码 openai.com 更可能是用户真实意图
            url = customApiUrl || 'https://api.openai.com';
            break;
    }
    if (raw) {
        return url;
    }
    // 默认情况下，返回拼接好 /v1/embeddings 的完整URL
    return getSanitizedBaseUrl(url) + '/v1/embeddings';
}

export function getApiHeaders(overrideRetrieval = null) {
    const headers = {
        'Content-Type': 'application/json'
    };
    const {
        apiKey,
        apiEndpoint
    } = overrideRetrieval || getSettings().retrieval;
    switch (apiEndpoint) {
        case 'openai':
        case 'custom':
        case 'st_backend':
            headers['Authorization'] = `Bearer ${apiKey}`;
            break;
        case 'azure':
            headers['api-key'] = apiKey;
            break;
    }
    return headers;
}

export async function getEmbeddings(texts, signal = null, overrideSettings = null) {
    const settings = overrideSettings || await getEmbedRetrievalSettings();
    const { apiEndpoint, customApiUrl, apiKey, embeddingModel, batchSize = 5 } = settings;
    if (!Number.isSafeInteger(batchSize) || batchSize < 1 || batchSize > 2048) {
        throw new Error('Invalid embedding batch size.');
    }

    const allEmbeddings = [];

    for (let i = 0; i < texts.length; i += batchSize) {
        if (signal?.aborted) throw new Error('AbortError');
        const batch = texts.slice(i, i + batchSize);
        let batchEmbeddings = [];

        switch (apiEndpoint) {
            case 'google_direct':
                console.log('[翰林院-API] 使用Google直连模式获取向量。');
                if (!apiKey) throw new Error(describeMissingKey(settings, 'Google直连模式需要API Key。'));

                // 使用适配器构建URL和请求体；Key 通过 x-goog-api-key 头传递避免 URL 泄露
                const googleUrl = buildGoogleEmbeddingApiUrl(GOOGLE_API_BASE_URL, embeddingModel);
                const googleBody = buildGoogleEmbeddingRequest(batch, embeddingModel);

                await acquireProfileRequestPermit(settings, signal);
                const googleResponse = await fetch(googleUrl, {
                    method: 'POST',
                    headers: {
                        'Content-Type': 'application/json',
                        'x-goog-api-key': apiKey,
                    },
                    body: JSON.stringify(googleBody),
                    signal: signal,
                });

                if (!googleResponse.ok) {
                    throw new Error(`Google embedding request failed (${googleResponse.status}).`);
                }
                const googleData = await googleResponse.json();
                if (!googleData || !Array.isArray(googleData.embeddings)) {
                    throw new Error('Google embedding response has an invalid shape.');
                }
                // 使用适配器解析响应
                batchEmbeddings = parseGoogleEmbeddingResponse(googleData, batch);
                break;

            case 'custom':
            case 'local_proxy':
            default:
                const backend = apiEndpoint === 'st_backend';
                console.log(`[翰林院-API] 使用${backend ? '酒馆后端代理' : '前端直连'}模式 (${apiEndpoint}) 获取向量。`);
                if (!apiKey && apiEndpoint === 'custom') {
                    // 本地代理可以没有key，但自定义通常需要
                    // throw new Error('自定义模式需要API Key。');
                }
                const url = embeddingRequestUrl(apiEndpoint, getApiEndpointUrl(false,
                    backend ? { ...settings, apiEndpoint: 'custom' } : settings));
                const headers = { ...(backend ? getRequestHeaders() : {}), ...getApiHeaders(settings) };
                
                await acquireProfileRequestPermit(settings, signal);
                const response = await fetch(url, {
                    method: 'POST',
                    headers,
                    body: JSON.stringify({
                        input: batch,
                        model: embeddingModel
                    }),
                    signal: signal,
                });

                if (!response.ok) {
                    if (backend && response.status === 404) {
                        throw new Error('酒馆 Embedding 代理不可用（404）；请检查 enableCorsProxy 与反向代理路由。未回退前端直连。');
                    }
                    throw Object.assign(new Error(`Embedding request failed (${response.status}).`), { status: response.status });
                }
                const result = await response.json();
                if (result.data && Array.isArray(result.data)) {
                    batchEmbeddings = result.data.map(item => item.embedding);
                } else {
                     throw new Error('API返回的向量数据格式不正确。');
                }
                break;
        }

        if (batchEmbeddings.length !== batch.length) {
            throw new Error('获取到的向量数量与发送的文本数量不匹配。');
        }
        allEmbeddings.push(...batchEmbeddings);

        // 避免速率限制
        if (i + batchSize < texts.length) {
            await new Promise(resolve => setTimeout(resolve, 200));
        }
    }
    return allEmbeddings;
}

export async function testApiConnection() {
    await getEmbeddings(['测试连接']);
}
