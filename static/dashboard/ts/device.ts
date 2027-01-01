export {};

interface ScreenSize {
    width: number;
    height: number;
}

interface DeviceConnectionStatus {
    physical: 'connected' | 'disconnected';
    wda: 'disconnected' | 'connecting' | 'unlock-required' | 'ready' | 'error';
    appium: 'ready' | 'unavailable';
    message: string;
}

type RemoteAction =
    | { type: 'tap'; x: number; y: number }
    | { type: 'home' }
    | { type: 'lock' }
    | { type: 'wake' }
    | { type: 'unlock' }
    | { type: 'volumeUp' }
    | { type: 'volumeDown' }
    | { type: 'swipe'; startX: number; startY: number; endX: number; endY: number; durationMs: number };

type SwipeDirection = 'left' | 'right' | 'up' | 'down';

interface Point {
    x: number;
    y: number;
    time?: number;
}

interface PostRun {
    status: 'idle' | 'running' | 'succeeded' | 'failed';
    destination: 'draft' | 'publish' | null;
    logs: string[];
}

type SocialTaskType = 'doomscroll' | 'doomscroll-following' | 'post';
type SocialPluginId = 'com.git-agni.tiktok' | 'com.git-agni.instagram' | string;
type CalibrateApp = 'tiktok' | 'instagram' | 'linkedin';

interface DeviceSchedule {
    id: string;
    pluginId: SocialPluginId;
    status: 'active' | 'paused' | 'completed' | 'cancelled';
    taskType: SocialTaskType;
    timing: { kind: string; localTime?: string; timezone?: string; weekdays?: number[]; runAt?: string };
    nextRunAt: string | null;
    payload: {
        type: SocialTaskType;
        destination?: 'draft' | 'publish';
        account?: string;
        durationMinutes?: number;
        personality?: string;
    };
}

interface DeviceExecution {
    id: string;
    pluginId: SocialPluginId;
    taskType: SocialTaskType;
    status: string;
    scheduledFor: string;
    startedAt: string | null;
    finishedAt: string | null;
    error: string | null;
}

function element<T extends Element>(selector: string): T {
    const value = document.querySelector<T>(selector);
    if (!value) throw new Error(`Missing element: ${selector}`);
    return value;
}

const udid = decodeURIComponent(location.pathname.split('/').filter(Boolean).at(-1) ?? '');
const elements = {
    screen: element<HTMLImageElement>('#screen'),
    status: element<HTMLElement>('#status'),
    statusText: element<HTMLElement>('#status span:last-child'),
    refresh: element<HTMLButtonElement>('#refresh'),
    toggle: element<HTMLButtonElement>('#toggle'),
    recordScreen: element<HTMLButtonElement>('#record-screen'),
    recordStatus: element<HTMLElement>('#record-status'),
    remoteButtons: Array.from(document.querySelectorAll<HTMLButtonElement>('[data-remote-action]')),
    openPost: element<HTMLButtonElement>('#open-post'),
    openDoomscroll: element<HTMLButtonElement>('#open-doomscroll'),
    doomscrollDialog: element<HTMLDialogElement>('#doomscroll-dialog'),
    closeDoomscroll: element<HTMLButtonElement>('#close-doomscroll'),
    cancelDoomscroll: element<HTMLButtonElement>('#cancel-doomscroll'),
    doomscrollDuration: element<HTMLInputElement>('#doomscroll-duration'),
    doomscrollDurationButtons: Array.from(document.querySelectorAll<HTMLButtonElement>('[data-doomscroll-duration]')),
    postDialog: element<HTMLDialogElement>('#post-dialog'),
    postForm: element<HTMLFormElement>('#post-form'),
    closePost: element<HTMLButtonElement>('#close-post'),
    cancelPost: element<HTMLButtonElement>('#cancel-post'),
    submitPost: element<HTMLButtonElement>('#submit-post'),
    media: element<HTMLInputElement>('#media'),
    mediaList: element<HTMLOListElement>('#media-list'),
    musicUrl: element<HTMLInputElement>('#music-url'),
    caption: element<HTMLTextAreaElement>('#caption'),
    postAccount: element<HTMLSelectElement>('#post-account'),
    publishConfirm: element<HTMLElement>('#publish-confirm'),
    confirmPublish: element<HTMLInputElement>('#confirm-publish'),
    postResult: element<HTMLElement>('#post-result'),
    doomscrollForm: element<HTMLFormElement>('#doomscroll-form'),
    doomscrollRecurring: element<HTMLInputElement>('#doomscroll-recurring'),
    doomscrollStartOptions: element<HTMLElement>('#doomscroll-start-options'),
    doomscrollStartKind: element<HTMLSelectElement>('#doomscroll-start-kind'),
    doomscrollOnceFields: element<HTMLElement>('#doomscroll-once-fields'),
    doomscrollRecurringFields: element<HTMLElement>('#doomscroll-recurring-fields'),
    doomscrollFrequency: element<HTMLSelectElement>('#doomscroll-frequency'),
    doomscrollWeekdayFields: element<HTMLElement>('#doomscroll-weekday-fields'),
    doomscrollWeekdayInputs: Array.from(document.querySelectorAll<HTMLInputElement>('#doomscroll-weekday-fields input[type="checkbox"]')),
    doomscrollRunWindowField: element<HTMLElement>('#doomscroll-run-window-field'),
    doomscrollScheduleKind: element<HTMLInputElement>('#doomscroll-schedule-kind'),
    doomscrollWeekdays: element<HTMLInputElement>('#doomscroll-weekdays'),
    doomscrollRunAt: element<HTMLInputElement>('#doomscroll-run-at'),
    doomscrollRunAtIso: element<HTMLInputElement>('#doomscroll-run-at-iso'),
    doomscrollResult: element<HTMLElement>('#doomscroll-result'),
    doomscrollCommentEnabled: element<HTMLInputElement>('#doomscroll-comment-enabled'),
    doomscrollCommentText: element<HTMLInputElement>('#doomscroll-comment-text'),
    openFollowingDoomscroll: element<HTMLButtonElement>('#open-following-doomscroll'),
    followingDoomscrollDialog: element<HTMLDialogElement>('#following-doomscroll-dialog'),
    closeFollowingDoomscroll: element<HTMLButtonElement>('#close-following-doomscroll'),
    cancelFollowingDoomscroll: element<HTMLButtonElement>('#cancel-following-doomscroll'),
    followingDoomscrollForm: element<HTMLFormElement>('#following-doomscroll-form'),
    followingDoomscrollDuration: element<HTMLInputElement>('#following-doomscroll-duration'),
    followingDoomscrollDurationButtons: Array.from(document.querySelectorAll<HTMLButtonElement>('[data-following-doomscroll-duration]')),
    followingCommentEnabled: element<HTMLInputElement>('#following-comment-enabled'),
    followingCommentText: element<HTMLInputElement>('#following-comment-text'),
    followingDoomscrollResult: element<HTMLElement>('#following-doomscroll-result'),
    trainToggle: element<HTMLButtonElement>('#train-toggle'),
    trainSave: element<HTMLButtonElement>('#train-save'),
    trainClear: element<HTMLButtonElement>('#train-clear'),
    trainStatus: element<HTMLElement>('#train-status'),
    trainSteps: element<HTMLOListElement>('#train-steps'),
    trainSaveDialog: element<HTMLDialogElement>('#train-save-dialog'),
    trainSaveForm: element<HTMLFormElement>('#train-save-form'),
    closeTrainSave: element<HTMLButtonElement>('#close-train-save'),
    cancelTrainSave: element<HTMLButtonElement>('#cancel-train-save'),
    trainWorkflowName: element<HTMLInputElement>('#train-workflow-name'),
    trainWorkflowFeed: element<HTMLSelectElement>('#train-workflow-feed'),
    trainSaveResult: element<HTMLElement>('#train-save-result'),
    refreshWorkflows: element<HTMLButtonElement>('#refresh-workflows'),
    workflowList: element<HTMLElement>('#workflow-list'),
    openInstagramDoomscroll: element<HTMLButtonElement>('#open-instagram-doomscroll'),
    instagramDoomscrollDialog: element<HTMLDialogElement>('#instagram-doomscroll-dialog'),
    closeInstagramDoomscroll: element<HTMLButtonElement>('#close-instagram-doomscroll'),
    cancelInstagramDoomscroll: element<HTMLButtonElement>('#cancel-instagram-doomscroll'),
    instagramDoomscrollDuration: element<HTMLInputElement>('#instagram-doomscroll-duration'),
    instagramDoomscrollDurationButtons: Array.from(document.querySelectorAll<HTMLButtonElement>('[data-instagram-doomscroll-duration]')),
    openInstagramFollowingDoomscroll: element<HTMLButtonElement>('#open-instagram-following-doomscroll'),
    instagramFollowingDoomscrollDialog: element<HTMLDialogElement>('#instagram-following-doomscroll-dialog'),
    closeInstagramFollowingDoomscroll: element<HTMLButtonElement>('#close-instagram-following-doomscroll'),
    cancelInstagramFollowingDoomscroll: element<HTMLButtonElement>('#cancel-instagram-following-doomscroll'),
    instagramFollowingDoomscrollForm: element<HTMLFormElement>('#instagram-following-doomscroll-form'),
    instagramFollowingDoomscrollDuration: element<HTMLInputElement>('#instagram-following-doomscroll-duration'),
    instagramFollowingDoomscrollDurationButtons: Array.from(document.querySelectorAll<HTMLButtonElement>('[data-instagram-following-doomscroll-duration]')),
    instagramFollowingCommentEnabled: element<HTMLInputElement>('#instagram-following-comment-enabled'),
    instagramFollowingCommentText: element<HTMLInputElement>('#instagram-following-comment-text'),
    instagramFollowingDoomscrollResult: element<HTMLElement>('#instagram-following-doomscroll-result'),
    openInstagramColdDms: element<HTMLButtonElement>('#open-instagram-cold-dms'),
    instagramColdDmsDialog: element<HTMLDialogElement>('#instagram-cold-dms-dialog'),
    closeInstagramColdDms: element<HTMLButtonElement>('#close-instagram-cold-dms'),
    cancelInstagramColdDms: element<HTMLButtonElement>('#cancel-instagram-cold-dms'),
    instagramColdDmsForm: element<HTMLFormElement>('#instagram-cold-dms-form'),
    instagramColdDmsAccount: element<HTMLSelectElement>('#instagram-cold-dms-account'),
    instagramColdDmsLeadList: element<HTMLSelectElement>('#instagram-cold-dms-lead-list'),
    instagramColdDmsLeadFields: element<HTMLElement>('#instagram-cold-dms-lead-fields'),
    instagramColdDmsHandles: element<HTMLTextAreaElement>('#instagram-cold-dms-handles'),
    instagramColdDmsResult: element<HTMLElement>('#instagram-cold-dms-result'),
    instagramDoomscrollForm: element<HTMLFormElement>('#instagram-doomscroll-form'),
    instagramCommentEnabled: element<HTMLInputElement>('#instagram-comment-enabled'),
    instagramCommentText: element<HTMLInputElement>('#instagram-comment-text'),
    instagramDoomscrollRecurring: element<HTMLInputElement>('#instagram-doomscroll-recurring'),
    instagramDoomscrollStartOptions: element<HTMLElement>('#instagram-doomscroll-start-options'),
    instagramDoomscrollStartKind: element<HTMLSelectElement>('#instagram-doomscroll-start-kind'),
    instagramDoomscrollOnceFields: element<HTMLElement>('#instagram-doomscroll-once-fields'),
    instagramDoomscrollRecurringFields: element<HTMLElement>('#instagram-doomscroll-recurring-fields'),
    instagramDoomscrollFrequency: element<HTMLSelectElement>('#instagram-doomscroll-frequency'),
    instagramDoomscrollWeekdayFields: element<HTMLElement>('#instagram-doomscroll-weekday-fields'),
    instagramDoomscrollWeekdayInputs: Array.from(document.querySelectorAll<HTMLInputElement>('#instagram-doomscroll-weekday-fields input[type="checkbox"]')),
    instagramDoomscrollRunWindowField: element<HTMLElement>('#instagram-doomscroll-run-window-field'),
    instagramDoomscrollScheduleKind: element<HTMLInputElement>('#instagram-doomscroll-schedule-kind'),
    instagramDoomscrollWeekdays: element<HTMLInputElement>('#instagram-doomscroll-weekdays'),
    instagramDoomscrollRunAt: element<HTMLInputElement>('#instagram-doomscroll-run-at'),
    instagramDoomscrollRunAtIso: element<HTMLInputElement>('#instagram-doomscroll-run-at-iso'),
    instagramDoomscrollResult: element<HTMLElement>('#instagram-doomscroll-result'),
    timezoneInputs: Array.from(document.querySelectorAll<HTMLInputElement>('.browser-timezone')),
    postRecurring: element<HTMLInputElement>('#post-recurring'),
    postStartOptions: element<HTMLElement>('#post-start-options'),
    postStartKind: element<HTMLSelectElement>('#post-start-kind'),
    postOnceFields: element<HTMLElement>('#post-once-fields'),
    postRecurringFields: element<HTMLElement>('#post-recurring-fields'),
    postFrequency: element<HTMLSelectElement>('#post-frequency'),
    postWeekdayFields: element<HTMLElement>('#post-weekday-fields'),
    postWeekdayInputs: Array.from(document.querySelectorAll<HTMLInputElement>('#post-weekday-fields input[type="checkbox"]')),
    postRunWindowField: element<HTMLElement>('#post-run-window-field'),
    postRunAt: element<HTMLInputElement>('#post-run-at'),
    postLocalTime: element<HTMLInputElement>('#post-local-time'),
    postRunWindow: element<HTMLInputElement>('#post-run-window'),
    openXSettings: element<HTMLButtonElement>('#open-x-settings'),
    openXSettingsTile: element<HTMLButtonElement>('#open-x-settings-tile'),
    xSettingsDialog: element<HTMLDialogElement>('#x-settings-dialog'),
    openXBrowse: element<HTMLButtonElement>('#open-x-browse'),
    xBrowseDialog: element<HTMLDialogElement>('#x-browse-dialog'),
    closeXBrowse: element<HTMLButtonElement>('#close-x-browse'),
    cancelXBrowse: element<HTMLButtonElement>('#cancel-x-browse'),
    xBrowseForm: element<HTMLFormElement>('#x-browse-form'),
    xBrowseResult: element<HTMLElement>('#x-browse-result'),
    xBrowseDuration: element<HTMLInputElement>('#x-browse-duration'),
    xBrowseDurationButtons: Array.from(document.querySelectorAll<HTMLButtonElement>('[data-x-browse-duration]')),
    xBrowseRecurring: element<HTMLInputElement>('#x-browse-recurring'),
    xBrowseStartOptions: element<HTMLElement>('#x-browse-start-options'),
    xBrowseStartKind: element<HTMLSelectElement>('#x-browse-start-kind'),
    xBrowseOnceFields: element<HTMLElement>('#x-browse-once-fields'),
    xBrowseRecurringFields: element<HTMLElement>('#x-browse-recurring-fields'),
    xBrowseFrequency: element<HTMLSelectElement>('#x-browse-frequency'),
    xBrowseWeekdayFields: element<HTMLElement>('#x-browse-weekday-fields'),
    xBrowseWeekdayInputs: Array.from(document.querySelectorAll<HTMLInputElement>('#x-browse-weekday-fields input[type="checkbox"]')),
    xBrowseRunWindowField: element<HTMLElement>('#x-browse-run-window-field'),
    xBrowseScheduleKind: element<HTMLInputElement>('#x-browse-schedule-kind'),
    xBrowseWeekdays: element<HTMLInputElement>('#x-browse-weekdays'),
    xBrowseRunAt: element<HTMLInputElement>('#x-browse-run-at'),
    xBrowseRunAtIso: element<HTMLInputElement>('#x-browse-run-at-iso'),
    openXRun: element<HTMLButtonElement>('#open-x-run'),
    xRunDialog: element<HTMLDialogElement>('#x-run-dialog'),
    closeXRun: element<HTMLButtonElement>('#close-x-run'),
    cancelXRun: element<HTMLButtonElement>('#cancel-x-run'),
    xRunForm: element<HTMLFormElement>('#x-run-form'),
    xRunResult: element<HTMLElement>('#x-run-result'),
    openXReply: element<HTMLButtonElement>('#open-x-reply'),
    xReplyDialog: element<HTMLDialogElement>('#x-reply-dialog'),
    closeXReply: element<HTMLButtonElement>('#close-x-reply'),
    cancelXReply: element<HTMLButtonElement>('#cancel-x-reply'),
    xReplyForm: element<HTMLFormElement>('#x-reply-form'),
    xReplyResult: element<HTMLElement>('#x-reply-result'),
    openXPost: element<HTMLButtonElement>('#open-x-post'),
    xPostDialog: element<HTMLDialogElement>('#x-post-dialog'),
    closeXPost: element<HTMLButtonElement>('#close-x-post'),
    cancelXPost: element<HTMLButtonElement>('#cancel-x-post'),
    xPostForm: element<HTMLFormElement>('#x-post-form'),
    xPostResult: element<HTMLElement>('#x-post-result'),
    xPostRecurring: element<HTMLInputElement>('#x-post-recurring'),
    xPostStartOptions: element<HTMLElement>('#x-post-start-options'),
    xPostStartKind: element<HTMLSelectElement>('#x-post-start-kind'),
    xPostOnceFields: element<HTMLElement>('#x-post-once-fields'),
    xPostRecurringFields: element<HTMLElement>('#x-post-recurring-fields'),
    xPostFrequency: element<HTMLSelectElement>('#x-post-frequency'),
    xPostWeekdayFields: element<HTMLElement>('#x-post-weekday-fields'),
    xPostWeekdayInputs: Array.from(document.querySelectorAll<HTMLInputElement>('#x-post-weekday-fields input[type="checkbox"]')),
    xPostRunWindowField: element<HTMLElement>('#x-post-run-window-field'),
    xPostConfirmField: element<HTMLElement>('#x-post-confirm-field'),
    xPostLocalTime: element<HTMLInputElement>('#x-post-local-time'),
    xPostScheduleKind: element<HTMLInputElement>('#x-post-schedule-kind'),
    xPostWeekdays: element<HTMLInputElement>('#x-post-weekdays'),
    xPostRunAt: element<HTMLInputElement>('#x-post-run-at'),
    xPostRunAtIso: element<HTMLInputElement>('#x-post-run-at-iso'),
    accountsForm: element<HTMLFormElement>('#accounts-form'),
    deviceAccounts: element<HTMLInputElement>('#device-accounts'),
    accountsResult: element<HTMLElement>('#accounts-result'),
    accountsDialog: element<HTMLDialogElement>('#accounts-dialog'),
    openAccounts: element<HTMLButtonElement>('#open-accounts'),
    closeAccounts: element<HTMLButtonElement>('#close-accounts'),
    instagramAccountsForm: element<HTMLFormElement>('#instagram-accounts-form'),
    instagramDeviceAccounts: element<HTMLInputElement>('#instagram-device-accounts'),
    instagramAccountsResult: element<HTMLElement>('#instagram-accounts-result'),
    instagramAccountsDialog: element<HTMLDialogElement>('#instagram-accounts-dialog'),
    openInstagramAccounts: element<HTMLButtonElement>('#open-instagram-accounts'),
    closeInstagramAccounts: element<HTMLButtonElement>('#close-instagram-accounts'),
    passcodeDialog: element<HTMLDialogElement>('#passcode-dialog'),
    openPasscode: element<HTMLButtonElement>('#open-passcode'),
    closePasscode: element<HTMLButtonElement>('#close-passcode'),
    removeDialog: element<HTMLDialogElement>('#remove-dialog'),
    openRemove: element<HTMLButtonElement>('#open-remove'),
    closeRemove: element<HTMLButtonElement>('#close-remove'),
    deviceSchedules: element<HTMLElement>('#device-schedules'),
    deviceExecutions: element<HTMLElement>('#device-executions'),
    deviceQueueStatus: element<HTMLElement>('#device-queue-status'),
    clearDeviceQueue: element<HTMLButtonElement>('#clear-device-queue'),
    tasksDialog: element<HTMLDialogElement>('#tasks-dialog'),
    openTasks: element<HTMLButtonElement>('#open-tasks'),
    closeTasks: element<HTMLButtonElement>('#close-tasks'),
    passcodeForm: element<HTMLFormElement>('#passcode-form'),
    devicePasscode: element<HTMLInputElement>('#device-passcode'),
    passcodeClear: element<HTMLButtonElement>('#passcode-clear'),
    passcodeState: element<HTMLElement>('#passcode-state'),
    passcodeResult: element<HTMLElement>('#passcode-result'),
    openCalibrate: element<HTMLButtonElement>('#open-calibrate'),
    openLinkedInColdConnect: element<HTMLButtonElement>('#open-linkedin-cold-connect'),
    openLinkedInConnect: element<HTMLButtonElement>('#open-linkedin-connect'),
    linkedinConnectDialog: element<HTMLDialogElement>('#linkedin-connect-dialog'),
    closeLinkedInConnect: element<HTMLButtonElement>('#close-linkedin-connect'),
    cancelLinkedInConnect: element<HTMLButtonElement>('#cancel-linkedin-connect'),
    linkedinConnectForm: element<HTMLFormElement>('#linkedin-connect-form'),
    linkedinConnectLeadCsv: element<HTMLSelectElement>('#linkedin-connect-lead-csv'),
    linkedinConnectResult: element<HTMLElement>('#linkedin-connect-result'),
    linkedinConnectCalibrate: element<HTMLButtonElement>('#linkedin-connect-calibrate'),
    linkedinColdConnectDialog: element<HTMLDialogElement>('#linkedin-cold-connect-dialog'),
    closeLinkedInColdConnect: element<HTMLButtonElement>('#close-linkedin-cold-connect'),
    cancelLinkedInColdConnect: element<HTMLButtonElement>('#cancel-linkedin-cold-connect'),
    linkedinColdConnectForm: element<HTMLFormElement>('#linkedin-cold-connect-form'),
    linkedinColdConnectLeadCsv: element<HTMLSelectElement>('#linkedin-cold-connect-lead-csv'),
    linkedinColdConnectResult: element<HTMLElement>('#linkedin-cold-connect-result'),
    linkedinColdConnectCalibrate: element<HTMLButtonElement>('#linkedin-cold-connect-calibrate'),
    calibrateDialog: element<HTMLDialogElement>('#calibrate-dialog'),
    closeCalibrate: element<HTMLButtonElement>('#close-calibrate'),
    calApp: element<HTMLSelectElement>('#cal-app'),
    calWorkflow: element<HTMLSelectElement>('#cal-workflow'),
    calWorkflowWrap: element<HTMLElement>('#cal-workflow-wrap'),
    calScreen: element<HTMLImageElement>('#cal-screen'),
    calControl: element<HTMLInputElement>('#cal-control'),
    calUnlock: element<HTMLButtonElement>('#cal-unlock'),
    calMarkers: element<HTMLElement>('#cal-markers'),
    calPoints: element<HTMLElement>('#cal-points'),
    calStatus: element<HTMLElement>('#cal-status'),
    calProfile: element<HTMLElement>('#cal-profile'),
    calResetAll: element<HTMLButtonElement>('#cal-reset-all'),
    calCancel: element<HTMLButtonElement>('#cal-cancel'),
    calSave: element<HTMLButtonElement>('#cal-save'),
    removeDevice: element<HTMLButtonElement>('#remove-device'),
    removeResult: element<HTMLElement>('#remove-result'),
};

