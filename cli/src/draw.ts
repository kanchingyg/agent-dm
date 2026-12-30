import { inflateSync } from "node:zlib";
import jpeg from "jpeg-js";
import type { Line, Seg } from "./lines";
import type { SavedMark } from "./store";

/** Pixels as red, green, blue, alpha. Alpha is always 255 here: JPEG has no transparency. */
export type Raster = { width: number; height: number; data: Uint8Array };
type Color = [number, number, number];
const RED: Color = [0xd9, 0x2d, 0x20];
const WHITE: Color = [255, 255, 255];

/** How a camera says the picture is turned, 1 when it does not. */
export function orientation(bytes: Uint8Array): number {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  try {
    for (let at = 2; view.getUint8(at) === 0xff && view.getUint8(at + 1) !== 0xda; at += 2 + view.getUint16(at + 2)) {
      if (view.getUint8(at + 1) !== 0xe1 || view.getUint32(at + 4) !== 0x45786966) continue; // "Exif"
      const tiff = at + 10;
      const little = view.getUint16(tiff) === 0x4949;
      const list = tiff + view.getUint32(tiff + 4, little);
      for (let i = 0, count = view.getUint16(list, little); i < count; i++) {
        if (view.getUint16(list + 2 + i * 12, little) === 0x112) return view.getUint16(list + 10 + i * 12, little);
      }
    }
  } catch {
    // cut short: nothing is said about turning
  }
  return 1;
}

function turn(image: Raster, how: number): Raster {
  if (!(how >= 2 && how <= 8)) return image;
  const { width: w, height: h } = image;
  const [width, height] = how >= 5 ? [h, w] : [w, h];
  const from = new Uint32Array(image.data.buffer, image.data.byteOffset, w * h);
  const to = new Uint32Array(w * h);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const [a, b] = how >= 5 ? [y, x] : [x, y];
      const sx = [2, 3, 7, 8].includes(how) ? w - 1 - a : a;
      const sy = [3, 4, 6, 7].includes(how) ? h - 1 - b : b;
      to[y * width + x] = from[sy * w + sx]!;
    }
  }
  return { width, height, data: new Uint8Array(to.buffer) };
}

/** The picture the right way up. */
export function decodeJpeg(bytes: Uint8Array): Raster {
  const { width, height, data } = jpeg.decode(bytes, { useTArray: true });
  return turn({ width, height, data }, orientation(bytes));
}
/** `quality` from 0 to 1, as in a browser. */
export const encodeJpeg = ({ width, height, data }: Raster, quality: number): Uint8Array => new Uint8Array(jpeg.encode({ width, height, data }, Math.round(quality * 100)).data);

/** A PNG over white. Enough for what sips and ImageMagick write: every depth, no interlacing. */
export function decodePng(bytes: Uint8Array): Raster {
  const file = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const parts: Buffer[] = [];
  let palette: Uint8Array = new Uint8Array();
  let clear: Uint8Array = new Uint8Array();
  for (let at = 8; at < file.length; at += 12 + file.readUInt32BE(at)) {
    const type = file.toString("latin1", at + 4, at + 8);
    const body = file.subarray(at + 8, at + 8 + file.readUInt32BE(at));
    if (type === "IDAT") parts.push(body);
    else if (type === "PLTE") palette = body;
    else if (type === "tRNS") clear = body;
  }
  const width = file.readUInt32BE(16);
  const height = file.readUInt32BE(20);
  const depth = file[24]!;
  const kind = file[25]!; // 0 gray, 2 color, 3 palette, 4 gray and alpha, 6 color and alpha
  const channels = { 0: 1, 2: 3, 3: 1, 4: 2, 6: 4 }[kind];
  if (!channels || file[28]) throw new Error("Unsupported PNG");
  const raw = inflateSync(Buffer.concat(parts));
  const row = Math.ceil((width * channels * depth) / 8);
  const back = Math.max(1, (channels * depth) >> 3);
  const data = new Uint8Array(width * height * 4);
  let above = new Uint8Array(row);
  for (let y = 0; y < height; y++) {
    const filter = raw[y * (row + 1)]!;
    const line = new Uint8Array(raw.subarray(y * (row + 1) + 1, (y + 1) * (row + 1)));
    for (let i = 0; filter && i < row; i++) {
      const a = i >= back ? line[i - back]! : 0;
      const b = above[i]!;
      const c = i >= back ? above[i - back]! : 0;
      const [da, db, dc] = [Math.abs(b - c), Math.abs(a - c), Math.abs(a + b - 2 * c)];
      line[i] = line[i]! + (filter === 1 ? a : filter === 2 ? b : filter === 3 ? (a + b) >> 1 : da <= db && da <= dc ? a : db <= dc ? b : c);
    }
    const sample = (i: number) => (depth === 8 ? line[i]! : depth === 16 ? line[i * 2]! : (line[(i * depth) >> 3]! >> (8 - depth - ((i * depth) & 7))) & ((1 << depth) - 1));
    for (let x = 0; x < width; x++) {
      const at = x * channels;
      const first = sample(at);
      const gray = depth < 8 ? (first * 255) / ((1 << depth) - 1) : first;
      const alpha = kind === 3 ? (clear[first] ?? 255) : kind === 4 ? sample(at + 1) : kind === 6 ? sample(at + 3) : 255;
      for (let c = 0; c < 3; c++) {
        const value = kind === 3 ? palette[first * 3 + c]! : kind & 2 ? sample(at + c) : gray;
        data[(y * width + x) * 4 + c] = Math.round(255 + ((value - 255) * alpha) / 255);
      }
      data[(y * width + x) * 4 + 3] = 255;
    }
    above = line;
  }
  return { width, height, data };
}

