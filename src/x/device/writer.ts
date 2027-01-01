/** Model text for X modules. Env *names* come from the device config; values
 * come from the process environment and are never logged. */

import type { XSessionRuntime } from '../contracts.js';
import { providerEnv, readEnvValues, writeParagraph, type ChatMessage } from '../model.js';

export async function generateXParagraph(
    runtime: XSessionRuntime,
    messages: ChatMessage[],
): Promise<string | null> {
    if (!runtime.config.personaText.trim()) {
        await runtime.log('未配置账号人设，跳过文案生成');
        return null;
    }
    let names: ReturnType<typeof providerEnv>;
    try {
        names = providerEnv(runtime.config.provider);
    } catch {
        await runtime.log(`未知的模型 provider：${runtime.config.provider}`);
        return null;
    }
    const text = await writeParagraph({
        messages,
        baseUrlName: names.baseUrlEnvName,
        apiKeyName: names.apiKeyEnvName,
        modelName: names.modelEnvName,
        // The worker may have started before the dashboard saved new settings.
        env: {
            ...process.env,
            ...readEnvValues(process.env.X_MODEL_ENV_FILE ?? '.env'),
        },
        signal: runtime.signal,
        fetchImpl: (url, init) => fetch(url, init),
    });
    return text && text.length > 0 ? text : null;
}