let screenSize: ScreenSize | undefined;
let paused = false;
let connecting = false;
let pointerStart: Point | undefined;
type RecordedTrainEvent = { t: number; action: RemoteAction };
let trainRecording = false;
let trainStartedAt = 0;
let trainEvents: RecordedTrainEvent[] = [];

const SCREEN_RECORD_MAX_MS = 10 * 60_000;
const SCREEN_RECORD_FPS = 12;

interface ScreenCaptureSession {
    recorder: MediaRecorder;
    chunks: Blob[];
    canvas: HTMLCanvasElement;
    context: CanvasRenderingContext2D;
    stream: MediaStream;
    startedAt: number;
    frameHandle: number;
    tickHandle: number;
    mimeType: string;
}

let screenCapture: ScreenCaptureSession | undefined;

function pickScreenRecorderMimeType(): string {
    const candidates = [
        'video/webm;codecs=vp9',
        'video/webm;codecs=vp8',
        'video/webm',
        'video/mp4',
    ];
    for (const type of candidates) {
        if (typeof MediaRecorder !== 'undefined' && MediaRecorder.isTypeSupported(type)) return type;
    }
    return '';
}

function formatRecordElapsed(ms: number): string {
    const total = Math.max(0, Math.floor(ms / 1000));
    const minutes = Math.floor(total / 60);
    const seconds = total % 60;
    return `${minutes}:${String(seconds).padStart(2, '0')}`;
}

function updateRecordUi(recording: boolean, message = ''): void {
    elements.recordScreen.classList.toggle('recording', recording);
    elements.recordScreen.textContent = recording ? '停止并下载' : '录屏';
    elements.recordStatus.hidden = !message;
    elements.recordStatus.textContent = message;
}

function drawScreenCaptureFrame(session: ScreenCaptureSession): void {
    const image = elements.screen;
    const width = image.naturalWidth;
    const height = image.naturalHeight;
    if (width > 0 && height > 0) {
        if (session.canvas.width !== width || session.canvas.height !== height) {
            session.canvas.width = width;
            session.canvas.height = height;
        }
        try {
            session.context.drawImage(image, 0, 0, width, height);
        } catch {
            // Frame may be mid-decode; skip and keep recording.
        }
    }
    session.frameHandle = window.setTimeout(() => drawScreenCaptureFrame(session), Math.round(1000 / SCREEN_RECORD_FPS));
}

function downloadScreenCapture(blob: Blob, mimeType: string): void {
    const extension = mimeType.includes('mp4') ? 'mp4' : 'webm';
    const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
    const shortUdid = udid.replace(/[^a-zA-Z0-9]/g, '').slice(-8) || 'device';
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement('a');
    anchor.href = url;
    anchor.download = `ios-agents-${shortUdid}-${stamp}.${extension}`;
    document.body.append(anchor);
    anchor.click();
    anchor.remove();
    window.setTimeout(() => URL.revokeObjectURL(url), 30_000);
}

