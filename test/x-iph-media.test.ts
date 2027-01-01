import assert from 'node:assert/strict';
import { test, type TestContext } from 'node:test';
import { createHash } from 'node:crypto';
import { link, mkdir, mkdtemp, open, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import sharp from 'sharp';
import { decodeIph, IphClient, type IphElement, type IphReply } from '../src/x/device/iph-client.js';
import { attachmentNodes, readMedia, verifyAttachment } from '../src/x/device/iph-media.js';
import { publish } from '../src/x/device/iph-publish.js';
import { runFlow, sent } from '../src/x/device/iph-flow.js';
import { runPageCommand } from '../src/x/device/iph-dispatch.js';
import { PageSession, type Phone, type View } from '../src/x/device/iph-screen.js';
import { parsePageCommand } from '../src/x/page-command.js';

const SCREEN = { width: 393, height: 852 };
const APP_PID = 44;
const ACTOR = 'self';
const FRAME = { x: 70, y: 300, w: 256, h: 192 };
const ROW_FRAME = { x: 0, y: 250, w: 393, h: 320 };
const sha256 = (data: Buffer) => createHash('sha256').update(data).digest('hex');
const idAt = (time: number) => String((BigInt(time) - 1288834974657n) << 22n);

async function tempDir(t: TestContext, prefix = 'x-iph-media-') {
    const dir = await mkdtemp(join(tmpdir(), prefix));
    t.after(() => rm(dir, { recursive: true, force: true }));
    return dir;
}

async function withEnv<T>(key: string, value: string | undefined, fn: () => Promise<T>): Promise<T> {
    const previous = process.env[key];
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
    try {
        return await fn();
    } finally {
        if (previous === undefined) delete process.env[key];
        else process.env[key] = previous;
    }
}

async function withPathPrefix<T>(prefix: string, fn: () => Promise<T>): Promise<T> {
    return withEnv('PATH', `${prefix}:${process.env.PATH ?? ''}`, fn);
}

/** Deterministic high-contrast RGB pixels; never a real photo. */
function patternPixels(width: number, height: number, seed: number) {
    const data = Buffer.alloc(width * height * 3);
    const colors = [[255, 0, 0], [0, 255, 0], [0, 0, 255], [255, 255, 255], [0, 0, 0], [255, 255, 0]];
    for (let y = 0; y < height; y++) {
        for (let x = 0; x < width; x++) {
            const bx = Math.floor(x / Math.max(1, Math.floor(width / 4)));
            const by = Math.floor(y / Math.max(1, Math.floor(height / 4)));
            const color = colors[(bx + by * 4 + seed) % colors.length]!;
            const i = (y * width + x) * 3;
            data[i] = color[0]!;
            data[i + 1] = color[1]!;
            data[i + 2] = color[2]!;
        }
    }
    return data;
}

async function patternPng(width: number, height: number, seed = 0) {
    return sharp(patternPixels(width, height, seed), { raw: { width, height, channels: 3 } }).png().toBuffer();
}

async function screenshotWith(frame: { x: number; y: number; w: number; h: number }, preview: Buffer, screen = SCREEN) {
    const base = await sharp({ create: { width: screen.width, height: screen.height, channels: 3, background: { r: 255, g: 255, b: 255 } } }).png().toBuffer();
    const patch = await sharp(preview).resize(frame.w, frame.h, { fit: 'cover' }).png().toBuffer();
    return sharp(base).composite([{ input: patch, left: frame.x, top: frame.y }]).png().toBuffer();
}

async function fakeIph(t: TestContext) {
    const dir = await tempDir(t, 'x-iph-media-iph-');
    const bin = join(dir, 'iph');
    await writeFile(bin, `#!/usr/bin/env node
const fs = require('node:fs');
const path = require('node:path');
fs.appendFileSync(path.join(__dirname, 'calls'), JSON.stringify(process.argv.slice(2)) + '\\n');
const code = Number(fs.readFileSync(path.join(__dirname, 'code'), 'utf8'));
process.stdout.write(fs.readFileSync(path.join(__dirname, 'reply')));
process.exit(code);
`, { mode: 0o700 });
    await writeFile(join(dir, 'code'), '0');
    const respond = async (value: object, exit = 0) => {
        await writeFile(join(dir, 'reply'), JSON.stringify(value));
        await writeFile(join(dir, 'code'), String(exit));
    };
    const calls = async (): Promise<string[][]> => {
        try {
            const text = await readFile(join(dir, 'calls'), 'utf8');
            return text.trim().split('\n').filter(Boolean).map(line => JSON.parse(line) as string[]);
        } catch (error) {
            if ((error as NodeJS.ErrnoException).code === 'ENOENT') return [];
            throw error;
        }
    };
    return { dir, bin, respond, calls };
}

test('media dispatch refuses an older binary before any device or editor input', async t => {
    const fake = await fakeIph(t);
    await fake.respond({}, 2);
    const signal = new AbortController().signal;
    const payload = parsePageCommand({ action: 'publish', source: 'home', configRevision: 1, mediaPath: '/test.png',
        mediaType: 'image', mediaSha256: 'a'.repeat(64), text: 'draft' });
    const result = await withEnv('IPH_BIN', fake.bin, () => runPageCommand('test-device', payload, {
        signal, expectedHandle: 'self', appVersion: '12.46', beforeSubmit: async () => { assert.fail('intent gate must not be entered'); },
    }));
    assert.equal(result.outcome, 'not_sent');
    assert.match(result.reason, /未打开编辑器/);
    assert.deepEqual(await fake.calls(), [['paste-media', '--help']]);
    await writeFile(join(fake.dir, 'code'), '0');
    await writeFile(join(fake.dir, 'reply'), 'Usage: iph paste-media [OPTIONS] --kind <KIND> --sha256 <SHA256> --pid <PID> <PATH>\n');
    assert.equal(await new IphClient(fake.bin, 'test-device', signal).supportsMediaPaste(), true);
});

async function fakeFfmpeg(t: TestContext, frame: Buffer) {
    const dir = await tempDir(t, 'x-iph-media-ffmpeg-');
    const binDir = join(dir, 'bin');
    await mkdir(binDir);
    const bin = join(binDir, 'ffmpeg');
    await writeFile(join(binDir, 'frame.png'), frame);
    await writeFile(bin, `#!/usr/bin/env node
const fs = require('node:fs');
const path = require('node:path');
const chunks = [];
process.stdin.on('data', chunk => chunks.push(chunk));
process.stdin.on('end', () => {
  fs.writeFileSync(path.join(__dirname, 'argv.json'), JSON.stringify(process.argv.slice(2)));
  fs.writeFileSync(path.join(__dirname, 'stdin.bin'), Buffer.concat(chunks));
  if (fs.existsSync(path.join(__dirname, 'fail'))) {
    process.stderr.write('synthetic failure\\n');
    process.exit(1);
  }
  process.stdout.write(fs.readFileSync(path.join(__dirname, 'frame.png')));
});
`, { mode: 0o700 });
    return {
        dir,
        binDir,
        setFail: async (fail: boolean) => {
            if (fail) await writeFile(join(binDir, 'fail'), '1');
            else await rm(join(binDir, 'fail'), { force: true });
        },
        argv: async () => JSON.parse(await readFile(join(binDir, 'argv.json'), 'utf8')) as string[],
        stdin: async () => readFile(join(binDir, 'stdin.bin')),
    };
}

function mp4Bytes(payload = Buffer.from('synthetic-video-payload')) {
    const ftyp = Buffer.alloc(16);
    ftyp.writeUInt32BE(16, 0);
    ftyp.write('ftyp', 4, 'ascii');
    ftyp.write('isom', 8, 'ascii');
    ftyp.writeUInt32BE(0, 12);
    return Buffer.concat([ftyp, payload]);
}

function padMp4(base: Buffer, targetSize: number) {
    assert.ok(targetSize >= base.length + 8, 'target must have room for a free box');
    const extra = targetSize - base.length;
    const box = Buffer.alloc(extra);
    box.writeUInt32BE(extra, 0);
    box.write('free', 4, 'ascii');
    return Buffer.concat([base, box]);
}

const okReply = (): IphReply => ({ ok: true, outcome: 'done', sent: true, elements: [], errorCode: '', errorMessage: '' });

test('paste-media 客户端：精确参数、单次调用和完整成功回执', async t => {
    const fake = await fakeIph(t);
    const client = new IphClient(fake.bin, 'phone');
    const imageSha = 'a'.repeat(64);
    const videoSha = 'b'.repeat(64);
    const imagePath = '/tmp/media root/动态 image.png';
    await fake.respond({
        ok: true, outcome: 'done', sent: true, kind: 'image', sha256: imageSha, pid: APP_PID, clipboard_restored: true,
    });
    const image = await client.pasteMedia(imagePath, 'image', imageSha, APP_PID);
    assert.equal(image.ok, true);
    assert.equal(image.outcome, 'done');
    assert.equal(image.sent, true);
    assert.equal(image.pid, APP_PID);
    assert.equal(image.mediaKind, 'image');
    assert.equal(image.mediaSha256, imageSha);
    assert.equal(image.clipboardRestored, true);
    assert.equal(sent(image), true);

    await fake.respond({
        ok: true, outcome: 'done', sent: true, kind: 'video', sha256: videoSha, pid: 99, clipboard_restored: true,
    });
    const video = await client.pasteMedia('/tmp/video.mp4', 'video', videoSha, 99);
    assert.equal(video.ok, true);
    assert.equal(video.mediaKind, 'video');
    assert.equal(video.mediaSha256, videoSha);
    assert.equal(video.pid, 99);
    assert.equal(sent(video), true);

    assert.deepEqual(await fake.calls(), [
        ['--udid', 'phone', 'paste-media', '--kind', 'image', '--pid', String(APP_PID), '--sha256', imageSha, '--', imagePath],
        ['--udid', 'phone', 'paste-media', '--kind', 'video', '--pid', '99', '--sha256', videoSha, '--', '/tmp/video.mp4'],
    ]);

    // A non-zero exit is never a success receipt, even with ok/done in JSON.
    await fake.respond({
        ok: true, outcome: 'done', sent: true, kind: 'image', sha256: imageSha, pid: APP_PID, clipboard_restored: true,
    }, 2);
    const wrongExit = await client.pasteMedia(imagePath, 'image', imageSha, APP_PID);
    assert.equal(wrongExit.ok, false);
    assert.equal(sent(wrongExit), false);
    assert.equal(decodeIph(JSON.stringify({ ok: true, outcome: 'done', sent: true }), 3).ok, false);
});

test('paste-media 客户端：非法参数在调用 iph 之前拒绝', async t => {
    const fake = await fakeIph(t);
    const client = new IphClient(fake.bin, 'phone');
    const validSha = 'a'.repeat(64);
    const bad: Array<[string, 'image' | 'video', string, number]> = [
        ['relative.png', 'image', validSha, 42],
        ['', 'image', validSha, 42],
        ['/tmp/a\nb.png', 'image', validSha, 42],
        ['/tmp/a\0b.png', 'image', validSha, 42],
        ['/tmp/a.png', 'image', 'A'.repeat(64), 42],
        ['/tmp/a.png', 'image', 'a'.repeat(63), 42],
        ['/tmp/a.png', 'image', 'g'.repeat(64), 42],
        ['/tmp/a.png', 'image', validSha, 0],
        ['/tmp/a.png', 'image', validSha, -1],
        ['/tmp/a.png', 'image', validSha, 1.5],
        ['/tmp/a.png', 'image', validSha, Number.NaN],
        ['/tmp/a.png', 'audio' as 'image', validSha, 42],
    ];
    for (const [path, kind, digest, pid] of bad) {
        await assert.rejects(() => client.pasteMedia(path, kind, digest, pid), /无效的媒体输入请求/);
    }
    assert.deepEqual(await fake.calls(), []);
});

test('paste-media 客户端：CLI 的 not_sent/unknown 拒绝原样传递且不重试', async t => {
    const fake = await fakeIph(t);
    const client = new IphClient(fake.bin, 'phone');
    const digest = 'c'.repeat(64);
    const path = '/tmp/media/photo.png';
    const cases = [
        {
            reply: { ok: false, outcome: 'not_sent', sent: false, error: { code: 'invalid_png', message: 'bad png' } },
            exit: 1, outcome: 'not_sent', errorCode: 'invalid_png', sent: false, restored: undefined,
        },
        {
            reply: { ok: false, outcome: 'not_sent', sent: false, error: { code: 'sha256_mismatch', message: 'changed' } },
            exit: 1, outcome: 'not_sent', errorCode: 'sha256_mismatch', sent: false, restored: undefined,
        },
        {
            reply: { ok: false, outcome: 'unknown', sent: null, clipboard_restored: true, error: { code: 'input_unconfirmed', message: 'may have sent' } },
            exit: 2, outcome: 'unknown', errorCode: 'input_unconfirmed', sent: null, restored: true,
        },
        {
            reply: { ok: false, outcome: 'unknown', sent: true, clipboard_restored: false, error: { code: 'clipboard_restore_unconfirmed', message: 'sent' } },
            exit: 2, outcome: 'unknown', errorCode: 'clipboard_restore_unconfirmed', sent: true, restored: false,
        },
        {
            reply: { ok: false, outcome: 'unknown', sent: true, clipboard_restored: true, error: { code: 'keyboard_cleanup_failed', message: 'cleanup' } },
            exit: 2, outcome: 'unknown', errorCode: 'keyboard_cleanup_failed', sent: true, restored: true,
        },
    ] as const;
    for (const item of cases) {
        await fake.respond(item.reply, item.exit);
        const before = (await fake.calls()).length;
        const result = await client.pasteMedia(path, 'image', digest, APP_PID);
        assert.equal(result.ok, false);
        assert.equal(result.outcome, item.outcome);
        assert.equal(result.errorCode, item.errorCode);
        assert.equal(result.sent, item.sent);
        assert.equal(result.clipboardRestored, item.restored);
        assert.equal(sent(result), false);
        assert.equal((await fake.calls()).length, before + 1, 'rejection must invoke iph once and never retry');
    }
});

test('paste-media 客户端：成功回执缺字段、错值或缺少 sent 都转为 unknown', async t => {
    const fake = await fakeIph(t);
    const client = new IphClient(fake.bin, 'phone');
    const digest = 'd'.repeat(64);
    const path = '/tmp/media/photo.png';
    const full = {
        ok: true, outcome: 'done', sent: true, kind: 'image', sha256: digest, pid: APP_PID, clipboard_restored: true,
    };
    const mismatched: Array<[string, object, string]> = [
        ['wrong pid', { ...full, pid: APP_PID + 1 }, 'media_unconfirmed'],
        ['wrong kind', { ...full, kind: 'video' }, 'media_unconfirmed'],
        ['wrong digest', { ...full, sha256: 'e'.repeat(64) }, 'media_unconfirmed'],
        ['clipboard not restored', { ...full, clipboard_restored: false }, 'media_unconfirmed'],
        ['missing clipboard field', (() => { const { clipboard_restored: _, ...rest } = full; return rest; })(), 'media_unconfirmed'],
        ['missing sent receipt', (() => { const { sent: _, ...rest } = full; return rest; })(), 'input_unconfirmed'],
        ['sent false', { ...full, sent: false }, 'input_unconfirmed'],
    ];
    for (const [name, reply, code] of mismatched) {
        await fake.respond(reply);
        const before = (await fake.calls()).length;
        const result = await client.pasteMedia(path, 'image', digest, APP_PID);
        assert.equal(result.ok, false, name);
        assert.equal(result.outcome, 'unknown', name);
        assert.equal(result.errorCode, code, name);
        assert.equal(sent(result), false, name);
        assert.equal((await fake.calls()).length, before + 1, `${name}: must not retry`);
    }
});

test('readMedia：动态 PNG 通过摘要/目录/独立普通文件校验，非法输入在预览前拒绝', async t => {
    const root = await tempDir(t);
    const other = await tempDir(t, 'x-iph-media-other-');
    const png = await patternPng(128, 96, 1);
    const path = join(root, 'image.png');
    await writeFile(path, png);
    const digest = sha256(png);
    const signal = new AbortController().signal;

    await withEnv('X_IPH_MEDIA_ROOT', root, async () => {
        const asset = await readMedia(path, 'image', digest, signal);
        assert.deepEqual(asset, { path, kind: 'image', sha256: digest, preview: png });
    });

    for (const [label, envRoot, target, kind, sha] of [
        ['missing root', undefined, path, 'image', digest],
        ['relative root', 'relative-root', path, 'image', digest],
        ['relative path', root, 'image.png', 'image', digest],
        ['bad digest case', root, path, 'image', 'A'.repeat(64)],
        ['bad digest length', root, path, 'image', 'a'.repeat(63)],
    ] as const) {
        await withEnv('X_IPH_MEDIA_ROOT', envRoot, async () => {
            await assert.rejects(() => readMedia(target, kind, sha, signal), /未指定宿主媒体目录或附件摘要/, label);
        });
    }
    await withEnv('X_IPH_MEDIA_ROOT', '/', async () => {
        await assert.rejects(() => readMedia(path, 'image', digest, signal), /附件不在指定媒体目录内/);
    });
    await withEnv('X_IPH_MEDIA_ROOT', root, async () => {
        const outside = join(other, 'outside.png');
        await writeFile(outside, png);
        await assert.rejects(() => readMedia(outside, 'image', digest, signal), /附件不在指定媒体目录内/);
        const dotdot = join(root, '..', other.split('/').pop()!, 'outside.png');
        await assert.rejects(() => readMedia(dotdot, 'image', digest, signal), /附件不在指定媒体目录内/);

        const linked = join(root, 'link.png');
        await symlink(path, linked);
        await assert.rejects(() => readMedia(linked, 'image', digest, signal));

        const hardSource = join(root, 'hard-source.png');
        await writeFile(hardSource, png);
        const hard = join(root, 'hard.png');
        await link(hardSource, hard);
        await assert.rejects(() => readMedia(hard, 'image', digest, signal), /独立普通文件/);

        const small = join(root, 'small.png');
        await writeFile(small, png.subarray(0, 16));
        await assert.rejects(() => readMedia(small, 'image', sha256(png.subarray(0, 16)), signal), /独立普通文件/);

        const directory = join(root, 'folder');
        await mkdir(directory);
        await assert.rejects(() => readMedia(directory, 'image', digest, signal));

        await assert.rejects(() => readMedia(path, 'image', 'f'.repeat(64), signal), /附件内容已变化/);

        const ftyp = mp4Bytes();
        const ftypPath = join(root, 'fake.mp4');
        await writeFile(ftypPath, ftyp);
        await assert.rejects(() => readMedia(ftypPath, 'image', sha256(ftyp), signal), /附件类型必须是 PNG 或 MP4/);
        await assert.rejects(() => readMedia(path, 'video', digest, signal), /附件类型必须是 PNG 或 MP4/);

        const alpha = await sharp({ create: { width: 96, height: 96, channels: 4, background: { r: 255, g: 0, b: 0, alpha: 0.5 } } }).png().toBuffer();
        const alphaPath = join(root, 'alpha.png');
        await writeFile(alphaPath, alpha);
        await assert.rejects(() => readMedia(alphaPath, 'image', sha256(alpha), signal), /无法核对多帧、透明或过小的附件预览/);

        const tiny = await patternPng(32, 32, 2);
        const tinyPath = join(root, 'tiny.png');
        await writeFile(tinyPath, tiny);
        await assert.rejects(() => readMedia(tinyPath, 'image', sha256(tiny), signal), /无法核对多帧、透明或过小的附件预览/);

        const large = Buffer.alloc(8 * 1024 * 1024 + 1, 1);
        const largePath = join(root, 'large.png');
        await writeFile(largePath, large);
        await assert.rejects(() => readMedia(largePath, 'image', sha256(large), signal), /8 MiB/);
    });
});

test('readMedia：视频只通过 stdin 交给 ffmpeg 提取首帧，失败时拒绝', async t => {
    const root = await tempDir(t);
    const frame = await patternPng(128, 96, 4);
    const ffmpeg = await fakeFfmpeg(t, frame);
    const bytes = mp4Bytes();
    const path = join(root, 'clip.mp4');
    await writeFile(path, bytes);
    const digest = sha256(bytes);
    const signal = new AbortController().signal;

    await withEnv('X_IPH_MEDIA_ROOT', root, () => withPathPrefix(ffmpeg.binDir, async () => {
        const asset = await readMedia(path, 'video', digest, signal);
        assert.deepEqual(asset, { path, kind: 'video', sha256: digest, preview: frame });
        assert.deepEqual(await ffmpeg.argv(), [
            '-nostdin', '-v', 'error', '-protocol_whitelist', 'pipe', '-f', 'mov', '-i', 'pipe:0',
            '-frames:v', '1', '-vf', 'scale=512:-2', '-f', 'image2pipe', '-vcodec', 'png', 'pipe:1',
        ]);
        assert.deepEqual(await ffmpeg.stdin(), bytes);

        await ffmpeg.setFail(true);
        await assert.rejects(() => readMedia(path, 'video', digest, signal), /无法核对视频首帧/);
    }));
});

test('readMedia：视频上限应与 CLI 的 32 MiB 一致并允许 8–32 MiB', async t => {
    const root = await tempDir(t);
    const frame = await patternPng(128, 96, 5);
    const ffmpeg = await fakeFfmpeg(t, frame);
    const base = mp4Bytes(Buffer.from('synthetic-video-payload'));
    const over8 = padMp4(base, 8 * 1024 * 1024 + 1);
    const path = join(root, 'large.mp4');
    await writeFile(path, over8);
    const digest = sha256(over8);
    const signal = new AbortController().signal;

    await withEnv('X_IPH_MEDIA_ROOT', root, () => withPathPrefix(ffmpeg.binDir, async () => {
        // Above the CLI's documented 32 MiB video limit must be rejected.
        const over32Path = join(root, 'over32.mp4');
        const handle = await open(over32Path, 'w');
        try { await handle.truncate(32 * 1024 * 1024 + 1); } finally { await handle.close(); }
        await assert.rejects(() => readMedia(over32Path, 'video', '0'.repeat(64), signal), /(?:8|32) MiB/);

        // The Rust CLI explicitly accepts MP4 up to 32 MiB (MAX_VIDEO_BYTES).
        let rejected: unknown;
        let accepted: Awaited<ReturnType<typeof readMedia>> | undefined;
        try {
            accepted = await readMedia(path, 'video', digest, signal);
        } catch (error) {
            rejected = error;
        }
        assert.equal(rejected, undefined,
            `CLI 允许 8–32 MiB 的 MP4，但 readMedia 拒绝了 ${over8.length} 字节视频：${rejected instanceof Error ? rejected.message : rejected}`);
        assert.equal(accepted?.kind, 'video');
    }));
});

function element(identifier: string, label: string, frame: { x: number; y: number; w: number; h: number }, props: Partial<IphElement> = {}): IphElement {
    return {
        id: identifier || label,
        role: 'button',
        identifier,
        label,
        value: '',
        frame,
        enabled: true,
        onScreen: true,
        selected: false,
        focused: false,
        pid: APP_PID,
        ...props,
    };
}

// Reopening the same feed after account verification must preserve the old status ID.
const OLD_HOME_ID = idAt(Date.now() - 10000);
function homeNodes() {
    return [
        element('Timelines_tab', '主页 标签', { x: 0, y: 769, w: 79, h: 49 }, { role: 'text', selected: true }),
        element('', '为你推荐', { x: 8, y: 113, w: 110, h: 44 }, { selected: true }),
        element('NavigationBarDashButton', '账号菜单', { x: 10, y: 60, w: 40, h: 40 }),
        element('FabComposeButton', '撰写帖子', { x: 320, y: 700, w: 56, h: 56 }),
        element(OLD_HOME_ID, 'User。 @other。 旧帖。', { x: 0, y: 170, w: 393, h: 120 }, { role: 'text' }),
    ];
}

function drawerNodes() {
    return [
        element('Timelines_tab', '主页 标签', { x: 0, y: 769, w: 79, h: 49 }, { role: 'text', selected: true }),
        element('TUIAvatarImageView.12', '账号菜单', { x: 16, y: 60, w: 44, h: 44 }, { value: ACTOR }),
        element('', `@${ACTOR}`, { x: 70, y: 60, w: 100, h: 44 }),
        element('ProfileHeaderFollowing', '0 正在关注', { x: 16, y: 140, w: 120, h: 30 }, { role: 'text' }),
        element('ProfileHeaderFollowers', '0 关注者', { x: 140, y: 140, w: 120, h: 30 }, { role: 'text' }),
        element('', '个人资料', { x: 16, y: 300, w: 120, h: 40 }),
    ];
}

function editorNodes(text: string, attachment?: { kind: 'image' | 'video'; frame: { x: number; y: number; w: number; h: number } }) {
    const nodes: IphElement[] = [
        element('', '取消', { x: 16, y: 64, w: 60, h: 36 }),
        element('ComposeSendTweetButton', '发布', { x: 319, y: 64, w: 58, h: 36 }, { id: 'send', enabled: !!text || !!attachment }),
        element('TUIAvatarImageView.12', `@${ACTOR}`, { x: 16, y: 120, w: 40, h: 40 }),
        element('PersistentComposeTextView', '', { x: 16, y: 200, w: 361, h: 80 }, { role: 'text_field', id: 'draft', focused: true, value: text }),
    ];
    if (attachment) nodes.push(element('ComposeMediaView', attachment.kind === 'video' ? '编辑视频' : '编辑照片', attachment.frame, { role: 'image', id: 'attachment' }));
    return nodes;
}

function profileNodes(row: { id: string; label: string; frame: { x: number; y: number; w: number; h: number }; kind?: 'image' | 'video' }) {
    const nodes: IphElement[] = [
        element('NavigationBackButton', '返回', { x: 10, y: 60, w: 40, h: 40 }, { id: 'back' }),
        element('ProfileHeaderSubtitle', `@${ACTOR}`, { x: 16, y: 120, w: 120, h: 24 }, { role: 'text' }),
        element('', '编辑个人资料', { x: 16, y: 160, w: 120, h: 36 }),
        element('', '帖子', { x: 200, y: 210, w: 80, h: 36 }, { selected: true }),
        element(row.id, row.label, row.frame, { role: 'text', id: row.id }),
    ];
    if (row.kind) nodes.push(element('ComposeMediaView', row.kind === 'video' ? '编辑视频' : '编辑照片', FRAME,
        { role: 'image', id: 'published-attachment', parent: row.id }));
    return nodes;
}

const page = (nodes: IphElement[], image: Buffer = Buffer.alloc(0)): View => ({ nodes, screen: SCREEN, image });

function replay(views: View[], pasteReply?: IphReply) {
    const taps: string[] = [];
    const types: string[] = [];
    const pastes: Array<{ path: string; kind: 'image' | 'video'; sha256: string; pid: number }> = [];
    const before: string[] = [];
    const unexpected = async () => assert.fail('意外调用');
    const phone: Phone = {
        read: unexpected,
        screenshot: unexpected,
        tap: async (selector: string) => { taps.push(selector); return okReply(); },
        type: async (text: string) => { types.push(text); return okReply(); },
        pasteMedia: async (path: string, kind: 'image' | 'video', sha256: string, pid: number) => {
            pastes.push({ path, kind, sha256, pid });
            return pasteReply ?? okReply();
        },
        custom: unexpected,
        likeRow: unexpected,
        scroll: unexpected,
        escape: unexpected,
    };
    class Replay extends PageSession {
        override async view() {
            const v = views.shift();
            assert.ok(v, '未预期的读取');
            return v;
        }
        override async wait(_ms: number) {
            this.options.signal.throwIfAborted();
        }
        override now() {
            return this.submitted ? replayNow : replayNow - 500;
        }
    }
    const replayNow = Date.now();
    const s = new Replay(phone, {
        appVersion: '12.46',
        signal: new AbortController().signal,
        expectedHandle: ACTOR,
        beforeSubmit: async readback => { before.push(readback); },
    });
    return { s, taps, types, pastes, before, views, now: replayNow };
}

test('verifyAttachment：动态截图逐像素核对、类型/归属/完整性拒绝', async () => {
    const preview = await patternPng(256, 192, 7);
    const other = await patternPng(256, 192, 8);
    const digest = sha256(preview);
    const asset = { path: '/tmp/asset.png', kind: 'image' as const, sha256: digest, preview };
    const node = (label: string, frame = FRAME, props: Partial<IphElement> = {}) =>
        element('ComposeMediaView', label, frame, { role: 'image', id: 'attachment', ...props });
    const image = await screenshotWith(FRAME, preview);
    const displayP3 = await sharp(image).withIccProfile('p3').png().toBuffer();
    assert.equal(await verifyAttachment(page([node('编辑照片')], image), asset), digest);
    assert.equal(await verifyAttachment(page([node('编辑照片')], displayP3), asset), digest);

    const videoFrame = await patternPng(256, 192, 9);
    const videoAsset = { path: '/tmp/clip.mp4', kind: 'video' as const, sha256: sha256(videoFrame), preview: videoFrame };
    assert.equal(await verifyAttachment(page([node('编辑视频')], await screenshotWith(FRAME, videoFrame)), videoAsset),
        videoAsset.sha256);

    const scaled = await screenshotWith({ x: FRAME.x * 2, y: FRAME.y * 2, w: FRAME.w * 2, h: FRAME.h * 2 }, preview,
        { width: SCREEN.width * 2, height: SCREEN.height * 2 });
    assert.equal(await verifyAttachment(page([node('编辑照片')], scaled), asset), digest);

    const otherShot = await screenshotWith(FRAME, other);
    await assert.rejects(() => verifyAttachment(page([node('编辑照片')], otherShot), asset),
        /附件预览与指定素材不符/);
    await assert.rejects(() => verifyAttachment(page([node('编辑视频')], image), asset), /附件预览类型不匹配/);
    await assert.rejects(() => verifyAttachment(page([node('编辑照片')], image), videoAsset), /附件预览类型不匹配/);

    const flat = await sharp({ create: { width: 128, height: 96, channels: 3, background: { r: 128, g: 128, b: 128 } } }).png().toBuffer();
    const flatAsset = { path: '/tmp/flat.png', kind: 'image' as const, sha256: sha256(flat), preview: flat };
    const flatShot = await screenshotWith(FRAME, flat);
    await assert.rejects(() => verifyAttachment(page([node('编辑照片')], flatShot), flatAsset),
        /附件预览与指定素材不符/);

    await assert.rejects(() => verifyAttachment(page([], image), asset), /没有唯一可归属的附件预览/);
    await assert.rejects(() => verifyAttachment(page([node('编辑照片'), node('编辑照片', { x: 70, y: 520, w: 100, h: 80 }, { id: 'second' })], image), asset),
        /没有唯一可归属的附件预览/);
    for (const frame of [{ x: 300, y: 300, w: 128, h: 128 }, { x: 70, y: 300, w: 63, h: 192 }, { x: 70, y: -1, w: 256, h: 192 }]) {
        await assert.rejects(() => verifyAttachment(page([node('编辑照片', frame)], image), asset), /附件预览不完整/);
    }

    const rowId = idAt(Date.now() - 100);
    const row = element(rowId, `Self。 @${ACTOR}。 图片。 1 分钟前。`, ROW_FRAME, { role: 'text', id: rowId });
    const owned = node('编辑照片', FRAME, { parent: rowId });
    assert.equal(await verifyAttachment(page([row, owned], image), asset, row), digest);
    const overlapping = element(idAt(Date.now() - 50), `Other。 @other。 图片。 1 分钟前。`, { x: 0, y: 250, w: 393, h: 320 }, { role: 'text' });
    await assert.rejects(() => verifyAttachment(page([row, overlapping, owned], image), asset, row), /没有唯一可归属的附件预览/);
    const wrongParentId = idAt(Date.now() - 200);
    const wrongParent = element(wrongParentId, `Other。 @other。 图片。 1 分钟前。`, { x: 0, y: 0, w: 393, h: 120 },
        { role: 'text', id: wrongParentId });
    const badOwned = node('编辑照片', FRAME, { parent: wrongParentId });
    await assert.rejects(() => verifyAttachment(page([row, wrongParent, badOwned], image), asset, row), /没有唯一可归属的附件预览/);
    const outsideRow = node('编辑照片', { x: 70, y: 700, w: 256, h: 120 });
    await assert.rejects(() => verifyAttachment(page([row, outsideRow], image), asset, row), /没有唯一可归属的附件预览/);
    assert.deepEqual(attachmentNodes(page([
        element('ComposeMediaAttachment', '', { x: 0, y: 0, w: 64, h: 64 }),
        element('StatusVideoView', '', { x: 0, y: 0, w: 64, h: 64 }),
        element('', 'Edit image', { x: 0, y: 0, w: 64, h: 64 }),
    ])).map(n => n.identifier || n.label), ['ComposeMediaAttachment', 'StatusVideoView', 'Edit image']);
});

test('X 12.46 中文编辑器：单图预览必须与对应移除控件同属编辑器，仍逐像素核对', async () => {
    const preview = await patternPng(256, 192, 7);
    const asset = { path: '/tmp/fixture.png', kind: 'image' as const, sha256: sha256(preview), preview };
    const image = await screenshotWith(FRAME, preview);
    const root = element('', 'X', { x: 0, y: 0, w: SCREEN.width, h: SCREEN.height }, { role: 'application', id: 'root' });
    const editor = editorNodes('text').map(n => ({ ...n, parent: root.id }));
    const photo = element('', '图像, , 第 1 项, 共 1 项', FRAME, { role: 'text', id: 'photo', parent: root.id });
    const remove = element('ComposeAttachmentRemoveButton', '删除照片',
        { x: FRAME.x + FRAME.w - 34, y: FRAME.y + 7, w: 29, h: 29 }, { id: 'remove', parent: root.id });
    assert.equal(await verifyAttachment(page([root, ...editor, photo, remove], image), asset), asset.sha256);
    for (const bad of [[], [{ ...remove, parent: 'other' }], [{ ...remove, frame: { ...remove.frame, x: 1 } }],
        [{ ...remove, label: '删除视频' }], [remove, { ...remove, id: 'duplicate' }]]) {
        await assert.rejects(() => verifyAttachment(page([root, ...editor, photo, ...bad], image), asset), /没有唯一可归属/);
    }
    await assert.rejects(() => verifyAttachment(page([root, ...editor, { ...photo, label: '图像, , 第 1 项, 共 2 项' }, remove], image), asset), /没有唯一可归属/);
    const wrongImage = await screenshotWith(FRAME, await patternPng(256, 192, 8));
    await assert.rejects(() => verifyAttachment(page([root, ...editor, photo, remove], wrongImage), asset), /附件预览与指定素材不符/);
});

test('publish：只暴露移除按钮的未知附件也不是空编辑器', async () => {
    const unsupported = element('ComposeAttachmentRemoveButton', '删除照片', { x: 320, y: 300, w: 29, h: 29 });
    const p = replay([page(homeNodes()), page([...editorNodes(''), unsupported])]);
    await assert.rejects(() => publish(p.s, '固定文字'), /发帖器附件或提交状态不明确/);
    assert.deepEqual(p.types, []);
    assert.deepEqual(p.pastes, []);
    assert.deepEqual(p.before, []);
    assert.deepEqual(p.taps, ['id=FabComposeButton']);
});

test('publish：纯图片媒体只粘贴一次、核对预览并提交一次，证据带摘要', async t => {
    const root = await tempDir(t);
    const preview = await patternPng(256, 192, 11);
    const path = join(root, 'image.png');
    await writeFile(path, preview);
    const digest = sha256(preview);
    const attachedShot = await screenshotWith(FRAME, preview);
    const replayNow = Date.now();
    const newId = idAt(replayNow - 100);
    const views = [
        page(homeNodes()),
        page(editorNodes('')),
        page(editorNodes('', { kind: 'image', frame: FRAME }), attachedShot),
        page(editorNodes('', { kind: 'image', frame: FRAME }), attachedShot),
        page(homeNodes()),
        page(drawerNodes()),
        page(profileNodes({ id: newId, label: `Self。 @${ACTOR}。 图片。 1 分钟前。`, frame: ROW_FRAME, kind: 'image' }), attachedShot),
    ];
    const p = replay(views);
    // The replay clock must match the status ID timestamp: before submit it is
    // earlier than the new row, after submit it is now.
    class Replay extends PageSession {
        override async view() { const v = views.shift(); assert.ok(v, '未预期的读取'); return v; }
        override async wait() {}
        override now() { return this.submitted ? replayNow : replayNow - 500; }
    }
    const s = new Replay(p.s.phone, {
        appVersion: '12.46', signal: new AbortController().signal, expectedHandle: ACTOR,
        beforeSubmit: async readback => { p.before.push(readback); },
    });
    const result = await withEnv('X_IPH_MEDIA_ROOT', root, () => publish(s, '', path, 'image', digest));
    assert.equal(result.evidence?.id, newId);
    assert.equal(result.evidence?.mediaSha256, digest);
    assert.equal(result.evidence?.mediaVerified, true);
    assert.equal(result.evidence?.authorVerified, true);
    assert.equal(result.evidence?.bodyVerified, true);
    assert.deepEqual(p.taps, ['id=FabComposeButton', 'id=ComposeSendTweetButton', 'id=NavigationBarDashButton', 'label=个人资料']);
    assert.deepEqual(p.types, []);
    assert.deepEqual(p.pastes, [{ path, kind: 'image', sha256: digest, pid: APP_PID }]);
    assert.deepEqual(p.before, ['']);
    assert.deepEqual(s.trace, ['post:empty', 'post:image:verified', 'post:closed', 'profile:self',
        `post:candidate:${newId}`, `post:verified:${newId}`]);
    assert.deepEqual(views, []);
});

test('publish：文字+视频只输入一次文字、粘贴一次并核对视频预览', async t => {
    const root = await tempDir(t);
    const frame = await patternPng(256, 192, 12);
    const ffmpeg = await fakeFfmpeg(t, frame);
    const bytes = mp4Bytes(Buffer.from('synthetic-video-for-publish'));
    const path = join(root, 'clip.mp4');
    await writeFile(path, bytes);
    const digest = sha256(bytes);
    const sentence = `动态${createHash('sha256').update(bytes).digest('hex').slice(0, 12)}`;
    const attachedShot = await screenshotWith(FRAME, frame);
    const replayNow = Date.now();
    const newId = idAt(replayNow - 100);
    const views = [
        page(homeNodes()),
        page(editorNodes('')),
        page(editorNodes(sentence)),
        page(editorNodes(sentence, { kind: 'video', frame: FRAME }), attachedShot),
        page(editorNodes(sentence, { kind: 'video', frame: FRAME }), attachedShot),
        page(homeNodes()),
        page(drawerNodes()),
        page(profileNodes({ id: newId, label: `Self。 @${ACTOR}。 ${sentence}。 视频。 1 分钟前。`, frame: ROW_FRAME, kind: 'video' }), attachedShot),
    ];
    const taps: string[] = [];
    const types: string[] = [];
    const pastes: Array<{ path: string; kind: 'image' | 'video'; sha256: string; pid: number }> = [];
    const before: string[] = [];
    const phone: Phone = {
        read: async () => assert.fail('意外读取'), screenshot: async () => assert.fail('意外截图'),
        tap: async selector => { taps.push(selector); return okReply(); },
        type: async text => { types.push(text); return okReply(); },
        pasteMedia: async (file, kind, sha, pid) => { pastes.push({ path: file, kind, sha256: sha, pid }); return okReply(); },
        custom: async () => assert.fail('意外调用'), likeRow: async () => assert.fail('意外调用'),
        scroll: async () => assert.fail('意外调用'), escape: async () => assert.fail('意外调用'),
    };
    class Replay extends PageSession {
        override async view() { const v = views.shift(); assert.ok(v, '未预期的读取'); return v; }
        override async wait() {}
        override now() { return this.submitted ? replayNow : replayNow - 500; }
    }
    const s = new Replay(phone, {
        appVersion: '12.46', signal: new AbortController().signal, expectedHandle: ACTOR,
        beforeSubmit: async readback => { before.push(readback); },
    });
    const result = await withEnv('X_IPH_MEDIA_ROOT', root, () => withPathPrefix(ffmpeg.binDir,
        () => publish(s, sentence, path, 'video', digest)));
    assert.equal(result.evidence?.id, newId);
    assert.equal(result.evidence?.mediaSha256, digest);
    assert.equal(result.evidence?.mediaVerified, true);
    assert.deepEqual(taps, ['id=FabComposeButton', 'id=ComposeSendTweetButton', 'id=NavigationBarDashButton', 'label=个人资料']);
    assert.deepEqual(types, [sentence]);
    assert.deepEqual(pastes, [{ path, kind: 'video', sha256: digest, pid: APP_PID }]);
    assert.deepEqual(before, [sentence]);
    assert.deepEqual(s.trace, ['post:empty', 'post:text:verified', 'post:video:verified', 'post:closed', 'profile:self',
        `post:candidate:${newId}`, `post:verified:${newId}`]);
    assert.deepEqual(views, []);
});

test('publish：素材预检失败时不打开编辑器、不输入', async t => {
    const root = await tempDir(t);
    const preview = await patternPng(128, 96, 13);
    const path = join(root, 'image.png');
    await writeFile(path, preview);
    const views = [page(homeNodes())];
    const p = replay(views);
    p.s.phone.read = async () => assert.fail('不应读取');
    p.s.phone.tap = async () => assert.fail('不应点击');
    p.s.phone.pasteMedia = async () => assert.fail('不应粘贴');
    await withEnv('X_IPH_MEDIA_ROOT', root, async () => {
        await assert.rejects(() => publish(p.s, '文字', path, 'image', '0'.repeat(64)), /附件内容已变化/);
    });
    assert.equal(views.length, 1, 'preflight failure must not consume a view');
    assert.deepEqual(p.taps, []);
    assert.deepEqual(p.pastes, []);
    assert.deepEqual(p.before, []);
});

test('publish：paste-media 拒绝或未确认时不提交、不重试、只调用一次', async t => {
    const root = await tempDir(t);
    const preview = await patternPng(128, 96, 14);
    const path = join(root, 'image.png');
    await writeFile(path, preview);
    const digest = sha256(preview);
    const cases: Array<[string, IphReply, RegExp]> = [
        ['not_sent', { ok: false, outcome: 'not_sent', sent: false, errorCode: 'clipboard_changed', errorMessage: 'changed', elements: [] },
            /手势未发送：clipboard_changed，没有重试/],
        ['unknown no receipt', { ok: false, outcome: 'unknown', errorCode: 'input_unconfirmed', errorMessage: 'may have sent', elements: [] },
            /手势未确认：input_unconfirmed，没有重试/],
        ['unknown sent true', { ok: false, outcome: 'unknown', sent: true, errorCode: 'clipboard_restore_unconfirmed', errorMessage: 'sent', elements: [] },
            /手势未确认：clipboard_restore_unconfirmed，没有重试/],
    ];
    await withEnv('X_IPH_MEDIA_ROOT', root, async () => {
        for (const [name, reply, pattern] of cases) {
            const views = [page(homeNodes()), page(editorNodes(''))];
            const p = replay(views, reply);
            await assert.rejects(() => publish(p.s, '', path, 'image', digest), pattern, name);
            assert.equal(p.s.submitted, false, name);
            assert.deepEqual(p.taps, ['id=FabComposeButton'], name);
            assert.deepEqual(p.pastes, [{ path, kind: 'image', sha256: digest, pid: APP_PID }], name);
            assert.deepEqual(p.before, [], name);
            assert.deepEqual(p.types, [], name);
            assert.deepEqual(views, [], name);
        }
    });
});

test('publish：paste-media 回执成功后附件预览不符或缺失则停止，不提交', async t => {
    const root = await tempDir(t);
    const preview = await patternPng(256, 192, 15);
    const wrong = await patternPng(256, 192, 16);
    const path = join(root, 'image.png');
    await writeFile(path, preview);
    const digest = sha256(preview);
    await withEnv('X_IPH_MEDIA_ROOT', root, async () => {
        const views = [page(homeNodes()), page(editorNodes('')),
            page(editorNodes('', { kind: 'image', frame: FRAME }), await screenshotWith(FRAME, wrong))];
        const p = replay(views);
        await assert.rejects(() => publish(p.s, '', path, 'image', digest), /附件预览与指定素材不符/);
        assert.equal(p.s.submitted, false);
        assert.deepEqual(p.taps, ['id=FabComposeButton']);
        assert.deepEqual(p.pastes, [{ path, kind: 'image', sha256: digest, pid: APP_PID }]);
        assert.deepEqual(p.before, []);

        const missing = replay([page(homeNodes()), page(editorNodes('')), page(editorNodes(''))]);
        await assert.rejects(() => publish(missing.s, '', path, 'image', digest), /发帖器附件或提交状态不明确/);
        assert.equal(missing.s.submitted, false);
        assert.deepEqual(missing.taps, ['id=FabComposeButton']);
        assert.deepEqual(missing.pastes, [{ path, kind: 'image', sha256: digest, pid: APP_PID }]);
        assert.deepEqual(missing.before, []);
    });
});

test('parsePageCommand：publish 的附件参数成组校验', () => {
    const base = { action: 'publish', source: 'home', configRevision: 1 } as const;
    const digest = 'a'.repeat(64);
    assert.deepEqual(parsePageCommand({ ...base, mediaPath: '/tmp/a.png', mediaType: 'image', mediaSha256: digest }),
        { ...base, mediaPath: '/tmp/a.png', mediaType: 'image', mediaSha256: digest });
    assert.deepEqual(parsePageCommand({ ...base, text: '文字', mediaPath: '/tmp/a.mp4', mediaType: 'video', mediaSha256: digest }),
        { ...base, text: '文字', mediaPath: '/tmp/a.mp4', mediaType: 'video', mediaSha256: digest });
    for (const bad of [
        { ...base, mediaPath: '/tmp/a.png' },
        { ...base, mediaPath: '/tmp/a.png', mediaType: 'image' },
        { ...base, mediaPath: '/tmp/a.png', mediaType: 'audio', mediaSha256: digest },
        { ...base, mediaPath: '/tmp/a.png', mediaType: 'image', mediaSha256: 'A'.repeat(64) },
        { ...base, mediaPath: 'relative.png', mediaType: 'image', mediaSha256: digest },
        { ...base, text: '', mediaPath: '/tmp/a.png', mediaType: 'image', mediaSha256: digest },
        { ...base },
        { ...base, mediaPath: '/tmp/a.png', mediaType: 'image', mediaSha256: digest, mediaVerified: true },
    ]) {
        assert.throws(() => parsePageCommand(bad));
    }
});

test('runFlow：paste-media 已发送但状态未知时必须报告 ambiguous，不能报告 not_sent', async t => {
    const root = await tempDir(t);
    const preview = await patternPng(128, 96, 17);
    const path = join(root, 'image.png');
    await writeFile(path, preview);
    const digest = sha256(preview);
    const screenImage = await patternPng(SCREEN.width, SCREEN.height, 18);
    const reply = (nodes: IphElement[]): IphReply => ({
        ok: true, outcome: 'done', elements: nodes, errorCode: '', errorMessage: '',
        apps: [{ bundle_id: 'com.atebits.Tweetie2', pid: APP_PID }], screen: SCREEN, pass: 'full',
    });
    const replies: IphReply[] = [
        reply(homeNodes()),
        reply(drawerNodes()),
        reply(homeNodes()),
        reply(homeNodes()),
        reply(editorNodes('')),
    ];
    const taps: string[] = [];
    const pastes: Array<{ path: string; kind: 'image' | 'video'; sha256: string; pid: number }> = [];
    let before = 0;
    const phone: Phone = {
        read: async () => { const r = replies.shift(); assert.ok(r, '未预期的读取'); return r; },
        screenshot: async () => screenImage,
        tap: async selector => { taps.push(selector); return okReply(); },
        type: async () => assert.fail('不应输入文字'),
        pasteMedia: async (file, kind, sha, pid) => {
            pastes.push({ path: file, kind, sha256: sha, pid });
            return {
                ok: false, outcome: 'unknown', sent: true, elements: [],
                errorCode: 'clipboard_restore_unconfirmed', errorMessage: 'Cmd+V was sent, but the previous clipboard could not be restored',
            };
        },
        custom: async () => assert.fail('意外调用'),
        likeRow: async () => assert.fail('意外调用'),
        scroll: async () => assert.fail('意外调用'),
        escape: async () => okReply(),
    };
    const command = parsePageCommand({ action: 'publish', source: 'home', configRevision: 1,
        mediaPath: path, mediaType: 'image', mediaSha256: digest });
    const options = {
        signal: new AbortController().signal, expectedHandle: ACTOR, appVersion: '12.46',
        beforeSubmit: async () => { before++; },
    };
    const result = await withEnv('X_IPH_MEDIA_ROOT', root, () => runFlow(phone, command, options));
    assert.deepEqual(pastes, [{ path, kind: 'image', sha256: digest, pid: APP_PID }]);
    assert.deepEqual(taps, ['id=NavigationBarDashButton', 'id=FabComposeButton']);
    assert.equal(before, 0);
    assert.equal(result.ok, false);
    assert.match(result.reason, /手势未确认：clipboard_restore_unconfirmed，没有重试/);
    assert.equal(result.outcome, 'ambiguous',
        `paste-media 已返回 sent:true/outcome:unknown，但 runFlow 报告 ${result.outcome}：${result.reason}`);
});
