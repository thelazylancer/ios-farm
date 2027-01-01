export {};

type CheckState = 'pending' | 'checking' | 'blocked' | 'passed' | 'failed' | 'skipped';
interface Device { name: string; osVersion: string; udid: string }
interface RegistrationCheck { state: CheckState; message: string; updatedAt: string }
interface Snapshot {
    id: string; device: Device & { productType?: string; modelName?: string }; name: string; coordinateProfile?: string;
    availableProfiles: Array<{ name: string; displayName: string; screenSize: { width: number; height: number } }>;
    recommendedProfile?: string;
    wdaLocalPort: number; mjpegLocalPort: number; tiktokAccounts: string[]; instagramAccounts: string[]; hasPasscode: boolean;
    busy: boolean; checks: Record<string, RegistrationCheck>; logs: string[]; canFinalize: boolean; finalized: boolean;
}

const modeInput = document.querySelector<HTMLSelectElement>('#registration-mode')!;
const fakePanel = document.querySelector<HTMLElement>('#fake-panel')!;
const fakeForm = document.querySelector<HTMLFormElement>('#fake-registration-details')!;
const fakeHandle = document.querySelector<HTMLInputElement>('#fake-handle')!;
const fakeProvider = document.querySelector<HTMLSelectElement>('#fake-provider')!;
const fakePersona = document.querySelector<HTMLTextAreaElement>('#fake-persona')!;
const fakePostPrompt = document.querySelector<HTMLTextAreaElement>('#fake-post-prompt')!;
const fakeCommentPrompt = document.querySelector<HTMLTextAreaElement>('#fake-comment-prompt')!;
const fakeButton = document.querySelector<HTMLButtonElement>('#fake-register')!;
const fakeError = document.querySelector<HTMLElement>('#fake-registration-error')!;
const fakeResult = document.querySelector<HTMLElement>('#fake-registration-result')!;
const candidatePanel = document.querySelector<HTMLElement>('#candidate-panel')!;
const candidateList = document.querySelector<HTMLElement>('#candidate-list')!;
const registrationPanel = document.querySelector<HTMLElement>('#registration-panel')!;
const title = document.querySelector<HTMLElement>('#registration-title')!;
const busy = document.querySelector<HTMLElement>('#registration-busy')!;
const errorBox = document.querySelector<HTMLElement>('#registration-error')!;
const form = document.querySelector<HTMLFormElement>('#registration-details')!;
const nameInput = document.querySelector<HTMLInputElement>('#registration-name')!;
const profileInput = document.querySelector<HTMLSelectElement>('#registration-profile')!;
const accountsInput = document.querySelector<HTMLInputElement>('#registration-accounts')!;
const instagramAccountsInput = document.querySelector<HTMLInputElement>('#registration-instagram-accounts')!;
const passcodeInput = document.querySelector<HTMLInputElement>('#registration-passcode')!;
const ports = document.querySelector<HTMLElement>('#registration-ports')!;
const checks = document.querySelector<HTMLElement>('#registration-checks')!;
const logs = document.querySelector<HTMLElement>('#registration-logs')!;
const authorize = document.querySelector<HTMLInputElement>('#authorize-registration')!;
const finalizeButton = document.querySelector<HTMLButtonElement>('#action-finalize')!;
let currentId: string | undefined;
let fakeId: string | undefined;
let poll: number | undefined;

async function request<T>(url: string, options?: RequestInit): Promise<T> {
    const response = await fetch(url, options);
    if (response.status === 204) return undefined as T;
    const body = await response.json() as T & { error?: string };
    if (!response.ok) throw new Error(body.error ?? `Request failed (${response.status})`);
    return body;
}

function showError(error?: unknown): void {
    errorBox.hidden = !error;
    errorBox.textContent = error ? (error instanceof Error ? error.message : String(error)) : '';
}

async function candidates(): Promise<void> {
    if (modeInput.value !== 'physical') return;
    showError();
    candidateList.textContent = '正在检查已连接的设备…';
    try {
        const data = await request<{ devices: Device[] }>('/api/device-registrations/candidates');
        if (!data.devices.length) {
            candidateList.innerHTML = '<div class="empty-state"><h3>没有读到未注册的设备</h3><p>用 USB 接上，解锁，点信任，再点重新检查。</p></div>';
            return;
        }
        candidateList.replaceChildren(...data.devices.map((device) => {
            const card = document.createElement('article'); card.className = 'candidate-card';
            const copy = document.createElement('div');
            const heading = document.createElement('h3'); heading.textContent = device.name;
            const meta = document.createElement('p'); meta.textContent = `iOS ${device.osVersion} · ${device.udid}`;
            copy.append(heading, meta);
            const button = document.createElement('button'); button.className = 'button primary'; button.type = 'button'; button.textContent = '设置这台设备';
            button.addEventListener('click', () => void create(device.udid));
            card.append(copy, button); return card;
        }));
    } catch (error) { candidateList.textContent = ''; showError(error); }
}

