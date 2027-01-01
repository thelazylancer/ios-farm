import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { mock, test } from 'node:test';

import {
    ModelConfigError, PROVIDERS, assertEnvName, chatCompletion, classifyPost, commentMessages,
    jevUsable, keylessEndpoint, listModels, modelStatusLine, postMessages, providerAssignments, providerEnv, readEnvValues, upsertEnvText, writeParagraph, activeProvider,
} from '../src/x/model.js';

const env = {
    OPENAI_BASE_URL: 'http://model.test/v1',
    OPENAI_API_KEY: 'test-key',
    OPENAI_MODEL: 'writer',
};

function jsonResponse(body: unknown, ok = true) {
    return { ok, json: async () => body };
}

test('post and comment share a persona and keep separate prompts', async () => {
    const seen: string[] = [];
    const fetchImpl = async (_url: string, init: { body: string }) => {
        seen.push(init.body);
        return jsonResponse({ choices: [{ message: { content: '  hello\nworld  ' } }] });
    };
    const post = await writeParagraph({
        messages: postMessages('人设', '发帖提示'),
        baseUrlName: 'OPENAI_BASE_URL', apiKeyName: 'OPENAI_API_KEY', modelName: 'OPENAI_MODEL',
        env, fetchImpl,
    });
    const comment = await writeParagraph({
        messages: commentMessages('人设', '评论提示', '原帖'),
        baseUrlName: 'OPENAI_BASE_URL', apiKeyName: 'OPENAI_API_KEY', modelName: 'OPENAI_MODEL',
        env, fetchImpl,
    });
    assert.equal(post, 'hello world');
    assert.equal(comment, 'hello world');
    assert.equal(seen.length, 2);
    assert.match(seen[0]!, /发帖提示/);
    assert.doesNotMatch(seen[0]!, /评论提示/);
    assert.match(seen[1]!, /评论提示/);
    assert.match(seen[1]!, /原帖/);
    assert.equal(JSON.parse(seen[0]!).stream, false);
});

test('model ids come from the gateway, not a hardcoded list', async () => {
    const urls: string[] = [];
    const models = await listModels({
        baseUrl: 'http://model.test/v1/',
        apiKey: 'test-key',
        fetchImpl: async (url, init) => {
            urls.push(url);
            assert.equal(init.method, 'GET');
            assert.equal(init.headers.authorization, 'Bearer test-key');
            return jsonResponse({
                data: [{ id: 'opencode-go/b' }, { id: 'opencode-go/a' }, { id: 'opencode-go/a' }, { id: 3 }, {}],
            });
        },
    });
    assert.deepEqual(models, ['opencode-go/a', 'opencode-go/b']);
    assert.deepEqual(urls, ['http://model.test/v1/models']);
    assert.equal(await listModels({ baseUrl: 'ftp://nope', fetchImpl: async () => jsonResponse({}) }), null);
    assert.equal(await listModels({ baseUrl: 'not a url', fetchImpl: async () => jsonResponse({}) }), null);
    assert.equal(await listModels({ baseUrl: 'http://model.test/v1', fetchImpl: async () => jsonResponse({}, false) }), null);
    assert.equal(await listModels({
        baseUrl: 'http://model.test/v1',
        fetchImpl: async () => {
            throw new Error('down');
        },
    }), null);
});

test('the local forwarder works without a key', async () => {
    let authorization: string | undefined = 'unset';
    const text = await writeParagraph({
        messages: postMessages('人设', '发帖提示'),
        baseUrlName: 'MAGPIE_BASE_URL', apiKeyName: 'MAGPIE_API_KEY', modelName: 'MAGPIE_MODEL',
        env: { MAGPIE_BASE_URL: 'http://127.0.0.1:3425/v1', MAGPIE_MODEL: 'opencode-go/beam-free' },
        fetchImpl: async (_url, init) => {
            authorization = init.headers.authorization;
            return jsonResponse({ choices: [{ message: { content: 'hi' } }] });
        },
    });
    assert.equal(text, 'hi');
    assert.equal(authorization, undefined);
    assert.doesNotMatch(modelStatusLine({ MAGPIE_BASE_URL: 'http://x', MAGPIE_MODEL: 'm' }), /magpie缺密钥/);
    assert.equal(keylessEndpoint('http://127.0.0.1:3425/v1', 'OPENCODE_GO_API_KEY'), true);
    assert.equal(keylessEndpoint('http://localhost:3425/v1', 'OPENAI_API_KEY'), true);
    assert.equal(keylessEndpoint('http://[::1]:3425/v1', 'OPENAI_API_KEY'), true);
    assert.equal(keylessEndpoint('https://api.openai.com/v1', 'OPENAI_API_KEY'), false);
    assert.equal(keylessEndpoint(undefined, 'OPENAI_API_KEY'), false);
});

