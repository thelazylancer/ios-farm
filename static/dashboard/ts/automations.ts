export {};

interface DeviceRow {
    udid: string;
    name: string;
    disabled?: boolean;
}

interface PipelineItem {
    id: string;
    status: string;
    caption: string | null;
    assetName: string | null;
    mimeType: string | null;
    error: string | null;
    createdAt: string;
    publishedAt: string | null;
}

interface FleetPreviewRow {
    udid: string;
    name: string;
    farmIndex: number;
    staggerMinutes: number;
    order: number;
}

interface PipelineState {
    enabled: boolean;
    frequency?: string;
    frequencyLabel?: string;
    fleet?: boolean;
    staggerMinutes?: number;
    farmIndex?: number;
    checkTimes: Array<{ localTime?: string; timezone?: string; everyMinutes?: number; label?: string }>;
    fleetPreview?: FleetPreviewRow[];
    items: PipelineItem[];
}

interface XQueueItem {
    id: string;
    text: string;
    status: string;
    error: string | null;
    createdAt: string;
    publishedAt: string | null;
}

interface XQueueState {
    saved: boolean;
    enabled: boolean;
    frequency: string;
    frequencyLabel: string;
    timezone: string;
    items: XQueueItem[];
}

const FLEET_VALUE = '__fleet__';
const params = new URLSearchParams(location.search);
const elements = {
    templates: Array.from(document.querySelectorAll<HTMLButtonElement>('.automation-template[data-template]')),
    workspace: document.querySelector<HTMLElement>('#pipeline-workspace')!,
    xWorkspace: document.querySelector<HTMLElement>('#x-queue-workspace')!,
    xDevice: document.querySelector<HTMLSelectElement>('#x-queue-device')!,
    xForm: document.querySelector<HTMLFormElement>('#x-queue-form')!,
    xText: document.querySelector<HTMLTextAreaElement>('#x-queue-text')!,
    xAddResult: document.querySelector<HTMLElement>('#x-queue-add-result')!,
    xSubmit: document.querySelector<HTMLButtonElement>('#x-queue-submit')!,
    xAuto: document.querySelector<HTMLInputElement>('#x-queue-auto')!,
    xFrequency: document.querySelector<HTMLSelectElement>('#x-queue-frequency')!,
    xCheckNow: document.querySelector<HTMLButtonElement>('#x-queue-check-now')!,
    xRefresh: document.querySelector<HTMLButtonElement>('#x-queue-refresh')!,
    xStatus: document.querySelector<HTMLElement>('#x-queue-status')!,
    xList: document.querySelector<HTMLElement>('#x-queue-list')!,
    device: document.querySelector<HTMLSelectElement>('#pipeline-device')!,
    fleet: document.querySelector<HTMLInputElement>('#pipeline-fleet')!,
    fleetHint: document.querySelector<HTMLElement>('#pipeline-fleet-hint')!,
    form: document.querySelector<HTMLFormElement>('#pipeline-form')!,
    video: document.querySelector<HTMLInputElement>('#pipeline-video')!,
    caption: document.querySelector<HTMLTextAreaElement>('#pipeline-caption')!,
    addResult: document.querySelector<HTMLElement>('#pipeline-add-result')!,
    submit: document.querySelector<HTMLButtonElement>('#pipeline-submit')!,
    auto: document.querySelector<HTMLInputElement>('#pipeline-auto')!,
    frequency: document.querySelector<HTMLSelectElement>('#pipeline-frequency')!,
    checkNow: document.querySelector<HTMLButtonElement>('#pipeline-check-now')!,
    refresh: document.querySelector<HTMLButtonElement>('#pipeline-refresh')!,
    status: document.querySelector<HTMLElement>('#pipeline-status')!,
    list: document.querySelector<HTMLElement>('#pipeline-list')!,
};

let devicesCache: DeviceRow[] = [];
let fleetPreview: FleetPreviewRow[] = [];

function errorMessage(error: unknown): string {
    return error instanceof Error ? error.message : String(error);
}

async function jsonRequest(url: string, init?: RequestInit): Promise<unknown> {
    const response = await fetch(url, init);
    const body = await response.json().catch(() => ({})) as { error?: string };
    if (!response.ok) throw new Error(body.error || `Request failed (${response.status})`);
    return body;
}

function selectedUdid(): string {
    if (elements.fleet.checked) {
        return devicesCache.find((device) => !device.disabled)?.udid
            ?? elements.device.value
            ?? '';
    }
    return elements.device.value;
}

