import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import zlib from 'node:zlib';

/**
 * 纯 Node 生成抗锯齿 512x512 应用图标（PNG + Windows ICO）。
 * 图案：靛蓝-紫罗兰渐变圆角卡片 + 白色 DAG 多 Agent 菱形编排拓扑。
 */

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const buildDir = path.resolve(__dirname, '../build');
fs.mkdirSync(buildDir, { recursive: true });

// CRC32 表（PNG chunk 校验用）
const CRC_TABLE = new Uint32Array(256);
for (let i = 0; i < 256; i++) {
  let c = i;
  for (let k = 0; k < 8; k++) c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
  CRC_TABLE[i] = c >>> 0;
}

function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function pngChunk(type, data) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length, 0);
  const typeBuf = Buffer.from(type, 'ascii');
  const crcBuf = Buffer.alloc(4);
  crcBuf.writeUInt32BE(crc32(Buffer.concat([typeBuf, data])), 0);
  return Buffer.concat([len, typeBuf, data, crcBuf]);
}

function encodePng(width, height, rgba) {
  const sig = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // RGBA
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;

  const raw = Buffer.alloc((width * 4 + 1) * height);
  for (let y = 0; y < height; y++) {
    raw[y * (width * 4 + 1)] = 0;
    rgba.copy(raw, y * (width * 4 + 1) + 1, y * width * 4, (y + 1) * width * 4);
  }
  const idat = zlib.deflateSync(raw, { level: 9 });
  return Buffer.concat([sig, pngChunk('IHDR', ihdr), pngChunk('IDAT', idat), pngChunk('IEND', Buffer.alloc(0))]);
}

function clamp(v, lo, hi) {
  return v < lo ? lo : v > hi ? hi : v;
}

function smoothstep(edge0, edge1, x) {
  const t = clamp((x - edge0) / (edge1 - edge0), 0, 1);
  return t * t * (3 - 2 * t);
}

function sdfRoundedBox(px, py, bx, by, r) {
  const qx = Math.abs(px) - bx + r;
  const qy = Math.abs(py) - by + r;
  return Math.hypot(Math.max(qx, 0), Math.max(qy, 0)) + Math.min(Math.max(qx, qy), 0) - r;
}

function sdfSegment(px, py, ax, ay, bx, by) {
  const pax = px - ax;
  const pay = py - ay;
  const bax = bx - ax;
  const bay = by - ay;
  const h = clamp((pax * bax + pay * bay) / (bax * bax + bay * bay), 0, 1);
  return Math.hypot(pax - bax * h, pay - bay * h);
}

function mix(a, b, t) {
  return a + (b - a) * t;
}

function blendPixel(bg, fg, alpha) {
  const a = clamp(alpha, 0, 1);
  return [mix(bg[0], fg[0], a), mix(bg[1], fg[1], a), mix(bg[2], fg[2], a)];
}