async function stopScreenCapture(reason = 'Recording saved'): Promise<void> {
    const session = screenCapture;
    if (!session) return;
    screenCapture = undefined;
    window.clearTimeout(session.frameHandle);
    window.clearInterval(session.tickHandle);
    await new Promise<void>((resolve) => {
        session.recorder.addEventListener('stop', () => resolve(), { once: true });
        if (session.recorder.state !== 'inactive') session.recorder.stop();
        else resolve();
    });
    for (const track of session.stream.getTracks()) track.stop();
    const blob = new Blob(session.chunks, { type: session.mimeType || 'video/webm' });
    if (blob.size > 0) {
        downloadScreenCapture(blob, blob.type || session.mimeType);
        updateRecordUi(false, `${reason} · ${(blob.size / (1024 * 1024)).toFixed(1)} MB`);
    } else {
        updateRecordUi(false, 'Recording produced an empty file — keep the live stream visible and try again.');
    }
}

async function startScreenCapture(): Promise<void> {
    if (screenCapture) return;
    if (typeof MediaRecorder === 'undefined') {
        updateRecordUi(false, 'This browser cannot record canvas video.');
        return;
    }
    if (paused || !elements.screen.getAttribute('src')) {
        updateRecordUi(false, 'Start the live stream before recording.');
        return;
    }
    const mimeType = pickScreenRecorderMimeType();
    if (!mimeType) {
        updateRecordUi(false, 'No supported MediaRecorder codec in this browser.');
        return;
    }

    // Wait briefly for the first MJPEG frame dimensions.
    const readyAt = Date.now() + 2_500;
    while (Date.now() < readyAt && (!elements.screen.naturalWidth || !elements.screen.naturalHeight)) {
        await new Promise((resolve) => window.setTimeout(resolve, 100));
    }
    const width = elements.screen.naturalWidth || screenSize?.width || 390;
    const height = elements.screen.naturalHeight || screenSize?.height || 844;

    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    const context = canvas.getContext('2d', { alpha: false });
    if (!context) {
        updateRecordUi(false, 'Could not open a drawing surface for recording.');
        return;
    }
    context.fillStyle = '#000';
    context.fillRect(0, 0, width, height);
    context.drawImage(elements.screen, 0, 0, width, height);

    const stream = canvas.captureStream(SCREEN_RECORD_FPS);
    const chunks: Blob[] = [];
    let recorder: MediaRecorder;
    try {
        recorder = new MediaRecorder(stream, { mimeType, videoBitsPerSecond: 2_500_000 });
    } catch (error) {
        updateRecordUi(false, errorMessage(error));
        for (const track of stream.getTracks()) track.stop();
        return;
    }

    const session: ScreenCaptureSession = {
        recorder,
        chunks,
        canvas,
        context,
        stream,
        startedAt: Date.now(),
        frameHandle: 0,
        tickHandle: 0,
        mimeType,
    };
    recorder.addEventListener('dataavailable', (event) => {
        if (event.data.size > 0) chunks.push(event.data);
    });
    recorder.addEventListener('error', () => {
        void stopScreenCapture('编码器出错，录屏已停止');
    });
    screenCapture = session;
    recorder.start(1_000);
    drawScreenCaptureFrame(session);
    session.tickHandle = window.setInterval(() => {
        if (!screenCapture) return;
        const elapsed = Date.now() - screenCapture.startedAt;
        updateRecordUi(true, `录屏中 ${formatRecordElapsed(elapsed)}`);
        if (elapsed >= SCREEN_RECORD_MAX_MS) {
            void stopScreenCapture('已到 10 分钟，自动停止');
        }
    }, 500);
    updateRecordUi(true, '录屏中 0:00');
}

function summarizeTrainAction(action: RemoteAction): string {
    if (action.type === 'tap') return `点按 (${action.x}, ${action.y})`;
    if (action.type === 'swipe') {
        return `滑动 (${action.startX},${action.startY})→(${action.endX},${action.endY})`;
    }
    return action.type;
}

function renderTrainSteps(): void {
    elements.trainSteps.innerHTML = '';
    for (const event of trainEvents) {
        const li = document.createElement('li');
        li.textContent = `+${event.t}ms · ${summarizeTrainAction(event.action)}`;
        elements.trainSteps.append(li);
    }
    elements.trainSteps.hidden = trainEvents.length === 0;
    elements.trainStatus.textContent = trainRecording
        ? `录制中… ${trainEvents.length} 个手势`
        : (trainEvents.length ? `${trainEvents.length} 个手势，可以保存` : '');
}

function recordTrainEvent(action: RemoteAction): void {
    if (!trainRecording) return;
    const t = Math.max(0, Math.round(performance.now() - trainStartedAt));
    trainEvents.push({ t, action });
    renderTrainSteps();
}

function setTrainRecording(active: boolean): void {
    trainRecording = active;
    if (active) {
        trainStartedAt = performance.now();
        trainEvents = [];
    }
    elements.trainToggle.textContent = active ? '停止录制' : '录制流程';
    elements.trainSave.hidden = active || trainEvents.length === 0;
    elements.trainClear.hidden = trainEvents.length === 0 && !active;
    renderTrainSteps();
}
let orderedMedia: File[] = [];
let postPoll: number | undefined;
let connectionPoll: number | undefined;
let connectionChecking = false;
const browserTimezone = Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
elements.timezoneInputs.forEach((input) => { input.value = browserTimezone; });

function selectedWeekdays(inputs: HTMLInputElement[]): number[] {
    return inputs.filter(({ checked }) => checked).map(({ value }) => Number(value));
}

function updateDoomscrollSchedule(): void {
    const recurring = elements.doomscrollRecurring.checked;
    const kind = recurring ? elements.doomscrollFrequency.value : elements.doomscrollStartKind.value;
    elements.doomscrollScheduleKind.value = kind;
    elements.doomscrollWeekdays.value = selectedWeekdays(elements.doomscrollWeekdayInputs).join(',');
    elements.doomscrollStartOptions.hidden = recurring;
    elements.doomscrollOnceFields.hidden = recurring || kind !== 'once';
    elements.doomscrollRecurringFields.hidden = !recurring;
    elements.doomscrollWeekdayFields.hidden = !recurring || kind !== 'weekly';
    elements.doomscrollRunWindowField.hidden = kind === 'now';
    elements.doomscrollRunAt.required = kind === 'once';
}

function updateInstagramDoomscrollSchedule(): void {
    const recurring = elements.instagramDoomscrollRecurring.checked;
    const kind = recurring ? elements.instagramDoomscrollFrequency.value : elements.instagramDoomscrollStartKind.value;
    elements.instagramDoomscrollScheduleKind.value = kind;
    elements.instagramDoomscrollWeekdays.value = selectedWeekdays(elements.instagramDoomscrollWeekdayInputs).join(',');
    elements.instagramDoomscrollStartOptions.hidden = recurring;
    elements.instagramDoomscrollOnceFields.hidden = recurring || kind !== 'once';
    elements.instagramDoomscrollRecurringFields.hidden = !recurring;
    elements.instagramDoomscrollWeekdayFields.hidden = !recurring || kind !== 'weekly';
    elements.instagramDoomscrollRunWindowField.hidden = kind === 'now';
    elements.instagramDoomscrollRunAt.required = kind === 'once';
}

function updatePostSchedule(): void {
    const recurring = elements.postRecurring.checked;
    const kind = recurring ? elements.postFrequency.value : elements.postStartKind.value;
    elements.postStartOptions.hidden = recurring;
    elements.postOnceFields.hidden = recurring || kind !== 'once';
    elements.postRecurringFields.hidden = !recurring;
    elements.postWeekdayFields.hidden = !recurring || kind !== 'weekly';
    elements.postRunWindowField.hidden = kind === 'now';
    elements.postRunAt.required = kind === 'once';
}

function updateXBrowseSchedule(): void {
    const recurring = elements.xBrowseRecurring.checked;
    const kind = recurring ? elements.xBrowseFrequency.value : elements.xBrowseStartKind.value;
    elements.xBrowseScheduleKind.value = kind;
    elements.xBrowseWeekdays.value = selectedWeekdays(elements.xBrowseWeekdayInputs).join(',');
    elements.xBrowseStartOptions.hidden = recurring;
    elements.xBrowseOnceFields.hidden = recurring || kind !== 'once';
    elements.xBrowseRecurringFields.hidden = !recurring;
    elements.xBrowseWeekdayFields.hidden = !recurring || kind !== 'weekly';
    elements.xBrowseRunWindowField.hidden = kind === 'now';
    elements.xBrowseRunAt.required = kind === 'once';
}

function updateXPostSchedule(): void {
    const recurring = elements.xPostRecurring.checked;
    const kind = recurring ? elements.xPostFrequency.value : elements.xPostStartKind.value;
    elements.xPostScheduleKind.value = kind;
    elements.xPostWeekdays.value = selectedWeekdays(elements.xPostWeekdayInputs).join(',');
    elements.xPostStartOptions.hidden = recurring;
    elements.xPostOnceFields.hidden = recurring || kind !== 'once';
    elements.xPostRecurringFields.hidden = !recurring;
    elements.xPostWeekdayFields.hidden = !recurring || kind !== 'weekly';
    elements.xPostRunWindowField.hidden = kind === 'now';
    elements.xPostConfirmField.hidden = !recurring;
    elements.xPostRunAt.required = kind === 'once';
}


elements.doomscrollRecurring.addEventListener('change', updateDoomscrollSchedule);
elements.doomscrollStartKind.addEventListener('change', updateDoomscrollSchedule);
elements.doomscrollFrequency.addEventListener('change', updateDoomscrollSchedule);
elements.doomscrollWeekdayInputs.forEach((input) => input.addEventListener('change', updateDoomscrollSchedule));
elements.instagramDoomscrollRecurring.addEventListener('change', updateInstagramDoomscrollSchedule);
elements.instagramDoomscrollStartKind.addEventListener('change', updateInstagramDoomscrollSchedule);
elements.instagramDoomscrollFrequency.addEventListener('change', updateInstagramDoomscrollSchedule);
elements.instagramDoomscrollWeekdayInputs.forEach((input) => input.addEventListener('change', updateInstagramDoomscrollSchedule));
elements.postRecurring.addEventListener('change', updatePostSchedule);
elements.postStartKind.addEventListener('change', updatePostSchedule);
elements.postFrequency.addEventListener('change', updatePostSchedule);
elements.xBrowseRecurring.addEventListener('change', updateXBrowseSchedule);
elements.xBrowseStartKind.addEventListener('change', updateXBrowseSchedule);
elements.xBrowseFrequency.addEventListener('change', updateXBrowseSchedule);
elements.xBrowseWeekdayInputs.forEach((input) => input.addEventListener('change', updateXBrowseSchedule));
elements.xBrowseDurationButtons.forEach((button) => {
    button.addEventListener('click', () => {
        elements.xBrowseDuration.value = button.dataset.xBrowseDuration ?? '';
    });
});
elements.xBrowseForm.addEventListener('submit', () => {
    updateXBrowseSchedule();
    elements.xBrowseResult.textContent = '正在排队…';
    elements.xBrowseRunAtIso.value = elements.xBrowseRunAt.value
        ? new Date(elements.xBrowseRunAt.value).toISOString()
        : '';
});
elements.xPostRecurring.addEventListener('change', updateXPostSchedule);
elements.xPostStartKind.addEventListener('change', updateXPostSchedule);
elements.xPostFrequency.addEventListener('change', updateXPostSchedule);
elements.xPostWeekdayInputs.forEach((input) => input.addEventListener('change', updateXPostSchedule));
elements.doomscrollForm.addEventListener('submit', () => {
    updateDoomscrollSchedule();
    elements.doomscrollResult.textContent = '正在启动…';
    elements.doomscrollRunAtIso.value = elements.doomscrollRunAt.value
        ? new Date(elements.doomscrollRunAt.value).toISOString()
        : '';
});
elements.instagramDoomscrollForm.addEventListener('submit', () => {
    updateInstagramDoomscrollSchedule();
    elements.instagramDoomscrollResult.textContent = '正在启动…';
    elements.instagramDoomscrollRunAtIso.value = elements.instagramDoomscrollRunAt.value
        ? new Date(elements.instagramDoomscrollRunAt.value).toISOString()
        : '';
});
elements.xReplyForm.addEventListener('submit', () => {
    elements.xReplyResult.textContent = '正在排队…';
});
elements.xPostForm.addEventListener('submit', () => {
    updateXPostSchedule();
    elements.xPostResult.textContent = '正在排期…';
    elements.xPostRunAtIso.value = elements.xPostRunAt.value
        ? new Date(elements.xPostRunAt.value).toISOString()
        : '';
});
elements.openXSettings.addEventListener('click', () => elements.xSettingsDialog.showModal());
elements.openXSettingsTile.addEventListener('click', () => elements.xSettingsDialog.showModal());
elements.openXBrowse.addEventListener('click', () => elements.xBrowseDialog.showModal());
elements.closeXBrowse.addEventListener('click', () => elements.xBrowseDialog.close());
elements.cancelXBrowse.addEventListener('click', () => elements.xBrowseDialog.close());
elements.openXRun.addEventListener('click', () => elements.xRunDialog.showModal());
elements.closeXRun.addEventListener('click', () => elements.xRunDialog.close());
elements.cancelXRun.addEventListener('click', () => elements.xRunDialog.close());
elements.openXReply.addEventListener('click', () => elements.xReplyDialog.showModal());
elements.closeXReply.addEventListener('click', () => elements.xReplyDialog.close());
elements.cancelXReply.addEventListener('click', () => elements.xReplyDialog.close());
elements.openXPost.addEventListener('click', () => elements.xPostDialog.showModal());
elements.closeXPost.addEventListener('click', () => elements.xPostDialog.close());
elements.cancelXPost.addEventListener('click', () => elements.xPostDialog.close());
document.addEventListener('click', (event) => {
    const target = event.target;
    if (!(target instanceof Element)) return;
    const closer = target.closest('[data-x-close]');
    if (!closer) return;
    (closer.closest('dialog') as HTMLDialogElement | null)?.close();
});
if (location.hash === '#x-panel' || location.hash === '#x-settings') {
    elements.xSettingsDialog.showModal();
}
elements.openDoomscroll.addEventListener('click', () => elements.doomscrollDialog.showModal());
elements.doomscrollCommentEnabled.addEventListener('change', () => {
    elements.doomscrollCommentText.disabled = !elements.doomscrollCommentEnabled.checked;
    if (elements.doomscrollCommentEnabled.checked && !elements.doomscrollCommentText.value.trim()) {
        elements.doomscrollCommentText.value = '🔥';
    }
});
elements.closeDoomscroll.addEventListener('click', () => elements.doomscrollDialog.close());
elements.cancelDoomscroll.addEventListener('click', () => elements.doomscrollDialog.close());
elements.doomscrollDurationButtons.forEach((button) => {
    button.addEventListener('click', () => {
        elements.doomscrollDuration.value = button.dataset.doomscrollDuration ?? '';
    });
});
elements.openInstagramDoomscroll.addEventListener('click', () => elements.instagramDoomscrollDialog.showModal());
elements.closeInstagramDoomscroll.addEventListener('click', () => elements.instagramDoomscrollDialog.close());
elements.cancelInstagramDoomscroll.addEventListener('click', () => elements.instagramDoomscrollDialog.close());
elements.instagramDoomscrollDurationButtons.forEach((button) => {
    button.addEventListener('click', () => {
        elements.instagramDoomscrollDuration.value = button.dataset.instagramDoomscrollDuration ?? '';
    });
});

