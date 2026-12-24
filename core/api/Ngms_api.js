import { showModelHelp, connectionMessage } from '../../ui/model-feedback.js';
import { t } from '../../utils/i18n/index.js';
import { extension_settings, getContext } from "/scripts/extensions.js";
import { characters, this_chid, getRequestHeaders, saveSettingsDebounced, eventSource, event_types } from "/script.js";
import { extensionName } from "../../utils/settings.js";
import { amilyHelper } from '../../core/tavern-helper/main.js';
import {
    acquireProfileRequestPermit,
    assertSillyTavernProfileRequestActive,
    bindSlotProfileRateLimit,
    getSlotProfile,
    providerToApiMode,
    runWithSillyTavernProfileLock,
} from './api-resolver.js';
import { configManager } from '../../utils/config/ConfigManager.js';
import { detectVendor } from '../../utils/api-vendor.js';
import { mergeSafeModelCallOptions } from './safe-call-options.js';
import {
    readOpenAICompatibleResponse,
    readSillyTavernPresetResponse,
} from './streaming-response.js';

let ChatCompletionService = undefined;
try {
    const module = await import('/scripts/custom-request.js');
    ChatCompletionService = module.ChatCompletionService;
    console.log('[Amily2号-Ngms外交部] 已成功召唤"皇家信使"(ChatCompletionService)。');
} catch (e) {
    console.warn("[Amily2号-Ngms外交部] 未能召唤“皇家信使”，部分高级功能（如Claw代理）将受限。请考虑更新SillyTavern版本。", e);
}

function normalizeApiResponse(responseData) {
    let data = responseData;
    if (typeof data === 'string') {
        try {
            data = JSON.parse(data);
        } catch (e) {
            console.error(`[${extensionName}] Ngms API响应JSON解析失败:`);
            return { error: { message: 'Invalid JSON response' } };
        }
    }
    if (data && typeof data.data === 'object' && data.data !== null && !Array.isArray(data.data)) {
        if (Object.hasOwn(data.data, 'data')) {
            data = data.data;
        }
    }
    if (data && data.choices && data.choices[0]) {
        return { content: data.choices[0].message?.content?.trim() };
    }
    if (data && data.content) {
        return { content: data.content.trim() };
    }
    if (data && data.data) {
        return { data: data.data };
    }
    if (data && data.error) {
        return { error: data.error };
    }
    return data;
}

async function getNgmsApiSettings() {
    const s = extension_settings[extensionName] || {};

    // 优先读取 'ngms' 槽位分配的 Profile（profile 一旦分配即权威，旧 slider 残值不再覆盖）
    const profile = await getSlotProfile('ngms');
    if (profile) {
        return bindSlotProfileRateLimit({
            apiMode:      providerToApiMode(profile.provider),
            apiUrl:       profile.apiUrl,
            apiKey:       profile.apiKey ?? '',
            model:        profile.model,
            maxTokens:    profile.maxTokens   ?? 65500,
            temperature:  profile.temperature ?? 1.0,
            customParams: profile.customParams ?? {},
            tavernProfile: '',
            useFakeStream: profile.fakeStream ?? false,
        }, profile);
    }

    // 降级：读旧 extension_settings 字段
    return {
        apiMode:       s.ngmsApiMode    || 'openai_test',
        apiUrl:        s.ngmsApiUrl?.trim() || '',
        apiKey:        configManager.get('ngmsApiKey') || '',
        model:         s.ngmsModel      || '',
        maxTokens:     s.ngmsMaxTokens  ?? 30000,
        temperature:   s.ngmsTemperature ?? 1.0,
        customParams:  {},
        tavernProfile: s.ngmsTavernProfile || '',
        useFakeStream: s.ngmsFakeStreamEnabled || false,
    };
}