async function create(udid: string): Promise<void> {
    if (modeInput.value !== 'physical' || udid.startsWith('fake:')) return;
    const snapshot = await request<Snapshot>('/api/device-registrations', {
        method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ udid }),
    });
    currentId = snapshot.id;
    candidatePanel.hidden = true; registrationPanel.hidden = false;
    render(snapshot);
    poll = window.setInterval(() => void refreshSnapshot(), 2_000);
}

function render(snapshot: Snapshot): void {
    title.textContent = `${snapshot.name} · iOS ${snapshot.device.osVersion}`;
    busy.hidden = !snapshot.busy;
    if (document.activeElement !== nameInput) nameInput.value = snapshot.name;
    if (document.activeElement !== profileInput) {
        const previous = profileInput.value;
        profileInput.replaceChildren(new Option('选择坐标档', ''));
        for (const profile of snapshot.availableProfiles) {
            const recommended = profile.name === snapshot.recommendedProfile ? ' · 推荐给这台机型' : '';
            profileInput.add(new Option(`${profile.displayName} (${profile.name}) · ${profile.screenSize.width}×${profile.screenSize.height}${recommended}`, profile.name));
        }
        profileInput.value = snapshot.coordinateProfile ?? (snapshot.availableProfiles.some(({ name }) => name === previous) ? previous : '');
    }
    if (document.activeElement !== accountsInput) accountsInput.value = snapshot.tiktokAccounts.join(', ');
    if (document.activeElement !== instagramAccountsInput) instagramAccountsInput.value = (snapshot.instagramAccounts ?? []).join(', ');
    passcodeInput.placeholder = snapshot.hasPasscode ? '这次已经存过密码' : '可选，数字密码';
    ports.textContent = `WDA ${snapshot.wdaLocalPort} · video ${snapshot.mjpegLocalPort}`;
    checks.replaceChildren(...Object.entries(snapshot.checks).map(([key, value]) => {
        const row = document.createElement('article'); row.className = `registration-check ${value.state}`;
        const state = document.createElement('span'); state.className = `check-mark ${value.state}`; state.textContent = value.state === 'skipped' ? '—' : value.state === 'passed' ? '✓' : value.state === 'checking' ? '…' : '!';
        const copy = document.createElement('div'); const heading = document.createElement('h3'); heading.textContent = ({
            host: '本机', connection: '连接', signing: '签名', developer: '开发者', wda: 'WDA',
            appium: 'Appium', video: '画面', touch: '触控', accounts: '账号', tiktok: 'TikTok', instagram: 'Instagram',
        } as Record<string, string>)[key] ?? key;
        const message = document.createElement('p'); message.textContent = value.message; copy.append(heading, message); row.append(state, copy); return row;
    }));
    logs.textContent = snapshot.logs.length ? snapshot.logs.join('\n') : '还没有安装输出。';
    finalizeButton.disabled = !snapshot.canFinalize || snapshot.busy;
    for (const element of registrationPanel.querySelectorAll<HTMLButtonElement>('button')) {
        if (element.id !== 'action-cancel') element.disabled = snapshot.busy || (element.id === 'action-finalize' && !snapshot.canFinalize);
    }
    if (snapshot.finalized) {
        if (poll) window.clearInterval(poll);
        window.location.assign(`/devices/${encodeURIComponent(snapshot.device.udid)}`);
    }
}

async function refreshSnapshot(): Promise<void> {
    if (!currentId || modeInput.value !== 'physical') return;
    try { render(await request<Snapshot>(`/api/device-registrations/${encodeURIComponent(currentId)}`)); } catch (error) { showError(error); }
}

async function action(name: 'refresh' | 'prepare' | 'verify' | 'finalize'): Promise<void> {
    if (!currentId || modeInput.value !== 'physical') return;
    showError();
    try {
        const snapshot = await request<Snapshot>(`/api/device-registrations/${encodeURIComponent(currentId)}/actions/${name}`, {
            method: 'POST', headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ authorizeTeamRegistration: authorize.checked }),
        });
        render(snapshot);
    } catch (error) { showError(error); }
}

