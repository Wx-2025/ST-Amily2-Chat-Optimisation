import { extension_settings, getContext } from "/scripts/extensions.js";
import { getRequestHeaders } from "/script.js";
import { extensionName } from "../../utils/settings.js";
import { acquireProfileRequestPermit, assertSillyTavernProfileRequestActive, bindSlotProfileRateLimit, getSlotProfile, providerToApiMode } from './api-resolver.js';
import { configManager } from '../../utils/config/ConfigManager.js';
import { detectVendor } from '../../utils/api-vendor.js';
import { mergeSafeModelCallOptions } from './safe-call-options.js';
import { readOpenAICompatibleResponse } from './streaming-response.js';

async function getConcurrentApiSettings() {
    const s = extension_settings[extensionName] || {};

    // 优先读取槽位分配的 Profile（profile 一旦分配即权威，slider 残值不再覆盖）
    const profile = await getSlotProfile('plotOptConc');
    if (profile) {
        return bindSlotProfileRateLimit({
            apiProvider: providerToApiMode(profile.provider),
            apiUrl:      profile.apiUrl,
            apiKey:      profile.apiKey ?? '',
            model:       profile.model,
            maxTokens:   profile.maxTokens   ?? 8100,
            temperature: profile.temperature ?? 1,
            fakeStream:  profile.fakeStream ?? false,
        }, profile);
    }

    // 降级：读旧 extension_settings
    return {
        apiProvider: s.plotOpt_concurrentApiProvider || 'openai',
        apiUrl:      s.plotOpt_concurrentApiUrl?.trim() || '',
        apiKey:      configManager.get('plotOpt_concurrentApiKey') || '',
        model:       s.plotOpt_concurrentModel || '',
        maxTokens:   s.plotOpt_concurrentMaxTokens || 8100,
        temperature: s.plotOpt_concurrentTemperature || 1,
        fakeStream:  false,
    };
}

export async function callConcurrentAI(messages, options = {}) {
    if (window.AMILY2_SYSTEM_PARALYZED === true) {
        console.error("[Amily2-Concurrent制裁] 系统完整性已受损，所有外交活动被无限期中止。");
        return null;
    }

    const apiSettings = await getConcurrentApiSettings();

    const finalOptions = mergeSafeModelCallOptions(apiSettings, options);
    finalOptions.assertTransport = typeof options.assertTransport === 'function'
        ? options.assertTransport
        : null;
    finalOptions.onDispatch = options.onDispatch;

    if (!finalOptions.apiUrl || !finalOptions.model || !finalOptions.apiKey) {
        console.warn("[Amily2-Concurrent外交部] API配置不完整，无法调用AI");
        toastr.error("并发剧情优化（plotOptConc）未配置 API 连接配置，请前往 API 连接配置面板分配 profile 或填写并发优化独立设置。", "Amily2-并发优化未配置");
        return null;
    }

    console.groupCollapsed(`[Amily2号-Concurrent统一API调用] ${new Date().toLocaleTimeString()}`);
    console.log("【请求参数】:", {
        provider: finalOptions.apiProvider,
        model: finalOptions.model,
        maxTokens: finalOptions.maxTokens,
        temperature: finalOptions.temperature,
        messagesCount: messages.length
    });
    console.groupEnd();

    try {
        let responseContent;

        await acquireProfileRequestPermit(apiSettings, finalOptions.signal);

        // For now, we only support openai_test like provider.
        // More can be added here following the structure of JqyhApi.js
        switch (finalOptions.apiProvider) {
            case 'openai':
            case 'openai_test':
                responseContent = await callConcurrentOpenAITest(messages, finalOptions);
                break;
            default:
                console.error(`[Amily2-Concurrent外交部] 未支持的API模式: ${finalOptions.apiProvider}`);
                toastr.error(`并发API模式 "${finalOptions.apiProvider}" 不被支持。`, "Concurrent-外交部");
                return null;
        }

        if (!responseContent) {
            console.warn('[Amily2-Concurrent外交部] 未能获取AI响应内容');
            return null;
        }

        return responseContent;

    } catch (error) {
        if (error?.name === 'AbortError') throw error;
        console.error(`[Amily2-Concurrent外交部] API调用发生错误:`, error);
        toastr.error(`并发API调用失败: ${error.message}`, "Concurrent API调用失败");
        return null;
    }
}