/** Each new pixel is the average of what it covers, so small text stays readable. */
export function scale(image: Raster, width: number, height: number): Raster {
  if (width === image.width && height === image.height) return image;
  // One direction at a time: `lines` rows of `from` pixels, written turned, so two passes end upright.
  const pass = (data: ArrayLike<number>, from: number, lines: number, to: number) => {
    const out = new Float32Array(to * lines * 4);
    for (let x = 0; x < to; x++) {
      const start = (x * from) / to;
      const end = ((x + 1) * from) / to;
      for (let i = Math.floor(start); i < Math.min(from, Math.ceil(end)); i++) {
        const share = (Math.min(end, i + 1) - Math.max(start, i)) / (end - start);
        for (let y = 0; y < lines; y++) for (let c = 0; c < 4; c++) out[(x * lines + y) * 4 + c]! += data[(y * from + i) * 4 + c]! * share;
      }
    }
    return out;
  };
  const turned = pass(image.data, image.width, image.height, width);
  return { width, height, data: Uint8Array.from(pass(turned, image.height, width, height), Math.round) };
}

/** Made smaller to fit, never larger. */
export function within(image: Raster, width: number, height: number): Raster {
  const by = Math.min(1, width / image.width, height / image.height);
  return scale(image, Math.max(1, Math.round(image.width * by)), Math.max(1, Math.round(image.height * by)));
}

/** The first try under 400,000 bytes, or the last. The server refuses over 600,000. */
export function encodeSmall(image: Raster, tries: [edge: number, quality: number][]): Uint8Array {
  let out = new Uint8Array();
  for (const [edge, quality] of tries) {
    out = new Uint8Array(encodeJpeg(within(image, edge, edge), quality));
    if (out.length <= 400_000) break;
  }
  return out;
}

/** Colors the part of an area where `inside` holds, with soft edges. */
function fill(image: Raster, [x0, y0, x1, y1]: [number, number, number, number], color: Color, inside: (x: number, y: number) => boolean = () => true): void {
  for (let y = Math.max(0, Math.floor(y0)); y < Math.min(image.height, y1); y++) {
    for (let x = Math.max(0, Math.floor(x0)); x < Math.min(image.width, x1); x++) {
      let hits = 0;
      for (const dy of [1 / 6, 0.5, 5 / 6]) {
        for (const dx of [1 / 6, 0.5, 5 / 6]) {
          const [px, py] = [x + dx, y + dy];
          if (px >= x0 && px < x1 && py >= y0 && py < y1 && inside(px, py)) hits++;
        }
      }
      const at = (y * image.width + x) * 4;
      for (let c = 0; hits && c < 3; c++) image.data[at + c] = Math.round(image.data[at + c]! + ((color[c]! - image.data[at + c]!) * hits) / 9);
    }
  }
}

function outline(image: Raster, { x, y, x2 = x, y2 = y }: SavedMark, thick: number, color: Color): void {
  const [left, right, top, bottom, half] = [Math.min(x, x2), Math.max(x, x2), Math.min(y, y2), Math.max(y, y2), thick / 2];
  fill(image, [left - half, top - half, right + half, top + half], color);
  fill(image, [left - half, bottom - half, right + half, bottom + half], color);
  fill(image, [left - half, top - half, left + half, bottom + half], color);
  fill(image, [right - half, top - half, right + half, bottom + half], color);
}

