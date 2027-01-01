import assert from 'node:assert/strict';
import { test } from 'node:test';
import sharp from 'sharp';
import { denseAttachment, locateInCard, originalCaptionVisible, translatedCaptionVisible } from '../src/x/device/iph-vision.js';

test('媒体否决只看可见交集内的连续大块，不把行间空白、头像或邻卡当成附件', () => {
    for (const width of [128, 240, 384]) for (const bg of [0, 255]) {
        const height = width * 2;
        const data = Buffer.alloc(width * height, bg);
        const raster = { data, info: { width, height } };
        const screen = { width: 400, height: 800 };
        const band = (y: number, h: number) => ({ x: 0, y, w: screen.width, h });
        for (let y = 0; y < height; y++) {
            const start = y * width;
            data.fill(255 - bg, start + width / 8, start + width / 4);
            if (y >= width || y % 8 < 5) data.fill(255 - bg, start + width / 4, start + width * 7 / 8);
        }
        assert.equal(denseAttachment(raster, screen, band(0, 400)), false);
        assert.equal(denseAttachment(raster, screen, band(200, 400)), true);
        assert.equal(denseAttachment(raster, screen, band(400, 0)), false);
    }
});

const screen = { width: 393, height: 852 };
const frame = { x: 0, y: 174, w: 393, h: 174 };
const text = 'Bright mornings make the garden glow';
const normalBody = `
    <text x="62" y="219">Bright mornings make</text>
    <text x="62" y="239">the garden glow</text>`;

