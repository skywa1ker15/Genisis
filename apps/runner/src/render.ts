/**
 * Draws a top-down picture of the world as a PNG: shaded terrain coloured by
 * what is actually growing, fresh water, fires, storms and every living
 * creature. Pure Node (zlib only), so the daily run needs nothing installed.
 */
import { deflateSync } from 'node:zlib';
import { Gene, GENES, SEA_LEVEL, Water, biomeAt, hash2, lavaGlow, valueNoise, climateOffset, seasonalOffset, worldDate, type World } from '@genesis/engine';

type RGB = [number, number, number];
const hex = (h: number): RGB => [(h >> 16) & 255, (h >> 8) & 255, h & 255];
// The same palette as the 3D viewer, so the pictures and the app agree.
const COL = {
  sand: hex(0xd8c594),
  dry: hex(0xb49f74),
  scrub: hex(0x9c9a62),
  grass: hex(0x7da44a),
  lush: hex(0x4f8a3a),
  forest: hex(0x2e5f2c),
  taiga: hex(0x2f5a44),
  jungle: hex(0x1f6a33),
  autumn: hex(0xb5762c),
  tundra: hex(0x8c8f72),
  rock: hex(0x7c7770),
  snow: hex(0xf2f5f7),
  wetland: hex(0x55784e),
  fresh: hex(0x3f86b4),
  shallow: hex(0x5fa8b8),
  deep: hex(0x10263a),
  ember: hex(0xff6a1a),
  ash: hex(0x4a4541),
  reef: hex(0x3fc7c0),
  coral: hex(0xe7877a),
  seagrass: hex(0x2f7a5c),
  savanna: hex(0xc2b25a),
  mangrove: hex(0x3c6b3e),
  basalt: hex(0x2b2a2c),
  lava: hex(0xff4a12),
  badlands: hex(0xb4673c),
  moor: hex(0x7f6f78),
  alpine: hex(0x93b35a),
};

const lerp = (a: RGB, b: RGB, t: number): RGB => {
  const k = Math.max(0, Math.min(1, t));
  return [a[0] + (b[0] - a[0]) * k, a[1] + (b[1] - a[1]) * k, a[2] + (b[2] - a[2]) * k];
};

/** HSL (0..1) to RGB (0..255). */
function hsl(h: number, s: number, l: number): RGB {
  const f = (n: number) => {
    const k = (n + h * 12) % 12;
    return 255 * (l - s * Math.min(l, 1 - l) * Math.max(-1, Math.min(k - 3, 9 - k, 1)));
  };
  return [f(0), f(8), f(4)];
}

/** A creature's colour from its genome, brightened so it stands out on the map. */
export function creatureColour(genome: ArrayLike<number>, offset = 0): RGB {
  const hue = genome[offset + Gene.Hue] / 255;
  const pattern = genome[offset + Gene.Pattern] / 255;
  return hsl(hue, 0.55 + 0.35 * (1 - pattern), 0.55 + 0.15 * pattern);
}

