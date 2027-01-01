import { fileURLToPath } from 'node:url';

import type { PhoneFarmPlugin } from './plugin.js';
import { X_PLUGIN_ID } from './x/contracts.js';
import { registerXRoutes } from './x/routes.js';
import { createXTasks } from './x/tasks.js';

export function createXPlugin(): PhoneFarmPlugin {
    return {
        id: X_PLUGIN_ID,
        version: '0.2.0',
        displayName: 'X 自动运营',
        tasks: createXTasks(),
        devicePanels: [{
            id: 'x-controls',
            title: 'X 自动运营',
            fragmentPath: fileURLToPath(new URL('../static/x/device-panel.html', import.meta.url)),
            order: 90,
        }],
        registerRoutes: registerXRoutes,
    };
}
