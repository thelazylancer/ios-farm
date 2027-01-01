import { readFileSync } from 'node:fs';

import { singleParagraph } from './text.js';

const ENV_NAME = /^[A-Za-z_][A-Za-z0-9_]*$/;

/** Name slots only. Magpie is the temporary default. No URL and no key lives here. */
export const PROVIDERS = {
    magpie: { baseUrlEnvName: 'MAGPIE_BASE_URL', apiKeyEnvName: 'MAGPIE_API_KEY', modelEnvName: 'MAGPIE_MODEL' },
    openai: { baseUrlEnvName: 'OPENAI_BASE_URL', apiKeyEnvName: 'OPENAI_API_KEY', modelEnvName: 'OPENAI_MODEL' },
    azure: { baseUrlEnvName: 'AZURE_OPENAI_BASE_URL', apiKeyEnvName: 'AZURE_OPENAI_API_KEY', modelEnvName: 'AZURE_OPENAI_MODEL' },
    gemini: { baseUrlEnvName: 'GEMINI_BASE_URL', apiKeyEnvName: 'GEMINI_API_KEY', modelEnvName: 'GEMINI_MODEL' },
    anthropic: { baseUrlEnvName: 'ANTHROPIC_BASE_URL', apiKeyEnvName: 'ANTHROPIC_API_KEY', modelEnvName: 'ANTHROPIC_MODEL' },
    deepseek: { baseUrlEnvName: 'DEEPSEEK_BASE_URL', apiKeyEnvName: 'DEEPSEEK_API_KEY', modelEnvName: 'DEEPSEEK_MODEL' },
    'opencode-go': { baseUrlEnvName: 'OPENCODE_GO_BASE_URL', apiKeyEnvName: 'OPENCODE_GO_API_KEY', modelEnvName: 'OPENCODE_GO_MODEL' },
    commandcode: { baseUrlEnvName: 'COMMANDCODE_BASE_URL', apiKeyEnvName: 'COMMANDCODE_API_KEY', modelEnvName: 'COMMANDCODE_MODEL' },
} as const;

export type ProviderId = keyof typeof PROVIDERS;

/** The local forwarder may run without an API key. Every remote provider needs one. */
export function keylessEnvName(name: string): boolean {
    return name === PROVIDERS.magpie.apiKeyEnvName;
}

/** A loopback gateway needs no key, whichever provider slot points at it. */
export function keylessEndpoint(baseUrl: string | undefined, apiKeyEnvName: string): boolean {
    if (keylessEnvName(apiKeyEnvName)) return true;
    if (!baseUrl) return false;
    try {
        const host = new URL(baseUrl).hostname;
        return host === '127.0.0.1' || host === 'localhost' || host === '::1' || host === '[::1]';
    } catch {
        return false;
    }
}

export function providerEnv(id: string): (typeof PROVIDERS)[ProviderId] {
    if (!Object.hasOwn(PROVIDERS, id)) throw new ModelConfigError();
    return PROVIDERS[id as ProviderId];
}

export class ModelConfigError extends Error {
    constructor() {
        super('环境变量名不合法');
    }
}

export function assertEnvName(name: string): void {
    if (!ENV_NAME.test(name) || name.length > 80) throw new ModelConfigError();
}

export interface ChatMessage {
    role: string;
    content: string;
}

interface FetchInit {
    method: string;
    headers: Record<string, string>;
    body: string;
    signal: AbortSignal;
}

type FetchLike = (url: string, init: FetchInit) => Promise<{ ok: boolean; json: () => Promise<unknown> }>;

function withTimeout(parent: AbortSignal | undefined, ms: number): { signal: AbortSignal; done: () => void } {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), ms);
    const onParent = () => controller.abort();
    parent?.addEventListener('abort', onParent, { once: true });
    if (parent?.aborted) controller.abort();
    return {
        signal: controller.signal,
        done() {
            clearTimeout(timer);
            parent?.removeEventListener('abort', onParent);
        },
    };
}

async function postJson(input: {
    url: string;
    headers: Record<string, string>;
    body: string;
    fetchImpl: FetchLike;
    signal?: AbortSignal;
    timeoutMs: number;
}): Promise<unknown | null> {
    const timeout = withTimeout(input.signal, input.timeoutMs);
    try {
        const response = await Promise.race([
            input.fetchImpl(input.url, {
                method: 'POST', headers: input.headers, body: input.body, signal: timeout.signal,
            }),
            new Promise<never>((_resolve, reject) => {
                timeout.signal.addEventListener('abort', () => reject(new Error('timeout')), { once: true });
            }),
        ]);
        if (!response.ok) return null;
        return await response.json();
    } catch {
        return null;
    } finally {
        timeout.done();
    }
}