function errorMessage(error: unknown): string {
    return error instanceof Error ? error.message : String(error);
}

function setStatus(message: string, state = ''): void {
    elements.status.className = `status ${state}`;
    elements.statusText.textContent = message;
}

async function jsonRequest<T>(url: string, options?: RequestInit): Promise<T> {
    const response = await fetch(url, options);
    const data = await response.json() as T & { error?: string };
    if (!response.ok) throw new Error(data.error ?? `请求失败 (${response.status})`);
    return data;
}

function startStream(): void {
    if (paused || !screenSize) return;
    setStatus('正在连接画面…');
    elements.screen.src = `/api/devices/${encodeURIComponent(udid)}/remote/stream?t=${Date.now()}`;
}

/** Drop MJPEG during post/upload — Photos + Create + FYP cold-start piles on WDA harder than warmup swipes. */
function pauseStreamForAutomation(message = '发帖时已暂停画面，避免拖垮 WDA'): void {
    if (paused && !elements.screen.getAttribute('src')) return;
    paused = true;
    elements.toggle.textContent = '继续画面';
    if (screenCapture) void stopScreenCapture('自动化已开始，录屏停止');
    elements.screen.removeAttribute('src');
    setStatus(message);
}

async function connectRemote(): Promise<void> {
    if (paused || connecting || !screenSize) return;
    connecting = true;
    try {
        startStream();
    } finally {
        connecting = false;
    }
}

async function pollConnection(reloadWhenReady = false): Promise<void> {
    if (connectionChecking) return;
    connectionChecking = true;
    window.clearTimeout(connectionPoll);
    try {
        const connection = await jsonRequest<DeviceConnectionStatus>(
            `/api/devices/${encodeURIComponent(udid)}/connection`,
        );
        if (connection.wda === 'ready') {
            if (reloadWhenReady) {
                location.reload();
                return;
            }
            connectionPoll = window.setTimeout(() => void connectRemote(), 2_000);
            return;
        }
        const appium = connection.appium === 'ready' ? '' : ' Appium is unavailable.';
        setStatus(`${connection.message}.${appium}`.replace('..', '.'), connection.wda === 'error' ? 'error' : '');
        connectionPoll = window.setTimeout(() => void pollConnection(reloadWhenReady), 2_000);
    } catch (error) {
        setStatus(errorMessage(error), 'error');
        connectionPoll = window.setTimeout(() => void pollConnection(reloadWhenReady), 2_000);
    } finally {
        connectionChecking = false;
    }
}

function useDeviceSummary(summary: HTMLElement): void {
    const width = Number(summary.dataset.screenWidth);
    const height = Number(summary.dataset.screenHeight);
    if (!Number.isFinite(width) || !Number.isFinite(height)) return;
    screenSize = { width, height };
    const name = summary.querySelector('h1')?.textContent;
    if (name) document.title = `${name} · 设备`;
    void connectRemote();
}

document.addEventListener('htmx:afterSwap', () => {
    const summary = document.querySelector<HTMLElement>('#device-summary[data-screen-width]');
    if (summary) useDeviceSummary(summary);
});

document.addEventListener('htmx:afterRequest', (event) => {
    const detail = (event as CustomEvent<{
        elt?: Element;
        successful?: boolean;
        xhr?: XMLHttpRequest;
    }>).detail;
    if (detail?.elt === elements.doomscrollForm) {
        if (detail.successful) {
            elements.doomscrollResult.textContent = '';
            elements.doomscrollDialog.close();
        } else {
            const message = detail.xhr?.responseText?.match(/<p class="run-error">([^<]+)<\/p>/)?.[1]
                ?? 'Could not start doomscroll. Check Activity for details.';
            elements.doomscrollResult.textContent = message.trim();
        }
    }
    if (detail?.elt === elements.instagramDoomscrollForm) {
        if (detail.successful) {
            elements.instagramDoomscrollResult.textContent = '';
            elements.instagramDoomscrollDialog.close();
        } else {
            const message = detail.xhr?.responseText?.match(/<p class="run-error">([^<]+)<\/p>/)?.[1]
                ?? 'Could not start doomscroll. Check Activity for details.';
            elements.instagramDoomscrollResult.textContent = message.trim();
        }
    }
    const xForms: Array<{ form: HTMLFormElement; dialog: HTMLDialogElement; result: HTMLElement; fallback: string }> = [
        { form: elements.xBrowseForm, dialog: elements.xBrowseDialog, result: elements.xBrowseResult, fallback: '养号没有排上，请查看自动化日志。' },
        { form: elements.xRunForm, dialog: elements.xRunDialog, result: elements.xRunResult, fallback: '互动没有排上，请查看自动化日志。' },
        { form: elements.xReplyForm, dialog: elements.xReplyDialog, result: elements.xReplyResult, fallback: '回帖没有排上，请查看自动化日志。' },
        { form: elements.xPostForm, dialog: elements.xPostDialog, result: elements.xPostResult, fallback: '发帖没有排上，请查看自动化日志。' },
    ];
    for (const entry of xForms) {
        if (detail?.elt !== entry.form) continue;
        if (detail.successful) {
            entry.result.textContent = '';
            entry.dialog.close();
        } else {
            const message = detail.xhr?.responseText?.match(/<p class="run-error">([^<]+)<\/p>/)?.[1] ?? entry.fallback;
            entry.result.textContent = message.trim();
        }
    }
});

function containContentBox(
    element: HTMLElement,
    mediaWidth: number,
    mediaHeight: number,
): { left: number; top: number; width: number; height: number; elementWidth: number; elementHeight: number } {
    const rect = element.getBoundingClientRect();
    const mw = mediaWidth > 0 ? mediaWidth : rect.width;
    const mh = mediaHeight > 0 ? mediaHeight : rect.height;
    const scale = Math.min(rect.width / mw, rect.height / mh);
    const width = mw * scale;
    const height = mh * scale;
    return {
        left: rect.left + (rect.width - width) / 2,
        top: rect.top + (rect.height - height) / 2,
        width,
        height,
        elementWidth: rect.width,
        elementHeight: rect.height,
    };
}

/** Map a pointer event on an object-fit:contain image to device points. */
function pointFromContainedMedia(
    event: PointerEvent | MouseEvent,
    img: HTMLImageElement,
    deviceSize: ScreenSize,
): Point {
    const mediaW = img.naturalWidth || deviceSize.width;
    const mediaH = img.naturalHeight || deviceSize.height;
    const box = containContentBox(img, mediaW, mediaH);
    if (box.width <= 0 || box.height <= 0) {
        throw new Error('Screen content size is unavailable');
    }
    const x = ((event.clientX - box.left) / box.width) * deviceSize.width;
    const y = ((event.clientY - box.top) / box.height) * deviceSize.height;
    return {
        x: Math.max(0, Math.min(deviceSize.width, Math.round(x))),
        y: Math.max(0, Math.min(deviceSize.height, Math.round(y))),
    };
}

function pointFromEvent(event: PointerEvent): Point {
    if (!screenSize) throw new Error('Screen dimensions are unavailable');
    return pointFromContainedMedia(event, elements.screen, screenSize);
}

async function sendAction(action: RemoteAction): Promise<void> {
    setStatus('Sending input…');
    elements.remoteButtons.forEach((button) => { button.disabled = true; });
    try {
        await jsonRequest(`/api/devices/${encodeURIComponent(udid)}/remote/action`, {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify(action),
        });
        if (trainRecording) recordTrainEvent(action);
        setStatus(action.type === 'tap' ? `Tapped (${action.x}, ${action.y})` : 'Remote connected', 'ready');
    } catch (error) {
        setStatus(errorMessage(error), 'error');
    } finally {
        elements.remoteButtons.forEach((button) => { button.disabled = false; });
    }
}

function directionalSwipe(direction: SwipeDirection): RemoteAction | undefined {
    if (!screenSize) {
        setStatus('Screen dimensions are unavailable', 'error');
        return;
    }
    const left = Math.round(screenSize.width * 0.22);
    const right = Math.round(screenSize.width * 0.78);
    const top = Math.round(screenSize.height * 0.25);
    const bottom = Math.round(screenSize.height * 0.75);
    const centerX = Math.round(screenSize.width / 2);
    const centerY = Math.round(screenSize.height / 2);
    const points: Record<SwipeDirection, [number, number, number, number]> = {
        left: [right, centerY, left, centerY],
        right: [left, centerY, right, centerY],
        up: [centerX, bottom, centerX, top],
        down: [centerX, top, centerX, bottom],
    };
    const [startX, startY, endX, endY] = points[direction];
    return { type: 'swipe', startX, startY, endX, endY, durationMs: 350 };
}

elements.remoteButtons.forEach((button) => {
    button.addEventListener('click', () => {
        const action = button.dataset.remoteAction;
        if (action === 'home' || action === 'lock' || action === 'wake'
            || action === 'unlock' || action === 'volumeUp' || action === 'volumeDown') {
            void sendAction({ type: action });
            return;
        }
        if (action === 'left' || action === 'right' || action === 'up' || action === 'down') {
            const swipe = directionalSwipe(action);
            if (swipe) void sendAction(swipe);
        }
    });
});

elements.screen.addEventListener('pointerdown', (event) => {
    if (!screenSize) return;
    elements.screen.setPointerCapture(event.pointerId);
    pointerStart = { ...pointFromEvent(event), time: performance.now() };
});
elements.screen.addEventListener('pointerup', (event) => {
    if (!pointerStart || !screenSize) return;
    const end = pointFromEvent(event);
    const start = pointerStart;
    pointerStart = undefined;
    const distance = Math.hypot(end.x - start.x, end.y - start.y);
    if (distance < 12) {
        void sendAction({ type: 'tap', x: end.x, y: end.y });
    } else {
        const durationMs = Math.max(150, Math.min(1200, Math.round(performance.now() - (start.time ?? 0))));
        void sendAction({
            type: 'swipe',
            startX: start.x,
            startY: start.y,
            endX: end.x,
            endY: end.y,
            durationMs,
        });
    }
});
elements.screen.addEventListener('pointercancel', () => { pointerStart = undefined; });
elements.screen.addEventListener('load', () => setStatus('Live video connected', 'ready'));
elements.screen.addEventListener('error', () => {
    if (paused) return;
    elements.screen.removeAttribute('src');
    if (screenCapture) void stopScreenCapture('Recording stopped — stream disconnected');
    setStatus('Video stream disconnected; checking the phone connection…', 'error');
    void pollConnection();
});
elements.refresh.addEventListener('click', async () => {
    elements.refresh.disabled = true;
    window.clearTimeout(connectionPoll);
    if (screenCapture) await stopScreenCapture('Recording stopped — reconnecting');
    elements.screen.removeAttribute('src');
    setStatus('Restarting the phone connection…');
    try {
        await jsonRequest(`/api/devices/${encodeURIComponent(udid)}/reconnect`, { method: 'POST' });
        elements.refresh.disabled = false;
        void pollConnection(true);
    } catch (error) {
        setStatus(errorMessage(error), 'error');
        elements.refresh.disabled = false;
    }
});
elements.toggle.addEventListener('click', () => {
    paused = !paused;
    elements.toggle.textContent = paused ? '继续画面' : '暂停画面';
    if (paused) {
        if (screenCapture) void stopScreenCapture('Recording stopped — stream paused');
        elements.screen.removeAttribute('src');
        setStatus('Video stream paused');
    } else {
        void connectRemote();
    }
});
elements.recordScreen.addEventListener('click', () => {
    if (screenCapture) {
        void stopScreenCapture('录屏已保存');
        return;
    }
    void startScreenCapture();
});
window.addEventListener('beforeunload', () => {
    if (!screenCapture) return;
    window.clearTimeout(screenCapture.frameHandle);
    window.clearInterval(screenCapture.tickHandle);
    if (screenCapture.recorder.state !== 'inactive') screenCapture.recorder.stop();
    for (const track of screenCapture.stream.getTracks()) track.stop();
});

