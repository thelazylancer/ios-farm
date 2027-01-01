import { createHash } from 'node:crypto';
import { spawn } from 'node:child_process';
import { constants } from 'node:fs';
import { open, realpath } from 'node:fs/promises';
import { dirname, isAbsolute } from 'node:path';
import sharp from 'sharp';
import { ensure, type View } from './iph-screen.js';
import { contained, fullNode, one, ownsStatusControl } from './iph-snapshot.js';
import type { IphElement } from './iph-client.js';

export interface MediaAsset {
    path: string;
    kind: 'image' | 'video';
    sha256: string;
    preview: Buffer;
}

// Decode from stdin only. A user-supplied movie is never a URL, a playlist or a command.
async function firstFrame(data: Buffer, signal: AbortSignal): Promise<Buffer> {
    return new Promise((resolve, reject) => {
        const proc = spawn('ffmpeg', ['-nostdin', '-v', 'error', '-protocol_whitelist', 'pipe', '-f', 'mov',
            '-i', 'pipe:0', '-frames:v', '1', '-vf', 'scale=512:-2', '-f', 'image2pipe', '-vcodec', 'png', 'pipe:1'],
        { signal, timeout: 12_000, stdio: ['pipe', 'pipe', 'ignore'] });
        const chunks: Buffer[] = [];
        let bytes = 0;
        const fail = () => reject(new Error('无法核对视频首帧'));
        proc.on('error', fail);
        proc.stdin.on('error', fail);
        proc.stdout.on('data', (chunk: Buffer) => {
            bytes += chunk.length;
            if (bytes > 4 * 1024 * 1024) proc.kill();
            else chunks.push(chunk);
        });
        proc.on('close', code => code === 0 && bytes ? resolve(Buffer.concat(chunks)) : fail());
        proc.stdin.end(data);
    });
}

/** Neither a payload path nor a path copied from the Photos UI authorizes a file. */
export async function readMedia(path: string, kind: MediaAsset['kind'], sha256: string, signal: AbortSignal): Promise<MediaAsset> {
    const root = process.env.X_IPH_MEDIA_ROOT;
    ensure(root && isAbsolute(root) && isAbsolute(path) && /^[a-f0-9]{64}$/.test(sha256), '未指定宿主媒体目录或附件摘要');
    const folder = await realpath(root);
    ensure(folder !== '/' && await realpath(dirname(path)) === folder, '附件不在指定媒体目录内');
    const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    try {
        const stat = await file.stat();
        const maxMiB = kind === 'video' ? 32 : 8;
        ensure(stat.isFile() && stat.nlink === 1 && stat.size > 16 && stat.size <= maxMiB * 1024 * 1024,
            `附件必须是 ${maxMiB} MiB 内的独立普通文件`);
        const data = await file.readFile({ signal });
        ensure(data.length === stat.size && createHash('sha256').update(data).digest('hex') === sha256, '附件内容已变化');
        ensure(kind === 'image' ? data.subarray(0, 8).equals(Buffer.from('89504e470d0a1a0a', 'hex'))
            : kind === 'video' && data.toString('ascii', 4, 8) === 'ftyp', '附件类型必须是 PNG 或 MP4');
        const preview = kind === 'image' ? data : await firstFrame(data, signal);
        const meta = await sharp(preview, { limitInputPixels: 16_777_216 }).metadata();
        ensure(meta.format === 'png' && !meta.hasAlpha && (meta.pages ?? 1) === 1 && meta.width >= 64 && meta.height >= 64,
            '无法核对多帧、透明或过小的附件预览');
        return { path, kind, sha256, preview };
    } finally { await file.close(); }
}

export function attachmentNodes(v: View) {
    const candidates = v.nodes.filter(n => /^(?:ComposeMediaView|ComposeMediaAttachment|AttachmentContainerView|(?:Compose|Status)(?:Image|Photo|Video)View)$/.test(n.identifier)
        || /^(?:编辑照片|编辑图片|编辑视频|Edit photo|Edit image|Edit video)$/i.test(n.label));
    // X 12.46 exposes a pasted single PNG as localized text, not an image node.
    // This counterpart is strictly a composer preview; it cannot prove a published row.
    const send = one(v.nodes.filter(n => n.identifier === 'ComposeSendTweetButton'));
    const root = send && one(v.nodes.filter(n => n.role === 'application' && n.id && n.id === send.parent && n.pid === send.pid));
    if (!send?.enabled || send.role !== 'button' || !root?.pid || !fullNode(v, send)) return candidates;
    const owns = (n: IphElement) => n.id && n.parent === root.id && n.pid === root.pid && fullNode(v, n);
    const field = one(v.nodes.filter(n => n.role === 'text_field' && n.focused && owns(n)));
    const remove = one(v.nodes.filter(n => n.identifier === 'ComposeAttachmentRemoveButton'));
    const preview = one(v.nodes.filter(n => n.role === 'text' && !n.identifier && n.label === '图像, , 第 1 项, 共 1 项'
        && !n.value && !n.hint && !n.customActions?.length && n.enabled && !n.focused && !n.selected && owns(n)));
    if (field && preview && remove?.role === 'button' && remove.label === '删除照片' && remove.enabled && !remove.selected
        && owns(remove) && contained(preview, remove) && preview.frame.y >= field.frame.y + field.frame.h
        && remove.frame.x >= preview.frame.x + preview.frame.w / 2 && remove.frame.y <= preview.frame.y + preview.frame.h / 3) {
        candidates.push(preview);
    }
    return candidates;
}

/** Check the one AX-owned preview against the pinned bytes. Frames are used only for comparison. */
export async function verifyAttachment(v: View, asset: MediaAsset, row?: IphElement) {
    const el = one(attachmentNodes(v).filter(n => !row || ownsStatusControl(v.nodes, row, n)));
    ensure(el, '没有唯一可归属的附件预览');
    const video = /(?:视频|video)/i.test(`${el.identifier} ${el.label} ${el.value}`);
    ensure(video === (asset.kind === 'video'), '附件预览类型不匹配');
    const { x, y, w, h } = el.frame;
    ensure(x >= 0 && y >= 0 && w >= 64 && h >= 64 && x + w <= v.screen.width && y + h <= v.screen.height, '附件预览不完整');
    const image = sharp(v.image);
    const { width, height } = await image.metadata();
    const sx = width / v.screen.width, sy = height / v.screen.height;
    const actual = await image.extract({ left: Math.round(x * sx), top: Math.round(y * sy), width: Math.floor(w * sx), height: Math.floor(h * sy) })
        .resize(16, 16, { fit: 'fill' }).removeAlpha().toColourspace('srgb').raw().toBuffer();
    const expected = await sharp(asset.preview).resize(Math.round(w), Math.round(h), { fit: 'cover' }).png().toBuffer();
    const pixels = await sharp(expected).resize(16, 16, { fit: 'fill' }).removeAlpha().toColourspace('srgb').raw().toBuffer();
    let error = 0, matches = 0;
    for (let i = 0; i < pixels.length; i += 3) {
        const delta = Math.max(...[0, 1, 2].map(c => Math.abs(actual[i + c]! - pixels[i + c]!)));
        error += delta;
        if (delta < 26) matches++;
    }
    ensure(actual.length === 768 && pixels.length === 768 && Math.max(...pixels) - Math.min(...pixels) > 64
        && matches >= 230 && error < 256 * 15, '附件预览与指定素材不符');
    return asset.sha256;
}