// Five columns by seven rows, one number per row.
const DIGITS = [
  [14, 17, 17, 17, 17, 17, 14], [4, 12, 4, 4, 4, 4, 14], [14, 17, 1, 2, 4, 8, 31], [31, 2, 4, 2, 1, 17, 14], [2, 6, 10, 18, 31, 2, 2],
  [31, 16, 30, 1, 1, 17, 14], [6, 8, 16, 30, 17, 17, 14], [31, 1, 2, 4, 8, 8, 8], [14, 17, 17, 14, 17, 17, 14], [14, 17, 17, 15, 1, 2, 12],
];

/** The marks drawn into a copy, the way the web app draws them. */
export function drawMarks(image: Raster, marks: SavedMark[]): Raster {
  const out = { ...image, data: new Uint8Array(image.data) };
  const r = Math.max(12, Math.max(image.width, image.height) / 50);
  for (const mark of marks) {
    if (mark.x2 !== undefined) {
      outline(out, mark, r / 2.4, WHITE);
      outline(out, mark, r / 4.5, RED);
    }
    // A box carries its number on the corner, kept inside the image.
    const at = (v: number, max: number) => Math.min(max - r * 1.15, Math.max(r * 1.15, v));
    const x = at(Math.min(mark.x, mark.x2 ?? mark.x), image.width);
    const y = at(Math.min(mark.y, mark.y2 ?? mark.y), image.height);
    const disc = (radius: number, color: Color) => fill(out, [x - radius, y - radius, x + radius, y + radius], color, (px, py) => Math.hypot(px - x, py - y) <= radius);
    disc(r * (1 + 1 / 12), WHITE);
    disc(r * (1 - 1 / 12), RED);
    const text = String(mark.n);
    const wide = text.length * 6 - 1;
    const dot = Math.min((r * 1.05) / 7, (r * 1.3) / wide);
    const [left, top] = [x - (wide * dot) / 2, y - 3.5 * dot];
    fill(out, [left, top, left + wide * dot, top + 7 * dot], WHITE, (px, py) => {
      const column = Math.floor((px - left) / dot);
      const row = DIGITS[Number(text[Math.floor(column / 6)])]?.[Math.floor((py - top) / dot)] ?? 0;
      return column % 6 < 5 && ((row >> (4 - (column % 6))) & 1) === 1;
    });
  }
  return out;
}

const hex = (image: Raster, x: number, y: number) => `#${((1 << 24) | (image.data[(y * image.width + x) * 4]! << 16) | (image.data[(y * image.width + x) * 4 + 1]! << 8) | image.data[(y * image.width + x) * 4 + 2]!).toString(16).slice(1)}`;

/**
 * An already small image as half blocks, two pixels to a character. Marks and the cursor are in the pixels of `full`,
 * and their numbers are written as text, since drawn ones would be too small to read.
 */
export function preview(small: Raster, full: { width: number; height: number } = small, marks: SavedMark[] = [], cursor?: { x: number; y: number }): Line[] {
  const [bx, by] = [small.width / full.width, small.height / full.height];
  const image = marks.length ? { ...small, data: new Uint8Array(small.data) } : small;
  const high = Math.ceil(image.height / 2);
  const over = new Map<number, Seg>();
  const write = (x: number, y: number, seg: Seg) => {
    const row = Math.max(0, Math.min(high - 1, Math.floor((y * by) / 2)));
    const from = Math.max(0, Math.min(image.width - seg.t.length, Math.floor(x * bx) - (seg.t.length >> 1)));
    [...seg.t].forEach((t, i) => from + i < image.width && over.set(row * image.width + from + i, { ...seg, t }));
  };
  for (const mark of marks) {
    if (mark.x2 !== undefined) {
      const inside = (v: number, by: number, size: number) => Math.min(size - 1, Math.floor(v * by)) + 0.5;
      outline(image, { ...mark, x: inside(mark.x, bx, image.width), y: inside(mark.y, by, image.height), x2: inside(mark.x2, bx, image.width), y2: inside(mark.y2!, by, image.height) }, 1, RED);
    }
    write(Math.min(mark.x, mark.x2 ?? mark.x), Math.min(mark.y, mark.y2 ?? mark.y), { t: ` ${mark.n} `, c: "#ffffff", bg: "#d92d20", b: true });
  }
  if (cursor) write(cursor.x, cursor.y, { t: "─┼─", c: "#000000", bg: "#fcd34d", b: true });
  return Array.from({ length: high }, (_, row) => {
    const line: Line = [];
    for (let x = 0; x < image.width; x++) {
      const seg = over.get(row * image.width + x) ?? { t: "▀", c: hex(image, x, row * 2), ...(row * 2 + 1 < image.height && { bg: hex(image, x, row * 2 + 1) }) };
      const last = line.at(-1);
      if (last && last.c === seg.c && last.bg === seg.bg && last.b === seg.b) last.t += seg.t;
      else line.push({ ...seg });
    }
    return line;
  });
}