export async function callNgmsAI(messages, options = {}) {
    if (window.AMILY2_SYSTEM_PARALYZED === true) {
        console.error("[Amily2-Ngms制裁] 系统完整性已受损，所有外交活动被无限期中止。");
        return null;
    }

    const apiSettings = await getNgmsApiSettings();

    const finalOptions = mergeSafeModelCallOptions({
        maxTokens: apiSettings.maxTokens,
        temperature: apiSettings.temperature,
        model: apiSettings.model,
        apiUrl: apiSettings.apiUrl,
        apiKey: apiSettings.apiKey,
        apiMode: apiSettings.apiMode,
        tavernProfile: apiSettings.tavernProfile,
        customParams: apiSettings.customParams ?? {},
        useFakeStream: apiSettings.useFakeStream ?? false,
    }, options);

    // 确保 stream 标志位存在
    finalOptions.stream = finalOptions.useFakeStream ?? apiSettings.useFakeStream ?? false;

    if (finalOptions.apiMode !== 'sillytavern_preset') {
        if (!finalOptions.apiUrl || !finalOptions.model || !finalOptions.apiKey) {
            console.warn("[Amily2-Ngms外交部] API配置不完整，无法调用AI");
            showModelHelp('AdditionalFeatures', t('setup.missingSummary'), 'exampleSummaryApi');
            return null;
        }
    }

    console.groupCollapsed(`[Amily2号-Ngms统一API调用] ${new Date().toLocaleTimeString()}`);
    console.log("【请求参数】:", {
        mode: finalOptions.apiMode,
        model: finalOptions.model,
        maxTokens: finalOptions.maxTokens,
        temperature: finalOptions.temperature,
        stream: finalOptions.stream,
        messagesCount: messages.length
    });
    console.groupEnd();

    try {
        let responseContent;

        await acquireProfileRequestPermit(apiSettings, finalOptions.signal);

        switch (finalOptions.apiMode) {
            case 'openai_test':
                responseContent = await callNgmsOpenAITest(messages, finalOptions);
                break;
            case 'sillytavern_preset':
                responseContent = await runWithSillyTavernProfileLock(
                    () => callNgmsSillyTavernPreset(messages, finalOptions),
                    finalOptions.signal,
                );
                break;
            default:
                console.error(`[Amily2-Ngms外交部] 未支持的API模式: ${finalOptions.apiMode}`);
                return null;
        }

        return responseContent ?? '';

    } catch (error) {
        if (error?.name === 'AbortError') throw error;
        console.error(`[Amily2-Ngms外交部] API调用发生错误:`, error);

        showModelHelp('AdditionalFeatures', connectionMessage(error), 'exampleSummaryApi');
        return null;
    }
}

