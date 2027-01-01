import { spawn } from 'node:child_process';
import sharp from 'sharp';
import { one, translationMarker } from './iph-snapshot.js';
import type { XAuthorText } from '../pages/types.js';
import { recognizeWords, type OcrWord } from '../../tiktok/ocr.js';

type Rect = { x: number; y: number; w: number; h: number };
type Point = { x: number; y: number };
type RGB = readonly [number, number, number];
type Screenshot = { image: Buffer; width: number; height: number; sx: number; sy: number; pixel: (x: number, y: number) => RGB };
type Line = Rect & { text: string };

type CardInput = {
    image: Buffer;
    screen: { width: number; height: number };
    frame: Rect;
    kind: 'caption' | 'like' | 'comment' | 'avatar';
    text: string;
    profileTabsBottom?: number;
    detailHeader?: { back: Rect; title: Rect };
};

/** Veto only: AX sometimes flattens an attachment into a plain text cell.
 * Measure sustained ink coverage, not text length, hue or an expected position.
 * The median of the two outer edges follows the page's light/dark background. */
export function denseAttachment(raster: { data: Buffer; info: { width: number; height: number } },
    screen: CardInput['screen'], frame: Rect): boolean {
    const { data, info: { width, height } } = raster;
    const x0 = Math.max(0, Math.ceil(frame.x * width / screen.width));
    const x1 = Math.min(width, Math.floor((frame.x + frame.w) * width / screen.width));
    const y0 = Math.max(0, Math.ceil(frame.y * height / screen.height));
    const y1 = Math.min(height, Math.floor((frame.y + frame.h) * height / screen.height));
    const span = x1 - x0;
    if (span < 2 || y1 <= y0) return false;
    const edges: number[] = [];
    for (let y = y0; y < y1; y++) edges.push(data[y * width + x0]!, data[y * width + x1 - 1]!);
    const background = edges.sort((a, b) => a - b)[edges.length >> 1]!;
    // Glyphs have interline gaps and avatars occupy only a small part of a row.
    let run = 0;
    for (let y = y0; y < y1; y++) {
        let ink = 0;
        for (let x = x0; x < x1; x++) if (Math.abs(data[y * width + x]! - background) > 32) ink++;
        run = ink * 2 >= span ? run + 1 : 0;
        if (run * 10 >= span) return true;
    }
    return false;
}

const SAMPLE_SCALE = 2;
const white = ([r, g, b]: RGB) => r >= 246 && g >= 246 && b >= 246;
const divider = ([r, g, b]: RGB) => r >= 183 && r <= 240 && g >= r - 2 && g <= r + 28 && b >= g - 2 && b < 249;
const dark = ([r, g, b]: RGB) => r < 128 && g < 140 && b < 155;
const blue = ([r, g, b]: RGB) => r < 75 && g > 110 && g < 185 && b > 208;
const within = (p: Point, r: Rect, margin = 0) => p.x >= r.x + margin && p.x < r.x + r.w - margin
    && p.y >= r.y + margin && p.y < r.y + r.h - margin;

async function decode({ image, screen }: Pick<CardInput, 'image' | 'screen'>): Promise<Screenshot | null> {
    // This classifier only knows the portrait, standard-width light X layout.
    if (!Number.isInteger(screen.width) || !Number.isInteger(screen.height)
        || screen.width < 360 || screen.width > 440 || screen.height < 760 || screen.height > 960
        || image.length > 12 * 1024 * 1024) return null;
    const source = sharp(image, { limitInputPixels: 7_000_000 });
    const meta = await source.metadata();
    const sx = meta.width / screen.width;
    const sy = meta.height / screen.height;
    if (meta.format !== 'png' || (meta.orientation ?? 1) !== 1 || meta.hasAlpha || (meta.pages ?? 1) !== 1
        || sx < 1 || sy < 1 || sx > 4 || sy > 4 || Math.abs(sx - sy) > 0.008) return null;
    const { data, info } = await source.resize(screen.width * SAMPLE_SCALE, screen.height * SAMPLE_SCALE, { fit: 'fill' })
        .toColourspace('srgb').raw().toBuffer({ resolveWithObject: true });
    const pixel = (x: number, y: number): RGB => {
        const px = Math.floor(x * SAMPLE_SCALE);
        const py = Math.floor(y * SAMPLE_SCALE);
        if (px < 0 || py < 0 || px >= info.width || py >= info.height) return [0, 0, 0];
        const i = (py * info.width + px) * 3;
        return [data[i]!, data[i + 1]!, data[i + 2]!];
    };
    return { image, sx, sy, pixel, ...screen };
}

function fraction(s: Screenshot, r: Rect, predicate: (c: RGB) => boolean, step = 1): number {
    let hits = 0;
    let total = 0;
    for (let y = r.y; y < r.y + r.h; y += step) {
        for (let x = r.x; x < r.x + r.w; x += step) {
            if (predicate(s.pixel(x, y))) hits++;
            total++;
        }
    }
    return total > 0 ? hits / total : 0;
}

// A profile's banner is itself an AX button. Only exempt that background
// when the navigation button actually shows the light chevron on a dark disk.
export async function visibleProfileBack(view: Pick<CardInput, 'image' | 'screen'>, frame: Rect) {
    if (Math.abs(frame.w - 40) > 1 || Math.abs(frame.h - 40) > 1 || frame.x < 8 || frame.x > 25
        || frame.y < 50 || frame.y > 80) return false;
    const s = await decode(view).catch(() => null);
    if (!s) return false;
    const x = frame.x + frame.w / 2, y = frame.y + frame.h / 2;
    const light = (rgb: RGB) => Math.min(...rgb) > 190;
    // The translucent disk inherits the banner hue. Also accept low-luma
    // tints here only; keep the five white chevron samples and clear right side.
    const disk = (rgb: RGB) => dark(rgb) || (Math.max(...rgb) < 150 && (299 * rgb[0] + 587 * rgb[1] + 114 * rgb[2]) < 125000);
    if (fraction(s, { x: x - 12, y: y - 12, w: 24, h: 24 }, disk) < .78) return false;
    for (const dy of [-6, -3, 0, 3, 6]) {
        const left = x - 5 + Math.abs(dy);
        if (fraction(s, { x: left - 1.5, y: y + dy - .5, w: 3, h: 1.5 }, light, .5) < .2) return false;
    }
    return fraction(s, { x: x + 4, y: y - 8, w: 6, h: 16 }, disk) > .95;
}