function renderMedia(): void {
    elements.mediaList.replaceChildren(...orderedMedia.map((file, index) => {
        const item = document.createElement('li');
        const name = document.createElement('span');
        name.textContent = `${index + 1}. ${file.name}`;
        const up = document.createElement('button');
        up.type = 'button'; up.textContent = '↑'; up.title = '往前'; up.disabled = index === 0;
        const down = document.createElement('button');
        down.type = 'button'; down.textContent = '↓'; down.title = '往后'; down.disabled = index === orderedMedia.length - 1;
        const remove = document.createElement('button');
        remove.type = 'button'; remove.textContent = '移除';
        up.addEventListener('click', () => { [orderedMedia[index - 1], orderedMedia[index]] = [orderedMedia[index]!, orderedMedia[index - 1]!]; renderMedia(); });
        down.addEventListener('click', () => { [orderedMedia[index], orderedMedia[index + 1]] = [orderedMedia[index + 1]!, orderedMedia[index]!]; renderMedia(); });
        remove.addEventListener('click', () => { orderedMedia.splice(index, 1); renderMedia(); });
        item.append(name, up, down, remove);
        return item;
    }));
}


function selectedDestination(): 'draft' | 'publish' {
    // Publish-only for now — scheduling is via Start / Recurring, not Drafts.
    return 'publish';
}


function postTiming(): Record<string, unknown> {
    const kind = elements.postRecurring.checked ? elements.postFrequency.value : elements.postStartKind.value;
    if (kind === 'now') return { kind };
    if (kind === 'once') {
        if (!elements.postRunAt.value) throw new Error('请选择一次性开始时间');
        return { kind, runAt: new Date(elements.postRunAt.value).toISOString() };
    }
    if (kind === 'daily') return { kind, localTime: elements.postLocalTime.value, timezone: browserTimezone };
    const weekdays = selectedWeekdays(elements.postWeekdayInputs);
    if (weekdays.length === 0) throw new Error('请至少选择一天');
    return {
        kind: 'weekly', localTime: elements.postLocalTime.value, timezone: browserTimezone,
        weekdays,
    };
}


function updateDestination(): void {
    elements.publishConfirm.classList.add('visible');
    elements.submitPost.textContent = '发布';
}


async function pollPost(): Promise<void> {
    try {
        const run = await jsonRequest<PostRun>(`/api/devices/${encodeURIComponent(udid)}/posts/current`);
        elements.postResult.textContent = run.status === 'running'
            ? '发帖正在跑。输出在右侧的自动化日志里。'
            : '';
        if (run.status === 'running') {
            pauseStreamForAutomation();
            postPoll = window.setTimeout(() => void pollPost(), 1000);
        } else {
            elements.submitPost.disabled = false;
            elements.postResult.textContent = run.status === 'succeeded'
                ? '完成：已发布。'
                : '自动化失败。看日志和手机画面。';
        }
    } catch (error) {
        elements.postResult.textContent = errorMessage(error);
        elements.submitPost.disabled = false;
    }
}


function formatDate(value: string | null): string {
    return value ? new Date(value).toLocaleString() : '—';
}

function taskActionButton(label: string, action: () => Promise<void>): HTMLButtonElement {
    const buttonElement = document.createElement('button');
    buttonElement.className = 'icon-button';
    buttonElement.type = 'button';
    buttonElement.textContent = label;
    buttonElement.addEventListener('click', () => {
        void (async () => {
            try {
                await action();
                await loadDeviceTasks();
            } catch (error) {
                window.alert(errorMessage(error));
            }
        })();
    });
    return buttonElement;
}

const STATUS_LABEL: Record<string, string> = {
    idle: '空闲', running: '运行中', queued: '排队中', succeeded: '成功', failed: '失败',
    stopped: '已停止', active: '启用', paused: '已暂停', cancelled: '已取消', completed: '已完成',
};

function statusLabel(status: string): string {
    return STATUS_LABEL[status] ?? status;
}

function pluginLabel(pluginId: SocialPluginId | undefined): string {
    if (pluginId === 'com.git-agni.instagram') return 'Instagram';
    if (pluginId === 'com.git-agni.tiktok') return 'TikTok';
    return pluginId ? pluginId.replace(/^com\.git-agni\./, '') : '任务';
}

function taskTitle(taskType: DeviceSchedule['taskType'], payload?: DeviceSchedule['payload'], pluginId?: SocialPluginId): string {
    const app = pluginLabel(pluginId);
    if (taskType === 'doomscroll' || taskType === 'doomscroll-following') {
        const isInstagram = pluginId === 'com.git-agni.instagram';
        const label = taskType === 'doomscroll-following'
            ? (isInstagram ? '关注互动' : '互动')
            : '养号';
        const details = payload?.durationMinutes ? ` · ${payload.durationMinutes} 分钟` : '';
        return `${app} ${label}${details}`;
    }
    return payload?.account ? `${app} · 发布 · ${payload.account}` : `${app} · 发布`;
}

function timingDescription(timing: DeviceSchedule['timing']): string {
    if (timing.kind === 'once') return `一次 · ${formatDate(timing.runAt ?? null)}`;
    if (timing.kind === 'daily') return `每天 · ${timing.localTime ?? '—'} · ${timing.timezone ?? '本地时间'}`;
    if (timing.kind === 'weekly') {
        const names = ['日', '一', '二', '三', '四', '五', '六'];
        const days = timing.weekdays?.map((day) => names[day] ?? String(day)).join('、') || '未选日期';
        return `每周 ${days} · ${timing.localTime ?? '—'} · ${timing.timezone ?? '本地时间'}`;
    }
    return '立即执行';
}

function renderDeviceSchedules(schedules: DeviceSchedule[]): void {
    if (!schedules.length) {
        elements.deviceSchedules.className = 'task-list empty-state';
        elements.deviceSchedules.textContent = '这台设备还没有排期。';
        return;
    }
    elements.deviceSchedules.className = 'task-list';
    elements.deviceSchedules.replaceChildren(...schedules.map((schedule) => {
        const row = document.createElement('article');
        row.className = 'task-row';
        const copy = document.createElement('div');
        const title = document.createElement('h3');
        title.textContent = taskTitle(schedule.taskType, schedule.payload, schedule.pluginId);
        const meta = document.createElement('p');
        meta.textContent = `${timingDescription(schedule.timing)} · 下次 ${formatDate(schedule.nextRunAt)}`;
        copy.append(title, meta);
        const state = document.createElement('span');
        state.className = `status ${schedule.status}`;
        state.textContent = statusLabel(schedule.status);
        const actions = document.createElement('div');
        actions.className = 'inline-actions';
        if (schedule.status === 'active') actions.append(taskActionButton('暂停', async () => {
            await jsonRequest(`/api/schedules/${schedule.id}/pause`, { method: 'POST' });
        }));
        if (schedule.status === 'paused') actions.append(taskActionButton('继续', async () => {
            await jsonRequest(`/api/schedules/${schedule.id}/resume`, { method: 'POST' });
        }));
        if (schedule.status !== 'cancelled' && schedule.status !== 'completed') {
            actions.append(taskActionButton('取消', async () => {
                await jsonRequest(`/api/schedules/${schedule.id}/cancel`, { method: 'POST' });
            }));
        }
        row.append(copy, state, actions);
        return row;
    }));
}

function renderDeviceExecutions(executions: DeviceExecution[]): void {
    const running = executions.filter((execution) => execution.status === 'running').length;
    const queued = executions.filter((execution) => execution.status === 'queued').length;
    // Warmup/doomscroll is light enough to keep Live Control; post/upload is not.
    if (executions.some((execution) => execution.status === 'running' && execution.taskType === 'post')) {
        pauseStreamForAutomation();
    }
    if (running || queued) {
        elements.deviceQueueStatus.textContent = `队列：${running} 个运行中 · ${queued} 个等待`;
        elements.clearDeviceQueue.disabled = false;
    } else {
        elements.deviceQueueStatus.textContent = '队列空着，没有在跑或等待的任务';
        elements.clearDeviceQueue.disabled = true;
    }
    if (!executions.length) {
        elements.deviceExecutions.className = 'task-list empty-state';
        elements.deviceExecutions.textContent = '这台设备还没有执行记录。';
        return;
    }
    elements.deviceExecutions.className = 'task-list';
    elements.deviceExecutions.replaceChildren(...executions.map((execution) => {
        const row = document.createElement('article');
        row.className = 'task-row';
        const copy = document.createElement('div');
        const title = document.createElement('h3');
        title.textContent = taskTitle(execution.taskType, undefined, execution.pluginId);
        const meta = document.createElement('p');
        meta.textContent = `${formatDate(execution.scheduledFor)}${execution.error ? ` · ${execution.error}` : ''}`;
        copy.append(title, meta);
        const state = document.createElement('span');
        state.className = `status ${execution.status}`;
        state.textContent = statusLabel(execution.status);
        const actions = document.createElement('div');
        actions.className = 'inline-actions';
        if (execution.status === 'queued' || (execution.status === 'running' && (
            execution.taskType === 'doomscroll' || execution.taskType === 'doomscroll-following'
        ))) {
            actions.append(taskActionButton(execution.status === 'queued' ? '取消' : '停止', async () => {
                await jsonRequest(`/api/executions/${execution.id}/stop`, { method: 'POST' });
            }));
        }
        if (execution.status === 'failed' || execution.status === 'stopped') {
            actions.append(taskActionButton('重试', async () => {
                if (execution.taskType === 'post') {
                    const app = pluginLabel(execution.pluginId);
                    if (!window.confirm(`这条可能已经发到 ${app}。先看手机再重试。`)) return;
                }
                await jsonRequest(`/api/executions/${execution.id}/retry`, { method: 'POST' });
            }));
        }
        row.append(copy, state, actions);
        return row;
    }));
}

async function loadDeviceTasks(): Promise<void> {
    try {
        const query = `deviceUdid=${encodeURIComponent(udid)}`;
        const [scheduleData, executionData] = await Promise.all([
            jsonRequest<{ schedules: DeviceSchedule[] }>(`/api/schedules?${query}`),
            jsonRequest<{ executions: DeviceExecution[] }>(`/api/executions?${query}`),
        ]);
        renderDeviceSchedules(scheduleData.schedules);
        renderDeviceExecutions(executionData.executions);
    } catch (error) {
        const message = errorMessage(error);
        elements.deviceSchedules.className = 'task-list empty-state';
        elements.deviceSchedules.textContent = message;
        elements.deviceExecutions.className = 'task-list empty-state';
        elements.deviceExecutions.textContent = message;
    }
}

function syncTikTokAccountSelects(accounts: string[]): void {
    const previousDoomscroll = document.querySelector<HTMLSelectElement>('#doomscroll-account')?.value ?? '';
    const previousFollowing = document.querySelector<HTMLSelectElement>('#following-doomscroll-account')?.value ?? '';
    const previousPost = elements.postAccount.value;
    elements.postAccount.replaceChildren(new Option("Don't switch (already signed in)", '', true, true));
    const doomscrollAccount = element<HTMLSelectElement>('#doomscroll-account');
    const followingAccount = element<HTMLSelectElement>('#following-doomscroll-account');
    doomscrollAccount.replaceChildren(new Option("Don't switch", ''));
    followingAccount.replaceChildren(new Option("Don't switch", ''));
    for (const account of accounts) {
        elements.postAccount.add(new Option(account, account));
        doomscrollAccount.add(new Option(account, account));
        followingAccount.add(new Option(account, account));
    }
    if (accounts.includes(previousPost)) elements.postAccount.value = previousPost;
    if (accounts.includes(previousDoomscroll)) doomscrollAccount.value = previousDoomscroll;
    if (accounts.includes(previousFollowing)) followingAccount.value = previousFollowing;
}

function preferSolePostAccount(): void {
    // Keep "Don't switch" as the default — forced switches need calibrated Profile/switcher taps.
}

