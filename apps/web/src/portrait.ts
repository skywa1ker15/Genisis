/**
 * A creature's portrait, drawn from its genes alone: a small side view whose
 * size, build, colour, markings, muzzle, armour, tail, crest, fins, wings and
 * neck all follow the genome. Vector, so one drawing serves a list row and a page.
 */
import { Gene } from '@genesis/engine';

const NS = 'http://www.w3.org/2000/svg';
const GROUND = 100;
let serial = 0;

type Pt = [number, number];
const f = (n: number) => n.toFixed(1);
const at = (p: Pt) => `${f(p[0])},${f(p[1])}`;
const ease = (v: number, from: number, to: number) => Math.max(0, Math.min(1, (v - from) / (to - from)));

/** The coat colour of a genome, as in the 3D view but lifted a little so dark kinds read on a dark page. */
export function coatColour(genome: ArrayLike<number>, lift = 0): string {
  const p = (genome[Gene.Pattern] ?? 128) / 255;
  return `hsl(${Math.round(((genome[Gene.Hue] ?? 30) / 255) * 360)} ${Math.round((0.3 + 0.35 * (1 - p)) * 100)}% ${Math.round((0.36 + 0.3 * p + lift) * 100)}%)`;
}

export function portraitSvg(genome: ArrayLike<number>, title?: string): SVGSVGElement {
  // Genomes recorded before a gene existed simply lack it: draw that part plain.
  const u = (g: number, absent = 0) => (genome[g] ?? absent) / 255;
  const size = u(Gene.Size, 90);
  const mass = 0.25 + 2.75 * size * size;
  const build = u(Gene.Build, 128);
  const diet = u(Gene.Diet);
  const armor = u(Gene.Armor);
  const tail = u(Gene.Tail, 80);
  const crest = u(Gene.Crest);
  const swim = u(Gene.Swim);
  const wing = u(Gene.Wing);
  const neck = u(Gene.Neck);
  const pattern = u(Gene.Pattern, 128);
  const id = `pt${++serial}`;

  const svg = document.createElementNS(NS, 'svg');
  svg.setAttribute('viewBox', '0 0 160 110');
  svg.setAttribute('class', 'portrait');
  if (title) {
    svg.setAttribute('role', 'img');
    svg.setAttribute('aria-label', title);
  } else svg.setAttribute('aria-hidden', 'true');
  const add = (parent: Element, tag: string, attrs: Record<string, string | number>) => {
    const e = document.createElementNS(NS, tag);
    for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, String(v));
    parent.append(e);
    return e;
  };

  // ---- proportions ----
  const streamlined = ease(swim, 0.3, 0.8);
  const half = 27 - 4 * build + 5 * streamlined; // half the body's length
  const deep = (11.5 + 9 * build) * (1 - 0.2 * streamlined) * (1 - 0.12 * ease(wing, 0.3, 0.8)); // half its height
  const leg = 17 + 20 * neck - 11 * streamlined;
  const cx = 72 - 4 * neck;
  const cy = GROUND - leg - deep * 0.72;
  const rise = (0.42 + 0.78 * ease(neck, 0, 0.8)) * (1 - 0.55 * streamlined);
  const reach = 13 + 40 * neck;
  const base: Pt = [cx + half * 0.62, cy - deep * 0.3];
  const head: Pt = [base[0] + Math.cos(rise) * reach + 5, base[1] - Math.sin(rise) * reach - 2];
  const hr = 8.6 + 1.6 * build;

  const defs = add(svg, 'defs', {});
  const grad = add(defs, 'linearGradient', { id: `${id}g`, gradientUnits: 'userSpaceOnUse', x1: 0, x2: 0, y1: cy - deep, y2: cy + deep });
  add(grad, 'stop', { offset: 0, 'stop-color': coatColour(genome, -0.09) });
  add(grad, 'stop', { offset: 0.55, 'stop-color': coatColour(genome, 0.03) });
  add(grad, 'stop', { offset: 1, 'stop-color': coatColour(genome, 0.17) });
  const coat = `url(#${id}g)`;
  const dark = coatColour(genome, -0.17);
  const mid = coatColour(genome, -0.04);
  const pale = coatColour(genome, 0.24);
  const horn = '#e6dcc4';

  // Size: a small kind stands smaller in the same frame.
  const k = 0.8 + 0.32 * Math.sqrt(mass / 3);
  // Whatever its shape, keep the whole animal inside the frame.
  const tailLen = 8 + 44 * tail;
  const left = cx - half - tailLen - 11 * ease(swim, 0.2, 0.65);
  const right = head[0] + hr + 12;
  const top = Math.min(head[1] - hr - 8 - 9 * crest, cy - deep - 10 * crest - 44 * ease(wing, 0.3, 0.9));
  const fit = Math.min(1, 152 / (right - left), 96 / (GROUND - top));
  const s = Math.min(k, fit);
  add(svg, 'ellipse', { cx: 80, cy: GROUND + 1, rx: f((half + 13) * s), ry: 3.2, fill: '#000', opacity: 0.32 });
  const g = add(svg, 'g', { transform: `translate(${f(80 - ((left + right) / 2) * s)} ${f(GROUND * (1 - s))}) scale(${f(s * 100)}e-2)` });

  // ---- body outline (also the clip for markings) ----
  const body =
    `M${at([cx - half, cy - deep * 0.15])}` +
    `C${at([cx - half * 0.98, cy - deep * 1.05])} ${at([cx - half * 0.3, cy - deep * 1.02])} ${at([cx, cy - deep * 0.94])}` +
    `C${at([cx + half * 0.35, cy - deep * 0.88])} ${at([cx + half * 0.7, cy - deep * 1.0])} ${at([cx + half * 0.9, cy - deep * 0.55])}` +
    `C${at([cx + half * 1.1, cy])} ${at([cx + half * 0.85, cy + deep * 0.85])} ${at([cx + half * 0.4, cy + deep * 0.92])}` +
    `C${at([cx, cy + deep * 1.04])} ${at([cx - half * 0.45, cy + deep * 0.9])} ${at([cx - half * 0.72, cy + deep * 0.72])}` +
    `C${at([cx - half * 0.96, cy + deep * 0.5])} ${at([cx - half * 1.04, cy + deep * 0.2])} ${at([cx - half, cy - deep * 0.15])}Z`;

  // ---- wings: folded along the flank at first, spread once they are large ----
  const w = ease(wing, 0.16, 0.85);
  const spread = ease(wing, 0.35, 0.6);
  const drawWing = (far: boolean) => {
    const sx = cx + half * 0.38 + (far ? 5 : 0);
    const sy = cy - deep * 0.55;
    const span = 18 + 40 * w;
    const up = 0.12 + 0.95 * spread + (far ? 0.12 : 0);
    const dir = (a: number, r: number): Pt => [sx - Math.cos(a) * r, sy - Math.sin(a) * r];
    const wrist = dir(up + 0.42, span * 0.5);
    const tips = [dir(up + 0.06, span), dir(up - 0.3, span * 0.9), dir(up - 0.68, span * 0.74)];
    const root: Pt = [sx - 17 - 5 * w, sy + 7];
    const scallop = (a: Pt, b: Pt): string => {
      const m: Pt = [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];
      return `Q${at([m[0] + (sx - m[0]) * 0.2, m[1] + (sy - m[1]) * 0.2])} ${at(b)}`;
    };
    add(g, 'path', { d: `M${at([sx + 3, sy + 3])}L${at(wrist)}L${at(tips[0])}${scallop(tips[0], tips[1])}${scallop(tips[1], tips[2])}${scallop(tips[2], root)}Z`, fill: far ? dark : mid, stroke: far ? 'none' : dark, 'stroke-width': 1, 'stroke-linejoin': 'round' });
    if (!far) for (const t of tips) add(g, 'path', { d: `M${at(wrist)}L${at(t)}`, stroke: dark, 'stroke-width': 1.1, 'stroke-linecap': 'round', fill: 'none', opacity: 0.75 });
  };
  if (w > 0.02 && spread > 0) drawWing(true);

  // ---- legs: far pair first; webbed, then paddle-like, with the swimming gene ----
  const web = ease(swim, 0.2, 0.65);
  const drawLeg = (x: number, far: boolean, lean: number) => {
    const t = 3.3 + 2.3 * build;
    const hip = cy + deep * 0.35;
    const fill = far ? dark : mid;
    const foot = x + lean;
    const knee = (hip + GROUND) / 2 + 2;
    add(g, 'path', {
      d: `M${at([x - t, hip])}C${at([x - t, knee])} ${at([foot - t * 0.62, knee])} ${at([foot - t * 0.62, GROUND - 2])}L${at([foot + t * 0.72, GROUND - 2])}C${at([foot + t * 0.72, knee])} ${at([x + t, knee])} ${at([x + t, hip])}Z`,
      fill,
    });
    const len = 4 + 7 * web;
    add(g, 'path', { d: `M${at([foot - t * 0.7, GROUND - 3.6])}L${at([foot + t * 0.7, GROUND - 3.6])}Q${at([foot + len, GROUND - 2.4])} ${at([foot + len, GROUND])}L${at([foot - t * 0.8, GROUND])}Z`, fill: far ? dark : coatColour(genome, -0.14) });
    if (diet > 0.55 && !far && web < 0.3) for (const d of [0.2, 2.2]) add(g, 'path', { d: `M${at([foot + len - 1.4 - d, GROUND - 1.4])}l2.4,1.6`, stroke: horn, 'stroke-width': 1, 'stroke-linecap': 'round' });
  };
  drawLeg(cx + half * 0.72, true, 1.5);
  drawLeg(cx - half * 0.42, true, -1);

  // ---- tail ----
  {
    const root: Pt = [cx - half * 0.9, cy - deep * 0.18];
    const tip: Pt = [root[0] - tailLen, root[1] + 6 - 16 * tail * (1 - streamlined)];
    const bend: Pt = [root[0] - tailLen * 0.5, root[1] + 8 + 4 * tail];
    const t = 3.6 + 3.4 * build + 2 * streamlined;
    add(g, 'path', { d: `M${at([root[0] + 4, root[1] - t])}Q${at([bend[0], bend[1] - t * 0.7])} ${at(tip)}Q${at([bend[0] + 3, bend[1] + t * 0.7])} ${at([root[0] + 6, root[1] + t * 1.1])}Z`, fill: coat });
    if (web > 0.05) {
      const r = 6 + 10 * web;
      add(g, 'path', { d: `M${at([tip[0] + 5, tip[1]])}Q${at([tip[0] - r * 0.4, tip[1] - r * 0.4])} ${at([tip[0] - r * 0.75, tip[1] - r])}Q${at([tip[0] - r * 0.25, tip[1]])} ${at([tip[0] - r * 0.6, tip[1] + r * 0.9])}Q${at([tip[0] - r * 0.1, tip[1] + r * 0.35])} ${at([tip[0] + 5, tip[1] + 1.5])}Z`, fill: mid });
    }
  }

  // ---- crest: spines from the crown to the hips ----
  const cr = ease(crest, 0.18, 1);
  const nx = Math.cos(rise);
  const ny = -Math.sin(rise);
  if (cr > 0.02) {
    const accent = `hsl(${Math.round((u(Gene.Hue, 30) * 360 + 32) % 360)} 58% ${Math.round(48 + 12 * pattern)}%)`;
    const spine = (x: number, y: number, h: number, lean: number) => add(g, 'path', { d: `M${at([x - 3.6, y + 3])}Q${at([x - 1.5 - lean, y - h * 0.6])} ${at([x - 3 - lean * 1.4, y - h])}Q${at([x + 2.6, y - h * 0.4])} ${at([x + 3.6, y + 3])}Z`, fill: accent });
    const n = 7;
    for (let i = 0; i < n; i++) {
      const t = i / (n - 1);
      const x = cx + half * (0.66 - 1.3 * t);
      const y = cy - deep * (0.96 - 0.22 * Math.abs(t - 0.45));
      spine(x, y, 3 + 12 * cr * (1 - 0.7 * t), 2);
    }
    const onNeck = 2 + Math.round(neck * 4);
    for (let i = 1; i <= onNeck; i++) {
      const t = i / (onNeck + 0.6);
      const x = base[0] + (head[0] - base[0]) * t + ny * (deep * 0.5 * (1 - t) + 5 * t);
      const y = base[1] + (head[1] - base[1]) * t - nx * (deep * 0.5 * (1 - t) + 5 * t);
      spine(x, y, 3 + 10 * cr, 3.5);
    }
    spine(head[0] - 4, head[1] - hr * 0.72, 4 + 12 * cr, 5);
  }

  // ---- neck, body, head: one coat, so the joins do not show ----
  {
    const a = deep * 0.66;
    const b = 5.6 + 1.6 * build;
    const bow = 0.16 * reach * ease(neck, 0.2, 0.8);
    const m = (side: 1 | -1, wd: number): Pt => [(base[0] + head[0]) / 2 + ny * wd * side * -1 + bow * 0.6, (base[1] + head[1]) / 2 + nx * wd * side * 1 + bow * 0.5];
    add(g, 'path', {
      d: `M${at([base[0] + ny * a - 5, base[1] - nx * a + 1])}Q${at(m(-1, (a + b) / 2.1))} ${at([head[0] + ny * b - 1, head[1] - nx * b])}L${at([head[0] - ny * b, head[1] + nx * b])}Q${at(m(1, (a + b) / 2.1))} ${at([base[0] - ny * a - 1, base[1] + nx * a + 3])}Z`,
      fill: coat,
    });
  }
  add(g, 'path', { d: body, fill: coat });

  // ---- markings, clipped to the body ----
  if (pattern > 0.35) {
    const clip = add(defs, 'clipPath', { id: `${id}c` });
    add(clip, 'path', { d: body });
    const marks = add(g, 'g', { 'clip-path': `url(#${id}c)`, fill: dark, opacity: f(0.35 + 0.5 * ease(pattern, 0.35, 1)) });
    if (pattern > 0.7) {
      for (let i = 0; i < 7; i++) {
        const x = cx - half * 0.86 + i * half * 0.28;
        add(marks, 'path', { d: `M${at([x - 1.8, cy - deep * 1.1])}Q${at([x + 3.4, cy - deep * 0.2])} ${at([x - 0.4, cy + deep * (0.18 + 0.22 * (i % 2))])}Q${at([x + 5.4, cy - deep * 0.2])} ${at([x + 2.8, cy - deep * 1.1])}Z` });
      }
    } else {
      for (let i = 0; i < 13; i++) {
        const x = cx - half * 0.82 + ((i * 0.382) % 1) * half * 1.62;
        const y = cy - deep * 0.78 + ((i * 0.618) % 1) * deep * 0.95;
        add(marks, 'ellipse', { cx: f(x), cy: f(y), rx: f(2 + (i % 3) * 0.7), ry: f(1.6 + (i % 2) * 0.6) });
      }
    }
  }

  // ---- armour: overlapping plates along the back ----
  if (armor > 0.22) {
    const a = ease(armor, 0.22, 0.85);
    const n = 6;
    for (let i = 0; i < n; i++) {
      const t = i / (n - 1);
      const x = cx - half * 0.76 + t * half * 1.4;
      const y = cy - deep * (0.98 - 0.42 * Math.abs(t - 0.5) ** 1.6);
      const r = (5 + 4.5 * a) * (1 - 0.32 * Math.abs(t - 0.5));
      const drop = deep * (0.3 + 0.55 * a);
      add(g, 'path', { d: `M${at([x - r, y + drop * 0.55])}Q${at([x - r * 0.9, y - 2 - 3 * a])} ${at([x, y - 2.4 - 3 * a])}Q${at([x + r * 0.95, y - 1])} ${at([x + r, y + drop * 0.6])}Q${at([x, y + drop * 1.15])} ${at([x - r, y + drop * 0.55])}Z`, fill: coatColour(genome, -0.13 - 0.03 * (i % 2)), stroke: coatColour(genome, -0.24), 'stroke-width': 0.8 });
      if (a > 0.62) add(g, 'path', { d: `M${at([x - 3, y - 3.4])}L${at([x - 1.6, y - 6 - 7 * a])}L${at([x + 2.6, y - 3])}Z`, fill: horn });
    }
  }
  // A fin along the back, for swimmers.
  if (web > 0.25) add(g, 'path', { d: `M${at([cx - half * 0.52, cy - deep * 0.8])}Q${at([cx - half * 0.5, cy - deep - 7 * web])} ${at([cx - half * 0.66, cy - deep - 15 * web])}Q${at([cx - half * 0.1, cy - deep - 11 * web])} ${at([cx + half * 0.24, cy - deep * 0.8])}Z`, fill: mid, stroke: dark, 'stroke-width': 0.8 });

  drawLeg(cx + half * 0.55, false, 2.5);
  drawLeg(cx - half * 0.62, false, -2);

  // ---- head ----
  const [hx, hy] = head;
  const pred = ease(diet, 0.35, 0.75);
  const ear = (dx: number, fill: string) =>
    add(g, 'path', {
      d: pred > 0.5 ? `M${at([hx - 5 + dx, hy - hr * 0.55])}L${at([hx - 6.5 + dx, hy - hr - 6])}L${at([hx + 1.5 + dx, hy - hr * 0.8])}Z` : `M${at([hx - 5 + dx, hy - hr * 0.5])}Q${at([hx - 12 + dx, hy - hr - 6])} ${at([hx - 5.5 + dx, hy - hr - 6])}Q${at([hx + dx, hy - hr - 2])} ${at([hx + dx, hy - hr * 0.7])}Z`,
      fill,
    });
  ear(3, dark);
  const long = 9 + 6 * pred - 2 * (1 - pred) * build;
  // Skull and muzzle: blunt for browsers, long and tapering for hunters.
  add(g, 'path', {
    d:
      `M${at([hx - hr, hy + 1])}C${at([hx - hr, hy - hr * 1.05])} ${at([hx + hr * 0.5, hy - hr * 1.15])} ${at([hx + hr * 0.75, hy - hr * 0.42])}` +
      `Q${at([hx + hr * 0.8 + long * 0.5, hy - hr * (0.3 - 0.12 * pred)])} ${at([hx + hr * 0.62 + long, hy + hr * (0.02 + 0.2 * pred)])}` +
      `Q${at([hx + hr * 0.75 + long, hy + hr * (0.62 + 0.02 * pred)])} ${at([hx + hr * 0.4 + long * 0.7, hy + hr * (0.82 - 0.06 * pred)])}` +
      `Q${at([hx + hr * 0.3, hy + hr * 1.1])} ${at([hx - hr * 0.4, hy + hr * 0.92])}Q${at([hx - hr, hy + hr * 0.7])} ${at([hx - hr, hy + 1])}Z`,
    fill: coatColour(genome, 0.02),
  });
  ear(-1.5, mid);
  if (armor > 0.4) {
    const h = 8 + 13 * ease(armor, 0.4, 1);
    for (const [dx, tone] of [[2.5, '#b9ae95'], [-1, horn]] as const) add(g, 'path', { d: `M${at([hx + 0.5 + dx, hy - hr * 0.78])}Q${at([hx + 3 + dx, hy - hr - h * 0.6])} ${at([hx + 9 + dx, hy - hr - h * 0.85])}Q${at([hx + 7 + dx, hy - hr - h * 0.25])} ${at([hx + 5 + dx, hy - hr * 0.62])}Z`, fill: tone });
  }
  const mouthY = hy + hr * (0.46 + 0.08 * pred);
  add(g, 'path', { d: `M${at([hx + hr * 0.55 + long * 0.88, mouthY])}Q${at([hx + hr * 0.6 + long * 0.3, mouthY + 2.4 - pred])} ${at([hx + hr * (0.55 - 0.3 * pred), mouthY - 0.4])}`, stroke: coatColour(genome, -0.26), 'stroke-width': 1.1, fill: 'none', 'stroke-linecap': 'round' });
  if (pred > 0.4) for (const t of [0.5, 0.76]) add(g, 'path', { d: `M${at([hx + hr * 0.55 + long * t - 1.1, mouthY + 0.7])}l1.1,3.1l1.1,-3Z`, fill: '#fbf7ea' });
  add(g, 'circle', { cx: f(hx + hr * 0.52 + long * 0.9), cy: f(hy + hr * (0.12 + 0.16 * pred)), r: 0.9, fill: coatColour(genome, -0.28) });
  const ex = hx + hr * (0.18 + 0.12 * pred);
  const ey = hy - hr * 0.2;
  add(g, 'ellipse', { cx: f(ex), cy: f(ey), rx: 2.7, ry: f(2.7 - 0.7 * pred), fill: pred > 0.5 ? '#f2c14e' : '#fdfaf2' });
  add(g, 'circle', { cx: f(ex + 0.6), cy: f(ey), r: pred > 0.5 ? 1.2 : 1.75, fill: '#14100c' });
  add(g, 'circle', { cx: f(ex + 1.1), cy: f(ey - 0.7), r: 0.6, fill: '#fff' });
  if (pred > 0.5) add(g, 'path', { d: `M${at([ex - 3.2, ey - 3.2])}L${at([ex + 3, ey - 1.7])}`, stroke: dark, 'stroke-width': 1.3, 'stroke-linecap': 'round' });
  if (pred < 0.3) add(g, 'ellipse', { cx: f(hx + hr * 0.5 + long * 0.45), cy: f(hy + hr * 0.42), rx: 3.4, ry: 1.6, fill: pale, opacity: 0.35 });
  if (w > 0.02) drawWing(false);
  return svg;
}