function separators(s: Screenshot, from: number, to: number): number[] {
    const result: number[] = [];
    for (let y = from; y <= to; y += 0.5) {
        if (fraction(s, { x: 1, y, w: s.width - 2, h: 0.5 }, divider, 4) < 0.94) continue;
        const touches = result.at(-1);
        if (touches === undefined || y - touches > 1.5) result.push(y);
    }
    return result;
}

function timelineTop(s: Screenshot): number | undefined {
    // The status-only bar and the expanded X/tabs header leave different dividers.
    const topCandidates = separators(s, 143, 164).filter(y =>
        fraction(s, { x: 8, y: y - 21, w: s.width - 16, h: 15 }, white, 2) > 0.62);
    const collapsed = separators(s, 51, 68);
    if (collapsed.length === 0) {
        // The compact edge can blend with live content below the white shelf.
        for (let y = 51; y <= 68; y += .5) {
            if (fraction(s, { x: 4, y: y - 6, w: s.width - 8, h: 5 }, white, 2) > .97
                && fraction(s, { x: 4, y, w: s.width - 8, h: .5 }, white, 2) < .60) collapsed.push(y);
        }
    }
    const collapsedTop = collapsed.length && collapsed.every(y => y - collapsed[0]! <= 2) ? collapsed.at(-1) : undefined;
    // The center may contain the Dynamic Island, so verify the margins independently.
    if ([6, s.width * .80].some(x => fraction(s, { x, y: 7, w: s.width * .17, h: 12 }, white, 3) < .9)) return undefined;
    if (topCandidates.length === 1) return topCandidates[0];
    return topCandidates.length === 0 ? collapsedTop : undefined;
}

function profileTop(s: Screenshot, tabsBottom: number): number | undefined {
    if (!Number.isFinite(tabsBottom) || tabsBottom < 105 || tabsBottom > s.height - 170) return undefined;
    const underline = { x: s.width * .082, w: s.width * .21, h: .5 };
    const grayEdge = ([r, g, b]: RGB) => r >= 200 && r <= 244 && g >= r - 3 && b >= g - 3 && b < 252;
    for (let dy = -1.5; dy <= 1.5; dy += .5) {
        const y = tabsBottom + dy;
        if (fraction(s, { x: s.width * .38, y, w: s.width * .60, h: .5 }, grayEdge, 2) < .91) continue;
        if (fraction(s, { ...underline, y: y - 1 }, dark, 1) < .87
            || fraction(s, { ...underline, y: y - 5 }, white, 1) < .93
            || fraction(s, { x: s.width * .38, y: y - 2, w: s.width * .60, h: 1 }, white, 2) < .96) continue;
        const otherTabs = [.47, .68, .89].filter(x => fraction(s,
            { x: s.width * x - 21, y: y - 34, w: 42, h: 24 }, dark, 2) > .025);
        if (otherTabs.length >= 2 && fraction(s, { x: 8, y: y - 40, w: s.width - 16, h: 39 }, white, 2) > .79) {
            return Math.max(tabsBottom, y);
        }
    }
    return undefined;
}

function detailTop(s: Screenshot, { back, title }: NonNullable<CardInput['detailHeader']>): number | undefined {
    const cy = back.y + back.h / 2;
    if (back.x < 10 || back.x > 23 || cy < 66 || cy > 96 || Math.abs(title.y + title.h / 2 - cy) > 2
        || Math.abs(title.x + title.w / 2 - s.width / 2) > 3 || title.w > 100 || title.h > 32
        || fraction(s, title, dark) < .06 || fraction(s, back, white) < .85) return undefined;
    for (const dy of [-6, -3, 0, 3, 6]) {
        const x = back.x + 2 + Math.abs(dy);
        if (fraction(s, { x: x - 1.5, y: cy + dy - .5, w: 3, h: 1.5 }, dark, .5) < .2) return undefined;
    }
    return cy + 22;
}