async function callNgmsOpenAITest(messages, options) {
    const isGoogleApi = (await detectVendor(options.apiUrl)) === 'google';

    const body = {
        top_p: options.top_p || 1,
        ...(options.customParams || {}),
        chat_completion_source: 'openai',
        messages: messages,
        model: options.model,
        reverse_proxy: options.apiUrl,
        proxy_password: options.apiKey,
        stream: !!options.stream,
        max_tokens: options.maxTokens || 30000,
        temperature: options.temperature || 1,
    };

    if (!isGoogleApi) {
        Object.assign(body, {
            custom_prompt_post_processing: 'strict',
            enable_web_search: false,
            frequency_penalty: 0,
            group_names: [],
            include_reasoning: false,
            presence_penalty: 0.12,
            reasoning_effort: options.customParams?.reasoning_effort ?? 'medium',
            request_images: false,
        });
    }

    const fetchOpts = {
        method: 'POST',
        headers: { ...getRequestHeaders(), 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
        signal: options.signal,
    };

    const response = await fetch('/api/backends/chat-completions/generate', fetchOpts);

    if (!response.ok) {
        throw Object.assign(new Error('Model request failed'), { status: response.status });
    }

    const responseData = await readOpenAICompatibleResponse(response, {
        stream: options.stream === true,
    });
    return responseData?.choices?.[0]?.message?.content;
}

async function callNgmsSillyTavernPreset(messages, options) {
    console.log('[Amily2号-NgmsST预设] 使用SillyTavern预设调用');

    const context = getContext();
    if (!context) {
        throw new Error('无法获取SillyTavern上下文');
    }

    const profileId = options.tavernProfile;
    if (!profileId) {
        throw new Error('未配置SillyTavern预设ID');
    }

    let originalProfile = '';

    try {
        originalProfile = await amilyHelper.triggerSlash('/profile');
        console.log(`[Amily2号-NgmsST预设] 当前配置文件: ${originalProfile}`);

        const targetProfile = context.extensionSettings?.connectionManager?.profiles?.find(p => p.id === profileId);
        if (!targetProfile) {
            throw new Error(`未找到配置文件ID: ${profileId}`);
        }

        const targetProfileName = targetProfile.name;
        console.log(`[Amily2号-NgmsST预设] 目标配置文件: ${targetProfileName}`);

        const currentProfile = await amilyHelper.triggerSlash('/profile');
        if (currentProfile !== targetProfileName) {
            console.log(`[Amily2号-NgmsST预设] 切换配置文件: ${currentProfile} -> ${targetProfileName}`);
            const escapedProfileName = targetProfileName.replace(/"/g, '\\"');
            await amilyHelper.triggerSlash(`/profile await=true "${escapedProfileName}"`);
        }

        if (!context.ConnectionManagerRequestService) {
            throw new Error('ConnectionManagerRequestService不可用');
        }

        assertSillyTavernProfileRequestActive(options.signal);
        console.log(`[Amily2号-NgmsST预设] 通过配置文件 ${targetProfileName} 发送请求`);
        const useStream = options.stream === true;
        const result = await readSillyTavernPresetResponse(
            context.ConnectionManagerRequestService.sendRequest(
                targetProfile.id,
                messages,
                options.maxTokens || 4000,
                { stream: useStream, signal: options.signal },
            ),
            { stream: useStream },
        );

        if (!result) {
            throw new Error('未收到API响应');
        }

        const normalizedResult = normalizeApiResponse(result);
        if (normalizedResult.error) {
            throw new Error(normalizedResult.error.message || 'SillyTavern预设API调用失败');
        }

        return normalizedResult.content;
    } finally {
        try {
            const currentProfileAfterCall = await amilyHelper.triggerSlash('/profile');
            if (originalProfile && originalProfile !== currentProfileAfterCall) {
                console.log(`[Amily2号-NgmsST预设] 恢复原始配置文件: ${currentProfileAfterCall} -> ${originalProfile}`);
                const escapedOriginalProfile = originalProfile.replace(/"/g, '\\"');
                await amilyHelper.triggerSlash(`/profile await=true "${escapedOriginalProfile}"`);
            }
        } catch (restoreError) {
            console.error('[Amily2号-NgmsST预设] 恢复配置文件失败:', restoreError);
        }
    }

}

export async function fetchNgmsModels() {
    console.log('[Amily2号-Ngms外交部] 开始获取模型列表');

    const apiSettings = await getNgmsApiSettings();

    try {
        if (apiSettings.apiMode === 'sillytavern_preset') {
            // SillyTavern预设模式：获取当前预设的模型
            const context = getContext();
            if (!context?.extensionSettings?.connectionManager?.profiles) {
                throw new Error('无法获取SillyTavern配置文件列表');
            }

            const targetProfile = context.extensionSettings.connectionManager.profiles.find(p => p.id === apiSettings.tavernProfile);
            if (!targetProfile) {
                throw new Error(`未找到配置文件ID: ${apiSettings.tavernProfile}`);
            }

            const models = [];
            if (targetProfile.openai_model) {
                models.push({ id: targetProfile.openai_model, name: targetProfile.openai_model });
            }

            if (models.length === 0) {
                throw new Error('当前预设未配置模型');
            }
            return models;

        } else {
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
                const errorMessage = result.error?.message || 'API未返回有效的模型列表数组';
                throw new Error(errorMessage);
            }

            const formattedModels = models
                .map(m => {
                    // 从name字段中提取模型名称，去掉"models/"前缀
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
        }
    } catch (error) {
        console.error('[Amily2号-Ngms外交部] 获取模型列表失败:', error);
        toastr.error(`获取模型列表失败: ${error.message}`, 'Ngms API');
        throw error;
    }
}

export async function testNgmsApiConnection() {
    const response = await callNgmsAI([{ role: 'user', content: 'Reply with OK.' }], { maxTokens: 128 });
    if (response && response.trim()) {
        toastr.success(t('setup.testOk'), undefined, { escapeHtml: true });
        return true;
    }
    if (response !== null) toastr.error(t('setup.testEmpty'));
    return false;
}
