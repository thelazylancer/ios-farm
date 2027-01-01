import { createInstagramPlugin } from './instagram-plugin.js';
import { createLinkedInPlugin } from './linkedin-plugin.js';
import { configuredPluginModules, loadPlugins } from './loader.js';
import type { PhoneFarmPlugin } from './plugin.js';
import { createTikTokPlugin } from './tiktok-plugin.js';
import { createXPlugin } from './x-plugin.js';

/** X is the product. Social plugins stay in the tree, but they do not load unless asked. */
export async function builtinPlugins(): Promise<PhoneFarmPlugin[]> {
    const plugins: PhoneFarmPlugin[] = [createXPlugin()];
    if (process.env.PHONE_FARM_SOCIAL === '1') {
        plugins.push(
            createTikTokPlugin({ bundleId: process.env.TIKTOK_BUNDLE_ID }),
            createInstagramPlugin({ bundleId: process.env.INSTAGRAM_BUNDLE_ID }),
            createLinkedInPlugin({ bundleId: process.env.LINKEDIN_BUNDLE_ID }),
        );
    }
    plugins.push(...await loadPlugins(configuredPluginModules()));
    return plugins;
}
