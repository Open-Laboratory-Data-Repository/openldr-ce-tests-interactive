import { test } from 'node:test';
import assert from 'node:assert/strict';
import { deflateSync, crc32 } from 'node:zlib';
import { decodePng, fitForModel } from '../tools/local-agent/picture.mjs';

function chunk(type, data) {
  const head = Buffer.alloc(4);
  head.writeUInt32BE(data.length);
  const body = Buffer.concat([Buffer.from(type, 'latin1'), data]);
  const tail = Buffer.alloc(4);
  tail.writeUInt32BE(crc32(body) >>> 0);
  return Buffer.concat([head, body, tail]);
}

// rows: one Buffer of raw (already filtered) bytes per row; filters: the filter type of each row.
function png({ width, height, colorType, depth = 8, rows, filters = [], interlace = 0, palette = null, trns = null }) {
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = depth; ihdr[9] = colorType; ihdr[12] = interlace;
  const raw = Buffer.concat(rows.map((r, i) => Buffer.concat([Buffer.from([filters[i] ?? 0]), r])));
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', ihdr),
    ...(palette ? [chunk('PLTE', palette)] : []),
    ...(trns ? [chunk('tRNS', trns)] : []),
    chunk('IDAT', deflateSync(raw)),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

const RGB_4x2 = [
  Buffer.from([255, 0, 0, 0, 255, 0, 0, 0, 255, 10, 20, 30]),
  Buffer.from([1, 2, 3, 4, 5, 6, 7, 8, 9, 250, 251, 252]),
];

test('an 8-bit RGB picture decodes to its own bytes', () => {
  const p = decodePng(png({ width: 4, height: 2, colorType: 2, rows: RGB_4x2 }));
  assert.equal(p.width, 4);
  assert.equal(p.height, 2);
  assert.deepEqual([...p.rgb], [...Buffer.concat(RGB_4x2)]);
});

test('a see-through pixel is laid over white', () => {
  const p = decodePng(png({ width: 2, height: 1, colorType: 6, rows: [Buffer.from([10, 20, 30, 255, 200, 100, 0, 0])] }));
  assert.deepEqual([...p.rgb], [10, 20, 30, 255, 255, 255]);
});

test('grey, grey with alpha and palette pictures become RGB', () => {
  assert.deepEqual([...decodePng(png({ width: 2, height: 1, colorType: 0, rows: [Buffer.from([0, 200])] })).rgb], [0, 0, 0, 200, 200, 200]);
  assert.deepEqual([...decodePng(png({ width: 1, height: 1, colorType: 4, rows: [Buffer.from([0, 255])] })).rgb], [0, 0, 0]);
  const pal = png({ width: 2, height: 1, colorType: 3, rows: [Buffer.from([1, 0])], palette: Buffer.from([9, 8, 7, 1, 2, 3]) });
  assert.deepEqual([...decodePng(pal).rgb], [1, 2, 3, 9, 8, 7]);
  // 1 bit a pixel: 10100000 is pixels 1,0,1 of a 3-pixel row.
  const bits = png({ width: 3, height: 1, colorType: 3, depth: 1, rows: [Buffer.from([0b10100000])], palette: Buffer.from([0, 0, 0, 255, 255, 255]) });
  assert.deepEqual([...decodePng(bits).rgb], [255, 255, 255, 0, 0, 0, 255, 255, 255]);
});

// Filters a row the way a PNG writer does, so the reader must undo it.
function filterRow(type, row, prev, bpp) {
  const out = Buffer.alloc(row.length);
  for (let i = 0; i < row.length; i += 1) {
    const a = i >= bpp ? row[i - bpp] : 0;
    const b = prev ? prev[i] : 0;
    const c = prev && i >= bpp ? prev[i - bpp] : 0;
    let pred = 0;
    if (type === 1) pred = a;
    else if (type === 2) pred = b;
    else if (type === 3) pred = (a + b) >> 1;
    else if (type === 4) {
      const p = a + b - c;
      const pa = Math.abs(p - a); const pb = Math.abs(p - b); const pc = Math.abs(p - c);
      pred = pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
    }
    out[i] = (row[i] - pred) & 255;
  }
  return out;
}

test('each row filter is undone', () => {
  for (const type of [1, 2, 3, 4]) {
    const rows = [RGB_4x2[0], filterRow(type, RGB_4x2[1], RGB_4x2[0], 3)];
    const p = decodePng(png({ width: 4, height: 2, colorType: 2, rows, filters: [0, type] }));
    assert.deepEqual([...p.rgb], [...Buffer.concat(RGB_4x2)], `filter ${type}`);
  }
});

test('a file this reader does not know is refused with a reason', () => {
  const good = png({ width: 4, height: 2, colorType: 2, rows: RGB_4x2 });
  assert.throws(() => decodePng(png({ width: 4, height: 2, colorType: 2, rows: RGB_4x2, interlace: 1 })), /not a PNG this reader knows: interlaced/);
  assert.throws(() => decodePng(good.subarray(0, good.length >> 1)), /not a PNG this reader knows/);
  assert.throws(() => decodePng(Buffer.from('GIF89a, not a png at all')), /not a PNG this reader knows/);
  assert.throws(() => decodePng(png({ width: 4, height: 2, colorType: 2, rows: [RGB_4x2[0]] })), /not a PNG this reader knows/);
});

const flat = (width, height, [r, g, b]) => {
  const rgb = Buffer.alloc(width * height * 3);
  for (let i = 0; i < rgb.length; i += 3) { rgb[i] = r; rgb[i + 1] = g; rgb[i + 2] = b; }
  return { width, height, rgb };
};
const bytesOf = (url) => Buffer.from(url.slice(url.indexOf('base64,') + 7), 'base64');

test('a screen-sized picture is fitted to the engine', () => {
  const f = fitForModel(flat(1600, 1000, [10, 20, 30]));
  assert.equal(f.width % 48, 0);
  assert.equal(f.height % 48, 0);
  assert.ok((f.width / 48) * (f.height / 48) <= 1120);
  assert.ok(Math.abs(f.width / f.height - 1.6) / 1.6 < 0.05, `${f.width}x${f.height}`);
  assert.ok(f.width >= 1200, 'not shrunk more than the limit asks');
  assert.ok(f.url.startsWith(`data:image/x-rgb;w=${f.width};h=${f.height};base64,`));
  const bytes = bytesOf(f.url);
  assert.equal(bytes.length, f.width * f.height * 3);
  assert.deepEqual([bytes[0], bytes[1], bytes[2], bytes.at(-3), bytes.at(-2), bytes.at(-1)], [10, 20, 30, 10, 20, 30]);
});

test('a large picture is shrunk to fit, and a tiny one is grown to one patch', () => {
  const big = fitForModel(flat(4000, 3000, [1, 2, 3]));
  assert.ok((big.width / 48) * (big.height / 48) <= 1120);
  assert.equal(big.width % 48 + big.height % 48, 0);
  const small = fitForModel(flat(50, 30, [1, 2, 3]));
  assert.deepEqual([small.width, small.height], [48, 48]);
  const few = fitForModel(flat(1600, 1000, [1, 2, 3]), { maxPatches: 140 });
  assert.ok((few.width / 48) * (few.height / 48) <= 140);
});

test('shrinking averages what is under each pixel', () => {
  // Left half black, right half white, 96 wide: at 48 wide each target pixel covers two of one colour.
  const width = 96; const height = 96;
  const rgb = Buffer.alloc(width * height * 3);
  for (let y = 0; y < height; y += 1) for (let x = 48; x < width; x += 1) rgb.fill(255, (y * width + x) * 3, (y * width + x) * 3 + 3);
  const f = fitForModel({ width, height, rgb }, { maxPatches: 1 });
  const bytes = bytesOf(f.url);
  assert.deepEqual([f.width, f.height], [48, 48]);
  assert.equal(bytes[0], 0);
  assert.equal(bytes[(47) * 3], 255);
});

test('16 bits a channel is read by its high byte (ImageMagick writes such files)', () => {
  // Two RGBA pixels, 8 bytes each: high byte then low byte of every channel.
  const row = Buffer.from([10, 99, 20, 99, 30, 99, 255, 255, 200, 1, 100, 1, 0, 1, 0, 0]);
  const p = decodePng(png({ width: 2, height: 1, colorType: 6, depth: 16, rows: [row] }));
  assert.deepEqual([...p.rgb], [10, 20, 30, 255, 255, 255]);
  const rgb = decodePng(png({ width: 1, height: 2, colorType: 2, depth: 16, rows: [Buffer.from([1, 0, 2, 0, 3, 0]), Buffer.from([4, 0, 5, 0, 6, 0])] }));
  assert.deepEqual([...rgb.rgb], [1, 2, 3, 4, 5, 6]);
  const grey = decodePng(png({ width: 2, height: 1, colorType: 0, depth: 16, rows: [Buffer.from([7, 200, 250, 3])] }));
  assert.deepEqual([...grey.rgb], [7, 7, 7, 250, 250, 250]);
  assert.throws(() => decodePng(png({ width: 1, height: 1, colorType: 3, depth: 16, rows: [Buffer.from([0, 0])], palette: Buffer.from([1, 2, 3]) })), /not a PNG this reader knows/);
});
