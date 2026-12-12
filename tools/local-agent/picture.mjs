// Reads a PNG file and fits it for the model engine, which takes raw RGB with sides in multiples of 48.
import { inflateSync } from 'node:zlib';

const SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const CHANNELS = { 0: 1, 2: 3, 3: 1, 4: 2, 6: 4 };
const PATCH = 48;

const bad = (why) => new Error(`not a PNG this reader knows: ${why}`);

// { width, height, rgb }: 3 bytes a pixel, rows from the top. A see-through pixel is laid over white.
export function decodePng(buffer) {
  if (!Buffer.isBuffer(buffer) || buffer.length < 8 || !buffer.subarray(0, 8).equals(SIGNATURE)) throw bad('no PNG signature');
  let head = null;
  let palette = null;
  let trns = null;
  const data = [];
  let ended = false;
  for (let at = 8; at + 8 <= buffer.length;) {
    const length = buffer.readUInt32BE(at);
    const type = buffer.toString('latin1', at + 4, at + 8);
    const body = buffer.subarray(at + 8, at + 8 + length);
    if (body.length < length) throw bad('the file is cut short');
    if (type === 'IHDR') head = body;
    else if (type === 'PLTE') palette = body;
    else if (type === 'tRNS') trns = body;
    else if (type === 'IDAT') data.push(body);
    else if (type === 'IEND') { ended = true; break; }
    at += 12 + length;
  }
  if (!head || head.length < 13) throw bad('no header');
  if (!ended) throw bad('the file is cut short');
  const width = head.readUInt32BE(0);
  const height = head.readUInt32BE(4);
  const depth = head[8];
  const colorType = head[9];
  if (head[12] !== 0) throw bad('interlaced');
  const channels = CHANNELS[colorType];
  if (!channels) throw bad(`colour type ${colorType}`);
  // 16 bits a channel is read by its high byte. Fewer than 8 bits only for grey and palette pictures.
  const wide = depth === 16 && colorType !== 3;
  if (depth !== 8 && !wide && !((colorType === 0 || colorType === 3) && [1, 2, 4].includes(depth))) throw bad(`${depth} bits with colour type ${colorType}`);
  const step = wide ? 2 : 1;
  if (colorType === 3 && !palette) throw bad('a palette picture with no palette');
  if (!width || !height || width * height > 40_000_000) throw bad('its size');

  let raw;
  try { raw = inflateSync(Buffer.concat(data)); } catch { throw bad('its data cannot be unpacked'); }
  const rowBytes = Math.ceil((width * channels * depth) / 8);
  if (raw.length < (rowBytes + 1) * height) throw bad('the picture data is cut short');
  const bpp = Math.max(1, (channels * depth) >> 3);

  const rgb = Buffer.alloc(width * height * 3);
  let prev = null;
  for (let y = 0; y < height; y += 1) {
    const start = y * (rowBytes + 1);
    const filter = raw[start];
    const row = raw.subarray(start + 1, start + 1 + rowBytes);
    if (filter > 4) throw bad(`row filter ${filter}`);
    for (let i = 0; i < rowBytes; i += 1) {
      const a = i >= bpp ? row[i - bpp] : 0;
      const b = prev ? prev[i] : 0;
      const c = prev && i >= bpp ? prev[i - bpp] : 0;
      let pred = 0;
      if (filter === 1) pred = a;
      else if (filter === 2) pred = b;
      else if (filter === 3) pred = (a + b) >> 1;
      else if (filter === 4) {
        const p = a + b - c;
        const pa = Math.abs(p - a);
        const pb = Math.abs(p - b);
        const pc = Math.abs(p - c);
        pred = pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
      }
      row[i] = (row[i] + pred) & 255;
    }
    prev = row;
    for (let x = 0; x < width; x += 1) {
      let r; let g; let bl; let alpha = 255;
      const at = x * channels * step;
      if (colorType === 2) { r = row[at]; g = row[at + step]; bl = row[at + 2 * step]; }
      else if (colorType === 6) { r = row[at]; g = row[at + step]; bl = row[at + 2 * step]; alpha = row[at + 3 * step]; }
      else if (colorType === 4) { r = g = bl = row[at]; alpha = row[at + step]; }
      else if (wide) { r = g = bl = row[at]; }
      else {
        // One sample a pixel, perhaps fewer than 8 bits: a grey level or a palette index.
        const v = depth === 8 ? row[x] : (row[(x * depth) >> 3] >> (8 - depth - ((x * depth) & 7))) & ((1 << depth) - 1);
        if (colorType === 3) {
          if (v * 3 + 2 >= palette.length) throw bad('a colour outside its palette');
          r = palette[v * 3]; g = palette[v * 3 + 1]; bl = palette[v * 3 + 2];
          if (trns && v < trns.length) alpha = trns[v];
        } else {
          r = g = bl = depth === 8 ? v : Math.round((v * 255) / ((1 << depth) - 1));
        }
      }
      if (alpha !== 255) {
        const k = alpha / 255;
        r = Math.round(r * k + 255 * (1 - k));
        g = Math.round(g * k + 255 * (1 - k));
        bl = Math.round(bl * k + 255 * (1 - k));
      }
      const o = (y * width + x) * 3;
      rgb[o] = r; rgb[o + 1] = g; rgb[o + 2] = bl;
    }
  }
  return { width, height, rgb };
}

// Shrinking averages the source pixels under each target pixel; growing takes the nearest.
function resize({ width, height, rgb }, w, h) {
  if (w === width && h === height) return rgb;
  const out = Buffer.alloc(w * h * 3);
  for (let y = 0; y < h; y += 1) {
    const y0 = Math.floor((y * height) / h);
    const y1 = Math.max(y0 + 1, Math.min(height, Math.floor(((y + 1) * height) / h)));
    for (let x = 0; x < w; x += 1) {
      const x0 = Math.floor((x * width) / w);
      const x1 = Math.max(x0 + 1, Math.min(width, Math.floor(((x + 1) * width) / w)));
      let r = 0; let g = 0; let b = 0;
      for (let sy = y0; sy < y1; sy += 1) {
        for (let sx = x0; sx < x1; sx += 1) {
          const o = (sy * width + sx) * 3;
          r += rgb[o]; g += rgb[o + 1]; b += rgb[o + 2];
        }
      }
      const n = (y1 - y0) * (x1 - x0);
      const o = (y * w + x) * 3;
      out[o] = Math.round(r / n); out[o + 1] = Math.round(g / n); out[o + 2] = Math.round(b / n);
    }
  }
  return out;
}

// The largest size that keeps the shape, has sides in multiples of 48 and at most maxPatches patches.
// { width, height, url }: url is the engine's own picture form.
export function fitForModel(picture, { maxPatches = 1120 } = {}) {
  const shape = picture.width / picture.height;
  let cols = Math.max(1, Math.round(picture.width / PATCH));
  let rows = Math.max(1, Math.round(picture.height / PATCH));
  if (cols * rows > maxPatches) {
    rows = Math.max(1, Math.floor(Math.sqrt(maxPatches / shape)));
    cols = Math.max(1, Math.floor(rows * shape));
    while (cols * rows > maxPatches && cols > 1) cols -= 1;
    while ((cols + 1) * rows <= maxPatches && (cols + 1) / rows <= shape) cols += 1;
  }
  const width = cols * PATCH;
  const height = rows * PATCH;
  const rgb = resize(picture, width, height);
  return { width, height, url: `data:image/x-rgb;w=${width};h=${height};base64,${rgb.toString('base64')}` };
}