export function postMessages(persona: string, prompt: string): ChatMessage[] {
    return [
        { role: 'system', content: `${persona.trim()}\n\n${prompt.trim()}` },
        { role: 'user', content: '现在写一条推文。只输出正文，不要解释。' },
    ];
}

export function commentMessages(persona: string, prompt: string, postText: string): ChatMessage[] {
    return [
        { role: 'system', content: `${persona.trim()}\n\n${prompt.trim()}` },
        { role: 'user', content: `针对这条帖子写一条评论。只输出正文，不要解释。\n${postText}` },
    ];
}

export async function chatCompletion(input: {
    baseUrl: string;
    apiKey: string;
    model: string;
    messages: ChatMessage[];
    fetchImpl: FetchLike;
    signal?: AbortSignal;
    timeoutMs?: number;
}): Promise<string | null> {
    const body = await postJson({
        url: `${input.baseUrl.replace(/\/$/, '')}/chat/completions`,
        headers: {
            'content-type': 'application/json',
            ...(input.apiKey ? { authorization: `Bearer ${input.apiKey}` } : {}),
        },
        body: JSON.stringify({ model: input.model, messages: input.messages, stream: false }),
        fetchImpl: input.fetchImpl,
        signal: input.signal,
        timeoutMs: input.timeoutMs ?? 60_000,
    });
    const content = (body as { choices?: { message?: { content?: unknown } }[] } | null)
        ?.choices?.[0]?.message?.content;
    return typeof content === 'string' ? content : null;
}

type GetFetchLike = (url: string, init: {
    method: 'GET';
    headers: Record<string, string>;
    signal: AbortSignal;
}) => Promise<{ ok: boolean; json: () => Promise<unknown> }>;

/** Read the OpenAI-compatible model list from a gateway. Returns null on any failure. */
export async function listModels(input: {
    baseUrl: string;
    apiKey?: string;
    fetchImpl: GetFetchLike;
    signal?: AbortSignal;
    timeoutMs?: number;
}): Promise<string[] | null> {
    let url: URL;
    try {
        url = new URL(input.baseUrl);
    } catch {
        return null;
    }
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return null;
    const timeout = withTimeout(input.signal, input.timeoutMs ?? 5_000);
    try {
        const response = await input.fetchImpl(`${input.baseUrl.replace(/\/$/, '')}/models`, {
            method: 'GET',
            headers: {
                accept: 'application/json',
                ...(input.apiKey ? { authorization: `Bearer ${input.apiKey}` } : {}),
            },
            signal: timeout.signal,
        });
        if (!response.ok) return null;
        const body = await response.json() as { data?: { id?: unknown }[] } | null;
        const ids = Array.isArray(body?.data)
            ? body.data
                .map((item) => item?.id)
                .filter((id): id is string => typeof id === 'string' && id.length > 0 && id.length <= 200)
            : [];
        return [...new Set(ids)].sort();
    } catch {
        return null;
    } finally {
        timeout.done();
    }
}

export async function writeParagraph(input: {
    messages: ChatMessage[];
    baseUrlName: string;
    apiKeyName: string;
    modelName: string;
    env: Record<string, string | undefined>;
    fetchImpl: FetchLike;
    signal?: AbortSignal;
    timeoutMs?: number;
}): Promise<string | null> {
    assertEnvName(input.baseUrlName);
    assertEnvName(input.apiKeyName);
    assertEnvName(input.modelName);
    const baseUrl = input.env[input.baseUrlName];
    const apiKey = input.env[input.apiKeyName];
    const model = input.env[input.modelName];
    if (!baseUrl || !model || (!apiKey && !keylessEndpoint(baseUrl, input.apiKeyName))) return null;
    const content = await chatCompletion({
        baseUrl, apiKey: apiKey ?? '', model, messages: input.messages, fetchImpl: input.fetchImpl,
        signal: input.signal, timeoutMs: input.timeoutMs,
    });
    return singleParagraph(content);
}

export async function classifyPost(input: {
    url: string | undefined;
    text: string;
    fetchImpl: FetchLike;
    signal?: AbortSignal;
    timeoutMs?: number;
}): Promise<{ type: string; confidence: number } | null> {
    if (!input.url) return null;
    const body = await postJson({
        url: input.url,
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ text: input.text }),
        fetchImpl: input.fetchImpl,
        signal: input.signal,
        timeoutMs: input.timeoutMs ?? 3_000,
    });
    const parsed = body as { type?: unknown; confidence?: unknown } | null;
    if (!parsed || typeof parsed.type !== 'string' || !parsed.type) return null;
    if (typeof parsed.confidence !== 'number' || !Number.isFinite(parsed.confidence)) return null;
    if (parsed.confidence < 0 || parsed.confidence > 1) return null;
    return { type: parsed.type, confidence: parsed.confidence };
}