function updateFleetHint(): void {
    const on = elements.fleet.checked;
    elements.device.disabled = on;
    elements.submit.textContent = on ? 'Add to all device queues' : 'Add to queue';
    elements.checkNow.disabled = on;
    if (!on) {
        elements.fleetHint.hidden = true;
        elements.fleetHint.textContent = '';
        return;
    }
    const rows = fleetPreview.length
        ? fleetPreview
        : devicesCache.filter((device) => !device.disabled).map((device, index) => ({
            udid: device.udid,
            name: device.name,
            farmIndex: index + 1,
            staggerMinutes: index * 5,
            order: index + 1,
        }));
    elements.fleetHint.hidden = false;
    elements.fleetHint.textContent = rows.length
        ? `错开：${rows.map((row) => `${row.name} +${row.staggerMinutes} 分钟`).join(' · ')}`
        : '没有可一起跑的在线设备。';
}

function selectTemplate(id: string, options: { refresh?: boolean } = {}): void {
    for (const button of elements.templates) {
        const active = button.dataset.template === id;
        button.setAttribute('aria-pressed', String(active));
        button.classList.toggle('is-active', active);
    }
    elements.workspace.hidden = id !== 'pipeline';
    elements.xWorkspace.hidden = id !== 'x-queue';
    if (id === 'pipeline' || id === 'x-queue') {
        const next = new URL(location.href);
        next.searchParams.set('template', id);
        history.replaceState(null, '', next);
    }
    if (id === 'pipeline' && options.refresh !== false) void refreshPipeline();
    if (id === 'x-queue' && options.refresh !== false) void refreshXQueue();
}

async function loadDevices(): Promise<void> {
    devicesCache = (await jsonRequest('/api/devices') as DeviceRow[]).filter((entry) => !entry.disabled);
    const preferred = params.get('device') ?? '';
    elements.device.innerHTML = '<option value="">选一台 iPhone…</option>';
    elements.xDevice.innerHTML = '<option value="">选一台 iPhone…</option>';
    for (const device of devicesCache) {
        elements.device.add(new Option(device.name, device.udid));
        elements.xDevice.add(new Option(device.name, device.udid));
    }
    if (preferred && [...elements.device.options].some((option) => option.value === preferred)) {
        elements.device.value = preferred;
        elements.xDevice.value = preferred;
    } else if (devicesCache[0]) {
        elements.device.value = devicesCache[0].udid;
        elements.xDevice.value = devicesCache[0].udid;
    }
    updateFleetHint();
}

function statusLabel(status: string): string {
    if (status === 'ready') return 'Ready';
    if (status === 'publishing') return 'Publishing';
    if (status === 'published') return 'Published';
    if (status === 'failed') return 'Failed';
    return status;
}

function escapeHtml(value: string): string {
    return value.replace(/[&<>"']/g, (character) => ({
        '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
    }[character] ?? character));
}

function renderItems(items: PipelineItem[], udid: string): void {
    elements.list.classList.remove('loading-card');
    elements.list.innerHTML = '';
    if (items.length === 0) {
        const empty = document.createElement('p');
        empty.className = 'empty-state-inline';
        empty.textContent = '队列是空的。下次检查会跳过 TikTok，不会随便发。';
        elements.list.append(empty);
        return;
    }
    for (const item of items) {
        const row = document.createElement('article');
        row.className = 'pipeline-item';
        const title = item.caption?.trim() || '(no caption)';
        const media = item.assetName ?? 'Published media removed';
        row.innerHTML = `
            <div>
                <strong>${escapeHtml(title)}</strong>
                <div class="run-meta">${escapeHtml(media)} · ${escapeHtml(statusLabel(item.status))} · ${new Date(item.createdAt).toLocaleString()}</div>
                ${item.error ? `<div class="run-error">${escapeHtml(item.error)}</div>` : ''}
            </div>
        `;
        if (item.status === 'ready' || item.status === 'failed') {
            const remove = document.createElement('button');
            remove.type = 'button';
            remove.className = 'button secondary';
            remove.textContent = '移除';
            remove.addEventListener('click', async () => {
                try {
                    await jsonRequest(`/api/devices/${encodeURIComponent(udid)}/tiktok/pipeline/items/${encodeURIComponent(item.id)}`, {
                        method: 'DELETE',
                    });
                    await refreshPipeline();
                } catch (error) {
                    elements.status.textContent = errorMessage(error);
                }
            });
            row.append(remove);
        }
        elements.list.append(row);
    }
}

