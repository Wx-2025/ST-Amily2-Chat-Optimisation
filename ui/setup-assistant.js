import { t } from '../utils/i18n/index.js';
import { apiProfileManager } from '../utils/config/ApiProfileManager.js';
import { createConnectionForm } from './connection-tools.js';

export function createSetupAssistant(settings, canUseSuper) {
    const page = document.createElement('div');
    page.className = 'am2-assistant';
    page.innerHTML = `<p class="am2-guidance">${t('setup.connectHint')}</p>
        <label>${t('setup.goal')}<select name="goal">
            <option value="full">${t('setup.full')}</option>
            <option value="story">${t('setup.story')}</option>
            <option value="economy">${t('setup.economy')}</option>
        </select></label>`;
    const goal = page.querySelector('[name=goal]');
    const task = { slot: 'assistant', title: t('setup.assistantType'), type: 'chat',
        profile: apiProfileManager.getProfile(settings.amilyAssistantProfile || apiProfileManager.getAssignment('ngms')) };
    const assistant = createConnectionForm(task);
    assistant.configure([task], task.title);
    page.append(assistant.field);
    const available = ['summary', 'memory', 'tables', 'vector', 'rerank'];
    if (canUseSuper) available.push('super');
    const introduction = document.createElement('p');
    introduction.className = 'am2-guidance';
    const preference = document.createElement('button');
    preference.type = 'button';
    preference.className = 'am2-check';
    preference.hidden = true;
    preference.textContent = t('setup.useDefaultPlan');
    page.append(preference);
    const plan = { every: 30, keep: 5, merge: 40 };
    page.addEventListener('input', () => { preference.hidden = true; });
    return {
        page, plan, introduction, preference, assistant,
        async recommend(locale, useDefault) {
            if (useDefault) {
                Object.assign(plan, { every: 30, keep: 5, merge: 40 });
                introduction.textContent = t('setup.chooseAssistantFeatures');
                return ['summary', 'tables', 'memory', 'vector'];
            }
            preference.hidden = true;
            const prompt = `你是 Amily 精简版的开局配置助手。只返回一个 JSON 对象，不加 Markdown。用${locale === 'en-US' ? '英语' : '简体中文'}说话。格式为 {"question":"简短说明推荐理由，并请用户选择功能、在下页复用或填写所需 API 和密钥","features":["summary","tables"],"every":30,"keep":5,"merge":40}。
可选功能：${available.join(', ')}。summary 为大小总结，memory 为每轮调用一次聊天模型的记忆管理，tables 为随回复填表，super 是依赖表格的超级记忆，vector 需要向量模型，rerank 是可选重排。日常完整方案要含 summary、memory、tables、vector；省额度时优先 summary、tables；长剧情优先记忆与检索。下一步可以共用助手的 Key、自选分组或每项单独填写，向量和重排分别选模型。请用户仅在表单中填写，不能要求在对话中发密钥或链接。question 限两句话。每 every 楼总结一次，保留最近 keep 楼，满 merge 个小总结提醒合并。整数范围分别是 5–100、0–30、5–100。`;
            const result = await assistant.request([
                { role: 'system', content: prompt },
                { role: 'user', content: goal.selectedOptions[0].textContent },
            ]);
            if (!result) return;
            preference.hidden = false;
            const json = result.replace(/^```(?:json)?\s*|\s*```$/gi, '');
            const suggested = JSON.parse(json);
            const inRange = (n, min, max) => Number.isInteger(n) && n >= min && n <= max;
            if (!Array.isArray(suggested?.features) || !suggested.features.some(id => available.includes(id))
                || typeof suggested.question !== 'string' || !suggested.question.trim()
                || !inRange(suggested.every, 5, 100) || !inRange(suggested.keep, 0, 30) || !inRange(suggested.merge, 5, 100)) {
                throw new Error('INVALID_SETUP_PLAN');
            }
            const { every, keep, merge } = suggested;
            Object.assign(plan, { every, keep, merge });
            introduction.textContent = suggested.question.trim().slice(0, 280);
            preference.hidden = true;
            return suggested.features.filter(id => available.includes(id));
        },
    };
}