function viewport(s: Screenshot, { profileTabsBottom, detailHeader }: CardInput): Rect | null {
    // Verify the matching chrome, not an unrelated divider inside another layout.
    if (detailHeader && profileTabsBottom !== undefined) return null;
    const top = detailHeader ? detailTop(s, detailHeader)
        : profileTabsBottom === undefined ? timelineTop(s) : profileTop(s, profileTabsBottom);
    if (top === undefined) return null;
    const dockPattern = (y: number) =>
        [0.1, 0.3, 0.5, 0.7, 0.9].filter(p => fraction(s,
            { x: s.width * p - 11, y: y + 13, w: 22, h: 25 }, dark, 2) > 0.09).length >= 4
        && fraction(s, { x: 8, y: y + 42, w: s.width - 16, h: 21 }, white, 3) > 0.98;
    const dockBand = [s.height - 103, s.height - 67] as const;
    let bottomCandidates = separators(s, ...dockBand).filter(dockPattern);
    if (bottomCandidates.length === 0) {
        // Media above the dock can bleed into the separator's antialiased edge.
        // Recognize the beginning of the dock's clean white shelf instead.
        bottomCandidates = [];
        for (let y = dockBand[0]; y <= dockBand[1]; y += .5) {
            const w = s.width - 8;
            if (fraction(s, { x: 4, y: y - 1.5, w, h: 1 }, white, 3) < .72
                && fraction(s, { x: 4, y: y + 1, w, h: 7 }, white, 3) > .99 && dockPattern(y)) bottomCandidates.push(y);
        }
    }
    // When the dock is hidden or unrecognized, retain a conservative bottom exclusion.
    const earliest = bottomCandidates[0];
    const dock = earliest !== undefined && bottomCandidates.every(y => y - earliest <= 3) ? earliest : s.height - 103;
    const replyTint = ([r, g, b]: RGB) => r >= 231 && r <= 245 && g - r >= 2 && g - r <= 9 && b >= g && b - g <= 6;
    // A thread's persistent rounded reply field sits ABOVE the tab bar. Its
    // near full-width pale fill in the two outer lanes marks the covered area.
    let bottom = dock;
    for (let y = s.height - 148; y <= s.height - 95; y++) {
        const pill = { x: 30, y: y + 2, w: s.width - 60, h: 3 };
        if (fraction(s, { ...pill, y: y - 4 }, white, 3) > .96 && fraction(s, pill, replyTint, 2) > .91
            && fraction(s, { x: 28, y: y + 16, w: 24, h: 6 }, replyTint, 2) > .57
            && fraction(s, { x: s.width - 72, y: y + 16, w: 44, h: 6 }, replyTint, 2) > .95
            && [2, s.width - 6].every(x => fraction(s, { x, y: y + 6, w: 4, h: 18 }, white, 2) > .95)) {
            bottom = Math.min(bottom, y - 7);
            break;
        }
    }
    return { x: 0, y: top + 3, w: s.width, h: bottom - top - 7 };
}

const GROK = [
    '......####.....#', '...#########..##', '...#########.##.', '.####.......###.',
    '.##........####.', '###.......#####.', '###......##..##.', '##......##...###',
    '##.....#.....###', '###..........###', '###..........##.', '###.........###.',
    '.##........###..', '##..#########...', '##..########....', '.....######.....',
];

/** Find the round author thumbnail in the left gutter and verify the neighboring title and menu. */
function authorAvatar(s: Screenshot, frame: Rect, view: Rect): Point | null {
    const x = frame.x + 31;
    if (!within({ x: x - 24, y: frame.y + 5 }, view)) return null;
    const angles = Array.from({ length: 16 }, (_, i) => i * Math.PI / 8);
    const options: Array<Point & { score: number }> = [];
    for (let y = frame.y + 29; y <= frame.y + 49; y += 1) {
        if (!within({ x: x + 24, y: y + 24 }, view) || y + 24 >= frame.y + frame.h) continue;
        const disk = angles.filter(a => !white(s.pixel(x + Math.cos(a) * 17, y + Math.sin(a) * 17))).length;
        const outside = angles.filter(a => white(s.pixel(x + Math.cos(a) * 24, y + Math.sin(a) * 24))).length;
        if (disk < 12 || outside < 14 || fraction(s, { x: x - 9, y: y - 9, w: 18, h: 18 }, white, 2) > 0.28) continue;
        const edge = angles.filter(a => !white(s.pixel(x + Math.cos(a) * 21, y + Math.sin(a) * 21))).length;
        options.push({ x, y, score: disk + outside + edge });
    }
    const best = options.sort((a, b) => b.score - a.score)[0];
    if (!best || options.some(p => p.score >= best.score - 1 && Math.abs(p.y - best.y) > 5)) return null;
    const titleTop = best.y - 23;
    const bodyX = frame.x + 61;
    const right = frame.x + frame.w;
    const title = { x: bodyX, y: titleTop, w: 230, h: 17 };
    const menu = { x: right - 29, y: titleTop, w: 23, h: 17 };
    // Promoted/Sponsored/广告 occupies the right side of the author line.
    // The only accepted ink between the title and menu is the Grok glyph.
    const badge = { x: right - 64, y: titleTop, w: 34, h: 17 };
    const grok = fraction(s, badge, dark) > .011
        ? glyph(s, right - 50, titleTop + 28, GROK, toolbarGray, [11, 17], [10, 16], .63) : undefined;
    if (fraction(s, title, dark) < 0.018 || fraction(s, title, white, 2) < 0.57
        || fraction(s, menu, c => !white(c)) < 0.022 || fraction(s, menu, white) < 0.58
        || fraction(s, badge, dark) > .011 && (!grok || fraction(s,
            { x: badge.x, y: badge.y, w: grok.x - badge.x - 1, h: badge.h }, dark) > .008)
        || fraction(s, title, blue) > 0.055) return null;
    return { x: best.x, y: best.y };
}

const CJK = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/u;
const CJK_SPACES = / *([\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]) */gu;
const normalize = (text: string) => text.normalize('NFKC').toLowerCase()
    .replace(/[✕×]/g, 'x').replace(/[^\p{L}\p{N}]+/gu, ' ').trim().replace(CJK_SPACES, '$1');