async function refreshPipeline(): Promise<void> {
    const udid = selectedUdid();
    if (!udid) {
        elements.list.classList.remove('loading-card');
        elements.list.textContent = '先选一台设备…';
        elements.auto.checked = false;
        elements.status.textContent = '';
        return;
    }
    elements.list.classList.add('loading-card');
    elements.list.innerHTML = '<span class="spinner" aria-hidden="true"></span>正在读取队列…';
    try {
        if (elements.fleet.checked) {
            const states = await Promise.all(devicesCache.map(async (device) => {
                const state = await jsonRequest(`/api/devices/${encodeURIComponent(device.udid)}/tiktok/pipeline`) as PipelineState;
                return { device, state };
            }));
            const anchor = states[0]?.state;
            if (anchor?.fleetPreview) fleetPreview = anchor.fleetPreview;
            elements.auto.checked = states.every(({ state }) => state.enabled);
            if (anchor?.frequency) elements.frequency.value = anchor.frequency;
            elements.fleet.checked = true;
            updateFleetHint();
            const ready = states.reduce((sum, row) => sum + row.state.items.filter((item) => item.status === 'ready').length, 0);
            elements.status.textContent = elements.auto.checked
                ? `Fleet auto on · ${anchor?.frequencyLabel ?? 'cadence'} · ${ready} ready across ${states.length} phones`
                : `Fleet auto off · ${ready} ready across ${states.length} phones`;
            elements.list.classList.remove('loading-card');
            elements.list.innerHTML = '';
            for (const { device, state } of states) {
                const heading = document.createElement('h4');
                heading.className = 'pipeline-queue-heading';
                const stagger = state.staggerMinutes ?? 0;
                heading.textContent = `${device.name} · +${stagger}m · ${state.items.filter((i) => i.status === 'ready').length} ready`;
                elements.list.append(heading);
                renderItems(state.items, device.udid);
            }
            return;
        }

        const state = await jsonRequest(`/api/devices/${encodeURIComponent(udid)}/tiktok/pipeline`) as PipelineState;
        if (state.fleetPreview) fleetPreview = state.fleetPreview;
        elements.auto.checked = state.enabled;
        elements.fleet.checked = state.fleet === true;
        if (state.frequency) elements.frequency.value = state.frequency;
        updateFleetHint();
        const label = state.frequencyLabel
            ?? state.checkTimes.map((entry) => entry.label ?? entry.localTime).filter(Boolean).join(', ');
        const stagger = state.staggerMinutes ? ` · stagger +${state.staggerMinutes}m` : '';
        elements.status.textContent = state.enabled
            ? `Auto on · ${label}${stagger}`
            : `Auto off · ${label || 'production'}${stagger} — enable auto or use Check now.`;
        renderItems(state.items, udid);
        const next = new URL(location.href);
        next.searchParams.set('template', 'pipeline');
        next.searchParams.set('device', udid);
        history.replaceState(null, '', next);
    } catch (error) {
        elements.list.classList.remove('loading-card');
        elements.list.textContent = errorMessage(error);
    }
}

async function saveAutoSettings(enabled: boolean): Promise<void> {
    const udid = selectedUdid();
    if (!udid) throw new Error('Select a device first.');
    await jsonRequest(`/api/devices/${encodeURIComponent(udid)}/tiktok/pipeline/auto`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
            enabled,
            frequency: elements.frequency.value,
            fleet: elements.fleet.checked,
        }),
    });
}

function xStatusLabel(status: string): string {
    if (status === 'ready') return '待发送';
    if (status === 'publishing') return '发送中';
    if (status === 'published') return '已发布';
    if (status === 'failed') return '失败';
    return status;
}

function previewXText(text: string): string {
    const flat = text.replace(/\s+/g, ' ').trim();
    return flat.length > 140 ? `${flat.slice(0, 140)}…` : flat;
}

