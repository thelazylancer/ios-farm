import assert from 'node:assert/strict';
import test from 'node:test';

import { WdaRemoteControl } from '../src/devices/wda-remote.js';

const unknown = JSON.stringify({
    value: { error: 'unknown command', message: 'Unhandled endpoint: /wda/absolute-actions' },
    sessionId: 'session-1',
});

function jsonResponse(status: number, body: string): Response {
    return new Response(body, { status, headers: { 'content-type': 'application/json' } });
}

test('a stock runner tap uses the session tap route', async () => {
    const calls: string[] = [];
    const remote = new WdaRemoteControl({
        deviceUdid: 'phone-1',
        fetchImpl: async (url) => {
            const path = new URL(String(url)).pathname;
            calls.push(path);
            if (path === '/wda/screen') {
                return jsonResponse(200, JSON.stringify({ value: { screenSize: { width: 390, height: 844 }, scale: 3 } }));
            }
            if (path === '/wda/absolute-actions') return jsonResponse(404, unknown);
            if (path === '/status') return jsonResponse(200, JSON.stringify({ sessionId: 'session-1', value: { ready: true } }));
            if (path === '/session/session-1/wda/tap') return jsonResponse(200, JSON.stringify({ value: null, sessionId: 'session-1' }));
            return jsonResponse(500, path);
        },
    });
    await remote.performAction('phone-1', { type: 'tap', x: 20, y: 30 });
    assert.deepEqual(calls, ['/wda/screen', '/wda/absolute-actions', '/status', '/session/session-1/wda/tap']);
});

test('a patched runner does not fall back', async () => {
    const calls: string[] = [];
    const remote = new WdaRemoteControl({
        deviceUdid: 'phone-1',
        fetchImpl: async (url) => {
            const path = new URL(String(url)).pathname;
            calls.push(path);
            if (path === '/wda/screen') {
                return jsonResponse(200, JSON.stringify({ value: { screenSize: { width: 390, height: 844 }, scale: 3 } }));
            }
            if (path === '/wda/absolute-actions') return jsonResponse(200, JSON.stringify({ value: null }));
            return jsonResponse(500, path);
        },
    });
    await remote.performAction('phone-1', { type: 'tap', x: 1, y: 1 });
    assert.deepEqual(calls, ['/wda/screen', '/wda/absolute-actions']);
});