async function screenshot({ body = normalBody, top = 157, bottom = 769, scale = 3, shift = 0, extra = '' } = {}) {
    return sharp(Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="${screen.width * scale}"
        height="${screen.height * scale}" viewBox="0 0 393 852">
        <rect width="393" height="852" fill="white"/>
        <path d="M0 ${top}H393 M0 ${bottom}H393" stroke="#c7d6dc" stroke-width=".7"/>
        ${[39, 118, 197, 276, 355].map(x => `<circle cx="${x}" cy="${bottom + 24}" r="9" fill="#0f1419"/>`).join('')}
        <g transform="translate(0 ${shift})">
        <circle cx="31" cy="207" r="22" fill="#748436"/>
        <path d="M23 207Q30 188 42 207Q37 225 23 207" fill="#c9af80"/>
        <g fill="#0f1419" font-family="sans-serif" font-size="15">
            <text x="62" y="200" font-size="14">Rowan @rowan</text>${body}
        </g>
        <g fill="#778998"><circle cx="369" cy="191" r="1.4"/><circle cx="375" cy="191" r="1.4"/><circle cx="381" cy="191" r="1.4"/></g>
        </g>
        ${extra}
    </svg>`)).flatten().png().toBuffer();
}

function toolbar(heart: 'liked' | 'unliked' | 'ambiguous' = 'unliked', y = 318) {
    const gray = '#536471';
    const heartPath = 'M7.6 2.7C4.8 -1.1 .8 .6 .8 4.5C.8 8.2 4.5 11.5 7.6 14C10.7 11.5 14.4 8.2 14.4 4.5C14.4 .6 10.4 -1.1 7.6 2.7Z';
    return `<g transform="translate(0 ${y})" stroke-width="1.5" stroke="${gray}" fill="none">
        <path transform="translate(63)" d="M7 1H8.2C12 1 14.5 3.5 14.5 6.4S11.5 11.5 8 12L6 13.5V11.5C2.7 11 .5 9 .5 6.1C.5 3.3 3 1 7 1Z"/>
        <path transform="translate(130 1.2)" d="M1 5l3-3 3 3M4 2v8q0 2 2 2h5M12 1h2q2 0 2 2v8m-3-3 3 3 3-3"/>
        <path transform="translate(199 .8)" d="${heartPath}" fill="${heart === 'liked' ? '#f91880' : 'none'}"
            stroke="${heart === 'unliked' ? gray : '#f91880'}"/>
        ${heart === 'ambiguous' ? '<path d="M205 323h5v4h-5z" fill="#f91880" stroke="none"/>' : ''}
        <path transform="translate(269 1)" d="M0 13V7M4 13V0M8 13v-4M12 13V3"/>
    </g>`;
}

test('入详情前只核对原文，不返回触摸位置；翻译横幅、正文不符和无图都停止', { skip: process.platform !== 'darwin' }, async () => {
    const image = await screenshot();
    assert.equal(await originalCaptionVisible({ image, screen }, frame, text), true);
    assert.equal(await originalCaptionVisible({ image, screen }, frame, 'Unrelated source post'), false);
    const translated = await screenshot({ body: `<text x="62" y="219" font-family="PingFang SC">翻译自英语 · 查看原文</text>
        <text x="62" y="240">Bright mornings make</text>` });
    assert.equal(await originalCaptionVisible({ image: translated, screen }, frame, text), false);
    assert.equal(await originalCaptionVisible({ image: Buffer.alloc(0), screen }, frame, text), false);
});

test('译文横幅必须在指定作者的标题下方；不能从正文里找同样的字', { skip: process.platform !== 'darwin' }, async () => {
    const banner = '<text x="77" y="226" font-family="PingFang SC" font-size="17">翻译自韩语</text>';
    const body = '<text x="62" y="252" font-family="PingFang SC">今天的天空很不错</text>';
    const image = await screenshot({ body: banner + body });
    assert.equal(await translatedCaptionVisible({ image, screen }, frame, 'Rowan', 'rowan'), true);
    assert.equal(await translatedCaptionVisible({ image, screen }, frame, 'Rowan', 'rowan2'), false);
    assert.equal(await translatedCaptionVisible({ image, screen }, frame, 'Someone', 'rowan'), false);
    const misplaced = await screenshot({ body: body.replace('252', '221') + banner.replace('226', '252') });
    assert.equal(await translatedCaptionVisible({ image: misplaced, screen }, frame, 'Rowan', 'rowan'), false);
});

test('短拉丁正文必须是紧跟在作者之后的完整一行，不接受相似正文或翻译提示', { skip: process.platform !== 'darwin' }, async () => {
    const short = 'fk y ch';
    const line = (value: string, y: number, font = 'Helvetica') => `<text x="62" y="${y}" font-family="${font}">${value}</text>`;
    const capture = { ...frame, h: 87 };
    const image = await screenshot({ body: line(short, 218) + line('3', 248) });
    assert.equal(await originalCaptionVisible({ image, screen }, capture, short, 'Rowan'), true);
    assert.equal(await originalCaptionVisible({ image, screen }, capture, 'fk y', 'Rowan'), false);
    const translated = await screenshot({ body: line('translated from English', 217) + line(short, 243) });
    assert.equal(await originalCaptionVisible({ image: translated, screen }, capture, short, 'Rowan'), false);
});

test('locates a verified multiline caption in screen points instead of tapping its media', async () => {
    const image = await screenshot({ extra: '<rect x="62" y="250" width="310" height="52" fill="#2e5763"/>' });
    const point = await locateInCard({ image, screen, frame, text, kind: 'caption' });
    assert.ok(point && point.x > 62 && point.x < 214 && point.y >= 205 && point.y <= 222);
});

test('matches a Chinese caption through local macOS Vision', { skip: process.platform !== 'darwin' }, async () => {
    const zh = '今天的天空很不错';
    const image = await screenshot({ body: `<text x="62" y="219" font-family="PingFang SC,sans-serif">${zh}</text>` });
    const point = await locateInCard({ image, screen, frame, text: zh, kind: 'caption' });
    assert.ok(point && point.x >= 110 && point.x <= 135 && point.y >= 208 && point.y <= 219);
    assert.equal(await locateInCard({ image, screen, frame, text: '昨天的天空很不错', kind: 'caption' }), null);
});

test('locates the toolbar heart and comment at 2x scale only with a visible standard row', async () => {
    const image = await screenshot({ scale: 2, extra: toolbar() });
    const heart = await locateInCard({ image, screen, frame, text, kind: 'like' });
    assert.equal(heart?.like, 'unliked');
    assert.ok(heart.x >= 204 && heart.x <= 211 && heart.y >= 321 && heart.y <= 329);
    const comment = await locateInCard({ image, screen, frame, text, kind: 'comment' });
    assert.ok(comment && comment.x >= 67 && comment.x <= 73 && comment.y >= 321 && comment.y <= 329);
});

test('distinguishes a filled pink liked heart from unprovable pink states', async () => {
    const liked = await screenshot({ extra: toolbar('liked') });
    assert.equal((await locateInCard({ image: liked, screen, frame, text, kind: 'like' }))?.like, 'liked');
    const unknown = await screenshot({ extra: toolbar('ambiguous') });
    assert.equal(await locateInCard({ image: unknown, screen, frame, text, kind: 'like' }), null);
});

test('verifies a visible author avatar, but refuses a dynamically covered header', async () => {
    const up = { ...frame, y: 99 };
    const visible = await screenshot({ top: 59, shift: -75,
        extra: '<rect x="100" y="11" width="185" height="37" rx="18" fill="black"/>' });
    const p = await locateInCard({ image: visible, screen, frame: up, text, kind: 'avatar' });
    assert.ok(p && p.x >= 29 && p.x <= 33 && p.y >= 128 && p.y <= 135);
    const underHeader = await screenshot({ shift: -75,
        extra: '<rect x="0" y="100" width="393" height="58" fill="white"/><path d="M0 157H393" stroke="#c7d6dc"/>' });
    assert.equal(await locateInCard({ image: underHeader, screen, frame: up, text, kind: 'avatar' }), null);
});

test('展开的帖子详情没有时间线分隔线，需要匹配标题与返回箭头才能定位评论', async () => {
    const header = { back: { x: 16, y: 67, w: 44, h: 28 }, title: { x: 179, y: 71, w: 35, h: 21 } };
    const title = '<text x="180" y="87" font-size="16" font-family="sans-serif">Post</text>';
    const image = await screenshot({ top: 105, extra: title + '<path d="M25 74 L18 81 L25 88" stroke="black" stroke-width="2" fill="none"/>' });
    const input = { image, screen, frame, text, kind: 'caption' } as const;
    assert.equal(await locateInCard(input), null);
    assert.ok(await locateInCard({ ...input, detailHeader: header }));
    assert.equal(await locateInCard({ ...input, detailHeader: { ...header, back: { ...header.back, y: 13 } } }), null);
    assert.equal(await locateInCard({ ...input, image: await screenshot({ top: 105, extra: title }), detailHeader: header }), null);
});

const profileHeader = `
    <rect width="393" height="147" fill="#a8a8a8"/>
    <g fill="#151a20" font-family="sans-serif" font-size="15">
        <text x="36" y="442">Posts</text><text x="171" y="442">Replies</text>
        <text x="242" y="442">Reposts</text><text x="326" y="442">Media</text>
    </g>
    <path d="M0 459H393" stroke="#e9ebed"/>
    <path d="M23 457.5H122" stroke="#0f1419" stroke-width="2" stroke-linecap="round"/>`;

test('checks the profile Posts tab against the screenshot before locating the card', async () => {
    const profileFrame = { ...frame, y: 459 };
    const image = await screenshot({ shift: 285, extra: profileHeader });
    const input = { image, screen, frame: profileFrame, text, kind: 'caption' } as const;
    const p = await locateInCard({ ...input, profileTabsBottom: 459 });
    assert.ok(p && p.y > 488 && p.y < 510);
    assert.equal(await locateInCard(input), null);
    assert.equal(await locateInCard({ ...input, profileTabsBottom: 465 }), null);
});

test('opens a verified Japanese profile caption with a short ambiguous wrap without authorizing a reaction', { skip: process.platform !== 'darwin' }, async () => {
    const first = '図書館で小説を読みました';
    const second = 'カタカナだけでメモをいくつも書きました';
    const body = `<g font-family="Hiragino Sans,sans-serif">
        <text x="62" y="218">${first}</text><text x="62" y="238">${second}</text><text x="62" y="258">7</text>
    </g>`;
    const image = await screenshot({ shift: 285, body, extra: profileHeader + toolbar('unliked', 558) });
    const input = { image, screen, frame: { ...frame, y: 459, h: 129 }, profileTabsBottom: 459, text: `${first}${second}ト` };
    const p = await locateInCard({ ...input, kind: 'caption' });
    assert.ok(p && p.x > 120 && p.x < 175 && p.y > 486 && p.y < 506);
    assert.equal(await locateInCard({ ...input, kind: 'caption', text: `${first}${second.replace('メモ', '写真')}ト` }), null);
    assert.equal(await locateInCard({ ...input, kind: 'like' }), null);
});

test('uses the observed bottom dock rather than a fixed coordinate', async () => {
    const down = { ...frame, y: 589 };
    const visible = await screenshot({ shift: 415, extra: toolbar('unliked', 733) });
    const p = await locateInCard({ image: visible, screen, frame: down, text, kind: 'like' });
    assert.ok(p && p.y >= 737 && p.y <= 746);
    const nearDock = await screenshot({ shift: 415, bottom: 754, extra: toolbar('unliked', 733) });
    assert.equal(await locateInCard({ image: nearDock, screen, frame: down, text, kind: 'like' }), null);
});

test('does not treat the area reserved for a persistent reply shelf as part of a card', async () => {
    const down = { ...frame, y: 572 };
    const controls = toolbar('unliked', 716);
    const visible = await screenshot({ shift: 398, extra: controls });
    assert.equal((await locateInCard({ image: visible, screen, frame: down, text, kind: 'like' }))?.like, 'unliked');
    const replyShelf = await screenshot({ shift: 398,
        extra: `${controls}<rect x="9" y="741" width="375" height="34" rx="17" fill="#eff3f4"/>` });
    assert.equal(await locateInCard({ image: replyShelf, screen, frame: down, text, kind: 'like' }), null);
});

test('refuses ad labels, media-only cards, and repeated text even when other geometry matches', async () => {
    const ad = await screenshot({ extra: '<text x="348" y="197" fill="#536471" font-size="14">Ad</text>' });
    assert.equal(await locateInCard({ image: ad, screen, frame, text, kind: 'avatar' }), null);
    const withoutCaption = await screenshot({ body: '', extra: `<rect x="62" y="204" width="323" height="94" fill="#447080"/>${toolbar()}` });
    assert.equal(await locateInCard({ image: withoutCaption, screen, frame, text, kind: 'like' }), null);
    const duplicate = await screenshot({ body: `${normalBody}<g transform="translate(0 62)">${normalBody}</g>` });
    assert.equal(await locateInCard({ image: duplicate, screen, frame, text, kind: 'caption' }), null);
});

test('refuses body and adjacent-card glyphs, footer occlusion, and an incompatible screenshot', async () => {
    const falseToolbar = await screenshot({ extra: toolbar('unliked', 273) + toolbar('unliked', 350) });
    assert.equal(await locateInCard({ image: falseToolbar, screen, frame, text, kind: 'like' }), null);
    const ambiguousOverlay = await screenshot({ extra: toolbar() + '<circle cx="206" cy="329" r="12" fill="#1d9bf0"/>' });
    assert.equal(await locateInCard({ image: ambiguousOverlay, screen, frame, text, kind: 'like' }), null);
    const realToolbar = await screenshot({ extra: toolbar() });
    assert.equal(await locateInCard({ image: realToolbar, screen: { ...screen, height: 860 }, frame, text, kind: 'caption' }), null);
    assert.equal(await locateInCard({ image: Buffer.from('not PNG'), screen, frame, text, kind: 'caption' }), null);
});