function renderXItems(items: XQueueItem[], udid: string): void {
    elements.xList.classList.remove('loading-card');
    elements.xList.innerHTML = '';
    if (items.length === 0) {
        const empty = document.createElement('p');
        empty.className = 'empty-state-inline';
        empty.textContent = '队列是空的。下次检查会跳过 X，不会随便发。';
        elements.xList.append(empty);
        return;
    }
    for (const item of items) {
        const row = document.createElement('article');
        row.className = 'pipeline-item';
        const title = document.createElement('strong');
        title.textContent = previewXText(item.text);
        const meta = document.createElement('div');
        meta.className = 'run-meta';
        const when = item.publishedAt ?? item.createdAt;
        meta.textContent = `${xStatusLabel(item.status)} · ${new Date(when).toLocaleString()}`;
        const main = document.createElement('div');
        main.append(title, meta);
        if (item.error) {
            const error = document.createElement('div');
            error.className = 'run-error';
            error.textContent = item.error;
            main.append(error);
        }
        row.append(main);
        if (item.status === 'ready' || item.status === 'failed') {
            const remove = document.createElement('button');
            remove.type = 'button';
            remove.className = 'button secondary';
            remove.textContent = '移除';
            remove.addEventListener('click', async () => {
                try {
                    await jsonRequest(`/plugins/local.x/devices/${encodeURIComponent(udid)}/queue/items/${encodeURIComponent(item.id)}`, {
                        method: 'DELETE',
                    });
                    await refreshXQueue();
                } catch (error) {
                    elements.xStatus.textContent = errorMessage(error);
                }
            });
            row.append(remove);
        }
        elements.xList.append(row);
    }
}

async function refreshXQueue(): Promise<void> {
    const udid = elements.xDevice.value;
    if (!udid) {
        elements.xList.classList.remove('loading-card');
        elements.xList.textContent = '先选一台设备…';
        elements.xAuto.checked = false;
        elements.xStatus.textContent = '';
        return;
    }
    elements.xList.classList.add('loading-card');
    elements.xList.innerHTML = '<span class="spinner" aria-hidden="true"></span>正在读取队列…';
    try {
        const state = await jsonRequest(`/plugins/local.x/devices/${encodeURIComponent(udid)}/queue`) as XQueueState;
        elements.xAuto.checked = state.enabled === true;
        if (state.frequency) elements.xFrequency.value = state.frequency;
        const ready = state.items.filter((item) => item.status === 'ready').length;
        const bits = [
            state.enabled ? `自动检查已开启 · ${state.frequencyLabel}` : `自动检查已关闭 · ${state.frequencyLabel}`,
            `${ready} 条待发送`,
        ];
        if (!state.saved) bits.push('还没有保存 X 配置，先回设备面板保存');
        elements.xStatus.textContent = bits.join(' · ');
        renderXItems(state.items, udid);
        const next = new URL(location.href);
        next.searchParams.set('template', 'x-queue');
        next.searchParams.set('device', udid);
        history.replaceState(null, '', next);
    } catch (error) {
        elements.xList.classList.remove('loading-card');
        elements.xList.textContent = errorMessage(error);
    }
}

async function saveXAuto(enabled: boolean): Promise<void> {
    const udid = elements.xDevice.value;
    if (!udid) throw new Error('先选一台设备。');
    await jsonRequest(`/plugins/local.x/devices/${encodeURIComponent(udid)}/queue/auto`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ enabled, frequency: elements.xFrequency.value }),
    });
}

for (const button of elements.templates) {
    button.addEventListener('click', () => selectTemplate(button.dataset.template ?? 'pipeline'));
}

elements.device.addEventListener('change', () => void refreshPipeline());
elements.fleet.addEventListener('change', () => {
    updateFleetHint();
    void refreshPipeline();
});
elements.refresh.addEventListener('click', () => void refreshPipeline());

elements.form.addEventListener('submit', async (event) => {
    event.preventDefault();
    const udid = selectedUdid();
    if (!udid) { elements.addResult.textContent = '先选一台设备。'; return; }
    const file = elements.video.files?.[0];
    if (!file) { elements.addResult.textContent = '先选一个视频。'; return; }
    const caption = elements.caption.value.trim();
    if (!caption) { elements.addResult.textContent = '先写标题或文案。'; return; }
    const form = new FormData();
    form.append('media', file, file.name);
    form.append('caption', caption);
    if (elements.fleet.checked) form.append('fleet', 'true');
    elements.addResult.textContent = elements.fleet.checked ? 'Uploading to all devices…' : 'Uploading…';
    try {
        await jsonRequest(`/api/devices/${encodeURIComponent(udid)}/tiktok/pipeline/items`, { method: 'POST', body: form });
        elements.video.value = '';
        elements.caption.value = '';
        elements.addResult.textContent = elements.fleet.checked ? 'Added to every device queue.' : 'Added to queue.';
        await refreshPipeline();
    } catch (error) {
        elements.addResult.textContent = errorMessage(error);
    }
});