// Vision occasionally drops a CJK glyph or emits one trailing glyph for an
// emoji. Accept only an ordered prefix with very small OCR-only omissions;
// substitutions, reordering, and low-coverage text still fail closed.
function ocrPrefix(target: string, observed: string): boolean {
    if (observed.length < 2) return false;
    let ti = 0, oi = 0, missing = 0, noise = 0;
    while (ti < target.length && oi < observed.length) {
        if (target[ti] === observed[oi]) { ti++; oi++; continue; }
        if (missing < 2 && target[ti + 1] === observed[oi]) { missing++; ti++; continue; }
        if (noise < 1 && observed[oi + 1] === target[ti]) { noise++; oi++; continue; }
        return false;
    }
    return oi >= 2 && (oi === observed.length || noise < 1);
}
const more = /…|\.\.\.|show more|(?:显示|顯示|查看|檢視)更多/i;
const link = /(?:https?:\/\/|www\.|[@#]|\b\w+\.(?:com|net|org|io|cn)\b)/i;

function wordLines(words: OcrWord[]): Line[] {
    return groupedLines(words.filter(w => w.confidence >= 54)
        .map(({ x, y, width: w, height: h, text }) => ({ x, y, w, h, text })));
}

// Vision may split one baseline into multiple boxes with slightly different tops.
function groupedLines(boxes: Line[]): Line[] {
    const rows: Line[][] = [];
    for (const box of boxes.sort((a, b) => a.y - b.y)) {
        const row = rows.find(([w]) => w && Math.abs(w.y + w.h / 2 - box.y - box.h / 2) <= 0.45 * Math.max(w.h, box.h));
        if (row) row.push(box);
        else rows.push([box]);
    }
    return rows.map(row => {
        const x = Math.min(...row.map(w => w.x));
        const y = Math.min(...row.map(w => w.y));
        return {
            x, y,
            w: Math.max(...row.map(w => w.x + w.w)) - x,
            h: Math.max(...row.map(w => w.y + w.h)) - y,
            text: row.sort((a, b) => a.x - b.x).map(w => w.text).join(' '),
        };
    });
}

// Tesseract's bundled language data is English. For Chinese on macOS, use
// the OS's built-in Vision recognizer. Only a bounded crop travels over stdin;
// no user string is put in the script and no temporary file/service is needed.
type Recognition = 'default' | 'japanese' | 'handle';
const visionScript = (language: Recognition, minConfidence: .3 | .45) => `
ObjC.import('Foundation'); ObjC.import('Vision');
const request = $.VNRecognizeTextRequest.alloc.init;
request.setRevision($.VNRecognizeTextRequest.currentRevision);
request.setRecognitionLevel(0);
request.setRecognitionLanguages($(${language === 'japanese' ? "['ja-JP']" : language === 'handle'
    ? "['en-US','zh-Hans','zh-Hant','ja-JP','ko-KR']" : "['zh-Hans','zh-Hant','en-US','ja-JP','ko-KR']"}));
request.setUsesLanguageCorrection(${language === 'japanese'});
const handler = $.VNImageRequestHandler.alloc.initWithDataOptions($.NSFileHandle.fileHandleWithStandardInput.readDataToEndOfFile, $.NSDictionary.dictionary);
if (!handler.performRequestsError($([request]), null)) throw Error('OCR unavailable');
const lines = [];
for (let i=0; i<request.results.count && i<100; i++) {
    const result = request.results.objectAtIndex(i);
    const candidate = result.topCandidates(1).objectAtIndex(0);
    if (candidate.confidence < ${minConfidence}) continue;
    const b = result.boundingBox;
    lines.push({x:b.origin.x,y:1-b.origin.y-b.size.height,w:b.size.width,h:b.size.height,text:ObjC.unwrap(candidate.string),confidence:candidate.confidence});
}
JSON.stringify(lines);`;

function nativeLines(image: Buffer, language: Recognition = 'default', minConfidence: .3 | .45 = .45): Promise<(Line & { confidence: number })[]> {
    if (process.platform !== 'darwin') return Promise.resolve([]);
    return new Promise(resolve => {
        const child = spawn('/usr/bin/osascript', ['-l', 'JavaScript', '-e', visionScript(language, minConfidence)], {
            stdio: ['pipe', 'pipe', 'ignore'], timeout: 5_000, killSignal: 'SIGKILL',
        });
        let output = '';
        child.on('error', () => resolve([]));
        child.stdin.on('error', () => resolve([]));
        child.stdout.setEncoding('utf8').on('data', (chunk: string) => {
            if (output.length + chunk.length > 24_000) child.kill('SIGKILL');
            else output += chunk;
        });
        child.on('close', (code) => {
            try { resolve(code === 0 ? JSON.parse(output) : []); }
            catch { resolve([]); }
        });
        child.stdin.end(image);
    });
}

// X may stop exposing the focused post to AX when the previous status
// scrolls into view. Corroborate only an already identified thread. Require
// its entire header and body, bounded by the preceding card and a timestamp.
export async function threadIdentityVisible(view: Pick<CardInput, 'image' | 'screen'>,
    start: number, end: number, child: XAuthorText, published = false): Promise<boolean> {
    if (!child.author.trim() || !child.text.trim() || !child.handle || !/^@?\w{1,15}$/.test(child.handle)
        || child.truncated || child.promoted || child.media || !(start > 0 && start < end && end <= view.screen.height)) return false;
    try {
        const im = sharp(view.image);
        const { width, height } = await im.metadata();
        if (Math.abs(width / view.screen.width - height / view.screen.height) > .03) return false;
        const top = Math.round(start * height / view.screen.height);
        const span = Math.round(end * height / view.screen.height) - top;
        const crop = await im.extract({ left: 0, top, width, height: span }).png().toBuffer();
        const lines = await nativeLines(crop, 'handle');
        if (translationMarker.test(lines.map(l => l.text).join(' '))) return false;
        const name = one(lines.filter(l => l.text === child.author));
        const handle = one(lines.filter(l => l.text.includes('@')));
        const footer = one(lines.filter(l => /^\d{1,2}:\d{2}\b.*\d{4}[/.\-年]\d{1,2}[/.\-月]\d{1,2}\b/.test(l.text)));
        if (!name || !handle || !footer || handle.text.toLowerCase() !== '@' + child.handle.replace(/^@/, '').toLowerCase()) return false;
        const pitch = Math.max(name.h, handle.h);
        if (name.y > 2 * pitch || name.y + name.h > handle.y || handle.y - name.y > 2 * pitch
            || Math.abs(name.x - handle.x) * width > pitch * span || handle.y + handle.h >= footer.y) return false;
        // A toolbar glyph can be recognized as letters. Limit this exception to
        // the far right of the author header, never the space below the handle.
        const headerTool = (l: Line) => l.x > Math.max(name.x + name.w, handle.x + handle.w)
            && (l.y + l.h <= handle.y && !/[\p{L}\p{N}]/u.test(l.text)
                || published && l.x >= .8 && l.y >= name.y && l.y + l.h <= handle.y + handle.h && l.w <= .2);
        let body = lines.filter(l => l !== name && l !== handle && l.y < footer.y && !headerTool(l));
        // The Latin-first pass sometimes returns no CJK body at all. Confirm
        // the same header and use only complete lines inside the fixed gap.
        if (published && !body.length && /\p{Script=Han}/u.test(child.text)) {
            const local = await nativeLines(crop);
            if (translationMarker.test(local.map(l => l.text).join(' '))
                || !one(local.filter(l => l.text === handle.text && Math.abs(l.y - handle.y) < .01))) return false;
            body = local.filter(l => l.y >= handle.y + handle.h && l.y < footer.y);
        }
        body.sort((a, b) => a.y - b.y);
        const first = body[0], last = body.at(-1);
        if (!first || !last || first.y < handle.y + handle.h || first.y - handle.y > 4 * Math.max(pitch, first.h)
            || last.y + last.h > footer.y || footer.y - last.y > 4 * last.h
            || [name, handle, footer, ...body].some(l => !(l.confidence >= .9))) return false;
        if (body.some((line, i) => i && (line.y < body[i - 1]!.y + body[i - 1]!.h
            || line.y - body[i - 1]!.y > 2 * line.h || Math.abs(line.x - first.x) * width > line.h * span))) return false;
        return ['', ' '].some(joiner => body.map(l => l.text).join(joiner) === child.text);
    } catch { return false; }
}

async function captionCrop(view: Pick<CardInput, 'image' | 'screen'>, frame: Rect) {
    const im = sharp(view.image);
    const { width, height } = await im.metadata();
    const scale = width / view.screen.width;
    const left = Math.round(frame.x * scale), top = Math.round(frame.y * scale);
    return im.extract({ left, top, width: Math.min(width - left, Math.round(frame.w * scale)),
        height: Math.min(height - top, Math.round(frame.h * scale)) }).png().toBuffer();
}

// X can expose the full body in AX while visually truncating a merged card.
// Recognize the inline link only inside that card's existing screenshot crop.
export async function visibleShowMore(view: Pick<CardInput, 'image' | 'screen'>, frame: Rect): Promise<boolean> {
    try {
        const marker = /(?:^|…|\.{3})\s*(?:显示更多|顯示更多|展开全文|Show more)\s*$/i;
        const boxes = await nativeLines(await captionCrop(view, frame));
        return boxes.filter(line => line.confidence >= .5 && line.y > .12 && line.y + line.h < .96
            && marker.test(line.text)).length === 1;
    } catch { return false; }
}

// A short first line can be below Vision's ordinary line-confidence floor.
// On a verified profile allow two exact, aligned body lines below the exact
// author header to corroborate (not replace) the AX row.
export async function profileCaptionVisible(view: Pick<CardInput, 'image' | 'screen'>, frame: Rect,
    author: string, handle: string, text: string) {
    const clean = (s: string) => s.normalize('NFC').replace(/\s+/g, '');
    try {
        const boxes = await nativeLines(await captionCrop(view, frame), 'default', .3);
        const lines = groupedLines(boxes).filter(l => /[\p{L}\p{N}]/u.test(l.text));
        const [header, first, second] = lines;
        if (!header || !first || !second || translationMarker.test(lines.map(l => l.text).join(' '))) return false;
        const account = header.text.match(/@([a-z0-9_]{1,15})(?![a-z0-9_])/i);
        if (!account || account[1]?.toLowerCase() !== handle.replace(/^@/, '').toLowerCase()
            || clean(header.text.slice(0, account.index)) !== clean(author)) return false;
        const leading = clean(first.text + second.text);
        return clean(first.text).length >= 4 && clean(second.text).length >= 4 && clean(text).startsWith(leading)
            && header.y + header.h <= first.y && first.y + first.h <= second.y
            && first.y - header.y < 2.5 * first.h && second.y - first.y < 2.3 * Math.max(first.h, second.h)
            && Math.abs(first.x - second.x) * frame.w <= first.h * frame.h;
    } catch { return false; }
}

// A translation banner is a presentation marker, not post identity. Check it
// immediately below the exact author header, not anywhere in the body.
export async function translatedCaptionVisible(view: Pick<CardInput, 'image' | 'screen'>, frame: Rect, author: string, handle: string) {
    const expected = handle.replace(/^@/, '').toLowerCase();
    if (!author.trim() || !/^[a-z0-9_]{1,15}$/.test(expected)) return false;
    try {
        const lines = groupedLines(await nativeLines(await captionCrop(view, frame)));
        const [header, second, third] = lines.filter(line => /[\p{L}\p{N}]/u.test(line.text));
        if (!header || !second || !third) return false;
        const account = header.text.match(/(?<!\S)@([a-z0-9_]{1,15})(?![a-z0-9_])/i);
        if (account?.[1]?.toLowerCase() !== expected
            || normalize(header.text.slice(0, account.index)).trim() !== normalize(author).trim()) return false;
        const belowHeader = (banner: Line) => header.y + header.h / 2 < banner.y
            && banner.y - header.y < 3 * Math.max(header.h, banner.h)
            && Math.abs(header.x - banner.x) * frame.w <= 2 * banner.h * frame.h;
        const strong = /^(?:翻[译譯]自\s*\p{L}|translated from\s+\p{L})/iu.test(second.text);
        return strong && belowHeader(second) && second.y + second.h / 2 < third.y;
    } catch { return false; }
}

// A merged AX label can be the original even while X displays a translation.
// This check returns a veto only, never an input point or a substitute identity.
export async function originalCaptionVisible(view: Pick<CardInput, 'image' | 'screen'>, frame: Rect, text: string, author?: string): Promise<boolean> {
    const letters = (value: string) => normalize(value).replace(/ /g, '');
    const original = letters(text);
    if (!original || frame.y < 0 || frame.x < 0) return false;
    try {
        const crop = await captionCrop(view, frame);
        const boxes = await nativeLines(crop);
        const lines = groupedLines(boxes);
        if ([boxes, lines].some(rows => translationMarker.test(rows.map(line => line.text).join(' ')))) return false;
        const authorName = letters(author ?? '');
        if (authorName && /^[A-Za-z]+(?: [A-Za-z]+)+$/.test(text) && original.length <= 12) {
            // A short Latin line can vanish or be rewritten in the CJK-first
            // pass. Permit only an exact, high-confidence line directly below
            // the same author and an account header in the Latin-first pass.
            const localized = await nativeLines(crop, 'japanese');
            if (translationMarker.test(localized.map(line => line.text).join(' '))) return false;
            const latin = await nativeLines(crop, 'handle');
            const grouped = groupedLines([...latin]).filter(line => letters(line.text));
            if ([latin, grouped].some(rows => translationMarker.test(rows.map(line => line.text).join(' ')))) return false;
            const [header, candidate] = grouped;
            const closeEnough = candidate && candidate.text.length === text.length
                && [...candidate.text].filter((char, i) => char !== text[i]).length <= 1;
            return !!header && !!candidate && !!closeEnough
                && letters(header.text).startsWith(authorName) && /@[A-Za-z0-9_]{1,15}\b/.test(header.text)
                && header.y + header.h / 2 < candidate.y
                && candidate.y - header.y <= 3 * Math.max(header.h, candidate.h)
                && Math.abs(header.x - candidate.x) * frame.w <= Math.max(header.h, candidate.h) * frame.h;
        }
        const textLines = lines.filter(line => letters(line.text));
        const [mark, a, b] = textLines;
        // An isolated toolbar glyph may be the only recognized box in the
        // header band. It must lie wholly beyond both following text lines.
        const icon = mark && a && b && /^[a-z]$/i.test(mark.text.trim())
            && mark.y + mark.h <= a.y && mark.x > Math.max(a.x + a.w, b.x + b.w);
        const [first, second] = icon ? [a, b] : textLines;
        if (!first) return false;
        const name = letters(author ?? '');
        // A short comment may be the only recognized box. A prefix or a
        // normalized match is insufficient here: require the entire raw text.
        if (!second) return !!name && name !== original && first.text === text && !first.text.includes('@');
        if (first.y + first.h / 2 >= second.y) return false;
        const header = !icon && (/@[a-z0-9_]/i.test(first.text) || !!name && letters(first.text).startsWith(name));
        // When Vision omits the author, require BOTH leading lines, aligned and
        // forming one continuous original prefix. Never search deeper for a hit.
        if (!header && Math.abs(first.x - second.x) * frame.w > Math.max(first.h, second.h) * frame.h) return false;
        const body = header ? letters(second.text) : letters(first.text + second.text);
        return ocrPrefix(original, body);
    } catch { return false; }
}

async function readCaption(s: Screenshot, frame: Rect, view: Rect, avatar: Point, text: string): Promise<{ first: Line; bottom: number } | null> {
    const target = normalize(text);
    if (target.replace(/ /g, '').length < 4 || target.length > 240 || more.test(text)) return null;
    const starts = avatar.y - 3;
    const right = frame.x + frame.w - 8;
    const left = frame.x + 59;
    let end = Math.min(frame.y + frame.h - 11, view.y + view.h, starts + 178);
    // A wide uninterrupted non-background run is media/overlay, not body glyphs.
    // End the OCR crop before the first three rows exhibiting that pattern.
    for (let y = starts + 3, run = 0; y <= end; y++) {
        const mostlyNotWhite = fraction(s, { x: left + 4, y, w: right - left - 8, h: 0.5 }, c => !white(c), 2) > 0.57;
        run = mostlyNotWhite ? run + 1 : 0;
        if (run === 3) { end = y - 2; break; }
    }
    if (end - starts < 14) return null;
    const crop = { left: Math.floor(left * s.sx), top: Math.floor(starts * s.sy),
        width: Math.floor(right * s.sx) - Math.floor(left * s.sx), height: Math.floor(end * s.sy) - Math.floor(starts * s.sy) };
    const image = await sharp(s.image).extract(crop).extend({ top: 12, bottom: 12, left: 12, right: 12, background: 'white' }).png().toBuffer();
    const local = CJK.test(text);
    const rasterW = crop.width + 24;
    const rasterH = crop.height + 24;
    const raw = local ? (await nativeLines(image)).map(line => ({ text: line.text,
        x: line.x * rasterW, y: line.y * rasterH, w: line.w * rasterW, h: line.h * rasterH,
    })) : wordLines(await recognizeWords(image));
    const pixelSlack = .5 / s.sy;
    const lines = raw.map(line => ({ text: line.text,
        x: (line.x + crop.left - 12) / s.sx, y: (line.y + crop.top - 12) / s.sy, w: line.w / s.sx, h: line.h / s.sy,
    })).filter(l => l.h >= 7 && l.h <= 21 && l.w >= 10 && l.x >= left && l.x + l.w <= right
        && l.y >= starts + 1 - pixelSlack && l.y + l.h <= end - 1).sort((a, b) => a.y - b.y);
    const first = lines[0];
    if (!first || first.x > left + 15 || first.y > starts + 11) return null;
    let joined = '';
    let previous: Line | undefined;
    for (let i = 0; i < lines.length; i++) {
        const line = lines[i]!;
        if ((previous && (line.y - previous.y < 13 || line.y - previous.y > 48)) || more.test(line.text)) return null;
        if (fraction(s, line, white, 1) < 0.48 || fraction(s, line, blue, 1) > 0.08) return null;
        joined = normalize(`${joined} ${line.text}`);
        if (joined === target) {
            const next = lines[i + 1];
            if (next && next.y - line.y < 31 && !more.test(next.text)) return null;
            if (normalize(lines.slice(i + 1).map(l => l.text).join(' ')).includes(target)) return null;
            return { first, bottom: line.y + line.h };
        }
        if (!target.startsWith(joined)) return null;
        previous = line;
    }
    return null;
}

// Independent light-mode glyph silhouettes in the first four toolbar lanes.
// A white heart-shaped region alone is not a Like button: the reply bubble,
// repost arrows and analytics bars must be on the same baseline beside it.
const BUBBLE = [
    '...#########....', '..############..', '.##.........###.', '.##..........##.',
    '##............##', '##............##', '##............##', '##............##',
    '##............##', '.##...........#.', '.##..........##.', '..######...###..',
    '...#####..###...', '......######....', '......####......', '......##........',
];
const REPOST = [
    '..##...######...', '..##....#####...', '.####.......##..', '#####.......##..',
    '#.###.......##..', '..##........##..', '..##........##..', '..##........##..',
    '..##........##..', '..##........##..', '..##........##..', '..##.......###.#',
    '..##.......#####', '..##.......####.', '...#####....##..', '...######...##..',
];
const HEART = [
    '..####....####..', '.##############.', '##....####....##', '##.....##.....##',
    '##............##', '##............##', '##............##', '.##..........##.',
    '.##..........##.', '..##........##..', '...##......##...', '...###....###...',
    '....###..###....', '.....######.....', '.......##.......', '................',
];
const FILLED_HEART = HEART.map(row => row.includes('#')
    ? row.slice(0, row.indexOf('#')) + '#'.repeat(row.lastIndexOf('#') - row.indexOf('#') + 1) + row.slice(row.lastIndexOf('#') + 1)
    : row);
const CHART = [
    '.....##.........', '.....##.........', '.....##.........', '.....##.........',
    '.....##.......##', '.....##.......##', '.....##.......##', '##...##.......##',
    '##...##.......##', '##...##.......##', '##...##..##...##', '##...##..##...##',
    '##...##..##...##', '##...##..##...##', '##...##..##...##', '##...##..##...##',
];
const toolbarGray = ([r, g, b]: RGB) => r >= 61 && r <= 144 && g - r >= 6 && g - r <= 25 && b - g >= 5 && b - g <= 26;
const toolbarPink = ([r, g, b]: RGB) => r > 218 && g < 110 && b >= 102 && b < 179 && b - g > 48;

type Glyph = Rect & { center: Point };

function glyph(s: Screenshot, x: number, bottom: number, mask: string[], color: (p: RGB) => boolean,
    w: [number, number], h: [number, number], threshold: number): Glyph | null {
    let l = Infinity;
    let r = -Infinity;
    let t = Infinity;
    let b = -Infinity;
    for (let y = bottom - 34; y <= bottom - 11; y += .5) {
        for (let px = x - 2.5; px < x + w[1] + 1; px += .5) {
            if (!color(s.pixel(px, y))) continue;
            l = Math.min(l, px); r = Math.max(r, px + .5);
            t = Math.min(t, y); b = Math.max(b, y + .5);
        }
    }
    if (r - l < w[0] || r - l > w[1] || b - t < h[0] || b - t > h[1] || Math.abs(l - x) > 2.5) return null;
    const bounds = { x: l, y: t, w: r - l, h: b - t };
    let actual = 0;
    let expected = 0;
    let intersect = 0;
    for (let dy = 0; dy < 16; dy++) {
        for (let dx = 0; dx < 16; dx++) {
            const expectedInk = mask[dy]![dx] === '#';
            const { w: width, h: height } = bounds;
            const patch = { x: l + dx * width / 16, y: t + dy * height / 16, w: width / 16, h: height / 16 };
            const actualInk = fraction(s, patch, color, .33) >= .38;
            if (actualInk) actual++;
            if (expectedInk) expected++;
            if (actualInk && expectedInk) intersect++;
        }
    }
    if (2 * intersect / (actual + expected) < threshold) return null;
    return { ...bounds, center: { x: (l + r) / 2, y: (t + b) / 2 } };
}

function actionToolbar(s: Screenshot, frame: Rect, view: Rect, afterCaption: number): { reply: Point; heart: Point; like: 'liked' | 'unliked' } | null {
    const bottom = frame.y + frame.h;
    const left = frame.x + 62;
    // A standard iPhone card leaves fixed margins for avatar and trailing
    // Save/Share controls; the four larger lanes divide the remaining width.
    const laneWidth = (frame.w - 119) / 4;
    const inView = { x: left - 3, y: bottom - 35, w: laneWidth * 3 + 17, h: 31 };
    if (!within(inView, view) || !within({ x: inView.x + inView.w, y: inView.y + inView.h }, view)
        || inView.y < afterCaption + 5) return null;
    const reply = glyph(s, left, bottom, BUBBLE, toolbarGray, [13, 18], [11, 17], .64);
    const repost = glyph(s, left + laneWidth, bottom, REPOST, toolbarGray, [15, 20], [10, 16], .47);
    const outline = glyph(s, left + 2 * laneWidth, bottom, HEART, toolbarGray, [13, 18], [11, 17], .67);
    const fill = glyph(s, left + 2 * laneWidth, bottom, FILLED_HEART, toolbarPink, [13, 18], [11, 17], .76);
    const analytics = glyph(s, left + 3 * laneWidth, bottom, CHART, toolbarGray, [10, 15], [11, 17], .56);
    const heart = outline ?? fill;
    if (!reply || !repost || !heart || !analytics || (outline && fill)) return null;
    const mid = { x: heart.x + heart.w * .30, y: heart.y + heart.h * .33, w: heart.w * .4, h: heart.h * .29 };
    if (outline && (fraction(s, mid, white, .5) < .92 || fraction(s, heart, toolbarPink, .5) > .01)) return null;
    if (fill && (fraction(s, mid, toolbarPink, .5) < .9 || fraction(s, heart, toolbarGray, .5) > .02)) return null;
    const centers = [reply, repost, heart, analytics].map(g => g.center.y);
    if (Math.max(...centers) - Math.min(...centers) > 3 || centers.some(y => bottom - y < 16 || bottom - y > 29)) return null;
    const strip = { x: left - 3, y: heart.center.y + 9, w: inView.w, h: 4 };
    if (fraction(s, strip, white, 1) < 0.95 || fraction(s, inView, blue, 1) > .01) return null;
    return { reply: reply.center, heart: heart.center, like: fill ? 'liked' : 'unliked' };
}

async function profileOpeningLine(s: Screenshot, frame: Rect, view: Rect, avatar: Point, text: string): Promise<Line | null> {
    // For an open-post tap the first line is the target. A final single wrapped
    // kana can be a low-quality OCR observation even with the whole body visible.
    // Restrict this extra check to an ordinary profile card and corroborate the
    // text above that character using a language-specific crop.
    const target = normalize(text);
    if (!/[\p{Script=Hiragana}\p{Script=Katakana}]/u.test(target) || target.length < 26 || link.test(text) || more.test(text)) return null;
    const row = actionToolbar(s, frame, view, avatar.y + 25);
    if (!row) return null;
    const left = frame.x + 57;
    const top = avatar.y - 5;
    const right = frame.x + frame.w - 8;
    const bottom = Math.min(row.reply.y - 14, row.heart.y - 14);
    if (bottom - top < 46 || bottom - top > 82 || fraction(s, { x: left, y: top, w: right - left, h: bottom - top }, white, 1) < .83) return null;
    const crop = { left: Math.round(left * s.sx), top: Math.round(top * s.sy),
        width: Math.floor((right - left) * s.sx), height: Math.floor((bottom - top) * s.sy) };
    const padding = 20;
    const image = await sharp(s.image).extract(crop).extend({ top: padding, bottom: padding, left: padding, right: padding, background: 'white' }).png().toBuffer();
    const lines = (await nativeLines(image, 'japanese')).map(line => ({ text: line.text,
        x: (line.x * (crop.width + 2 * padding) + crop.left - padding) / s.sx,
        y: (line.y * (crop.height + 2 * padding) + crop.top - padding) / s.sy,
        w: line.w * (crop.width + 2 * padding) / s.sx, h: line.h * (crop.height + 2 * padding) / s.sy,
    })).sort((a, b) => a.y - b.y);
    if (lines.length !== 3) return null;
    const [first, second, last] = lines as [Line, Line, Line];
    const insideBody = (line: Line) => line.x >= left && line.x + line.w <= right && line.y >= top && line.y + line.h <= bottom
        && fraction(s, line, white, 1) >= .48 && fraction(s, line, blue, 1) <= .02 && !more.test(line.text);
    if (!lines.every(insideBody) || first.y > top + 12 || [first, second, last].some(l => l.x > left + 14)
        || first.h < 7 || first.h > 23 || second.h < 7 || second.h > 23 || last.h < 5 || last.h > 23
        || second.y - first.y < 13 || second.y - first.y > 27 || last.y - second.y < 13 || last.y - second.y > 27
        || last.w < 4 || last.w > 18 || normalize(last.text).length !== 1) return null;
    const prefix = normalize(first.text);
    const recognized = normalize(second.text);
    const continuation = target.slice(prefix.length, -1);
    if (prefix.length < 12 || !target.startsWith(prefix) || continuation.length < 12 || recognized.length !== continuation.length
        || !/[ァ-ヺ]$/u.test(target)) return null;
    const lastText = normalize(last.text);
    if (lastText !== target.at(-1) && !/^[a-z0-9]$/i.test(lastText)) return null;
    const differences = [...recognized].map((char, i) => char === continuation[i] ? '' : `${continuation[i]}${char}`).filter(Boolean);
    if (differences.length > 1 || differences.some(pair => pair !== 'ッツ' && pair !== 'ツッ')) return null;
    return first;
}

export async function locateInCard(input: CardInput): Promise<(Point & { like?: 'liked' | 'unliked' }) | null> {
    try {
        const { frame, kind, text } = input;
        if (Object.values(frame).some(value => !Number.isFinite(value)) || Math.abs(frame.x) > 1
            || Math.abs(frame.w - input.screen.width) > 2 || frame.h < 70 || !text.trim()) return null;
        const s = await decode(input);
        if (!s) return null;
        const view = viewport(s, input);
        if (!view) return null;
        const avatar = authorAvatar(s, frame, view);
        if (!avatar) return null;
        const caption = await readCaption(s, frame, view, avatar, text);
        if (kind === 'avatar') return caption ? { x: Math.round(avatar.x), y: Math.round(avatar.y) } : null;
        if (kind === 'like' || kind === 'comment') {
            if (!caption) return null;
            const row = actionToolbar(s, frame, view, caption.bottom);
            if (!row) return null;
            const target = kind === 'like' ? row.heart : row.reply;
            const point = { x: Math.round(target.x), y: Math.round(target.y) };
            return kind === 'like' ? { ...point, like: row.like } : point;
        }
        const first = caption?.first ?? (input.profileTabsBottom === undefined ? null : await profileOpeningLine(s, frame, view, avatar, text));
        if (!first || link.test(text) || link.test(first.text)) return null;
        const point = { x: Math.round(first.x + first.w / 2), y: Math.round(first.y + first.h / 2) };
        return within(point, frame, 5) && within(point, view, 4) ? point : null;
    } catch {
        // Bad input, unsupported theme/layout, unavailable or inconclusive OCR:
        // never infer a tap from the AX frame alone.
        return null;
    }
}
