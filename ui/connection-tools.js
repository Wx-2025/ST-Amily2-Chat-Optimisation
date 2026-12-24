import { connectionMessage } from './model-feedback.js';
import { t } from '../utils/i18n/index.js';
import { apiProfileManager, SLOTS } from '../utils/config/ApiProfileManager.js';
import { pluginAuthStatus } from '../utils/auth.js';
import { callAIWithConnection, requestChatDraft, fetchOpenAITestModels } from '../core/api.js';
import { filterModels, getEmbeddings, executeRerank } from '../core/rag-api.js';
import { embeddingEndpointForProvider } from '../core/api/embedding-transport.js';
import { bindSlotProfileRateLimit } from '../core/api/api-resolver.js';

export function fillConnections(select, type) {
    for (const profile of apiProfileManager.getProfiles(type)) {
        if (profile.provider === 'sillytavern_preset' || profile.connectionSourceMissing || !profile.model || !profile.apiUrl) continue;
        const label = profile.name === profile.model ? profile.name : `${profile.name} · ${profile.model}`;
        select.add(new Option(label, profile.id));
    }
}

const origin = profile => profile.connectionSourceId || profile.id;

export function createConnectionForm(first, source) {
    const field = document.createElement('fieldset');
    field.className = 'am2-connection';
    field.innerHTML = `<legend></legend>
        <select name="connection" aria-label="${t('setup.selectModel')}"><option value="new">${t('setup.newProfile')}</option></select>
        <div class="am2-endpoint">
            <label>${t('setup.address')}<input name="url" type="url" autocomplete="off" spellcheck="false" placeholder="https://example.com/v1"></label>
            <label>${t('setup.key')}<input name="key" type="password" autocomplete="new-password" spellcheck="false" placeholder="sk-…"></label>
        </div>
        <label class="am2-split"><input type="checkbox" name="split"> ${t('setup.splitChat')}</label>
        <div class="am2-models"></div>`;
    const select = field.querySelector('select');
    const endpoint = field.querySelector('.am2-endpoint');
    const [url, key, split] = field.querySelectorAll('input');
    const container = field.querySelector('.am2-models');
    const controller = new AbortController();
    const { signal } = controller;
    const beforeSend = () => field.isConnected && pluginAuthStatus.authorized && !signal.aborted;
    const drafts = new Map();
    const rows = [];
    if (!source) fillConnections(select, first.type);
    if (first.profile && [...select.options].some(option => option.value === first.profile.id)) select.value = first.profile.id;
    select.hidden = select.length === 1;
    endpoint.hidden = Boolean(source) || select.value !== 'new';
    let list = source?.list;
    const read = () => {
        if (source) return source.read();
        if (select.value !== 'new') return apiProfileManager.getProfile(select.value);
        const apiUrl = url.value.trim().replace(/\/$/, '');
        const apiKey = key.value.trim();
        if (!apiUrl || !apiKey) return { error: t('setup.enterEndpoint') };
        if (!URL.canParse(apiUrl)) return { error: t('setup.urlError') };
        const parsed = new URL(apiUrl);
        if (!['http:', 'https:'].includes(parsed.protocol) || parsed.search || parsed.hash || parsed.username || parsed.password || /\/(?:chat\/completions|embeddings|rerank|models)$/i.test(parsed.pathname)) {
            return { error: t('setup.urlError') };
        }
        url.dataset.used = 'true';
        return { apiUrl, apiKey, provider: 'openai' };
    };
    function match(row, data) {
        if (!data.id) return;
        const fits = p => p.type === row.type && p.model === row.model.value.trim() && origin(p) === origin(data);
        if (row.task.profile && fits(row.task.profile)) return row.task.profile;
        if (fits(data)) return data;
        return apiProfileManager.getProfiles(row.type).find(fits);
    }
    function showModels(row) {
        const { model, models, status, type } = row;
        const options = filterModels(list, type);
        if (!models.hidden && !options.includes(model.value)) model.value = '';
        if (!options.length || (model.value && !options.includes(model.value))) {
            model.hidden = false;
            models.hidden = true;
            status.textContent = model.value ? t('setup.manualAlias') : t('setup.noModels.' + type);
            return;
        }
        models.replaceChildren(new Option(t('setup.pickModel'), ''), ...options.map(id => new Option(id, id)), new Option(t('setup.enterManually'), '__manual__'));
        models.value = model.value || (options.length === 1 ? options[0] : '');
        model.value = models.value;
        model.hidden = true;
        models.hidden = false;
        status.textContent = model.value ? '' : t('setup.modelCount', { count: options.length });
    }
    function addRow(task) {
        const node = document.createElement('div');
        node.className = 'am2-model';
        node.dataset.slot = task.slot;
        node.dataset.type = task.type;
        node.innerHTML = `<div class="am2-model-title"></div>
            <div class="am2-model-row">
                <input name="model" autocomplete="off" spellcheck="false" placeholder="${t('setup.modelHint')}">
                <select name="models" hidden></select>
                <button type="button" class="am2-fetch" title="${t('setup.fetch')}" aria-label="${t('setup.fetch')}"><span>${t('setup.fetch')}</span><span>${t('setup.shortList')}</span></button>
                <button type="button" class="am2-check" title="${t('setup.check')}" aria-label="${t('setup.check')}"><span>${t('setup.check')}</span><span>${t('setup.shortTest')}</span></button>
            </div><small role="status"></small>`;
        const model = node.querySelector('input');
        const models = node.querySelector('select');
        const status = node.querySelector('small');
        const row = { node, task, type: task.type, model, models, status, verified: false };
        node.oninput = event => {
            row.verified = false;
            status.textContent = '';
            if (event.target !== models) return;
            model.value = models.value === '__manual__' ? '' : models.value;
            if (models.value === '__manual__') {
                models.hidden = true;
                model.hidden = false;
                model.focus();
            }
        };
        node.querySelector('.am2-fetch').onclick = () => request(row, null, true);
        node.querySelector('.am2-check').onclick = () => request(row);
        const connection = source ? source.read() : apiProfileManager.getProfile(select.value);
        if (connection && task.profile && origin(connection) === origin(task.profile)) model.value = task.profile.model;
        if (!model.value && source && task.type === 'chat') model.value = source.model;
        if (!model.value && connection?.type === task.type) model.value = connection.model;
        if (list) showModels(row);
        drafts.set(task.slot, row);
        return row;
    }
    function configure(tasks, title) {
        field.querySelector('legend').textContent = title;
        const chat = tasks.filter(task => task.type === 'chat');
        if (!split.dataset.edited) split.checked = new Set(chat.map(task => task.profile?.id).filter(Boolean)).size > 1;
        split.parentElement.hidden = chat.length < 2;
        split.onchange = () => { split.dataset.edited = 'true'; configure(tasks, title); };
        rows.length = 0;
        for (const task of tasks) {
            const shared = task.type === 'chat' && chat.length > 1 && !split.checked;
            if (shared && task !== chat[0]) continue;
            const row = drafts.get(task.slot) || addRow(task);
            row.tasks = shared ? chat : [task];
            const label = row.tasks.map(entry => entry.title).join(' · ');
            row.node.querySelector('.am2-model-title').textContent = task.slot === 'assistant' ? t('setup.chat')
                : title === label ? t('setup.model') : label;
            row.models.setAttribute('aria-label', label);
            row.model.setAttribute('aria-label', label);
            rows.push(row);
        }
        container.replaceChildren(...rows.map(row => row.node));
    }
    field.addEventListener('input', event => {
        if (![select, url, key].includes(event.target)) return;
        endpoint.hidden = select.value !== 'new';
        if (event.target === url && url.dataset.used) key.value = '';
        list = undefined;
        const profile = apiProfileManager.getProfile(select.value);
        for (const row of drafts.values()) {
            row.verified = false;
            row.status.textContent = '';
            if (!row.models.hidden || event.target === select) row.model.value = profile?.type === row.type ? profile.model : '';
            row.model.hidden = false;
            row.models.hidden = true;
        }
    });
    async function request(row, messages, listOnly = false) {
        const { status, model, type } = row;
        const data = read();
        if (data.error) {
            status.textContent = data.error;
            return;
        }
        if (!beforeSend() || field.disabled) return;
        field.closest('dialog').focus({ preventScroll: true });
        field.disabled = true;
        row.verified = false;
        const fetchList = listOnly || (!model.value.trim() && !list);
        status.textContent = t(fetchList ? 'setup.fetching' : messages ? 'setup.planning' : 'setup.pending');
        try {
            const apiKey = data.id ? await apiProfileManager.getKey(data.id) : data.apiKey;
            if (!beforeSend()) return;
            if (!apiKey) {
                status.textContent = t('setup.keyError');
                return;
            }
            if (fetchList) {
                list = await fetchOpenAITestModels(data.apiUrl, apiKey, signal);
                for (const item of drafts.values()) {
                    item.verified = false;
                    showModels(item);
                }
                if (listOnly || !model.value) return;
            }
            if (!model.value.trim()) {
                status.textContent = t(list && !filterModels(list, type).length ? 'setup.noModels.' + type : 'setup.pickModel');
                return;
            }
            if (!beforeSend()) return;
            status.textContent = t(messages ? 'setup.planning' : 'setup.pending');
            const saved = match(row, data);
            const profile = saved || { apiUrl: data.apiUrl, provider: data.provider, model: model.value.trim() };
            if (type === 'chat') {
                const turns = messages ?? [{ role: 'user', content: 'Reply with OK.' }];
                const reply = saved
                    ? (await callAIWithConnection({ connectionRef: saved.id, messages: turns, overrides: { maxTokens: messages ? 512 : 128 }, signal, beforeSend })).text
                    : await requestChatDraft({ ...profile, apiKey }, turns, signal);
                row.verified = Boolean(reply?.trim());
                status.textContent = t(row.verified ? 'setup.testOk' : 'setup.testEmpty');
                return reply?.trim();
            }
            const settings = bindSlotProfileRateLimit(type === 'rerank'
                ? { url: profile.apiUrl, apiKey, model: profile.model, top_n: 1, apiMode: profile.provider === 'sillytavern_backend' ? 'st_backend' : 'custom' }
                : { apiEndpoint: embeddingEndpointForProvider(profile.provider), customApiUrl: profile.apiUrl, apiKey, embeddingModel: profile.model, batchSize: 1 }, profile);
            if (type === 'rerank') {
                const { results } = await executeRerank('猫', ['猫', '树'], settings, signal);
                row.verified = results.length > 0;
                status.textContent = t(row.verified ? 'setup.ranked' : 'setup.testEmpty');
                return row.verified;
            }
            const [vector] = await getEmbeddings(['连接测试'], signal, settings);
            row.verified = Array.isArray(vector) && vector.length > 0 && vector.every(Number.isFinite);
            status.textContent = row.verified ? t('setup.embedded', { size: vector.length }) : t('setup.testEmpty');
            return row.verified;
        } catch (error) {
            status.textContent = fetchList && !list && ![401, 403, 429].includes(error.status) ? t('setup.listFailed') : connectionMessage(error);
        } finally {
            field.disabled = false;
        }
    }
    return {
        field, configure, read,
        get list() { return list; },
        get profile() { return apiProfileManager.getProfile(select.value); },
        get model() { return rows[0].model.value.trim(); },
        get verified() { return rows[0].verified; },
        request(messages) { return request(rows[0], messages); },
        dispose() { controller.abort(); key.value = ''; },
        async verify(auto) {
            const data = read();
            if (data.error) {
                rows[0].status.textContent = data.error;
                field.scrollIntoView({ block: 'center' });
                return false;
            }
            for (const row of rows) {
                const model = row.model.value.trim();
                if (!auto && model) continue;
                if (row.verified || (source?.verified && row.type === 'chat' && model === source.model)) continue;
                if (auto && await request(row)) continue;
                if (!auto) row.status.textContent = t('setup.pickModel');
                row.node.scrollIntoView({ block: 'center' });
                return false;
            }
            return true;
        },
        describe() {
            return rows.map(row => `${row.tasks.map(task => task.title).join(' / ')} → ${row.model.value.trim()}`);
        },
        async save() {
            const saved = new Map();
            for (const row of rows) {
                const data = read();
                const model = row.model.value.trim();
                const existing = match(row, data);
                const duplicate = apiProfileManager.getProfiles(row.type).some(profile => profile.name === model);
                const profile = { name: duplicate ? row.task.title : model, model, type: row.type, maxTokens: 4096 };
                const id = existing?.id || (data.id
                    ? apiProfileManager.createProfile({ ...profile, connectionSourceId: data.id })
                    : await apiProfileManager.saveProfileWithKey(null, { ...profile, apiUrl: data.apiUrl, provider: data.provider }, data.apiKey, beforeSend));
                if (!data.id) {
                    select.add(new Option(model, id));
                    select.value = id;
                    select.hidden = false;
                    endpoint.hidden = true;
                    key.value = '';
                }
                for (const task of row.tasks) saved.set(task.slot, id);
            }
            return saved;
        },
    };
}