elements.auto.addEventListener('change', async () => {
    const previous = !elements.auto.checked;
    if (!selectedUdid()) {
        elements.auto.checked = false;
        elements.status.textContent = '先选一台设备。';
        return;
    }
    elements.status.textContent = '正在保存…';
    try {
        await saveAutoSettings(elements.auto.checked);
        await refreshPipeline();
    } catch (error) {
        elements.auto.checked = previous;
        elements.status.textContent = errorMessage(error);
    }
});

elements.frequency.addEventListener('change', async () => {
    if (!selectedUdid()) {
        elements.status.textContent = '先选一台设备。';
        return;
    }
    elements.status.textContent = '正在更新频率…';
    try {
        await saveAutoSettings(elements.auto.checked);
        await refreshPipeline();
    } catch (error) {
        elements.status.textContent = errorMessage(error);
        await refreshPipeline().catch(() => undefined);
    }
});

elements.checkNow.addEventListener('click', async () => {
    const udid = selectedUdid();
    if (!udid || elements.fleet.checked) {
        elements.status.textContent = elements.fleet.checked
            ? 'Check now is per-device — uncheck fleet or open a single phone.'
            : 'Select a device first.';
        return;
    }
    elements.status.textContent = '正在把检查放进队列…';
    try {
        await jsonRequest(`/api/devices/${encodeURIComponent(udid)}/tiktok/pipeline/check-now`, { method: 'POST' });
        elements.status.textContent = '检查已排队。队列空了就跳过 TikTok。';
        await refreshPipeline();
    } catch (error) {
        elements.status.textContent = errorMessage(error);
    }
});

elements.xDevice.addEventListener('change', () => void refreshXQueue());
elements.xRefresh.addEventListener('click', () => void refreshXQueue());

elements.xForm.addEventListener('submit', async (event) => {
    event.preventDefault();
    const udid = elements.xDevice.value;
    if (!udid) { elements.xAddResult.textContent = '先选一台设备。'; return; }
    const textValue = elements.xText.value;
    if (!textValue.trim()) { elements.xAddResult.textContent = '先写文案。'; return; }
    elements.xAddResult.textContent = '正在加入队列…';
    try {
        await jsonRequest(`/plugins/local.x/devices/${encodeURIComponent(udid)}/queue/items`, {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ text: textValue }),
        });
        elements.xText.value = '';
        elements.xAddResult.textContent = '已加入队列。';
        await refreshXQueue();
    } catch (error) {
        elements.xAddResult.textContent = errorMessage(error);
    }
});

elements.xAuto.addEventListener('change', async () => {
    const previous = !elements.xAuto.checked;
    if (!elements.xDevice.value) {
        elements.xAuto.checked = false;
        elements.xStatus.textContent = '先选一台设备。';
        return;
    }
    elements.xStatus.textContent = '正在保存…';
    try {
        await saveXAuto(elements.xAuto.checked);
        await refreshXQueue();
    } catch (error) {
        elements.xAuto.checked = previous;
        elements.xStatus.textContent = errorMessage(error);
    }
});

elements.xFrequency.addEventListener('change', async () => {
    if (!elements.xDevice.value) {
        elements.xStatus.textContent = '先选一台设备。';
        return;
    }
    elements.xStatus.textContent = '正在更新频率…';
    try {
        await saveXAuto(elements.xAuto.checked);
        await refreshXQueue();
    } catch (error) {
        elements.xStatus.textContent = errorMessage(error);
        await refreshXQueue().catch(() => undefined);
    }
});

elements.xCheckNow.addEventListener('click', async () => {
    const udid = elements.xDevice.value;
    if (!udid) {
        elements.xStatus.textContent = '先选一台设备。';
        return;
    }
    elements.xStatus.textContent = '正在把检查放进队列…';
    try {
        await jsonRequest(`/plugins/local.x/devices/${encodeURIComponent(udid)}/queue/check-now`, { method: 'POST' });
        elements.xStatus.textContent = '检查已排队。队列空了就跳过 X。';
        await refreshXQueue();
    } catch (error) {
        elements.xStatus.textContent = errorMessage(error);
    }
});

void FLEET_VALUE;
const initialTemplate = params.get('template');
selectTemplate(
    initialTemplate === 'pipeline' || initialTemplate === 'x-queue'
        ? initialTemplate
        : (params.has('device') ? 'pipeline' : ''),
    { refresh: false },
);
void loadDevices().then(() => {
    if (!elements.workspace.hidden) return refreshPipeline();
    if (!elements.xWorkspace.hidden) return refreshXQueue();
    return undefined;
}).catch((error) => {
    elements.status.textContent = errorMessage(error);
    elements.xStatus.textContent = errorMessage(error);
});
