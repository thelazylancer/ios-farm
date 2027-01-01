export interface LaunchCommand {
    command: string;
    args: string[];
}

/** Launch the runner already signed on this Mac. Do not rebuild WDA with xcodebuild. */
export function installedRunnerCommand(env: NodeJS.ProcessEnv, udid: string): LaunchCommand {
    const command = env.WDA_PYTHON?.trim() || 'pymobiledevice3';
    const bundle = env.WDA_RUNNER_BUNDLE?.trim();
    if (!udid.trim()) throw new Error('A device UDID is required to launch the installed runner');
    if (!bundle) throw new Error('WDA_RUNNER_BUNDLE is required for installed-runner mode');
    return {
        command,
        args: ['developer', 'dvt', 'xcuitest', bundle, '--udid', udid],
    };
}