/** Render the world to an RGB buffer, `scale` pixels per cell. */
export function renderRgb(world: World, scale = 1): { width: number; height: number; rgb: Uint8Array } {
  const size = world.size;
  const s = world.stat;
  const W = size * scale;
  const rgb = new Uint8Array(W * W * 3);
  const date = worldDate(world.tick);
  const seasonT = seasonalOffset(date.yearPhase) + climateOffset(world);
  const autumn = date.seasonIndex === 2 ? 1 : date.seasonIndex === 3 ? 0.35 : 0;
  const glow = lavaGlow(world);
  const h = (x: number, y: number) => s.height[Math.min(size - 1, Math.max(0, y)) * size + Math.min(size - 1, Math.max(0, x))];

  const cell = new Array<RGB>(size * size);
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const i = y * size + x;
      const w = s.water[i];
      let col: RGB;
      if (w === Water.Ocean) {
        const depth = Math.min(1, (SEA_LEVEL - s.height[i]) / 0.16);
        col = lerp(COL.shallow, COL.deep, Math.sqrt(depth));
        if (biomeAt(world, i) === 17) col = lerp(COL.reef, COL.coral, hash2(world.seed ^ 0xc0, x >> 1, y >> 1) > 0.78 ? 0.6 : 0.05);
        // Seagrass and kelp beds in the shallows, as thick as they really are.
        const beds = world.vegetation[i] / 255;
        if (beds > 0.02) col = lerp(col, COL.seagrass, Math.min(0.75, 0.12 + beds * 1.1));
      } else if (w === Water.Lake || w === Water.River) {
        col = w === Water.River ? lerp(COL.fresh, COL.grass, 0.25 * (1 - s.river[i] / 255)) : COL.fresh;
      } else {
        const v = world.vegetation[i] / 255;
        const m = world.moisture[i] / 255;
        const t = s.baseTemp[i];
        const b = biomeAt(world, i);
        col = b === 3 ? COL.sand : lerp(COL.sand, COL.dry, s.rainBase[i] * 3 + m);
        if (t < 2) col = lerp(col, COL.tundra, (2 - t) / 8);
        const canopy = t < 5 ? COL.taiga : t > 19 && m > 0.55 ? COL.jungle : COL.forest;
        if (v > 0.02) {
          let green = v < 0.2 ? COL.scrub : COL.grass;
          if (v > 0.3) green = lerp(green, COL.lush, (v - 0.3) / 0.17);
          if (v > 0.47) green = lerp(green, canopy, (v - 0.47) / 0.25);
          if (autumn > 0 && t > 4 && t < 20 && v > 0.3) green = lerp(green, COL.autumn, 0.45 * autumn);
          col = lerp(col, green, v * 5);
        }
        if (b === 10) col = lerp(col, COL.wetland, 0.5);
        else if (b === 14) col = lerp(col, COL.savanna, 0.55);
        else if (b === 15) col = lerp(col, COL.mangrove, 0.7);
        else if (b === 19) col = lerp(col, COL.badlands, 0.75);
        else if (b === 20) col = lerp(col, COL.moor, 0.5);
        else if (b === 18) col = lerp(col, COL.alpine, 0.45);
        const vol = s.volcanic[i];
        // Dark basalt on the upper cone, streaked where old lava flows ran.
        if (vol > 165) col = lerp(col, COL.basalt, ((vol - 165) / 90) * (0.55 + 0.45 * valueNoise(world.seed ^ 0x1a7a, x / 3, y / 3)) * (1 - v * 1.5));
        if (glow > 0 && vol > 150 && world.vegetation[i] === 0) col = lerp(col, COL.lava, glow * Math.min(1, (vol - 150) / 60));
        const steep = s.slope[i];
        if (steep > 0.35) col = lerp(col, COL.rock, (steep - 0.35) * 2.2 * (1 - v * 0.6));
        if (t + seasonT < 0) col = lerp(col, COL.snow, -(t + seasonT) / 6);
        if (world.burnFlag[i]) col = COL.ember;
        else if (world.vegetation[i] < 12 && world.soil[i] > 0 && s.rainBase[i] > 0.3 && m < 0.35 && t > 6) col = lerp(col, COL.ash, 0.15);
        // Hill shading, lit from the north-west.
        const dx = h(x + 1, y) - h(x - 1, y);
        const dy = h(x, y + 1) - h(x, y - 1);
        const shade = Math.max(0.5, Math.min(1.4, 1 - (dx + dy) * 22));
        const jitter = 0.95 + hash2(world.seed, x, y) * 0.1;
        col = [col[0] * shade * jitter, col[1] * shade * jitter, col[2] * shade * jitter];
      }
      cell[i] = col;
    }
  }

  for (let py = 0; py < W; py++) {
    for (let px = 0; px < W; px++) {
      const c = cell[Math.floor(py / scale) * size + Math.floor(px / scale)];
      const o = (py * W + px) * 3;
      rgb[o] = Math.min(255, c[0]);
      rgb[o + 1] = Math.min(255, c[1]);
      rgb[o + 2] = Math.min(255, c[2]);
    }
  }

  const blend = (px: number, py: number, c: RGB, a: number) => {
    if (px < 0 || py < 0 || px >= W || py >= W) return;
    const o = (py * W + px) * 3;
    rgb[o] += (c[0] - rgb[o]) * a;
    rgb[o + 1] += (c[1] - rgb[o + 1]) * a;
    rgb[o + 2] += (c[2] - rgb[o + 2]) * a;
  };

  // Storm cloud shadows.
  for (const st of world.storms) {
    const r = st.r * scale;
    const cx = st.x * scale;
    const cy = st.y * scale;
    for (let py = Math.floor(cy - r); py <= cy + r; py++) {
      for (let px = Math.floor(cx - r); px <= cx + r; px++) {
        const d = Math.hypot(px - cx, py - cy) / r;
        if (d < 1) blend(px, py, [70, 78, 90], 0.45 * (1 - d * d));
      }
    }
  }

  // Creatures: a dark halo, then a bright dot in their own colour.
  const L = world.life;
  const dot = Math.max(1, Math.round(scale * 0.75));
  for (let k = 0; k < L.count; k++) {
    if (L.id[k] === 0) continue;
    const px = Math.floor(L.x[k] * scale);
    const py = Math.floor(L.y[k] * scale);
    const c = creatureColour(L.genome, k * GENES);
    for (let oy = -1; oy <= dot; oy++) for (let ox = -1; ox <= dot; ox++) blend(px + ox, py + oy, [10, 12, 14], 0.35);
    for (let oy = 0; oy < dot; oy++) for (let ox = 0; ox < dot; ox++) blend(px + ox, py + oy, c, 1);
  }
  return { width: W, height: W, rgb };
}

// ------------------------------------------------------------------ PNG ---
const CRC = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();
function crc32(buf: Uint8Array): number {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) c = CRC[(c ^ buf[i]) & 255] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}
function chunk(type: string, data: Uint8Array): Buffer {
  const out = Buffer.alloc(12 + data.length);
  out.writeUInt32BE(data.length, 0);
  out.write(type, 4, 'ascii');
  out.set(data, 8);
  out.writeUInt32BE(crc32(out.subarray(4, 8 + data.length)), 8 + data.length);
  return out;
}

/** Encode an 8-bit RGB buffer as a PNG. */
export function encodePng(width: number, height: number, rgb: Uint8Array): Buffer {
  const raw = Buffer.alloc((width * 3 + 1) * height);
  for (let y = 0; y < height; y++) {
    const row = y * (width * 3 + 1);
    raw[row] = 0; // no filter
    raw.set(rgb.subarray(y * width * 3, (y + 1) * width * 3), row + 1);
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 2; // truecolour
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', ihdr),
    chunk('IDAT', deflateSync(raw, { level: 9 })),
    chunk('IEND', new Uint8Array(0)),
  ]);
}

export function renderPng(world: World, scale = 1): Buffer {
  const { width, height, rgb } = renderRgb(world, scale);
  return encodePng(width, height, rgb);
}