/** 渲染归一化坐标系 [-1, 1] x [-1, 1] 的抗锯齿图标 */
function renderIcon(size) {
  const rgba = Buffer.alloc(size * size * 4);
  const aa = 2.2 / size;

  // 菱形 DAG 节点坐标（归一化）
  const nStart = [-0.48, 0.0];
  const nTop = [0.0, -0.34];
  const nBot = [0.0, 0.34];
  const nEnd = [0.48, 0.0];
  const edges = [
    [nStart, nTop],
    [nStart, nBot],
    [nTop, nEnd],
    [nBot, nEnd],
    [nStart, nEnd],
  ];
  const nodes = [
    { pos: nStart, r: 0.145, color: [255, 255, 255], ring: [165, 180, 252] },
    { pos: nTop, r: 0.13, color: [56, 189, 248], ring: [255, 255, 255] },
    { pos: nBot, r: 0.13, color: [52, 211, 153], ring: [255, 255, 255] },
    { pos: nEnd, r: 0.155, color: [255, 255, 255], ring: [244, 114, 182] },
  ];

  for (let y = 0; y < size; y++) {
    const ny = ((y + 0.5) / size) * 2 - 1;
    for (let x = 0; x < size; x++) {
      const nx = ((x + 0.5) / size) * 2 - 1;

      const dBox = sdfRoundedBox(nx, ny, 0.88, 0.88, 0.36);
      const mask = 1 - smoothstep(-aa, aa, dBox);
      const idx = (y * size + x) * 4;
      if (mask <= 0.001) {
        rgba[idx] = 0;
        rgba[idx + 1] = 0;
        rgba[idx + 2] = 0;
        rgba[idx + 3] = 0;
        continue;
      }

      // 紫靛深色渐变背景 + 顶部微光
      const gradT = clamp((nx + ny + 1.8) / 3.6, 0, 1);
      let col = [mix(67, 124, gradT), mix(56, 58, gradT), mix(202, 237, gradT)];
      const glow = Math.exp(-((nx + 0.35) ** 2 + (ny + 0.45) ** 2) * 1.9);
      col = blendPixel(col, [167, 139, 250], glow * 0.42);

      // 内边框高光
      const border = (1 - smoothstep(0, aa * 1.4, Math.abs(dBox + 0.03))) * 0.22;
      col = blendPixel(col, [255, 255, 255], border);

      // 绘制 DAG 连线
      for (let eIdx = 0; eIdx < edges.length; eIdx++) {
        const [a, b] = edges[eIdx];
        const dSeg = sdfSegment(nx, ny, a[0], a[1], b[0], b[1]);
        const width = eIdx === 4 ? 0.022 : 0.034;
        const lineAlpha = (1 - smoothstep(width - aa, width + aa, dSeg)) * (eIdx === 4 ? 0.45 : 0.92);
        if (lineAlpha > 0) col = blendPixel(col, [238, 242, 255], lineAlpha);
      }

      // 绘制节点圆点（带柔和外投影 + 亮环）
      for (const n of nodes) {
        const d = Math.hypot(nx - n.pos[0], ny - n.pos[1]);
        const shadow = (1 - smoothstep(n.r, n.r + 0.08, d)) * 0.25;
        if (shadow > 0) col = blendPixel(col, [15, 23, 42], shadow);
        const outer = 1 - smoothstep(n.r - aa, n.r + aa, d);
        if (outer > 0) col = blendPixel(col, n.ring, outer);
        const inner = 1 - smoothstep(n.r * 0.72 - aa, n.r * 0.72 + aa, d);
        if (inner > 0) col = blendPixel(col, n.color, inner);
      }

      rgba[idx] = Math.round(clamp(col[0], 0, 255));
      rgba[idx + 1] = Math.round(clamp(col[1], 0, 255));
      rgba[idx + 2] = Math.round(clamp(col[2], 0, 255));
      rgba[idx + 3] = Math.round(clamp(mask * 255, 0, 255));
    }
  }
  return encodePng(size, size, rgba);
}

/** 将多尺寸 PNG 封装为标准 Windows .ico（PNG-in-ICO，Vista+ 原生支持） */
function buildIco(entries) {
  const header = Buffer.alloc(6);
  header.writeUInt16LE(0, 0);
  header.writeUInt16LE(1, 2); // ICON
  header.writeUInt16LE(entries.length, 4);

  const dirEntries = [];
  let offset = 6 + entries.length * 16;
  for (const { size, png } of entries) {
    const dir = Buffer.alloc(16);
    dir[0] = size >= 256 ? 0 : size;
    dir[1] = size >= 256 ? 0 : size;
    dir[2] = 0;
    dir[3] = 0;
    dir.writeUInt16LE(1, 4); // planes
    dir.writeUInt16LE(32, 6); // bpp
    dir.writeUInt32LE(png.length, 8);
    dir.writeUInt32LE(offset, 12);
    offset += png.length;
    dirEntries.push(dir);
  }
  return Buffer.concat([header, ...dirEntries, ...entries.map((e) => e.png)]);
}

const png512 = renderIcon(512);
fs.writeFileSync(path.join(buildDir, 'icon.png'), png512);

const icoSizes = [16, 32, 48, 64, 128, 256];
const icoEntries = icoSizes.map((size) => ({ size, png: renderIcon(size) }));
fs.writeFileSync(path.join(buildDir, 'icon.ico'), buildIco(icoEntries));

console.log('已生成桌面应用图标：build/icon.png (512x512) 与 build/icon.ico (多尺寸)');
