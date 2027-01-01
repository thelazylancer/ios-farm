import assert from 'node:assert/strict';
import test from 'node:test';

import { installedRunnerCommand } from '../src/devices/wda/launch-command.js';

test('installed runner requires an explicit signing bundle', () => {
    assert.throws(() => installedRunnerCommand({}, 'test-device'), /WDA_RUNNER_BUNDLE/);
});

test('installed runner does not call xcodebuild', () => {
    const launch = installedRunnerCommand({
        WDA_PYTHON: '../tools/ios-venv/bin/pymobiledevice3',
        WDA_RUNNER_BUNDLE: 'com.example.wda.runner.xctrunner',
    }, '00008000-0000000000000001');
    assert.equal(launch.command, '../tools/ios-venv/bin/pymobiledevice3');
    assert.deepEqual(launch.args, [
        'developer', 'dvt', 'xcuitest', 'com.example.wda.runner.xctrunner',
        '--udid', '00008000-0000000000000001',
    ]);
    assert.equal(launch.args.includes('test-without-building'), false);
});