export function jevUsable(result: { confidence: number } | null): boolean {
    return result !== null && result.confidence >= 0.5;
}

const SETTING_VALUE = /^[^\r\n\0"'\\#\s]{1,500}$/;

export const PROVIDER_LABELS: Record<ProviderId, string> = {
    magpie: 'magpie',
    openai: 'OpenAI',
    azure: 'Azure',
    gemini: 'Gemini',
    anthropic: 'Anthropic',
    deepseek: 'DeepSeek',
    'opencode-go': 'OpenCode Go',
    commandcode: 'Command Code',
};

/** The provider whose model slot is configured, else magpie. */
export function activeProvider(env: Record<string, string | undefined>): ProviderId {
    const explicit = env.X_ACTIVE_PROVIDER;
    if (explicit && Object.hasOwn(PROVIDERS, explicit)) return explicit as ProviderId;
    for (const id of Object.keys(PROVIDERS) as ProviderId[]) {
        if (env[PROVIDERS[id].modelEnvName]) return id;
    }
    return 'magpie';
}

export function modelStatusLine(env: Record<string, string | undefined>): string {
    return (Object.keys(PROVIDERS) as ProviderId[]).map((id) => {
        const names = PROVIDERS[id];
        const baseUrl = env[names.baseUrlEnvName];
        const gaps = [
            baseUrl ? '' : '地址',
            env[names.apiKeyEnvName] || keylessEndpoint(baseUrl, names.apiKeyEnvName) ? '' : '密钥',
            env[names.modelEnvName] ? '' : '模型名',
        ].filter(Boolean);
        return `${PROVIDER_LABELS[id]}${gaps.length ? `缺${gaps.join('、缺')}` : '已齐'}`;
    }).join(' · ');
}

/** Values stay out of the database. The caller writes them to the process and the env file. */
export function providerAssignments(
    provider: string,
    values: { baseUrl: string; apiKey: string; model: string },
): Record<string, string> {
    const names = providerEnv(provider);
    const baseUrl = values.baseUrl.trim();
    const apiKey = values.apiKey.trim();
    const model = values.model.trim();
    for (const value of [baseUrl, model]) {
        if (!SETTING_VALUE.test(value)) throw new ModelConfigError();
    }
    let url: URL;
    try {
        url = new URL(baseUrl);
    } catch {
        throw new ModelConfigError();
    }
    if (url.protocol !== 'http:' && url.protocol !== 'https:') throw new ModelConfigError();
    const updates: Record<string, string> = {
        [names.baseUrlEnvName]: baseUrl,
        [names.modelEnvName]: model,
    };
    if (!apiKey) {
        // The dashboard reads this so the last saved provider stays selected
        // even when several provider slots are configured.
        updates.X_ACTIVE_PROVIDER = provider;
        return updates;
    }
    if (!SETTING_VALUE.test(apiKey)) throw new ModelConfigError();
    updates[names.apiKeyEnvName] = apiKey;
    updates.X_ACTIVE_PROVIDER = provider;
    return updates;
}

/**
 * Read the dashboard-managed env file. A long-running worker starts before the
 * operator saves model settings, so its process environment can be stale;
 * values from the file must win over the startup snapshot. Missing/unreadable
 * file yields no overrides. Values are never logged.
 */
export function readEnvValues(file: string): Record<string, string> {
    let text: string;
    try {
        text = readFileSync(file, 'utf8');
    } catch {
        return {};
    }
    const values: Record<string, string> = {};
    for (const line of text.split(/\r?\n/)) {
        const match = /^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*?)\s*$/.exec(line);
        if (!match) continue;
        let value = match[2] ?? '';
        if (value.length >= 2 && (
            (value.startsWith('"') && value.endsWith('"'))
            || (value.startsWith("'") && value.endsWith("'"))
        )) {
            value = value.slice(1, -1);
        }
        values[match[1]!] = value;
    }
    return values;
}

export function upsertEnvText(text: string, updates: Record<string, string>): string {    for (const [key, value] of Object.entries(updates)) {
        assertEnvName(key);
        if (!SETTING_VALUE.test(value)) throw new ModelConfigError();
    }
    const seen = new Set<string>();
    const raw = text.split('\n');
    if (raw.at(-1) === '') raw.pop();
    const lines = raw.map((line) => {
        const key = /^([A-Za-z_][A-Za-z0-9_]*)=/.exec(line)?.[1];
        if (!key || !Object.hasOwn(updates, key)) return line;
        seen.add(key);
        return `${key}=${updates[key]}`;
    });
    for (const [key, value] of Object.entries(updates)) {
        if (!seen.has(key)) lines.push(`${key}=${value}`);
    }
    return `${lines.join('\n').replace(/\n*$/, '')}\n`;
}