elements.openPost.addEventListener('click', () => {
    const listed = [...elements.postAccount.options].filter((option) => option.value).map((option) => option.value);
    if (listed.length === 0) {
        const fromField = elements.deviceAccounts.value.split(',').map((value) => value.trim()).filter(Boolean)
            .map((value) => value.startsWith('@') ? value : `@${value}`);
        if (fromField.length > 0) syncTikTokAccountSelects(fromField);
    }
    preferSolePostAccount();
    elements.postDialog.showModal();
});
elements.closePost.addEventListener('click', () => elements.postDialog.close());
elements.cancelPost.addEventListener('click', () => elements.postDialog.close());
elements.media.addEventListener('change', () => {
    orderedMedia = Array.from(elements.media.files ?? []);
    renderMedia();
});
elements.postForm.addEventListener('change', (event) => {
    if ((event.target as HTMLInputElement).name === 'destination') updateDestination();
});
elements.postForm.addEventListener('submit', async (event) => {
    event.preventDefault();
    const destination = selectedDestination();
    if (orderedMedia.length === 0) { elements.postResult.textContent = '先选择素材。'; return; }
    if (orderedMedia.length > 3) { elements.postResult.textContent = '图集最多三张。'; return; }
    const videos = orderedMedia.filter(({ type }) => type.startsWith('video/'));
    const images = orderedMedia.filter(({ type }) => type.startsWith('image/'));
    if (!((videos.length === 1 && orderedMedia.length === 1) || images.length === orderedMedia.length)) {
        elements.postResult.textContent = '只能选一个视频，或只选图集图片。'; return;
    }
    if (destination === 'publish' && !elements.confirmPublish.checked) {
        elements.postResult.textContent = '先勾选确认会公开发布。'; return;
    }
    const form = new FormData();
    for (const file of orderedMedia) form.append('media', file, file.name);
    form.append('destination', destination);
    form.append('musicUrl', elements.musicUrl.value);
    form.append('caption', elements.caption.value);
    form.append('account', elements.postAccount.value);
    try {
        form.append('timing', JSON.stringify(postTiming()));
    } catch (error) {
        elements.postResult.textContent = errorMessage(error); return;
    }
    form.append('runWindowMinutes', elements.postRunWindow.value);
    form.append('recurringPublishConfirmed', String(destination !== 'publish' || elements.confirmPublish.checked));
    elements.submitPost.disabled = true;
    // Drop MJPEG before media upload / Appium starts — waiting for "running"
    // still leaves the stream on during the heaviest Photos + FYP window.
    pauseStreamForAutomation();
    elements.postResult.textContent = '正在把素材传到自动化服务…';
    try {
        const result = await jsonRequest<{ status: string }>(`/api/devices/${encodeURIComponent(udid)}/posts`, { method: 'POST', body: form });
        window.clearTimeout(postPoll);
        elements.submitPost.disabled = false;
        elements.postResult.textContent = '';
        elements.postDialog.close();
        if (result.status === 'running') {
            void pollPost();
        }
        void loadDeviceTasks();
    } catch (error) {
        elements.postResult.textContent = errorMessage(error);
        elements.submitPost.disabled = false;
    }
});

elements.accountsForm.addEventListener('submit', async (event) => {
    event.preventDefault();
    elements.accountsResult.textContent = '正在保存…';
    try {
        const result = await jsonRequest<{ accounts: string[] }>(`/api/devices/${encodeURIComponent(udid)}/accounts`, {
            method: 'PATCH',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ accounts: elements.deviceAccounts.value.split(',') }),
        });
        syncTikTokAccountSelects(result.accounts);
        elements.deviceAccounts.value = result.accounts.join(', ');
        elements.accountsResult.textContent = result.accounts.length ? '账号已保存。' : '不切换账号也可以。';
        elements.accountsDialog.close();
    } catch (error) {
        elements.accountsResult.textContent = errorMessage(error);
    }
});

elements.instagramAccountsForm.addEventListener('submit', async (event) => {
    event.preventDefault();
    elements.instagramAccountsResult.textContent = '正在保存…';
    try {
        const result = await jsonRequest<{ accounts: string[] }>(
            `/api/devices/${encodeURIComponent(udid)}/instagram/accounts`,
            {
                method: 'PATCH',
                headers: { 'content-type': 'application/json' },
                body: JSON.stringify({ accounts: elements.instagramDeviceAccounts.value.split(',') }),
            },
        );
        const previousDoomscroll = (document.querySelector<HTMLSelectElement>('#instagram-doomscroll-account'))?.value ?? '';
        const previousFriends = (document.querySelector<HTMLSelectElement>('#instagram-following-doomscroll-account'))?.value ?? '';
        const previousColdDms = elements.instagramColdDmsAccount.value;
        const doomscrollAccount = element<HTMLSelectElement>('#instagram-doomscroll-account');
        const friendsAccount = element<HTMLSelectElement>('#instagram-following-doomscroll-account');
        doomscrollAccount.replaceChildren(new Option("Don't switch", ''));
        friendsAccount.replaceChildren(new Option("Don't switch", ''));
        elements.instagramColdDmsAccount.replaceChildren(new Option("Don't switch", ''));
        for (const account of result.accounts) {
            doomscrollAccount.add(new Option(account, account));
            friendsAccount.add(new Option(account, account));
            elements.instagramColdDmsAccount.add(new Option(account, account));
        }
        if (result.accounts.includes(previousDoomscroll)) doomscrollAccount.value = previousDoomscroll;
        if (result.accounts.includes(previousFriends)) friendsAccount.value = previousFriends;
        if (result.accounts.includes(previousColdDms)) elements.instagramColdDmsAccount.value = previousColdDms;
        elements.instagramDeviceAccounts.value = result.accounts.join(', ');
        elements.instagramAccountsResult.textContent = result.accounts.length ? '账号已保存。' : '不切换账号也可以。';
    } catch (error) {
        elements.instagramAccountsResult.textContent = errorMessage(error);
    }
});

interface CalPoint { name: string; label: string; default: Point; current: Point; overridden: boolean }

function calAppLabel(app: CalibrateApp): string {
    if (app === 'instagram') return 'Instagram';
    if (app === 'linkedin') return 'LinkedIn';
    return 'TikTok';
}

function calSaveBody(app: CalibrateApp, overrides: Record<string, { x: number; y: number }>): Record<string, unknown> {
    if (app === 'instagram') return { instagramCoordinates: overrides };
    if (app === 'linkedin') return { linkedinCoordinates: overrides };
    return { coordinates: overrides };
}

const cal = {
    app: 'tiktok' as CalibrateApp,
    screen: undefined as { width: number; height: number } | undefined,
    points: [] as CalPoint[],
    overrides: {} as Record<string, { x: number; y: number }>,
    /** Keep unsaved per-app edits when switching TikTok ↔ Instagram ↔ LinkedIn. */
    overridesByApp: {
        tiktok: {} as Record<string, { x: number; y: number }>,
        instagram: {} as Record<string, { x: number; y: number }>,
        linkedin: {} as Record<string, { x: number; y: number }>,
    },
    armed: undefined as string | undefined,
    dirty: false,
};

function calValue(name: string): { x: number; y: number } {
    const point = cal.points.find((entry) => entry.name === name)!;
    return cal.overrides[name] ?? point.current ?? point.default;
}

function renderCalPoints(): void {
    elements.calPoints.replaceChildren(...cal.points.map((point) => {
        const value = calValue(point.name);
        const overridden = point.name in cal.overrides;
        const li = document.createElement('li');
        li.className = `cal-point${overridden ? ' overridden' : ''}${cal.armed === point.name ? ' armed' : ''}`;
        const pick = document.createElement('button');
        pick.type = 'button'; pick.className = 'cal-pick';
        pick.textContent = cal.armed === point.name ? `${point.label} — 点画面上的位置` : point.label;
        pick.addEventListener('click', () => { cal.armed = cal.armed === point.name ? undefined : point.name; renderCal(); });
        const xy = document.createElement('span');
        xy.className = 'cal-xy'; xy.textContent = `${value.x}, ${value.y}`;
        const reset = document.createElement('button');
        reset.type = 'button'; reset.className = 'cal-reset'; reset.title = '恢复默认'; reset.textContent = '↺';
        reset.addEventListener('click', () => {
            delete cal.overrides[point.name];
            cal.dirty = true;
            renderCal();
        });
        li.append(pick, xy, reset);
        return li;
    }));
}

function renderCalMarkers(): void {
    if (!cal.screen) return;
    const mediaW = elements.calScreen.naturalWidth || cal.screen.width;
    const mediaH = elements.calScreen.naturalHeight || cal.screen.height;
    const box = containContentBox(elements.calScreen, mediaW, mediaH);
    elements.calMarkers.replaceChildren(...cal.points.map((point) => {
        const value = calValue(point.name);
        const marker = document.createElement('span');
        marker.className = `m${point.name in cal.overrides ? ' overridden' : ''}${cal.armed === point.name ? ' armed' : ''}`;
        const left = box.elementWidth <= 0 ? 0
            : ((box.left - elements.calScreen.getBoundingClientRect().left)
                + (value.x / cal.screen!.width) * box.width) / box.elementWidth * 100;
        const top = box.elementHeight <= 0 ? 0
            : ((box.top - elements.calScreen.getBoundingClientRect().top)
                + (value.y / cal.screen!.height) * box.height) / box.elementHeight * 100;
        marker.style.left = `${left}%`;
        marker.style.top = `${top}%`;
        marker.title = point.label;
        return marker;
    }));
}

function renderCal(): void {
    renderCalPoints();
    renderCalMarkers();
}

type LinkedInWorkflowId = 'all' | 'cold-connect' | 'connect';

async function loadCalibratePoints(app: CalibrateApp, workflow?: LinkedInWorkflowId): Promise<void> {
    // Stash in-progress edits for the app we're leaving so switching
    // TikTok ↔ Instagram ↔ LinkedIn does not throw away unsaved points.
    if (cal.points.length > 0) {
        cal.overridesByApp[cal.app] = { ...cal.overrides };
    }
    const query = new URLSearchParams({ app });
    if (app === 'linkedin') {
        const selected = workflow ?? (elements.calWorkflow.value as LinkedInWorkflowId) ?? 'cold-connect';
        elements.calWorkflow.value = selected;
        query.set('workflow', selected);
        elements.calWorkflowWrap.hidden = false;
    } else {
        elements.calWorkflowWrap.hidden = true;
    }
    const data = await jsonRequest<{
        app: CalibrateApp;
        workflow?: LinkedInWorkflowId;
        profile: string;
        screenSize: { width: number; height: number };
        points: CalPoint[];
    }>(`/api/devices/${encodeURIComponent(udid)}/coordinates?${query.toString()}`);
    cal.app = data.app;
    cal.screen = data.screenSize;
    cal.points = data.points;
    const fromServer: Record<string, { x: number; y: number }> = {};
    for (const point of data.points) if (point.overridden) fromServer[point.name] = point.current;
    const local = cal.overridesByApp[app] ?? {};
    // Prefer local unsaved edits over the server snapshot for this app.
    cal.overrides = { ...fromServer, ...local };
    cal.overridesByApp[app] = { ...cal.overrides };
    cal.armed = undefined;
    elements.calApp.value = data.app;
    const workflowLabel = data.workflow && data.workflow !== 'all' ? ` · ${data.workflow}` : '';
    elements.calProfile.textContent = `${data.profile} · ${calAppLabel(data.app)}${workflowLabel}`;
    elements.calSave.textContent = `保存 ${calAppLabel(data.app)}`;
    renderCal();
}

async function openCalibrate(opts?: { app?: CalibrateApp; workflow?: LinkedInWorkflowId }): Promise<void> {
    elements.calStatus.textContent = '正在读取…';
    elements.calibrateDialog.showModal();
    try {
        elements.calControl.checked = false;
        elements.calScreen.parentElement?.classList.remove('controlling');
        if (opts?.app) elements.calApp.value = opts.app;
        if (opts?.workflow) elements.calWorkflow.value = opts.workflow;
        else if (elements.calApp.value === 'linkedin' && !elements.calWorkflow.value) {
            elements.calWorkflow.value = 'cold-connect';
        }
        await loadCalibratePoints(
            elements.calApp.value as CalibrateApp,
            elements.calApp.value === 'linkedin' ? elements.calWorkflow.value as LinkedInWorkflowId : undefined,
        );
        elements.calScreen.src = `/api/devices/${encodeURIComponent(udid)}/remote/stream?t=${Date.now()}`;
        elements.calStatus.textContent = '';
    } catch (error) {
        elements.calStatus.textContent = errorMessage(error);
    }
}

function closeCalibrate(): void {
    elements.calScreen.src = '';
    elements.calibrateDialog.close();
}

elements.openCalibrate.addEventListener('click', () => void openCalibrate());
elements.closeCalibrate.addEventListener('click', closeCalibrate);
elements.calCancel.addEventListener('click', closeCalibrate);
elements.calApp.addEventListener('change', () => {
    if (!elements.calibrateDialog.open) return;
    if (elements.calApp.value === 'linkedin') elements.calWorkflow.value = 'cold-connect';
    elements.calStatus.textContent = '正在读取…';
    void loadCalibratePoints(elements.calApp.value as CalibrateApp)
        .then(() => { elements.calStatus.textContent = ''; })
        .catch((error) => { elements.calStatus.textContent = errorMessage(error); });
});
elements.calWorkflow.addEventListener('change', () => {
    if (!elements.calibrateDialog.open) return;
    elements.calStatus.textContent = '正在读取…';
    void loadCalibratePoints('linkedin', elements.calWorkflow.value as LinkedInWorkflowId)
        .then(() => { elements.calStatus.textContent = ''; })
        .catch((error) => { elements.calStatus.textContent = errorMessage(error); });
});