export function createConnectionPlan(container, settings, assistant) {
    const forms = new Map();
    const active = new Map();
    const tasks = [];
    const assignments = new Map();
    const groupName = index => t('setup.groupName', { letter: String.fromCharCode(65 + index) });
    container.innerHTML = `<div class="am2-key-options" role="radiogroup" aria-label="${t('setup.keys')}">
        ${['one', 'grouped', 'separate'].map(mode => `<label><input type="radio" name="keyMode" value="${mode}"><span>${t('setup.keys.' + mode)}</span></label>`).join('')}
        </div><small class="am2-key-note"></small><div class="am2-groups"></div><div class="am2-forms"></div>`;
    const modes = container.querySelector('.am2-key-options');
    const note = container.querySelector('.am2-key-note');
    const groups = container.querySelector('.am2-groups');
    const fields = container.querySelector('.am2-forms');
    const mode = () => modes.querySelector(':checked').value;
    const dispose = () => {
        for (const form of forms.values()) form.dispose();
        forms.clear();
        active.clear();
    };
    const render = () => {
        const value = mode();
        const ai = tasks[0]?.slot === 'assistant';
        modes.hidden = tasks.length < 2;
        groups.hidden = value !== 'grouped';
        note.textContent = modes.hidden ? t(tasks.length && !ai ? 'setup.connectionNote' : 'setup.noModelNeeded')
            : t('setup.keyHint.' + (ai && value === 'one' ? 'assistant' : value));
        const byGroup = new Map();
        for (const [index, task] of tasks.entries()) {
            if (task.slot === 'assistant') continue;
            const group = value === 'one' ? 0 : value === 'separate' ? index : assignments.get(task.slot);
            if (!byGroup.has(group)) byGroup.set(group, []);
            byGroup.get(group).push(task);
        }
        active.clear();
        for (const [group, members] of [...byGroup].sort(([a], [b]) => a - b)) {
            const shared = ai && group === 0;
            const token = value === 'separate' ? members[0].slot : group;
            if (!forms.has(token)) {
                const first = members.find(task => task.profile) || members[0];
                const duplicate = first.profile && tasks.slice(0, tasks.indexOf(first)).some(other => other.profile && origin(other.profile) === origin(first.profile));
                forms.set(token, createConnectionForm(duplicate ? { ...first, profile: null } : first, shared ? assistant : null));
            }
            const form = forms.get(token);
            const name = value === 'grouped' ? groupName(group) : value === 'separate' || modes.hidden ? members[0].title : t('setup.single');
            form.configure(members, shared ? name + ' · ' + t('setup.assistantKey') : name);
            active.set(form, name);
        }
        fields.replaceChildren(...[...active.keys()].map(form => form.field));
    };
    modes.onchange = render;
    groups.onchange = event => {
        assignments.set(event.target.name, Number(event.target.value));
        render();
    };
    assistant.field.addEventListener('input', () => { tasks.length = 0; dispose(); });
    return {
        dispose,
        configure(selected, ai) {
            const required = [];
            const add = (slot, key) => required.push({ slot, title: t(key), type: SLOTS[slot].type, profile: apiProfileManager.getProfile(apiProfileManager.getAssignment(slot)) });
            if (ai) required.push({ slot: 'assistant', title: t('setup.assistantType'), type: 'chat', profile: assistant.profile });
            if (selected('summary')) add('ngms', 'setup.slotSummary');
            if (selected('memory')) {
                add('plotOpt', 'nav.memoryManager');
                if (settings.plotOpt_concurrentEnabled) add('plotOptConc', 'apiTableUi.slot.plotOptConc');
            }
            if (selected('tables') && (ai || settings.filling_mode === 'secondary-api' || selected('tableExtra'))) {
                if (ai || settings.tableFillFunctionCall || !settings.nccsEnabled || selected('tableExtra')) add('tableFilling', 'setup.tableTask');
                if (settings.nccsEnabled && (ai || settings.filling_mode === 'secondary-api')) add('nccs', 'apiTableUi.slot.nccs');
            }
            if (selected('vector')) add('ragEmbed', 'setup.embedding');
            if (selected('rerank')) add('ragRerank', 'setup.rerank');
            if (required.length === tasks.length && required.every((task, i) => task.slot === tasks[i].slot) && modes.querySelector(':checked')) return;
            const previous = tasks.length && (tasks[0].slot === 'assistant') === ai ? mode() : null;
            if (!previous) {
                dispose();
                assignments.clear();
            }
            tasks.splice(0, tasks.length, ...required);
            const roots = new Map();
            for (const task of tasks) {
                if (!task.profile && task.slot !== 'assistant') continue;
                const id = task.profile ? origin(task.profile) : 'assistant';
                if (!roots.has(id)) roots.set(id, roots.size);
                if (!assignments.has(task.slot)) assignments.set(task.slot, roots.get(id));
            }
            const inferred = roots.size > 1 ? (roots.size === tasks.length ? 'separate' : 'grouped') : 'one';
            const current = tasks.length < 2 ? 'one' : previous || inferred;
            modes.querySelector(`[value="${current}"]`).checked = true;
            const vector = tasks.findIndex(task => task.type === 'embedding');
            const second = vector > 0 ? vector : Math.max(1, tasks.length - 1);
            groups.replaceChildren(...tasks.map((task, i) => {
                const label = document.createElement('label');
                label.textContent = task.title;
                const select = document.createElement('select');
                select.name = task.slot;
                select.disabled = task.slot === 'assistant';
                for (const index of tasks.keys()) select.add(new Option(groupName(index), String(index)));
                const existing = assignments.get(task.slot);
                const group = (previous || current !== 'one') && existing < tasks.length ? existing : i < second ? 0 : 1;
                assignments.set(task.slot, group);
                select.value = String(group);
                label.append(select);
                return label;
            }));
            render();
        },
        async verify(auto) {
            for (const form of active.keys()) if (!await form.verify(auto)) return false;
            return true;
        },
        describe() {
            const lines = [...active].flatMap(([form, name]) => form.describe().map(line => mode() === 'grouped' ? `${name} · ${line}` : line));
            if (!modes.hidden) lines.unshift(t('setup.keys.' + mode()));
            return lines;
        },
        async save() {
            const pairs = [];
            for (const form of active.keys()) pairs.push(...await form.save());
            for (const [slot, id] of pairs) {
                if (!apiProfileManager.setAssignment(slot, id)) throw new Error('PROFILE_CONNECTION_CHANGED');
                document.dispatchEvent(new CustomEvent('amily2:slotAssigned', { detail: { slot } }));
            }
        },
    };
}