test('a missing model value does not call the network', async () => {
    let calls = 0;
    const text = await writeParagraph({
        messages: postMessages('人设', '发帖提示'),
        baseUrlName: 'OPENAI_BASE_URL', apiKeyName: 'OPENAI_API_KEY', modelName: 'OPENAI_MODEL',
        env: { ...env, OPENAI_MODEL: undefined },
        fetchImpl: async () => {
            calls += 1;
            return jsonResponse({});
        },
    });
    assert.equal(text, null);
    assert.equal(calls, 0);
});

test('provider slots name magpie and the other mainstream entries', () => {
    assert.deepEqual(Object.keys(PROVIDERS), ['magpie', 'openai', 'azure', 'gemini', 'anthropic', 'deepseek', 'opencode-go', 'commandcode']);
    assert.deepEqual(providerEnv('magpie'), {
        baseUrlEnvName: 'MAGPIE_BASE_URL', apiKeyEnvName: 'MAGPIE_API_KEY', modelEnvName: 'MAGPIE_MODEL',
    });
    assert.equal(providerEnv('openai').baseUrlEnvName, 'OPENAI_BASE_URL');
    const submitted = 'sk-live-secret';
    assert.throws(() => providerEnv(submitted), (error: unknown) => {
        assert.ok(error instanceof ModelConfigError);
        assert.equal(error.message.includes(submitted), false);
        return true;
    });
});

test('a model setting names the provider slots and never echoes a bad value', () => {
    const secret = 'sk-live-secret';
    const assigned = providerAssignments('deepseek', {
        baseUrl: 'https://api.deepseek.com/v1', apiKey: secret, model: 'deepseek-chat',
    });
    assert.deepEqual(assigned, {
        DEEPSEEK_BASE_URL: 'https://api.deepseek.com/v1',
        DEEPSEEK_API_KEY: secret,
        DEEPSEEK_MODEL: 'deepseek-chat',
        X_ACTIVE_PROVIDER: 'deepseek',
    });
    const kept = providerAssignments('deepseek', {
        baseUrl: 'https://api.deepseek.com/v1', apiKey: '  ', model: 'deepseek-chat',
    });
    assert.equal(Object.hasOwn(kept, 'DEEPSEEK_API_KEY'), false);
    assert.throws(() => providerAssignments('deepseek', {
        baseUrl: 'https://api.deepseek.com/v1', apiKey: `${secret}\nLEAK=1`, model: 'deepseek-chat',
    }), (error: unknown) => error instanceof ModelConfigError && !error.message.includes(secret));
    const line = modelStatusLine({ DEEPSEEK_API_KEY: secret });
    assert.match(line, /DeepSeek缺地址、缺模型名/);
    assert.equal(line.includes(secret), false);
    const file = upsertEnvText('KEEP=1\nDEEPSEEK_MODEL=old\n', assigned);
    assert.match(file, /^KEEP=1\nDEEPSEEK_MODEL=deepseek-chat\nDEEPSEEK_BASE_URL=https:\/\/api\.deepseek\.com\/v1\nDEEPSEEK_API_KEY=sk-live-secret\nX_ACTIVE_PROVIDER=deepseek\n$/);
    assert.equal(activeProvider({ X_ACTIVE_PROVIDER: 'deepseek', OPENAI_MODEL: 'gpt' }), 'deepseek');
    assert.equal(activeProvider({ OPENAI_MODEL: 'gpt' }), 'openai');
    assert.equal(activeProvider({ X_ACTIVE_PROVIDER: 'nonsense' }), 'magpie');
});