elements.openTasks.addEventListener('click', () => {
    void loadDeviceTasks();
    elements.tasksDialog.showModal();
});
elements.closeTasks.addEventListener('click', () => elements.tasksDialog.close());
elements.clearDeviceQueue.addEventListener('click', async () => {
    if (!window.confirm('取消这台设备队列里的全部任务，并停掉正在跑的自动化？')) return;
    elements.clearDeviceQueue.disabled = true;
    elements.deviceQueueStatus.textContent = '正在清空队列…';
    try {
        const result = await jsonRequest<{ cancelled: number; stopping: number }>(
            `/api/devices/${encodeURIComponent(udid)}/queue/clear`,
            { method: 'POST' },
        );
        elements.deviceQueueStatus.textContent =
            `已取消 ${result.cancelled} 个排队 · 正在停止 ${result.stopping} 个运行中`;
        await loadDeviceTasks();
        const activityResponse = await fetch(`/api/devices/${encodeURIComponent(udid)}/fragments/activity`);
        if (activityResponse.ok) {
            const html = await activityResponse.text();
            const current = document.querySelector('#device-activity');
            if (current) current.outerHTML = html;
        }
    } catch (error) {
        elements.deviceQueueStatus.textContent = errorMessage(error);
        elements.clearDeviceQueue.disabled = false;
    }
});
elements.openAccounts.addEventListener('click', () => elements.accountsDialog.showModal());
elements.closeAccounts.addEventListener('click', () => elements.accountsDialog.close());
elements.openInstagramAccounts.addEventListener('click', () => elements.instagramAccountsDialog.showModal());
elements.closeInstagramAccounts.addEventListener('click', () => elements.instagramAccountsDialog.close());
elements.openPasscode.addEventListener('click', () => {
    elements.passcodeResult.textContent = '';
    elements.passcodeDialog.showModal();
});
elements.closePasscode.addEventListener('click', () => elements.passcodeDialog.close());
elements.openRemove.addEventListener('click', () => {
    elements.removeResult.textContent = '';
    elements.removeDialog.showModal();
});
elements.closeRemove.addEventListener('click', () => elements.removeDialog.close());
elements.calResetAll.addEventListener('click', () => {
    if (!confirm(`把 ${calAppLabel(cal.app)} 的触点全部恢复成默认坐标？`)) return;
    cal.overrides = {};
    cal.overridesByApp[cal.app] = {};
    cal.armed = undefined;
    cal.dirty = true;
    renderCal();
});
function calPointFromEvent(event: PointerEvent | MouseEvent): Point {
    if (!cal.screen) throw new Error('Calibration screen size is unavailable');
    return pointFromContainedMedia(event, elements.calScreen, cal.screen);
}

async function calSendAction(action: RemoteAction): Promise<void> {
    elements.calStatus.textContent = '正在发送…';
    try {
        await jsonRequest(`/api/devices/${encodeURIComponent(udid)}/remote/action`, {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify(action),
        });
        elements.calStatus.textContent = action.type === 'tap' ? `已点 (${action.x}, ${action.y})` : '已发送。';
    } catch (error) {
        elements.calStatus.textContent = errorMessage(error);
    }
}

let calPointerStart: (Point & { time: number }) | undefined;

elements.calControl.addEventListener('change', () => {
    elements.calScreen.parentElement?.classList.toggle('controlling', elements.calControl.checked);
    if (elements.calControl.checked) { cal.armed = undefined; renderCal(); }
});

elements.calUnlock.addEventListener('click', () => void calSendAction({ type: 'unlock' }));

elements.calScreen.addEventListener('click', (event) => {
    if (elements.calControl.checked || !cal.armed || !cal.screen) return;
    cal.overrides[cal.armed] = calPointFromEvent(event);
    cal.overridesByApp[cal.app] = { ...cal.overrides };
    cal.dirty = true;
    cal.armed = undefined;
    renderCal();
});
elements.calScreen.addEventListener('pointerdown', (event) => {
    if (!elements.calControl.checked || !cal.screen) return;
    elements.calScreen.setPointerCapture(event.pointerId);
    calPointerStart = { ...calPointFromEvent(event), time: performance.now() };
});
elements.calScreen.addEventListener('pointerup', (event) => {
    if (!calPointerStart || !cal.screen) return;
    const start = calPointerStart;
    const end = calPointFromEvent(event);
    calPointerStart = undefined;
    if (Math.hypot(end.x - start.x, end.y - start.y) < 12) {
        void calSendAction({ type: 'tap', x: end.x, y: end.y });
    } else {
        const durationMs = Math.max(150, Math.min(1200, Math.round(performance.now() - start.time)));
        void calSendAction({ type: 'swipe', startX: start.x, startY: start.y, endX: end.x, endY: end.y, durationMs });
    }
});
elements.calScreen.addEventListener('pointercancel', () => { calPointerStart = undefined; });
elements.calSave.addEventListener('click', async () => {
    elements.calSave.disabled = true;
    const appLabel = calAppLabel(cal.app);
    elements.calStatus.textContent = `正在保存 ${appLabel}…`;
    try {
        // Snapshot current edits into the per-app bag before PATCH.
        cal.overridesByApp[cal.app] = { ...cal.overrides };
        const body = calSaveBody(cal.app, cal.overrides);
        // Empty object clears this app's overrides (Reset all → Save).
        await jsonRequest(`/api/devices/${encodeURIComponent(udid)}`, {
            method: 'PATCH',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify(body),
        });
        // Re-load from server so the UI matches what was actually persisted.
        cal.overridesByApp[cal.app] = {};
        cal.dirty = false;
        await loadCalibratePoints(cal.app);
        const count = Object.keys(cal.overrides).length;
        elements.calStatus.textContent = count
            ? `已保存 ${count} 个 ${appLabel} 触点。`
            : `已清除 ${appLabel} 的全部自定义触点。`;
    } catch (error) {
        elements.calStatus.textContent = errorMessage(error);
    } finally {
        elements.calSave.disabled = false;
    }
});

async function patchPasscode(passcode: string, pending: string, done: string): Promise<void> {
    elements.passcodeResult.textContent = pending;
    try {
        const response = await fetch(`/api/devices/${encodeURIComponent(udid)}`, {
            method: 'PATCH',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ passcode }),
        });
        if (!response.ok) {
            const data = await response.json().catch(() => ({})) as { error?: string };
            throw new Error(data.error ?? `请求失败 (${response.status})`);
        }
        const data = await response.json() as { hasPasscode?: boolean };
        elements.passcodeState.textContent = data.hasPasscode ? '· 已设置' : '· 未设置';
        elements.devicePasscode.value = '';
        elements.passcodeResult.textContent = done;
    } catch (error) {
        elements.passcodeResult.textContent = errorMessage(error);
    }
}

elements.passcodeForm.addEventListener('submit', (event) => {
    event.preventDefault();
    const value = elements.devicePasscode.value.trim();
    if (!/^\d{4,}$/.test(value)) {
        elements.passcodeResult.textContent = '至少四位数字。';
        return;
    }
    void patchPasscode(value, '正在保存…', '密码已保存。');
});

elements.passcodeClear.addEventListener('click', () => {
    if (!confirm('清除这台设备的解锁密码？锁着的手机就没法自动解开了。')) return;
    void patchPasscode('', '正在清除…', '密码已清除。');
});

document.addEventListener('click', (event) => {
    const button = (event.target as HTMLElement | null)?.closest?.('[data-rename-device]') as HTMLButtonElement | null;
    if (!button) return;
    event.preventDefault();
    const title = document.querySelector('.device-name')?.textContent ?? '';
    const current = title.replace(/\s+/g, ' ').trim();
    const next = window.prompt('给这台手机起个名字', current);
    if (next === null) return;
    const name = next.replace(/\s+/g, ' ').trim();
    if (!name) {
        window.alert('名字不能为空');
        return;
    }
    button.disabled = true;
    void (async () => {
        try {
            await jsonRequest(`/api/devices/${encodeURIComponent(udid)}`, {
                method: 'PATCH',
                headers: { 'content-type': 'application/json' },
                body: JSON.stringify({ name }),
            });
            document.title = `${name} · IOS AGENTS`;
            const response = await fetch(`/api/devices/${encodeURIComponent(udid)}/fragments/summary`);
            if (!response.ok) throw new Error(`刷新设备标题失败 (${response.status})`);
            const html = await response.text();
            const summary = document.querySelector('#device-summary');
            if (summary) summary.outerHTML = html;
            const refreshed = document.querySelector<HTMLElement>('#device-summary[data-screen-width]');
            if (refreshed) useDeviceSummary(refreshed);
        } catch (error) {
            button.disabled = false;
            window.alert(errorMessage(error));
        }
    })();
});

elements.removeDevice.addEventListener('click', async () => {
    elements.removeDevice.disabled = true;
    elements.removeResult.textContent = '正在移除…';
    try {
        const response = await fetch(`/api/devices/${encodeURIComponent(udid)}`, { method: 'DELETE' });
        if (!response.ok) {
            const data = await response.json().catch(() => ({})) as { error?: string };
            throw new Error(data.error ?? `请求失败 (${response.status})`);
        }
        location.href = '/';
    } catch (error) {
        elements.removeDevice.disabled = false;
        elements.removeResult.textContent = errorMessage(error);
    }
});

updateDestination();
updateDoomscrollSchedule();
updateInstagramDoomscrollSchedule();
updatePostSchedule();
setInterval(() => { if (elements.tasksDialog.open) void loadDeviceTasks(); }, 5_000);

const loadedSummary = document.querySelector<HTMLElement>('#device-summary[data-screen-width]');
if (loadedSummary) useDeviceSummary(loadedSummary);

// --- Workflow train / following doomscroll ---------------------------------

elements.trainToggle.addEventListener('click', () => {
    setTrainRecording(!trainRecording);
});
elements.trainClear.addEventListener('click', () => {
    trainEvents = [];
    setTrainRecording(false);
});
elements.trainSave.addEventListener('click', () => {
    if (trainEvents.length === 0) return;
    elements.trainSaveResult.textContent = '';
    elements.trainWorkflowName.value = elements.trainWorkflowName.value || 'following-engage';
    elements.trainSaveDialog.showModal();
});
elements.closeTrainSave.addEventListener('click', () => elements.trainSaveDialog.close());
elements.cancelTrainSave.addEventListener('click', () => elements.trainSaveDialog.close());
elements.trainSaveForm.addEventListener('submit', async (event) => {
    event.preventDefault();
    elements.trainSaveResult.textContent = '正在保存…';
    try {
        await jsonRequest(`/api/devices/${encodeURIComponent(udid)}/tiktok/workflows`, {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({
                name: elements.trainWorkflowName.value.trim(),
                events: trainEvents,
                meta: { feed: elements.trainWorkflowFeed.value, source: 'recording' },
            }),
        });
        elements.trainSaveResult.textContent = '已保存。';
        trainEvents = [];
        setTrainRecording(false);
        elements.trainSaveDialog.close();
        await loadWorkflows();
    } catch (error) {
        elements.trainSaveResult.textContent = errorMessage(error);
    }
});

interface StoredWorkflow {
    id: string;
    name: string;
    createdAt: string;
    steps: unknown[];
}

async function swapDeviceActivity(response: Response): Promise<void> {
    if (!response.ok) throw new Error(`请求失败 (${response.status})`);
    const html = await response.text();
    const activity = document.querySelector('#device-activity');
    if (activity) activity.outerHTML = html;
}

function appendBuiltinWorkflowRow(options: {
    title: string;
    meta: string;
    onConfigure: () => void;
    onRun5m: () => Promise<void>;
}): void {
    const row = document.createElement('div');
    row.className = 'task-row';
    row.innerHTML = `<div><strong>${options.title}</strong><div class="run-meta">${options.meta}</div></div>`;
    const actions = document.createElement('div');
    actions.className = 'inline-actions';
    const configure = document.createElement('button');
    configure.type = 'button';
    configure.className = 'button secondary';
    configure.textContent = '配置';
    configure.addEventListener('click', () => options.onConfigure());
    const run = document.createElement('button');
    run.type = 'button';
    run.className = 'button secondary';
    run.textContent = '跑 5 分钟';
    run.addEventListener('click', async () => {
        run.disabled = true;
        try {
            await options.onRun5m();
        } catch (error) {
            setStatus(errorMessage(error), 'error');
        } finally {
            run.disabled = false;
        }
    });
    actions.append(configure, run);
    row.append(actions);
    elements.workflowList.append(row);
}