async function callConcurrentOpenAITest(messages, options) {
    const isGoogleApi = (await detectVendor(options.apiUrl)) === 'google';

    const body = {
        chat_completion_source: 'openai',
        messages: messages,
        model: options.model,
        reverse_proxy: options.apiUrl,
        proxy_password: options.apiKey,
        stream: options.fakeStream === true,
        max_tokens: options.maxTokens || 8100,
        temperature: options.temperature || 1,
        top_p: options.top_p || 1,
    };

    if (!isGoogleApi) {
        Object.assign(body, {
            custom_prompt_post_processing: 'strict',
            enable_web_search: false,
            frequency_penalty: 0,
            group_names: [],
            include_reasoning: false,
            presence_penalty: 0.12,
            reasoning_effort: 'medium',
            request_images: false,
        });
    }

    assertSillyTavernProfileRequestActive(options.signal);
    options.assertTransport?.();
    const request = fetch('/api/backends/chat-completions/generate', {
        method: 'POST',
        headers: { ...getRequestHeaders(), 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
        signal: options.signal,
    });
    if (typeof options.onDispatch === 'function') {
        try {
            options.onDispatch();
        } catch {
            console.warn('[Amily2-Concurrent外交部] 请求状态回调失败，已忽略。');
        }
    }
    const response = await request;

    if (!response.ok) {
        throw new Error(`Concurrent全兼容API请求失败: ${response.status}`);
    }

    const responseData = await readOpenAICompatibleResponse(response, {
        stream: options.fakeStream === true,
    });
    return responseData?.choices?.[0]?.message?.content;
}

export async function testConcurrentApiConnection() {
    console.log('[Amily2号-Concurrent外交部] 开始API连接测试');

    const apiSettings = await getConcurrentApiSettings();

    if (!apiSettings.apiUrl || !apiSettings.apiKey || !apiSettings.model) {
        toastr.error('并发API配置不完整，请检查URL、Key和模型', 'Concurrent API连接测试失败');
        return false;
    }

    try {
        toastr.info('正在发送测试消息"你好！"...', 'Concurrent API连接测试');

        const userName = window.SillyTavern.getContext?.()?.name1 || '用户';
        const systemPrompt = `接下来用户会使用测试按钮测试api连接是否正常，请回复ta连接是正常的，称呼用户为：“${userName}大人”，并复述群号1060183271，告知ta，本扩展开发者：“诗与酒.”正静待ta的入驻。`;

        const testMessages = [
            { role: 'system', content: systemPrompt },
            { role: 'user', content: '你好！' }
        ];

        const response = await callConcurrentAI(testMessages);

        if (response && response.trim()) {
            toastr.success(
                `连接测试成功！AI回复: "${response}"`,
                'Concurrent API连接测试成功',
                { escapeHtml: true },
            );
            return true;
        } else {
            throw new Error('API未返回有效响应');
        }

    } catch (error) {
        console.error('[Amily2号-Concurrent外交部] 连接测试失败:', error);
        toastr.error(
            `连接测试失败: ${error.message}`,
            'Concurrent API连接测试失败',
            { escapeHtml: true },
        );
        return false;
    }
}

export async function fetchConcurrentModels() {
    console.log('[Amily2号-Concurrent外交部] 开始获取模型列表');

    const apiSettings = await getConcurrentApiSettings();

    try {
        if (!apiSettings.apiUrl || !apiSettings.apiKey) {
            throw new Error('API URL或Key未配置');
        }

        const response = await fetch('/api/backends/chat-completions/status', {
            method: 'POST',
            headers: {
                ...getRequestHeaders(),
                'Content-Type': 'application/json',
            },
            body: JSON.stringify({
                reverse_proxy: apiSettings.apiUrl,
                proxy_password: apiSettings.apiKey,
                chat_completion_source: 'openai'
            })
        });

        if (!response.ok) {
            throw new Error(`HTTP ${response.status}: ${response.statusText}`);
        }

        const rawData = await response.json();
        const models = Array.isArray(rawData) ? rawData : (rawData.data || rawData.models || []);

        if (!Array.isArray(models)) {
            const errorMessage = 'API未返回有效的模型列表数组';
            throw new Error(errorMessage);
        }

        const formattedModels = models
            .map(m => {
                const modelIdRaw = m.name || m.id || m.model || m;
                const modelName = String(modelIdRaw).replace(/^models\//, '');
                return {
                    id: modelName,
                    name: modelName
                };
            })
            .filter(m => m.id)
            .sort((a, b) => String(a.name).localeCompare(String(b.name)));
        return formattedModels;

    } catch (error) {
        console.error('[Amily2号-Concurrent外交部] 获取模型列表失败:', error);
        toastr.error(`获取模型列表失败: ${error.message}`, 'Concurrent API');
        throw error;
    }
}