test('a literal secret is refused and the error does not repeat it', () => {
    assert.throws(() => assertEnvName('sk-live-secret'), (error: unknown) => {
        assert.ok(error instanceof ModelConfigError);
        assert.equal(error.message.includes('sk-live-secret'), false);
        return true;
    });
});

test('http errors and hostile bodies become an empty writer', async () => {
    const http = await chatCompletion({
        baseUrl: env.OPENAI_BASE_URL!, apiKey: 'test-key', model: 'writer',
        messages: postMessages('人设', '发帖'),
        fetchImpl: async () => jsonResponse({ error: 'Bearer test-key leaked' }, false),
    });
    const hostile = await chatCompletion({
        baseUrl: env.OPENAI_BASE_URL!, apiKey: 'test-key', model: 'writer',
        messages: postMessages('人设', '发帖'),
        fetchImpl: async () => {
            throw new Error('Bearer test-key provider body');
        },
    });
    assert.equal(http, null);
    assert.equal(hostile, null);
});

test('the model request times out once at 60 seconds and a parent abort stops it', async () => {
    mock.timers.enable({ apis: ['setTimeout'] });
    try {
        let calls = 0;
        const pending = chatCompletion({
            baseUrl: env.OPENAI_BASE_URL!, apiKey: 'test-key', model: 'writer',
            messages: postMessages('人设', '发帖'),
            fetchImpl: () => {
                calls += 1;
                return new Promise(() => undefined);
            },
        });
        mock.timers.tick(59_000);
        mock.timers.tick(1_000);
        assert.equal(await pending, null);
        assert.equal(calls, 1);

        const controller = new AbortController();
        let started = false;
        const aborted = chatCompletion({
            baseUrl: env.OPENAI_BASE_URL!, apiKey: 'test-key', model: 'writer',
            messages: postMessages('人设', '发帖'),
            signal: controller.signal,
            fetchImpl: () => {
                started = true;
                return new Promise(() => undefined);
            },
        });
        controller.abort();
        assert.equal(await aborted, null);
        assert.equal(started, true);
    } finally {
        mock.timers.reset();
    }
});

test('jev accepts 0.5, rejects 0.49, and ignores a bad body', async () => {
    const ok = await classifyPost({
        url: 'http://jev.test/classify', text: '一条',
        fetchImpl: async () => jsonResponse({ type: 'reply', confidence: 0.5 }),
    });
    const low = await classifyPost({
        url: 'http://jev.test/classify', text: '一条',
        fetchImpl: async () => jsonResponse({ type: 'reply', confidence: 0.49 }),
    });
    const bad = await classifyPost({
        url: 'http://jev.test/classify', text: '一条',
        fetchImpl: async () => jsonResponse({ kind: 'reply', confidence: 0.9 }),
    });
    assert.equal(jevUsable(ok), true);
    assert.equal(jevUsable(low), false);
    assert.equal(bad, null);
    assert.equal(await classifyPost({ url: undefined, text: '一条', fetchImpl: async () => jsonResponse({}) }), null);
});

test('the dashboard env file is read fresh and quoted values decode', () => {
    const dir = mkdtempSync(join(tmpdir(), 'x-model-env-'));
    const file = join(dir, '.env');
    writeFileSync(file, [
        'export OPENAI_MODEL="fresh-model"',
        'OPENAI_BASE_URL=http://fresh.test/v1',
        '# comment',
        'NOT_AN_ASSIGNMENT',
        "OPENAI_API_KEY='fresh-key'",
    ].join('\n'));
    assert.deepEqual(readEnvValues(file), {
        OPENAI_MODEL: 'fresh-model',
        OPENAI_BASE_URL: 'http://fresh.test/v1',
        OPENAI_API_KEY: 'fresh-key',
    });
    assert.deepEqual(readEnvValues(join(dir, 'missing.env')), {});
});