document.querySelector<HTMLButtonElement>('#refresh-candidates')!.addEventListener('click', () => void candidates());
document.querySelector<HTMLButtonElement>('#action-refresh')!.addEventListener('click', () => void action('refresh'));
document.querySelector<HTMLButtonElement>('#action-prepare')!.addEventListener('click', () => {
    if (!authorize.checked && !window.confirm('不授权自动登记到 Apple Developer 团队，也继续？Xcode 可能会让你手动登记。')) return;
    void action('prepare');
});
document.querySelector<HTMLButtonElement>('#action-verify')!.addEventListener('click', () => void action('verify'));
finalizeButton.addEventListener('click', () => void action('finalize'));
document.querySelector<HTMLButtonElement>('#action-cancel')!.addEventListener('click', async () => {
    if (modeInput.value !== 'physical' || !currentId || !window.confirm('取消这次准备？已经登记到 Apple Developer，或已经装上的 WDA，不会自动撤销。')) return;
    await request(`/api/device-registrations/${encodeURIComponent(currentId)}`, { method: 'DELETE' });
    if (poll) window.clearInterval(poll); currentId = undefined; registrationPanel.hidden = true; candidatePanel.hidden = false; await candidates();
});
form.addEventListener('submit', async (event) => {
    event.preventDefault(); if (!currentId || modeInput.value !== 'physical') return;
    showError();
    try {
        const snapshot = await request<Snapshot>(`/api/device-registrations/${encodeURIComponent(currentId)}`, {
            method: 'PATCH', headers: { 'content-type': 'application/json' }, body: JSON.stringify({
                name: nameInput.value, coordinateProfile: profileInput.value,
                tiktokAccounts: accountsInput.value.split(','),
                instagramAccounts: instagramAccountsInput.value.split(','),
                passcode: passcodeInput.value || undefined,
            }),
        });
        passcodeInput.value = ''; render(snapshot);
    } catch (error) { showError(error); }
});

async function setMode(): Promise<void> {
    const isFake = modeInput.value === 'fake';
    fakePanel.hidden = !isFake;
    candidatePanel.hidden = isFake || Boolean(currentId);
    registrationPanel.hidden = isFake || !currentId;
    if (poll) { window.clearInterval(poll); poll = undefined; }
    if (!isFake) {
        if (currentId) {
            await refreshSnapshot();
            poll = window.setInterval(() => void refreshSnapshot(), 2_000);
        } else await candidates();
    }
}

modeInput.addEventListener('change', () => void setMode());
fakeForm.addEventListener('submit', async (event) => {
    event.preventDefault();
    if (modeInput.value !== 'fake' || fakeButton.disabled) return;
    fakeError.hidden = true;
    fakeResult.hidden = true;
    fakeButton.disabled = true;
    fakeButton.textContent = '正在保存…';
    try {
        fakeId ??= `fake:${crypto.randomUUID()}`;
        await request<Snapshot>('/api/device-registrations', {
            method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ udid: fakeId }),
        });
        await request<Snapshot>(`/api/device-registrations/${encodeURIComponent(fakeId)}`, {
            method: 'PATCH', headers: { 'content-type': 'application/json' }, body: JSON.stringify({
                expectedHandle: fakeHandle.value,
                provider: fakeProvider.value,
                personaText: fakePersona.value,
                postPromptText: fakePostPrompt.value,
                commentPromptText: fakeCommentPrompt.value,
            }),
        });
        const snapshot = await request<Snapshot>(`/api/device-registrations/${encodeURIComponent(fakeId)}/actions/finalize`, {
            method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}',
        });
        if (!snapshot.finalized) throw new Error('保存未完成，请重试');
        fakeResult.textContent = `${snapshot.name} 已暂停。假机执行，未进行真机验证。请返回账号列表单独启用。`;
        fakeResult.hidden = false;
        fakeButton.textContent = '已保存为暂停状态';
    } catch (error) {
        fakeError.textContent = error instanceof Error ? error.message : String(error);
        fakeError.hidden = false;
        fakeButton.disabled = false;
        fakeButton.textContent = '保存为已暂停';
    }
});

void (async () => {
    const params = new URLSearchParams(window.location.search);
    const requestedUdid = params.get('udid');
    modeInput.value = params.get('mode') === 'physical' || (!params.has('mode') && requestedUdid && !requestedUdid.startsWith('fake:'))
        ? 'physical' : 'fake';
    if (requestedUdid?.startsWith('fake:')) fakeId = requestedUdid;
    await setMode();
    if (modeInput.value === 'physical' && requestedUdid) await create(requestedUdid).catch(showError);
})();