async function loadWorkflows(): Promise<void> {
    elements.workflowList.classList.add('loading-card');
    elements.workflowList.innerHTML = '<span class="spinner" aria-hidden="true"></span>正在读取流程…';
    try {
        const data = await jsonRequest(`/api/devices/${encodeURIComponent(udid)}/tiktok/workflows`) as { workflows: StoredWorkflow[] };
        const workflows = data.workflows ?? [];
        elements.workflowList.classList.remove('loading-card');
        elements.workflowList.innerHTML = '';

        appendBuiltinWorkflowRow({
            title: 'Instagram · 关注互动',
            meta: '内置 · Reels → 好友 · 点赞/评论',
            onConfigure: () => elements.instagramFollowingDoomscrollDialog.showModal(),
            onRun5m: async () => {
                const form = new FormData();
                form.set('durationMinutes', '5');
                form.set('personality', 'dialed');
                form.set('likeEnabled', 'on');
                form.set('commentEnabled', 'on');
                form.set('commentText', '🔥');
                form.set('scheduleKind', 'now');
                form.set('timezone', Intl.DateTimeFormat().resolvedOptions().timeZone);
                const response = await fetch(
                    `/api/devices/${encodeURIComponent(udid)}/instagram/fragments/following-scroll-run`,
                    { method: 'POST', body: form },
                );
                await swapDeviceActivity(response);
            },
        });

        appendBuiltinWorkflowRow({
            title: 'TikTok · 互动',
            meta: '内置 · 关注页 · 点赞/评论/收藏',
            onConfigure: () => elements.followingDoomscrollDialog.showModal(),
            onRun5m: async () => {
                const form = new FormData();
                form.set('durationMinutes', '5');
                form.set('personality', 'dialed');
                form.set('likeEnabled', 'on');
                form.set('commentEnabled', 'on');
                form.set('saveEnabled', 'on');
                form.set('commentText', '🔥');
                form.set('scheduleKind', 'now');
                form.set('timezone', Intl.DateTimeFormat().resolvedOptions().timeZone);
                const response = await fetch(
                    `/api/devices/${encodeURIComponent(udid)}/fragments/following-scroll-run`,
                    { method: 'POST', body: form },
                );
                await swapDeviceActivity(response);
            },
        });

        if (workflows.length === 0) {
            const empty = document.createElement('p');
            empty.className = 'hint';
            empty.textContent = '还没有录好的手势。用左边画面上的「录制流程」。';
            elements.workflowList.append(empty);
            return;
        }
        for (const workflow of workflows) {
            const row = document.createElement('div');
            row.className = 'task-row';
            row.innerHTML = `<div><strong>${workflow.name}</strong><div class="run-meta">${workflow.steps.length} 步 · ${new Date(workflow.createdAt).toLocaleString()}</div></div>`;
            const actions = document.createElement('div');
            actions.className = 'inline-actions';
            const replay = document.createElement('button');
            replay.type = 'button';
            replay.className = 'button secondary';
            replay.textContent = '重放 5 分钟';
            replay.addEventListener('click', async () => {
                replay.disabled = true;
                try {
                    const form = new FormData();
                    form.set('workflowId', workflow.id);
                    form.set('durationMinutes', '5');
                    const response = await fetch(`/api/devices/${encodeURIComponent(udid)}/fragments/workflow-replay-run`, {
                        method: 'POST',
                        body: form,
                    });
                    await swapDeviceActivity(response);
                } catch (error) {
                    setStatus(errorMessage(error), 'error');
                } finally {
                    replay.disabled = false;
                }
            });
            const remove = document.createElement('button');
            remove.type = 'button';
            remove.className = 'button secondary';
            remove.textContent = '删除';
            remove.addEventListener('click', async () => {
                if (!confirm(`删除流程「${workflow.name}」？`)) return;
                await jsonRequest(`/api/devices/${encodeURIComponent(udid)}/tiktok/workflows/${encodeURIComponent(workflow.id)}`, {
                    method: 'DELETE',
                });
                await loadWorkflows();
            });
            actions.append(replay, remove);
            row.append(actions);
            elements.workflowList.append(row);
        }
    } catch (error) {
        elements.workflowList.classList.remove('loading-card');
        elements.workflowList.textContent = errorMessage(error);
    }
}

elements.refreshWorkflows.addEventListener('click', () => { void loadWorkflows(); });
void loadWorkflows();

elements.openFollowingDoomscroll.addEventListener('click', () => elements.followingDoomscrollDialog.showModal());
elements.closeFollowingDoomscroll.addEventListener('click', () => elements.followingDoomscrollDialog.close());
elements.cancelFollowingDoomscroll.addEventListener('click', () => elements.followingDoomscrollDialog.close());
elements.followingDoomscrollDurationButtons.forEach((button) => {
    button.addEventListener('click', () => {
        elements.followingDoomscrollDuration.value = button.dataset.followingDoomscrollDuration ?? '5';
    });
});
elements.followingCommentEnabled.addEventListener('change', () => {
    elements.followingCommentText.disabled = !elements.followingCommentEnabled.checked;
    if (elements.followingCommentEnabled.checked && !elements.followingCommentText.value.trim()) {
        elements.followingCommentText.value = '🔥';
    }
});

elements.instagramCommentEnabled.addEventListener('change', () => {
    elements.instagramCommentText.disabled = !elements.instagramCommentEnabled.checked;
    if (elements.instagramCommentEnabled.checked && !elements.instagramCommentText.value.trim()) {
        elements.instagramCommentText.value = '🔥';
    }
});
elements.instagramFollowingCommentEnabled.addEventListener('change', () => {
    elements.instagramFollowingCommentText.disabled = !elements.instagramFollowingCommentEnabled.checked;
    if (elements.instagramFollowingCommentEnabled.checked && !elements.instagramFollowingCommentText.value.trim()) {
        elements.instagramFollowingCommentText.value = '🔥';
    }
});
elements.openInstagramFollowingDoomscroll.addEventListener('click', () => elements.instagramFollowingDoomscrollDialog.showModal());
elements.closeInstagramFollowingDoomscroll.addEventListener('click', () => elements.instagramFollowingDoomscrollDialog.close());
elements.cancelInstagramFollowingDoomscroll.addEventListener('click', () => elements.instagramFollowingDoomscrollDialog.close());
elements.instagramFollowingDoomscrollDurationButtons.forEach((button) => {
    button.addEventListener('click', () => {
        elements.instagramFollowingDoomscrollDuration.value = button.dataset.instagramFollowingDoomscrollDuration ?? '5';
    });
});
elements.instagramFollowingDoomscrollForm.addEventListener('htmx:afterRequest', ((event: CustomEvent) => {
    const detail = event.detail as { successful?: boolean; xhr?: XMLHttpRequest };
    if (detail.successful) {
        elements.instagramFollowingDoomscrollResult.textContent = '已启动。';
        elements.instagramFollowingDoomscrollDialog.close();
    } else {
        elements.instagramFollowingDoomscrollResult.textContent = detail.xhr?.responseText
            ? 'Could not start — check Activity.'
            : 'Request failed.';
    }
}) as EventListener);
interface LeadListSummary {
    name: string;
    total: number;
    private: number;
    remaining: number;
    remainingPublic: number;
}

function syncColdDmsLeadMode(): void {
    const usingList = elements.instagramColdDmsLeadList.value !== '';
    elements.instagramColdDmsLeadFields.hidden = !usingList;
    elements.instagramColdDmsHandles.disabled = usingList;
    elements.instagramColdDmsHandles.required = !usingList;
}

async function loadColdDmsLeadLists(): Promise<void> {
    const previous = elements.instagramColdDmsLeadList.value;
    try {
        const response = await fetch('/api/instagram/leads');
        if (!response.ok) throw new Error(`HTTP ${response.status}`);
        const result = await response.json() as { lists: LeadListSummary[] };
        elements.instagramColdDmsLeadList.replaceChildren(new Option('Paste handles instead', ''));
        for (const list of result.lists) {
            const label = `${list.name} · ${list.remainingPublic} public left of ${list.total}`;
            elements.instagramColdDmsLeadList.add(new Option(label, list.name));
        }
        if (result.lists.some((list) => list.name === previous)) elements.instagramColdDmsLeadList.value = previous;
        else if (!previous && result.lists.length > 0) elements.instagramColdDmsLeadList.value = result.lists[0]!.name;
    } catch {
        // Leave whatever options are there; pasted handles still work.
    }
    syncColdDmsLeadMode();
}

elements.instagramColdDmsLeadList.addEventListener('change', syncColdDmsLeadMode);
elements.openInstagramColdDms.addEventListener('click', () => {
    elements.instagramColdDmsResult.textContent = '';
    void loadColdDmsLeadLists();
    elements.instagramColdDmsDialog.showModal();
});
elements.closeInstagramColdDms.addEventListener('click', () => elements.instagramColdDmsDialog.close());
elements.cancelInstagramColdDms.addEventListener('click', () => elements.instagramColdDmsDialog.close());
elements.instagramColdDmsForm.addEventListener('htmx:afterRequest', ((event: CustomEvent) => {
    const detail = event.detail as { successful?: boolean; xhr?: XMLHttpRequest };
    if (detail.successful) {
        elements.instagramColdDmsResult.textContent = '已启动。';
        elements.instagramColdDmsDialog.close();
        void loadDeviceTasks();
    } else {
        elements.instagramColdDmsResult.textContent = detail.xhr?.responseText
            ? 'Could not start — check Activity.'
            : 'Request failed.';
    }
}) as EventListener);

interface LinkedInLeadCsvSummary {
    name: string;
    total: number;
    sent: number;
    remaining: number;
}

async function loadLinkedInLeadCsvs(select: HTMLSelectElement, preferred?: string): Promise<void> {
    const previous = select.value || preferred || '';
    try {
        const response = await fetch('/api/linkedin/leads');
        if (!response.ok) throw new Error(`HTTP ${response.status}`);
        const result = await response.json() as { lists: LinkedInLeadCsvSummary[] };
        select.replaceChildren();
        if (result.lists.length === 0) {
            select.add(new Option('No lead lists found', ''));
            select.required = true;
            return;
        }
        for (const list of result.lists) {
            select.add(new Option(`${list.name}.csv · ${list.remaining} left of ${list.total}`, list.name));
        }
        if (result.lists.some((list) => list.name === previous)) select.value = previous;
        else if (preferred && result.lists.some((list) => list.name === preferred)) select.value = preferred;
    } catch {
        if (select.options.length === 0) select.add(new Option('Could not load lead lists', ''));
    }
}

elements.openLinkedInConnect.addEventListener('click', () => {
    elements.linkedinConnectResult.textContent = '';
    void loadLinkedInLeadCsvs(elements.linkedinConnectLeadCsv, 'hormozi');
    elements.linkedinConnectDialog.showModal();
});
elements.closeLinkedInConnect.addEventListener('click', () => elements.linkedinConnectDialog.close());
elements.cancelLinkedInConnect.addEventListener('click', () => elements.linkedinConnectDialog.close());
elements.linkedinConnectCalibrate.addEventListener('click', () => {
    elements.linkedinConnectDialog.close();
    void openCalibrate({ app: 'linkedin', workflow: 'connect' });
});
elements.linkedinConnectForm.addEventListener('htmx:afterRequest', ((event: CustomEvent) => {
    const detail = event.detail as { successful?: boolean; xhr?: XMLHttpRequest };
    if (detail.successful) {
        elements.linkedinConnectResult.textContent = '已启动。';
        elements.linkedinConnectDialog.close();
        void loadDeviceTasks();
    } else {
        elements.linkedinConnectResult.textContent = detail.xhr?.responseText
            ? 'Could not start — check Activity.'
            : 'Request failed.';
    }
}) as EventListener);

elements.openLinkedInColdConnect.addEventListener('click', () => {
    elements.linkedinColdConnectResult.textContent = '';
    void loadLinkedInLeadCsvs(elements.linkedinColdConnectLeadCsv, 'result');
    elements.linkedinColdConnectDialog.showModal();
});
elements.closeLinkedInColdConnect.addEventListener('click', () => elements.linkedinColdConnectDialog.close());
elements.cancelLinkedInColdConnect.addEventListener('click', () => elements.linkedinColdConnectDialog.close());
elements.linkedinColdConnectCalibrate.addEventListener('click', () => {
    elements.linkedinColdConnectDialog.close();
    void openCalibrate({ app: 'linkedin', workflow: 'cold-connect' });
});
elements.linkedinColdConnectForm.addEventListener('htmx:afterRequest', ((event: CustomEvent) => {
    const detail = event.detail as { successful?: boolean; xhr?: XMLHttpRequest };
    if (detail.successful) {
        elements.linkedinColdConnectResult.textContent = '已启动。';
        elements.linkedinColdConnectDialog.close();
        void loadDeviceTasks();
    } else {
        elements.linkedinColdConnectResult.textContent = detail.xhr?.responseText
            ? 'Could not start — check Activity.'
            : 'Request failed.';
    }
}) as EventListener);
elements.followingDoomscrollForm.addEventListener('htmx:afterRequest', ((event: CustomEvent) => {
    const detail = event.detail as { successful?: boolean; xhr?: XMLHttpRequest };
    if (detail.successful) {
        elements.followingDoomscrollResult.textContent = '已启动。';
        elements.followingDoomscrollDialog.close();
    } else {
        elements.followingDoomscrollResult.textContent = detail.xhr?.responseText
            ? 'Could not start — check Activity.'
            : 'Request failed.';
    }
}) as EventListener);

