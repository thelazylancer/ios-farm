import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import test from 'node:test';

function source(path: string): string {
    return readFileSync(new URL(path, import.meta.url), 'utf8');
}

function imports(path: string): string {
    return source(path)
        .split('\n')
        .filter((line) => line.trimStart().startsWith('import '))
        .join('\n');
}

test('x runs as a normal device plugin without a fake execution escape hatch', () => {
    assert.equal(/\bxOperate\b/.test(source('../src/plugin.ts')), false);
    assert.equal(/xOperate/.test(source('../src/x-plugin.ts')), false);
    const worker = source('../src/scheduler/worker.ts');
    assert.equal(/FakePhone|routeExecution|runStoredTick|xOperate|fake:/.test(worker), false);
    assert.equal(/local\.x/.test(source('../src/scheduler/repository.ts')), false);
    const server = source('../src/api/server.ts');
    assert.equal(/startXResident|resident\.js/.test(server), false);
    assert.equal(existsSync(new URL('../src/x/resident.ts', import.meta.url)), false);
    const registration = source('../src/devices/registration.ts');
    assert.equal(/createPausedAccount|xAccount|假机账号/.test(registration), false);
});

test('x modules do not import each others devices', () => {
    const model = imports('../src/x/model.ts');
    assert.equal(/repository|wda|appium|plugin/.test(model), false);
    const plugin = imports('../src/x-plugin.ts');
    assert.equal(/wda-remote|executor|appium/.test(plugin), false);
});
