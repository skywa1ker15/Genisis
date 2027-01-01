/**
 * Builds the one body every creature shares, and the ways it can change shape.
 *
 * The body is a set of smooth tubes (trunk and neck, head, legs, tail...) laid
 * over a skeleton. Each `Trait` is the same body redrawn at that trait's
 * extreme, vertex for vertex, so the graphics card can mix any amounts of them:
 * a creature a third of the way to being a swimmer looks a third of the way
 * there. Tubes that meet are pushed onto one common blended surface, so
 * shoulders and haunches flow into the trunk instead of poking through it.
 */
import * as THREE from 'three';

/** Shape changes a creature's genes can ask for. `Spread` is a pose (open wings), not a gene. */
export const enum Trait {
  Slender = 0,
  Stocky = 1,
  Hunter = 2,
  Swimmer = 3,
  Wing = 4,
  Biped = 5,
  LongNeck = 6,
  Young = 7,
  Tail = 8,
  Armor = 9,
  Antlers = 10,
  Ridge = 11,
  /** Four forms of the horn gene: curled ram's horns, a nose spike, branching antlers, tusks with bull's horns. */
  Ram = 12,
  Spike = 13,
  Rack = 14,
  Tusk = 15,
  Sail = 16,
  Sting = 17,
  Spread = 18,
}
export const GENE_TRAITS = 18;
const TRAITS = 19;

/** Which moving chain a vertex hangs from. */
export const enum Chain {
  Axis = 0, // trunk, neck and head: weights are neck base, mid neck, head
  FrontL = 1, // legs: weights are upper, middle and lower joint
  FrontR = 2,
  HindL = 3,
  HindR = 4,
  Tail = 5, // weight is the distance along the tail
  WingL = 6, // weight is the distance along the wing
  WingR = 7,
}

/** What a vertex is made of, for the skin shader. */
export const enum Mat {
  Trunk = 0,
  Head = 1,
  Leg = 2,
  Tail = 3,
  Eye = 4,
  Ear = 5,
  Horn = 6,
  Plate = 7,
  Ridge = 8,
  Wing = 9,
  Fin = 10,
}

/** Joint positions (y, z) in the order the shader reads them; the wing root adds x. */
export const JOINTS = 24;
export const enum Joint {
  FrontHip = 0,
  FrontKnee = 2,
  FrontAnkle = 4,
  NeckBase = 6,
  HindHip = 8,
  HindKnee = 10,
  HindAnkle = 12,
  NeckMid = 14,
  Head = 16,
  TailBase = 18,
  WingRoot = 20, // x, y, z
  Nose = 23, // y only while solving; z is NoseZ
}

type Row = number[];

interface Shape {
  /** Trunk and neck, rump to nape: y, z, half width, height above and below the axis. */
  spine: Row[];
  /** Back of the skull to nose tip, same numbers. */
  head: Row[];
  /** Shoulder to sole: x, y, z, side radius, fore-and-aft radius. */
  front: Row[];
  hind: Row[];
  /** Root to tip: y, z, half width, half height. */
  tail: Row[];
  ear: { len: number; wide: number; out: number; back: number };
  eye: { size: number; at: number; high: number };
  /** Main horn: thickness, then how far it runs up, out and forward; branches; the horn on the nose. */
  horn: { thick: number; up: number; out: number; fwd: number; curl: number; tines: number; nose: number; /** Radius of a ram's curl, or 0. */ ram: number };
  tusk: number;
  /** Height of the back sail; it is the ridge grown into one tall web. */
  sail: number;
  plate: number;
  ridge: number;
  ridgeSpike: number;
  fin: number;
  fluke: { span: number; chord: number; sweep: number; fan: number };
  wing: number;
  spread: boolean;
}

/** A plain, unspecialised walker about one unit long. */
function plain(): Shape {
  return {
    spine: [
      [0.575, -0.475, 0.035, 0.035, 0.04],
      [0.575, -0.42, 0.115, 0.115, 0.13],
      [0.575, -0.29, 0.168, 0.165, 0.175],
      [0.565, -0.1, 0.16, 0.158, 0.165],
      [0.56, 0.08, 0.175, 0.165, 0.195],
      [0.585, 0.25, 0.155, 0.178, 0.205],
      [0.65, 0.375, 0.106, 0.128, 0.165],
      [0.745, 0.465, 0.076, 0.087, 0.112],
      [0.835, 0.535, 0.064, 0.068, 0.082],
      [0.885, 0.575, 0.045, 0.045, 0.045],
    ],
    head: [
      [0.888, 0.5, 0.03, 0.03, 0.03],
      [0.89, 0.53, 0.07, 0.066, 0.068],
      [0.884, 0.605, 0.083, 0.074, 0.088],
      [0.86, 0.69, 0.066, 0.058, 0.084],
      [0.83, 0.77, 0.053, 0.046, 0.064],
      [0.808, 0.835, 0.051, 0.041, 0.05],
      [0.798, 0.868, 0.03, 0.025, 0.03],
    ],
    front: [
      [0.05, 0.64, 0.24, 0.05, 0.07],
      [0.09, 0.555, 0.235, 0.062, 0.1],
      [0.113, 0.435, 0.21, 0.052, 0.074],
      [0.115, 0.345, 0.205, 0.038, 0.048],
      [0.112, 0.205, 0.222, 0.03, 0.033],
      [0.11, 0.11, 0.21, 0.0225, 0.024],
      [0.11, 0.055, 0.218, 0.028, 0.031],
      [0.11, 0.04, 0.226, 0.031, 0.038],
      [0.11, 0, 0.24, 0.036, 0.05],
      [0.11, 0, 0.24, 0.004, 0.006],
    ],
    hind: [
      [0.05, 0.64, -0.28, 0.05, 0.075],
      [0.095, 0.55, -0.275, 0.07, 0.125],
      [0.12, 0.44, -0.235, 0.06, 0.104],
      [0.12, 0.345, -0.225, 0.041, 0.062],
      [0.117, 0.215, -0.33, 0.028, 0.038],
      [0.113, 0.115, -0.312, 0.0225, 0.026],
      [0.113, 0.055, -0.302, 0.028, 0.032],
      [0.113, 0.04, -0.296, 0.031, 0.038],
      [0.113, 0, -0.282, 0.036, 0.05],
      [0.113, 0, -0.282, 0.004, 0.006],
    ],
    tail: [
      [0.62, -0.4, 0.04, 0.045],
      [0.6, -0.48, 0.03, 0.034],
      [0.535, -0.525, 0.02, 0.022],
      [0.46, -0.545, 0.02, 0.021],
      [0.385, -0.552, 0.024, 0.024],
      [0.33, -0.55, 0.008, 0.008],
    ],
    ear: { len: 0.13, wide: 0.036, out: 0.085, back: 0.03 },
    eye: { size: 0.021, at: 2.35, high: 1.12 },
    horn: { thick: 0.0012, up: 0.002, out: 0.001, fwd: 0, curl: 0, tines: 0.02, nose: 0.02, ram: 0 },
    tusk: 0.02,
    sail: 0,
    plate: -0.035,
    ridge: -0.03,
    ridgeSpike: 0,
    fin: 0.02,
    fluke: { span: 0.003, chord: 0.003, sweep: 0, fan: 0 },
    wing: 0.02,
    spread: false,
  };
}

const lerp = (a: number, b: number, t: number) => a + (b - a) * t;
const clamp01 = (v: number) => (v < 0 ? 0 : v > 1 ? 1 : v);

/** Raise (or lower) the trunk by `dy`, stretching the legs but leaving the feet on the ground. */
function raise(s: Shape, dy: number): void {
  for (const r of [...s.spine, ...s.head, ...s.tail]) r[0] += dy;
  for (const leg of [s.front, s.hind]) for (let i = 0; i < 6; i++) leg[i][1] += dy * Math.min(1, leg[i][1] / 0.56);
}
/** Move, turn and scale the head about the back of the skull. */
function carryHead(s: Shape, dy: number, dz: number, scale = 1, pitch = 0): void {
  const [y0, z0] = [s.head[1][0], s.head[1][1]];
  const c = Math.cos(pitch) * scale;
  const n = Math.sin(pitch) * scale;
  for (const r of s.head) {
    const [y, z] = [r[0] - y0, r[1] - z0];
    r[0] = y0 + dy + y * c - z * n;
    r[1] = z0 + dz + y * n + z * c;
    r[2] *= scale;
    r[3] *= scale;
    r[4] *= scale;
  }
}
const fatten = (rows: Row[], from: number, k: number) => rows.forEach((r) => r.forEach((_, i) => i >= from && (r[i] *= k)));

/** The body at the extreme of one trait. */
function shaped(trait: Trait | -1): Shape {
  const s = plain();
  switch (trait) {
    case Trait.Slender:
      raise(s, 0.1);
      s.spine.forEach((r, i) => {
        if (i > 5) r[0] += (i - 5) * 0.018;
        const k = i < 6 ? 0.8 : 0.82;
        r[2] *= k * 0.95;
        r[3] *= k;
        r[4] *= i === 5 ? 0.88 : k; // deep chest, tucked waist
      });
      carryHead(s, 0.072, 0, 0.93, 0.04);
      fatten(s.front, 3, 0.8);
      fatten(s.hind, 3, 0.82);
      s.ear.len = 0.17;
      break;
    case Trait.Stocky:
      raise(s, -0.035);
      s.spine.forEach((r, i) => {
        r[2] *= i < 6 ? 1.34 : 1.5;
        r[3] *= [1, 1.05, 1.08, 1.12, 1.25, 1.42, 1.4, 1.3, 1.2, 1][i];
        r[4] *= i < 6 ? 1.24 : 1.42;
      });
      carryHead(s, -0.085, 0.0, 1.16, 0.2);
      for (const i of [6, 7, 8, 9]) s.spine[i][0] -= (i - 5) * 0.02;
      fatten(s.front, 3, 1.42);
      fatten(s.hind, 3, 1.36);
      for (const r of [...s.front, ...s.hind]) r[0] *= 1.22;
      s.ear = { len: 0.1, wide: 0.036, out: 0.09, back: 0.03 };
      break;
    case Trait.Hunter:
      raise(s, -0.06);
      // Long, low and level: deep chest, narrow waist, head carried forward.
      s.spine = [
        [0.55, -0.54, 0.035, 0.035, 0.04],
        [0.55, -0.47, 0.095, 0.1, 0.11],
        [0.545, -0.31, 0.135, 0.145, 0.15],
        [0.545, -0.09, 0.115, 0.125, 0.12],
        [0.54, 0.11, 0.142, 0.14, 0.185],
        [0.555, 0.28, 0.148, 0.158, 0.2],
        [0.595, 0.41, 0.112, 0.12, 0.155],
        [0.645, 0.505, 0.088, 0.092, 0.112],
        [0.69, 0.575, 0.077, 0.077, 0.086],
        [0.715, 0.61, 0.05, 0.05, 0.05],
      ];
      s.head = [
        [0.722, 0.535, 0.03, 0.03, 0.03],
        [0.722, 0.565, 0.077, 0.066, 0.068],
        [0.722, 0.64, 0.1, 0.077, 0.082],
        [0.705, 0.72, 0.076, 0.052, 0.072],
        [0.692, 0.795, 0.05, 0.038, 0.053],
        [0.686, 0.858, 0.04, 0.032, 0.041],
        [0.683, 0.888, 0.023, 0.02, 0.024],
      ];
      s.front.forEach((r, i) => {
        r[3] *= [1, 1.05, 1.1, 1.15, 1.2, 1.35, 1.4, 1.35, 1.25, 1][i];
        r[4] *= [1, 1, 1.05, 1.1, 1.15, 1.35, 1.35, 1.5, 1.5, 1][i];
        r[2] += [0.02, 0.02, 0.02, 0.0, 0.0, 0.01, 0.022, 0.04, 0.055, 0.055][i];
      });
      s.hind.forEach((r, i) => {
        r[3] *= [1, 1, 1.05, 1.15, 1.2, 1.35, 1.4, 1.35, 1.25, 1][i];
        r[4] *= [1, 1.05, 1.1, 1.1, 1.15, 1.3, 1.35, 1.5, 1.5, 1][i];
        r[2] += [-0.03, -0.03, -0.02, 0.0, -0.05, -0.04, -0.02, 0.0, 0.012, 0.012][i];
      });
      s.tail = [
        [0.585, -0.45, 0.05, 0.055],
        [0.56, -0.56, 0.042, 0.044],
        [0.5, -0.67, 0.034, 0.035],
        [0.445, -0.78, 0.029, 0.029],
        [0.415, -0.88, 0.023, 0.023],
        [0.42, -0.95, 0.008, 0.008],
      ];
      s.ear = { len: 0.095, wide: 0.04, out: 0.04, back: 0.02 };
      s.eye = { size: 0.02, at: 2.65, high: 1.0 };
      break;
    case Trait.Swimmer:
      // A spindle close to the ground, limbs flattened into flippers.
      s.spine = [
        [0.2, -0.66, 0.03, 0.03, 0.03],
        [0.205, -0.57, 0.075, 0.07, 0.07],
        [0.215, -0.38, 0.135, 0.12, 0.125],
        [0.225, -0.12, 0.18, 0.158, 0.17],
        [0.235, 0.12, 0.198, 0.175, 0.185],
        [0.25, 0.32, 0.175, 0.16, 0.17],
        [0.275, 0.47, 0.135, 0.13, 0.145],
        [0.3, 0.565, 0.108, 0.105, 0.115],
        [0.32, 0.64, 0.09, 0.085, 0.092],
        [0.335, 0.68, 0.05, 0.05, 0.05],
      ];
      s.head = [
        [0.338, 0.6, 0.03, 0.03, 0.03],
        [0.338, 0.63, 0.085, 0.076, 0.08],
        [0.332, 0.71, 0.094, 0.074, 0.08],
        [0.318, 0.8, 0.074, 0.054, 0.062],
        [0.305, 0.9, 0.05, 0.036, 0.042],
        [0.298, 0.985, 0.038, 0.026, 0.03],
        [0.296, 1.015, 0.02, 0.016, 0.018],
      ];
      s.front = [
        [0.06, 0.25, 0.3, 0.05, 0.07],
        [0.12, 0.215, 0.3, 0.05, 0.085],
        [0.175, 0.17, 0.27, 0.036, 0.08],
        [0.215, 0.135, 0.235, 0.028, 0.08],
        [0.27, 0.09, 0.18, 0.02, 0.085],
        [0.325, 0.06, 0.11, 0.016, 0.082],
        [0.365, 0.042, 0.045, 0.013, 0.07],
        [0.39, 0.032, 0.0, 0.011, 0.055],
        [0.415, 0.022, -0.05, 0.008, 0.032],
        [0.42, 0.02, -0.065, 0.003, 0.008],
      ];
      s.hind = [
        [0.04, 0.22, -0.42, 0.04, 0.05],
        [0.075, 0.195, -0.43, 0.042, 0.06],
        [0.105, 0.16, -0.46, 0.03, 0.055],
        [0.13, 0.13, -0.49, 0.022, 0.05],
        [0.16, 0.095, -0.53, 0.016, 0.052],
        [0.19, 0.066, -0.575, 0.013, 0.052],
        [0.212, 0.046, -0.615, 0.011, 0.045],
        [0.226, 0.034, -0.642, 0.009, 0.035],
        [0.24, 0.022, -0.67, 0.007, 0.02],
        [0.243, 0.02, -0.68, 0.003, 0.006],
      ];
      s.tail = [
        [0.205, -0.56, 0.066, 0.062],
        [0.2, -0.7, 0.052, 0.054],
        [0.196, -0.83, 0.038, 0.044],
        [0.193, -0.95, 0.026, 0.036],
        [0.191, -1.05, 0.018, 0.026],
        [0.19, -1.12, 0.006, 0.008],
      ];
      s.ear = { len: 0.02, wide: 0.01, out: 0.005, back: 0.02 };
      s.eye = { size: 0.021, at: 2.5, high: 1.05 };
      s.fin = 1;
      s.fluke = { span: 0.34, chord: 0.2, sweep: 0.14, fan: 0 };
      break;
    case Trait.Wing:
      // A lighter frame that carries them.
      s.spine.forEach((r) => ((r[2] *= 0.9), (r[3] *= 0.9), (r[4] *= 0.86)));
      fatten(s.front, 3, 0.85);
      fatten(s.hind, 3, 0.88);
      s.wing = 1;
      break;
    case Trait.Biped: {
      // Balanced over the hind legs, chest up, forelegs dwindled, beaked.
      s.spine = [
        [0.5, -0.4, 0.03, 0.03, 0.03],
        [0.505, -0.345, 0.075, 0.07, 0.08],
        [0.525, -0.23, 0.125, 0.115, 0.135],
        [0.555, -0.07, 0.15, 0.138, 0.165],
        [0.6, 0.075, 0.16, 0.145, 0.175],
        [0.66, 0.185, 0.138, 0.128, 0.142],
        [0.74, 0.255, 0.096, 0.1, 0.098],
        [0.825, 0.292, 0.07, 0.072, 0.074],
        [0.9, 0.305, 0.06, 0.06, 0.064],
        [0.94, 0.325, 0.04, 0.04, 0.04],
      ];
      s.head = [
        [0.95, 0.265, 0.03, 0.03, 0.03],
        [0.953, 0.29, 0.066, 0.062, 0.062],
        [0.95, 0.35, 0.074, 0.066, 0.068],
        [0.935, 0.418, 0.046, 0.043, 0.045],
        [0.922, 0.49, 0.024, 0.026, 0.024],
        [0.9, 0.565, 0.012, 0.015, 0.012],
        [0.885, 0.595, 0.004, 0.005, 0.005],
      ];
      const shoulder = [0.045, 0.62, 0.13];
      s.front = s.front.map((r) => [
        shoulder[0] + (r[0] - 0.09) * 0.12,
        shoulder[1] + (r[1] - 0.555) * 0.12,
        shoulder[2] + (r[2] - 0.235) * 0.12,
        r[3] * 0.3,
        r[4] * 0.3,
      ]);
      s.hind = [
        [0.05, 0.54, -0.09, 0.05, 0.07],
        [0.085, 0.475, -0.075, 0.062, 0.1],
        [0.105, 0.385, -0.03, 0.05, 0.075],
        [0.108, 0.31, -0.005, 0.033, 0.045],
        [0.105, 0.19, -0.095, 0.02, 0.024],
        [0.103, 0.1, -0.05, 0.016, 0.018],
        [0.103, 0.045, -0.022, 0.02, 0.026],
        [0.103, 0.022, 0.0, 0.026, 0.045],
        [0.103, 0, 0.03, 0.05, 0.1],
        [0.103, 0, 0.035, 0.004, 0.006],
      ];
      s.tail = [
        [0.51, -0.33, 0.04, 0.035],
        [0.498, -0.4, 0.032, 0.026],
        [0.488, -0.44, 0.026, 0.02],
        [0.48, -0.475, 0.02, 0.015],
        [0.474, -0.505, 0.014, 0.01],
        [0.47, -0.52, 0.006, 0.005],
      ];
      s.ear = { len: 0.02, wide: 0.01, out: 0.0, back: 0.02 };
      s.eye = { size: 0.021, at: 2.5, high: 1.0 };
      s.fluke = { span: 0.19, chord: 0.34, sweep: -0.05, fan: 1 };
      break;
    }
    case Trait.LongNeck:
      raise(s, 0.26);
      s.spine[2][0] -= 0.02;
      s.spine[5][0] += 0.05;
      s.spine[4][0] += 0.02;
      [
        [6, 0.16, -0.01, 1.0],
        [7, 0.42, 0.0, 0.98],
        [8, 0.72, 0.03, 0.98],
        [9, 0.8, 0.04, 1],
      ].forEach(([i, dy, dz, k]) => {
        s.spine[i][0] += dy;
        s.spine[i][1] += dz;
        for (const j of [2, 3, 4]) s.spine[i][j] *= k;
      });
      carryHead(s, 0.8, 0.045, 0.92, 0.22);
      for (const i of [1, 2, 3, 4, 5]) {
        s.front[i][1] += 0.02 * (1 - i / 6);
        s.front[i][4] *= 0.98;
      }
      break;
    case Trait.Young:
      raise(s, -0.13);
      s.spine.forEach((r, i) => {
        if (i < 6) r[1] *= 0.86;
        else r[1] -= 0.035;
        if (i > 5) r[0] -= (i - 5) * 0.012;
        r[2] *= 0.97;
      });
      for (const r of s.front) r[2] -= 0.033;
      for (const r of s.hind) r[2] += 0.04;
      for (const r of s.tail) r[1] = -0.33 + (r[1] + 0.4) * 0.75;
      carryHead(s, -0.045, -0.035, 1.42, 0.06);
      // Short muzzle, round brow.
      for (const [i, dz] of [[3, -0.015], [4, -0.05], [5, -0.085], [6, -0.095]] as const) s.head[i][1] += dz;
      s.head[2][3] *= 1.14;
      s.ear = { len: 0.13, wide: 0.042, out: 0.1, back: 0.02 };
      s.eye.size = 0.037;
      break;
    case Trait.Tail:
      s.tail = [
        [0.615, -0.4, 0.052, 0.058],
        [0.59, -0.54, 0.046, 0.049],
        [0.53, -0.71, 0.037, 0.038],
        [0.48, -0.9, 0.028, 0.029],
        [0.47, -1.09, 0.021, 0.021],
        [0.5, -1.24, 0.007, 0.007],
      ];
      break;
    case Trait.Armor:
      s.spine.forEach((r, i) => {
        r[2] *= i < 7 ? 1.12 : 1.16;
        r[3] *= i < 6 ? 1.06 : 1.1;
      });
      s.head.forEach((r) => (r[2] *= 1.1));
      fatten(s.front, 3, 1.12);
      fatten(s.hind, 3, 1.12);
      s.ear.len = 0.09;
      s.horn = { thick: 0.027, up: 0.13, out: 0.06, fwd: 0.13, curl: 0.09, tines: 0.0, nose: 1, ram: 0 };
      s.plate = 0.034;
      break;
    case Trait.Antlers:
      s.horn = { thick: 0.019, up: 0.4, out: 0.2, fwd: -0.1, curl: 0.16, tines: 1, nose: 0.02, ram: 0 };
      s.spine.forEach((r, i) => i > 5 && ((r[3] *= 1.08), (r[4] *= 1.12)));
      break;
    case Trait.Ridge:
      s.ridge = 0.1;
      s.ridgeSpike = 1;
      break;
    case Trait.Ram:
      s.horn = { ...s.horn, thick: 0.062, ram: 0.17 };
      break;
    case Trait.Spike:
      s.horn = { thick: 0.024, up: 0.15, out: 0.03, fwd: 0.02, curl: 0.03, tines: 0.02, nose: 3, ram: 0 };
      break;
    case Trait.Rack:
      s.horn = { thick: 0.03, up: 0.55, out: 0.46, fwd: -0.12, curl: 0.2, tines: 1.9, nose: 0.02, ram: 0 };
      break;
    case Trait.Tusk:
      s.horn = { thick: 0.036, up: 0.24, out: 0.22, fwd: 0.2, curl: 0.12, tines: 0.02, nose: 0.02, ram: 0 };
      s.tusk = 1;
      break;
    case Trait.Sail:
      s.sail = 0.62;
      break;
    case Trait.Sting:
      // The tail arches up over the back and swells into a barbed bulb.
      s.tail = [
        [0.62, -0.4, 0.05, 0.055],
        [0.66, -0.58, 0.045, 0.047],
        [0.84, -0.7, 0.04, 0.04],
        [1.02, -0.64, 0.036, 0.036],
        [1.1, -0.5, 0.062, 0.062],
        [1.0, -0.33, 0.004, 0.004],
      ];
      break;
  }
  return s;
}

// ---- Curves and tubes -------------------------------------------------------

/** A smooth curve through rows of numbers, read at row position `t`. */
function curve(rows: Row[], t: number): Row {
  const n = rows.length - 1;
  const i = Math.min(n - 1, Math.max(0, Math.floor(t)));
  const f = t - i;
  const p0 = rows[Math.max(0, i - 1)];
  const p1 = rows[i];
  const p2 = rows[i + 1];
  const p3 = rows[Math.min(n, i + 2)];
  return p1.map((v, k) => {
    const m1 = (p2[k] - p0[k]) * 0.5;
    const m2 = (p3[k] - v) * 0.5;
    const f2 = f * f;
    const f3 = f2 * f;
    return v * (2 * f3 - 3 * f2 + 1) + m1 * (f3 - 2 * f2 + f) + p2[k] * (3 * f2 - 2 * f3) + m2 * (f3 - f2);
  });
}

type V = [number, number, number];
const cross = (a: V, b: V): V => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const unit = (a: V): V => {
  const l = Math.hypot(a[0], a[1], a[2]) || 1;
  return [a[0] / l, a[1] / l, a[2] / l];
};

/** One cross-section: centre, tangent, the two axes across it and the radius along each (up and down can differ). */
interface Ring {
  c: V;
  t: V;
  a: V;
  b: V;
  up: number;
  down: number;
  side: number;
}
/** Trunk, head and tail lie in the body's plane of symmetry: "up" is square to the axis. */
function axisRing(rows: Row[], t: number): Ring {
  const r = curve(rows, t);
  const e = 0.08;
  const p = curve(rows, Math.max(0, t - e));
  const q = curve(rows, Math.min(rows.length - 1, t + e));
  const d = unit([0, q[0] - p[0], q[1] - p[1]]);
  const four = r.length < 5;
  return { c: [0, r[0], r[1]], t: d, a: [0, d[2], -d[1]], b: [-1, 0, 0], up: Math.max(0.002, r[3]), down: Math.max(0.002, four ? r[3] : r[4]), side: Math.max(0.002, r[2]) };
}
/** Legs: the first axis points as nearly forward as the limb allows. */
function limbRing(rows: Row[], t: number): Ring {
  const r = curve(rows, t);
  const e = 0.12;
  const p = curve(rows, Math.max(0, t - e));
  const q = curve(rows, Math.min(rows.length - 1.05, t + e));
  let d = unit([q[0] - p[0], q[1] - p[1], q[2] - p[2]]);
  if (t >= 7.5) d = unit([d[0] * 0.2, d[1] - 0.6, d[2] * 0.2]); // the foot is planted flat
  const f = unit([-d[0] * d[2], -d[1] * d[2], 1 - d[2] * d[2]]);
  const rf = Math.max(0.002, r[4]);
  return { c: [r[0], r[1], r[2]], t: d, a: f, b: cross(d, f), up: rf, down: rf, side: Math.max(0.002, r[3]) };
}

/** The solid each tube describes, used to blend tubes together. */
interface Solid {
  rings: Ring[];
  lo: V;
  hi: V;
  mirrored: boolean;
}
function solid(rows: Row[], ring: typeof axisRing, from: number, to: number, mirrored: boolean): Solid {
  const rings: Ring[] = [];
  const n = Math.round((to - from) * 2);
  const lo: V = [9, 9, 9];
  const hi: V = [-9, -9, -9];
  for (let k = 0; k <= n; k++) {
    const g = ring(rows, from + ((to - from) * k) / n);
    rings.push(g);
    const m = Math.max(g.up, g.down, g.side);
    for (let j = 0; j < 3; j++) {
      lo[j] = Math.min(lo[j], g.c[j] - m);
      hi[j] = Math.max(hi[j], g.c[j] + m);
    }
  }
  return { rings, lo, hi, mirrored };
}
const REACH = 0.075;
/** Roughly how far a point is outside a solid (negative inside). */
function distance(s: Solid, x: number, y: number, z: number): number {
  if (s.mirrored && x < 0) x = -x;
  const ox = Math.max(s.lo[0] - x, 0, x - s.hi[0]);
  const oy = Math.max(s.lo[1] - y, 0, y - s.hi[1]);
  const oz = Math.max(s.lo[2] - z, 0, z - s.hi[2]);
  if (ox * ox + oy * oy + oz * oz > REACH * REACH) return 1;
  let best = 9;
  let at = 0;
  let f = 0;
  const R = s.rings;
  for (let i = 0; i < R.length - 1; i++) {
    const a = R[i].c;
    const b = R[i + 1].c;
    const dx = b[0] - a[0];
    const dy = b[1] - a[1];
    const dz = b[2] - a[2];
    const u = clamp01(((x - a[0]) * dx + (y - a[1]) * dy + (z - a[2]) * dz) / (dx * dx + dy * dy + dz * dz));
    const ex = x - a[0] - dx * u;
    const ey = y - a[1] - dy * u;
    const ez = z - a[2] - dz * u;
    const w = lerp(R[i].side + R[i].up + R[i].down, R[i + 1].side + R[i + 1].up + R[i + 1].down, u) / 3;
    const d = Math.sqrt(ex * ex + ey * ey + ez * ez) - w;
    if (d < best) {
      best = d;
      at = i;
      f = u;
    }
  }
  const p = R[at];
  const q = R[at + 1];
  const rx = x - lerp(p.c[0], q.c[0], f);
  const ry = y - lerp(p.c[1], q.c[1], f);
  const rz = z - lerp(p.c[2], q.c[2], f);
  const dot = (m: V, n: V) => rx * lerp(m[0], n[0], f) + ry * lerp(m[1], n[1], f) + rz * lerp(m[2], n[2], f);
  const up = dot(p.a, q.a);
  const side = dot(p.b, q.b) / lerp(p.side, q.side, f);
  const vert = up / (up > 0 ? lerp(p.up, q.up, f) : lerp(p.down, q.down, f));
  const end = dot(p.t, q.t) / (0.7 * lerp(Math.min(p.side, p.up), Math.min(q.side, q.up), f));
  const g = Math.sqrt(side * side + vert * vert + end * end);
  const l = Math.sqrt(rx * rx + ry * ry + rz * rz);
  if (g < 1e-4) return -Math.min(p.side, p.up);
  return l * (1 - 1 / g);
}
/** Distance to the whole body, with a fillet where parts meet. */
function field(parts: Solid[], x: number, y: number, z: number): number {
  let d = 1;
  for (const s of parts) {
    const e = distance(s, x, y, z);
    const h = Math.max(REACH - Math.abs(d - e), 0) / REACH;
    d = Math.min(d, e) - h * h * REACH * 0.25;
  }
  return d;
}

// ---- Mesh assembly ----------------------------------------------------------

/** How finely each level of detail is built: positions along each tube, and points around it. */
interface Detail {
  spine: number[];
  spineSeg: number;
  head: number[];
  headSeg: number;
  leg: number[];
  legSeg: number;
  tail: number[];
  tailSeg: number;
  ear: number;
  eye: [number, number] | null;
  horn: number[];
  hornSeg: number;
  tines: number;
  plates: [number, number]; // rows, columns
  ridge: number;
  wing: number[];
  wingChord: number;
  fluke: number;
  fin: number;
  blend: boolean;
}
const DETAIL: Detail[] = [
  {
    spine: [0, 0.4, 1, 1.5, 2, 2.5, 3, 3.5, 4, 4.5, 5, 5.5, 6, 6.5, 7, 7.5, 8, 8.6],
    spineSeg: 14,
    head: [0.3, 1, 1.5, 2, 2.5, 3, 3.5, 4, 4.5, 5, 5.5, 5.9],
    headSeg: 12,
    leg: [0.4, 1, 1.5, 2, 2.5, 3, 3.5, 4, 4.5, 5, 5.5, 6, 7, 7.98, 8.8],
    legSeg: 8,
    tail: [0, 0.5, 1, 1.5, 2, 2.5, 3, 3.5, 4, 4.5, 5],
    tailSeg: 7,
    ear: 6,
    eye: [8, 6],
    horn: [0, 0.14, 0.28, 0.42, 0.56, 0.7, 0.85, 1],
    hornSeg: 6,
    tines: 2,
    plates: [8, 5],
    ridge: 26,
    wing: [0, 0.1, 0.2, 0.3, 0.38, 0.46, 0.54, 0.62, 0.7, 0.78, 0.86, 0.93, 1],
    wingChord: 5,
    fluke: 9,
    fin: 4,
    blend: true,
  },
  {
    spine: [0.2, 1, 2, 3, 4, 5, 6, 7, 8.4],
    spineSeg: 8,
    head: [0.6, 1.5, 2.4, 3.4, 4.7, 5.7],
    headSeg: 6,
    leg: [0.8, 1.6, 3, 4, 5.3, 7, 8],
    legSeg: 5,
    tail: [0, 1.3, 3, 5],
    tailSeg: 4,
    ear: 4,
    eye: [4, 2],
    horn: [0, 0.22, 0.46, 0.72, 1],
    hornSeg: 4,
    tines: 2,
    plates: [5, 3],
    ridge: 12,
    wing: [0, 0.2, 0.46, 0.7, 0.88, 1],
    wingChord: 3,
    fluke: 5,
    fin: 3,
    blend: true,
  },
  {
    spine: [0.6, 2, 4.4, 6.2, 8.4],
    spineSeg: 5,
    head: [0.9, 2.3, 5.4],
    headSeg: 4,
    leg: [1.6, 4, 8],
    legSeg: 3,
    tail: [0.4, 2.5, 5],
    tailSeg: 3,
    ear: 0,
    eye: null,
    horn: [0, 0.35, 0.7, 1],
    hornSeg: 3,
    tines: 1,
    plates: [0, 0],
    ridge: 6,
    wing: [0, 0.46, 1],
    wingChord: 2,
    fluke: 3,
    fin: 2,
    blend: false,
  },
];

class Mesh {
  pos: number[] = [];
  rig: number[] = [];
  skin: number[] = [];
  idx: number[] = [];
  /** The blended part each vertex belongs to (trunk, head, tail, front leg, hind leg), or -1. */
  soft: number[] = [];
  get n(): number {
    return this.pos.length / 3;
  }
  v(p: V, rig: Row, skin: Row, soft = -1): number {
    this.pos.push(p[0], p[1], p[2]);
    this.rig.push(rig[0], rig[1], rig[2] ?? 0, rig[3] ?? 0);
    this.skin.push(skin[0], skin[1], skin[2], 1);
    this.soft.push(soft);
    return this.n - 1;
  }
  tri(a: number, b: number, c: number): void {
    this.idx.push(a, b, c);
  }
  /** Rings joined into a closed tube. `skin(k, v)`: how far along and how far around (0 = first axis, 1 = opposite). */
  tube(rings: Ring[], seg: number, rig: (k: number) => Row, skin: (k: number, v: number) => Row, soft: number, ends: 'both' | 'far' | 'none' = 'far'): void {
    const first = this.n;
    rings.forEach((g, k) => {
      for (let j = 0; j < seg; j++) {
        const th = (j / seg) * Math.PI * 2;
        const ca = Math.cos(th);
        const ra = (ca > 0 ? g.up : g.down) * ca;
        const rb = g.side * Math.sin(th);
        this.v([g.c[0] + g.a[0] * ra + g.b[0] * rb, g.c[1] + g.a[1] * ra + g.b[1] * rb, g.c[2] + g.a[2] * ra + g.b[2] * rb], rig(k), skin(k, 1 - Math.abs(1 - (2 * j) / seg)), soft);
      }
    });
    for (let k = 0; k < rings.length - 1; k++) {
      for (let j = 0; j < seg; j++) {
        const a = first + k * seg + j;
        const b = first + k * seg + ((j + 1) % seg);
        this.tri(a, b, a + seg);
        this.tri(b, b + seg, a + seg);
      }
    }
    // The near end is nearly always buried in the part it grows from.
    for (const [k, flip] of [[0, true], [rings.length - 1, false]] as const) {
      if (ends === 'none' || (flip && ends === 'far')) continue;
      const p = this.v(rings[k].c, rig(k), skin(k, 0.5), soft);
      for (let j = 0; j < seg; j++) {
        const a = first + k * seg + j;
        const b = first + k * seg + ((j + 1) % seg);
        if (flip) this.tri(p, b, a);
        else this.tri(p, a, b);
      }
    }
  }
  /** Repeat everything built since `from` on the other side of the body, on the next chain. */
  mirror(from: number, idxFrom: number, chainStep: number): void {
    const n = this.n;
    const end = this.idx.length;
    for (let i = from; i < n; i++) {
      this.v([-this.pos[i * 3], this.pos[i * 3 + 1], this.pos[i * 3 + 2]], [this.rig[i * 4] + chainStep, this.rig[i * 4 + 1], this.rig[i * 4 + 2], this.rig[i * 4 + 3]], [this.skin[i * 4], this.skin[i * 4 + 1], this.skin[i * 4 + 2]], this.soft[i]);
    }
    for (let i = idxFrom; i < end; i += 3) this.tri(this.idx[i] + n - from, this.idx[i + 2] + n - from, this.idx[i + 1] + n - from);
  }
}

const smooth = (a: number, b: number, v: number) => {
  const t = clamp01((v - a) / (b - a));
  return t * t * (3 - 2 * t);
};

/** Cross-sections of a wing: leading edge, chord direction and length, thickness. */
function wingSection(s: Shape, t: number): { lead: V; chord: V; thick: V } {
  const root = axisRing(s.spine, 4.9);
  const rx = root.side * 0.72;
  const ry = root.c[1] + root.up * 0.62;
  const rz = root.c[2];
  let lead: V;
  let chord: V;
  let thick: V;
  if (s.spread) {
    const arm = smooth(0, 0.4, t);
    const hand = clamp01((t - 0.38) / 0.62);
    lead = [rx + 1.28 * t, ry + 0.05 * Math.sin(t * Math.PI) + 0.02, rz + 0.04 + 0.13 * arm - 0.5 * hand * hand];
    const len = 0.47 * (1 - 0.12 * t) * Math.sqrt(Math.max(0.002, 1 - Math.pow(hand, 3.2)));
    chord = [0.1 * hand * len, -0.03, -len * (1 - 0.1 * hand)];
    thick = [0, 0.021 * (1 - 0.75 * t), 0];
  } else {
    // Folded: the wrist forward by the shoulder, the hand laid back along the flank.
    const back = lerp(5.35, 0.7, smooth(0, 1, t) * 0.35 + t * 0.65);
    const g = axisRing(s.spine, back);
    const belly = Math.sin(Math.min(1, t * 1.25) * Math.PI);
    lead = [g.side * 0.8 + 0.012 + 0.03 * belly, g.c[1] + g.up * 0.62 + 0.02 * belly, g.c[2] - (t > 0.8 ? (t - 0.8) * 0.7 : 0)];
    const len = 0.05 + 0.19 * belly;
    chord = [0.045, -len, -len * 0.45];
    thick = [0.017, 0.006, 0];
  }
  const k = s.wing;
  const anchor: V = [root.side * 1.05, ry - 0.06, rz];
  const mix = (p: V): V => [anchor[0] + (p[0] - anchor[0]) * k, anchor[1] + (p[1] - anchor[1]) * k, anchor[2] + (p[2] - anchor[2]) * k];
  const sc = (p: V): V => [p[0] * k, p[1] * k, p[2] * k];
  return { lead: mix(lead), chord: sc(chord), thick: sc(thick) };
}

function assemble(s: Shape, d: Detail): Mesh {
  const m = new Mesh();

  // Trunk and neck. The weights bend the neck smoothly from the shoulders up.
  m.tube(
    d.spine.map((t) => axisRing(s.spine, t)),
    d.spineSeg,
    (k) => [Chain.Axis, smooth(5.1, 7.2, d.spine[k]), smooth(6.4, 8.4, d.spine[k]), smooth(8.1, 9, d.spine[k]) * 0.6],
    (k, v) => [Mat.Trunk, d.spine[k] / 9, v],
    0,
    'both',
  );
  m.tube(
    d.head.map((t) => axisRing(s.head, t)),
    d.headSeg,
    () => [Chain.Axis, 1, 1, 1],
    (k, v) => [Mat.Head, d.head[k] / 6, v],
    1,
  );
  m.tube(
    d.tail.map((t) => axisRing(s.tail, t)),
    d.tailSeg,
    (k) => [Chain.Tail, d.tail[k] / 5],
    (k, v) => [Mat.Tail, d.tail[k] / 5, v],
    2,
  );

  // Legs: joints at the shoulder or hip, the knee or stifle, and the ankle or hock.
  for (const [rows, chain, mid, low] of [[s.front, Chain.FrontL, 4, 6], [s.hind, Chain.HindL, 3, 4]] as const) {
    const from = m.n;
    const at = m.idx.length;
    m.tube(
      d.leg.map((t) => limbRing(rows, t)),
      d.legSeg,
      (k) => [chain, smooth(0.6, 2.2, d.leg[k]), smooth(mid - 0.45, mid + 0.45, d.leg[k]), smooth(low - 0.4, low + 0.4, d.leg[k])],
      (k, v) => [Mat.Leg, d.leg[k] / 8, v],
      chain === Chain.FrontL ? 3 : 4,
      d.blend ? 'far' : 'none',
    );
    m.mirror(from, at, 1);
  }

  const headPoint = (t: number, th: number, h: number): V => {
    const g = axisRing(s.head, t);
    const ca = Math.cos(th);
    const r = (ca > 0 ? g.up : g.down) + h;
    return [Math.sin(th) * (g.side + h), g.c[1] + g.a[1] * ca * r, g.c[2] + g.a[2] * ca * r];
  };
  const onHead: Row = [Chain.Axis, 1, 1, 1];

  if (d.eye) {
    const from = m.n;
    const at = m.idx.length;
    const [seg, rows] = d.eye;
    const r = s.eye.size;
    const g = axisRing(s.head, s.eye.at);
    const c: V = [g.side * 0.93 - r * 0.45, g.c[1] + g.up * 0.34 * s.eye.high, g.c[2]];
    const first = m.n;
    for (let i = 1; i < rows; i++) {
      const ph = (i / rows) * Math.PI;
      for (let j = 0; j < seg; j++) {
        const th = (j / seg) * Math.PI * 2;
        // The pole faces outward, so rings of the iris can be drawn around it.
        m.v([c[0] + Math.cos(ph) * r, c[1] + Math.sin(ph) * Math.cos(th) * r, c[2] + Math.sin(ph) * Math.sin(th) * r], onHead, [Mat.Eye, i / rows, 0.5]);
      }
    }
    const pole = m.v([c[0] + r, c[1], c[2]], onHead, [Mat.Eye, 0, 0.5]);
    for (let j = 0; j < seg; j++) {
      const b = (j + 1) % seg;
      m.tri(pole, first + j, first + b);
      for (let i = 0; i < rows - 2; i++) {
        const a = first + i * seg;
        m.tri(a + j, a + seg + j, a + b);
        m.tri(a + b, a + seg + j, a + seg + b);
      }
    }
    m.mirror(from, at, 0);
  }

  if (d.ear > 0) {
    // A cupped leaf: root, widest point, tip; the hollow faces forward.
    const from = m.n;
    const at = m.idx.length;
    const root = headPoint(1.55, 0.62, -0.018);
    const dir = unit([s.ear.out, 0.11, -s.ear.back]);
    const across = unit(cross(dir, [0.25, 0, 1]));
    const face = cross(across, dir);
    const n = d.ear;
    const rings: Ring[] = [0, 0.3, 0.55, 0.8, 1].filter((_, i) => n > 4 || i % 2 === 0).map((t) => {
      const w = s.ear.wide * (t < 0.55 ? 0.6 + t * 0.73 : 1 - (t - 0.55) * 2.0);
      const cup = Math.sin(t * Math.PI) * 0.012;
      return { c: [root[0] + dir[0] * s.ear.len * t + face[0] * -cup, root[1] + dir[1] * s.ear.len * t + face[1] * -cup, root[2] + dir[2] * s.ear.len * t + face[2] * -cup] as V, t: dir, a: face, b: cross(dir, face), up: 0.004, down: 0.011, side: Math.max(0.003, w) };
    });
    m.tube(rings, n, () => onHead, (k, v) => [Mat.Ear, k / (rings.length - 1), v], -1);
    m.mirror(from, at, 0);
  }

  {
    // Horns or antlers: one beam a side, branches that only antlers grow, a horn on the nose and tusks.
    const from = m.n;
    const at = m.idx.length;
    const h = s.horn;
    const root = headPoint(1.75, 0.55, -0.02);
    const curl = (t: number): V => {
      // Up and back from the brow, down behind the cheek, and forward again.
      const a = 0.9 - t * 5.3;
      const r = h.ram * (1 - 0.42 * t);
      return [root[0] + 0.03 * Math.sin(t * Math.PI) + 0.13 * t, root[1] + r * Math.cos(a) - h.ram * 0.62, root[2] + r * Math.sin(a) - h.ram * 0.78];
    };
    const beam = (t: number): V => h.ram > 0 ? curl(t) : [root[0] + h.out * (t + Math.sin(t * Math.PI) * 0.35), root[1] + h.up * (0.25 * t + 0.75 * t * t) + h.up * 0.3 * Math.sin(t * Math.PI), root[2] + h.fwd * t - h.curl * Math.sin(t * Math.PI) * 0.9];
    const horn = (path: (t: number) => V, thick: number, ts: number[], u0: number) => {
      const rings = ts.map((t): Ring => {
        const p = path(Math.max(0, t - 0.05));
        const q = path(Math.min(1, t + 0.05));
        const dir = unit([q[0] - p[0], q[1] - p[1], q[2] - p[2]]);
        const a = unit([1 - dir[0] * dir[0], -dir[0] * dir[1], -dir[0] * dir[2]]);
        const r = Math.max(0.0004, thick * (1 - 0.86 * t * t));
        return { c: path(t), t: dir, a, b: cross(dir, a), up: r, down: r, side: r };
      });
      m.tube(rings, d.hornSeg, () => onHead, (k, v) => [Mat.Horn, u0 + ts[k] * (1 - u0), v], -1, 'none');
    };
    horn(beam, h.thick, d.horn, 0);
    if (d.tines > 0) {
      const len = 0.17 * h.tines;
      for (const [b, k] of ([[0.22, 0.8], [0.6, 1]] as const).slice(-d.tines)) {
        const o = beam(b);
        horn((t) => [o[0] + len * k * t * 0.25, o[1] + len * k * (t * 0.55 + t * t * 0.35), o[2] + len * k * (t * 0.95 - t * t * 0.35)], Math.max(0.0008, h.thick * 0.62 * Math.min(1, h.tines + 0.05)), d.horn.filter((_, i) => i % 2 === 0 || i === d.horn.length - 1), 0.4);
      }
    }
    {
      const o = headPoint(4.1, 2.15, -0.018);
      const len = 0.3 * s.tusk;
      horn((t) => [o[0] + len * 0.32 * Math.sin(t * Math.PI * 0.6), o[1] - len * 0.55 * Math.sin(t * Math.PI * 0.85), o[2] + len * 0.8 * t * t + len * 0.1 * t], 0.028 * s.tusk, d.horn.filter((_, i) => i % 2 === 0 || i === d.horn.length - 1), 0.5);
    }
    m.mirror(from, at, 0);
    {
      const o = headPoint(4.35, 0, -0.02);
      const len = 0.15 * h.nose;
      horn((t) => [0, o[1] + len * t, o[2] + len * (0.35 * t - 0.4 * t * t)], 0.034 * Math.min(h.nose, 0.7 + 0.3 * h.nose), d.horn, 0);
    }
  }

  const trunkPoint = (t: number, th: number, h: number): V => {
    const g = axisRing(s.spine, t);
    const ca = Math.cos(th);
    // Hidden things stay on their own side of a thin part.
    const in1 = (r: number) => r + Math.max(h, -0.5 * r);
    const r = in1(ca > 0 ? g.up : g.down);
    return [Math.sin(th) * in1(g.side), g.c[1] + g.a[1] * ca * r, g.c[2] + g.a[2] * ca * r];
  };
  const neckRig = (t: number): Row => [Chain.Axis, smooth(5.1, 7.2, t), smooth(6.4, 8.4, t), smooth(8.1, 9, t) * 0.6];

  // Armour: rows of keeled plates lying over the back, sunk under the skin until the armour gene raises them.
  const [rows, cols] = d.plates;
  for (let i = 0; i < rows; i++) {
    for (let j = 0; j < cols; j++) {
      const off = j - (cols - 1) / 2;
      const t = 0.85 + (i + (Math.abs(off) % 2 === 1 ? 0.5 : 0)) * (5.6 / rows);
      const th = -off * (cols > 3 ? 0.47 : 0.72);
      const half = (3.9 / rows) * (1 - 0.1 * Math.abs(off));
      const wide = (cols > 3 ? 0.31 : 0.46) * (1 + 0.1 * Math.abs(off));
      const keel = s.plate * (off === 0 ? 1.5 : 1.15);
      const edge = s.plate > 0 ? 0.01 : s.plate;
      const c = m.v(trunkPoint(t - half * 0.45, th, keel), neckRig(t), [Mat.Plate, 1, 0]);
      const ring: number[] = [];
      for (let q = 0; q < 6; q++) {
        const a = (q / 6) * Math.PI * 2;
        const tt = t + Math.cos(a) * half;
        ring.push(m.v(trunkPoint(tt, th + Math.sin(a) * wide, edge + (s.plate > 0 ? (Math.cos(a) < -0.6 ? 0.012 : 0) : 0)), neckRig(tt), [Mat.Plate, 0, 0]));
      }
      for (let q = 0; q < 6; q++) m.tri(c, ring[q], ring[(q + 1) % 6]);
    }
  }

  // A mane or row of spines from the nape to the rump.
  if (d.ridge > 0) {
    const n = d.ridge;
    const left: number[] = [];
    for (const side of [1, -1]) {
      const base: number[] = [];
      const top: number[] = [];
      for (let i = 0; i <= n; i++) {
        const f = i / n;
        const t = lerp(8.3, 0.9, f);
        const jag = i % 2 === 1 ? 1 : 1 - 0.5 * s.ridgeSpike;
        const high = s.ridge > 0 ? s.ridge * (0.35 + 0.9 * Math.pow(Math.sin(Math.min(1, f * 1.12 + 0.06) * Math.PI), 0.8)) * jag : s.ridge;
        // A sail rises from the shoulders to the rump and leaves the neck bare.
        const web = s.sail * Math.pow(Math.max(0, Math.sin(Math.pow(clamp01((f - 0.22) / 0.78), 0.85) * Math.PI)), 0.55);
        const b = trunkPoint(t, 0, s.ridge > 0 || web > 0 ? -0.012 : s.ridge);
        const p = trunkPoint(Math.max(0.2, t - (s.ridge > 0 ? 0.25 * jag : 0)), 0, web > 0 ? -0.012 : high);
        // Straight up, tipping back a little, its edge scalloped between the ribs.
        p[1] += web * (n > 20 && i % 2 === 1 ? 0.95 : 1);
        p[2] -= web * 0.05;
        base.push(m.v([b[0] + side * 0.018, b[1], b[2]], neckRig(t), [Mat.Ridge, 0, f]));
        top.push(m.v([side * 0.002, p[1], p[2]], neckRig(t), [Mat.Ridge, 1, f]));
      }
      for (let i = 0; i < n; i++) {
        const q: [number, number, number][] = [[base[i], top[i], base[i + 1]], [top[i], top[i + 1], base[i + 1]]];
        for (const [a, b, c] of q) side > 0 ? m.tri(a, b, c) : m.tri(a, c, b);
      }
      left.push(base[0]);
    }
  }

  // Dorsal fin.
  {
    const n = d.fin;
    for (const side of [1, -1]) {
      const g: number[][] = [];
      for (let i = 0; i <= n; i++) {
        const f = i / n;
        const row: number[] = [];
        for (const up of [0, 1]) {
          const t = lerp(4.3, 3.0, f);
          const b = trunkPoint(t, 0, -0.02);
          const crest = Math.pow(Math.sin(Math.min(1, f * 0.75 + 0.02) * Math.PI), 0.7);
          const high = up * s.fin * 0.17 * crest;
          row.push(m.v([side * 0.016 * (1 - up * 0.85) * Math.min(1, s.fin + 0.1), b[1] + high, b[2] - up * s.fin * (0.09 + 0.05 * f)], [Chain.Axis, 0, 0, 0], [Mat.Fin, up, f]));
        }
        g.push(row);
      }
      for (let i = 0; i < n; i++) {
        const [a, b] = g[i];
        const [c, e] = g[i + 1];
        if (side > 0) m.tri(a, b, c), m.tri(b, e, c);
        else m.tri(a, c, b), m.tri(b, c, e);
      }
    }
  }

  // Tail blade: a fluke for swimmers, a fan of feathers for flyers.
  {
    const tip = axisRing(s.tail, 4.55).c;
    const f = s.fluke;
    const n = d.fluke - 1;
    for (const side of [1, -1]) {
      const g: number[][] = [];
      for (let i = 0; i <= n; i++) {
        const a = (i / n) * 2 - 1;
        const aa = Math.abs(a);
        const row: number[] = [];
        for (const back of [0, 0.5, 1]) {
          const flukeZ = -f.sweep * aa * 1.1 - f.chord * back * (1 - 0.62 * aa) * (back === 1 ? 0.62 + 0.75 * Math.sin(Math.min(1, aa * 1.6) * Math.PI) * 0.5 : 1);
          const fanZ = -f.chord * back * (1 - 0.18 * aa * aa);
          const wide = f.fan > 0 ? f.span * a * (0.18 + 0.82 * back) : f.span * a;
          row.push(m.v([wide, tip[1] + side * 0.006 * Math.min(1, f.span * 8) * (1 - back) * (1 - aa * 0.7), tip[2] + 0.03 + (f.fan > 0 ? fanZ : flukeZ)], [Chain.Tail, 0.95 + back * 0.08], [Mat.Fin, back, aa]));
        }
        g.push(row);
      }
      for (let i = 0; i < n; i++)
        for (let k = 0; k < 2; k++) {
          const q = [g[i][k], g[i][k + 1], g[i + 1][k], g[i + 1][k + 1]];
          if (side > 0) m.tri(q[0], q[2], q[1]), m.tri(q[1], q[2], q[3]);
          else m.tri(q[0], q[1], q[2]), m.tri(q[1], q[3], q[2]);
        }
    }
  }

  // Wings: top and underside, thicker along the arm.
  {
    const from = m.n;
    const at = m.idx.length;
    const nc = d.wingChord;
    const sections = d.wing.map((t) => wingSection(s, t));
    for (const side of [1, -1]) {
      const g = sections.map((w, i) =>
        Array.from({ length: nc + 1 }, (_, k) => {
          const c = k / nc;
          const bulge = Math.sqrt(Math.max(0, 1 - c)) * (k === 0 ? 0 : 1) * side;
          // The trailing edge is notched between feathers or finger bones.
          const notch = k === nc && i % 2 === 1 && d.wing.length > 4 ? 0.9 : 1;
          const p: V = [w.lead[0] + w.chord[0] * c * notch + w.thick[0] * bulge, w.lead[1] + w.chord[1] * c * notch + w.thick[1] * bulge, w.lead[2] + w.chord[2] * c * notch + w.thick[2] * bulge];
          return m.v(p, [Chain.WingL, d.wing[i], c], [Mat.Wing, d.wing[i], c]);
        }),
      );
      for (let i = 0; i < g.length - 1; i++)
        for (let k = 0; k < nc; k++) {
          const [a, b, c, e] = [g[i][k], g[i][k + 1], g[i + 1][k], g[i + 1][k + 1]];
          if (side > 0) m.tri(a, c, b), m.tri(b, c, e);
          else m.tri(a, b, c), m.tri(b, e, c);
        }
    }
    m.mirror(from, at, 1);
  }
  return m;
}

/** Normals from the triangles, then (for blended parts) positions and normals from the common surface. */
interface Finished {
  pos: Float32Array;
  nor: Float32Array;
  ao: Float32Array;
}
/** `same`: the plain body already finished, for shapes that only add something to it. */
function finish(m: Mesh, s: Shape, d: Detail, same?: Finished): Finished {
  const n = m.n;
  const pos = Float32Array.from(m.pos);
  const nor = new Float32Array(n * 3);
  const ao = new Float32Array(n).fill(1);
  if (d.blend && same) {
    for (let i = 0; i < n; i++) {
      if (m.soft[i] < 0) continue;
      for (let k = i * 3; k < i * 3 + 3; k++) (pos[k] = same.pos[k]), (nor[k] = same.nor[k]);
      ao[i] = same.ao[i];
    }
  } else if (d.blend) {
    const trunk = solid(s.spine, axisRing, 0, 9, false);
    const head = solid(s.head, axisRing, 0, 6, false);
    const tail = solid(s.tail, axisRing, 0, 5, false);
    const front = solid(s.front, limbRing, 0, 8, true);
    const hind = solid(s.hind, limbRing, 0, 8, true);
    const parts = [trunk, head, tail, front, hind];
    const done = new Map<string, number>();
    for (let i = 0; i < n; i++) {
      if (m.soft[i] < 0) continue;
      const o = i * 3;
      const x0 = pos[o];
      const key = `${m.soft[i]}:${Math.abs(x0).toFixed(5)}:${pos[o + 1].toFixed(5)}:${pos[o + 2].toFixed(5)}`;
      const twin = done.get(key);
      if (twin !== undefined) {
        // The other side of the body is the same work already done.
        for (const a of [pos, nor]) for (let k = 0; k < 3; k++) a[o + k] = a[twin + k];
        if (pos[twin] !== 0 && x0 < 0 !== m.pos[twin] < 0) (pos[o] = -pos[twin]), (nor[o] = -nor[twin]);
        ao[i] = ao[twin / 3];
        continue;
      }
      done.set(key, o);
      // Work on one side only: the other is its mirror image and follows from the same numbers.
      let [x, y, z] = [Math.abs(x0), pos[o + 1], pos[o + 2]];
      let gx = 0;
      let gy = 1;
      let gz = 0;
      // Where one part runs inside another it dives under the surface, so only one of them shows.
      let deep = 0;
      for (let k = 0; k < parts.length; k++) if (k !== m.soft[i]) deep = Math.max(deep, -distance(parts[k], x, y, z));
      const sink = 0.03 * smooth(0.002, 0.04, deep);
      for (let it = 0; it < 3; it++) {
        const f = field(parts, x, y, z);
        const e = 0.012;
        gx = field(parts, x + e, y, z) - field(parts, x - e, y, z);
        gy = field(parts, x, y + e, z) - field(parts, x, y - e, z);
        gz = field(parts, x, y, z + e) - field(parts, x, y, z - e);
        const l = Math.hypot(gx, gy, gz) || 1;
        gx /= l;
        gy /= l;
        gz /= l;
        if (it === 2 || f < -0.07) break;
        const step = Math.max(-0.04, Math.min(0.04, f));
        x -= gx * step;
        y -= gy * step;
        z -= gz * step;
        if (y < 0) y = 0;
      }
      ao[i] = 0.5 + 0.5 * clamp01(field(parts, x + gx * 0.09, y + gy * 0.09, z + gz * 0.09) / 0.085);
      x = Math.max(0, x - gx * sink);
      y -= gy * sink;
      z -= gz * sink;
      if (m.soft[i] > 2 && y < 0.004 && gy < 0.35) {
        // The rim of the sole catches light like the top of the foot, not the shade beneath it.
        const l = Math.hypot(gx, 0.35, gz);
        gx /= l;
        gy = 0.35 / l;
        gz /= l;
      }
      const side = x0 < 0 ? -1 : 1;
      if (Math.abs(x0) < 1e-5) gx = 0;
      pos[o] = Math.abs(x0) < 1e-5 ? 0 : x * side;
      pos[o + 1] = y;
      pos[o + 2] = z;
      nor[o] = gx * side;
      nor[o + 1] = gy;
      nor[o + 2] = gz;
    }
  }
  const acc = new Float32Array(n * 3);
  for (let i = 0; i < m.idx.length; i += 3) {
    const [a, b, c] = [m.idx[i] * 3, m.idx[i + 1] * 3, m.idx[i + 2] * 3];
    const f = cross([pos[b] - pos[a], pos[b + 1] - pos[a + 1], pos[b + 2] - pos[a + 2]], [pos[c] - pos[a], pos[c + 1] - pos[a + 1], pos[c + 2] - pos[a + 2]]);
    const l = Math.hypot(f[0], f[1], f[2]) || 1;
    const w = 1 / Math.sqrt(l); // between area-weighted and equal, so slivers do not dominate
    for (const v of [a, b, c]) for (let k = 0; k < 3; k++) acc[v + k] += f[k] * w;
  }
  for (let i = 0; i < n; i++) {
    if (d.blend && m.soft[i] >= 0) continue;
    const u = unit([acc[i * 3], acc[i * 3 + 1], acc[i * 3 + 2]]);
    nor.set(u, i * 3);
  }
  return { pos, nor, ao };
}

function joints(s: Shape): Float32Array {
  const j = new Float32Array(JOINTS + 1);
  const yz = (o: number, r: Row, leg = true) => {
    j[o] = leg ? r[1] : r[0];
    j[o + 1] = leg ? r[2] : r[1];
  };
  yz(Joint.FrontHip, s.front[1]);
  yz(Joint.FrontKnee, s.front[4]);
  yz(Joint.FrontAnkle, s.front[6]);
  yz(Joint.NeckBase, curve(s.spine, 5.7), false);
  yz(Joint.HindHip, s.hind[1]);
  yz(Joint.HindKnee, s.hind[3]);
  yz(Joint.HindAnkle, s.hind[4]);
  yz(Joint.NeckMid, curve(s.spine, 7.2), false);
  yz(Joint.Head, s.head[1], false);
  yz(Joint.TailBase, s.tail[1], false);
  const w = wingSection({ ...s, spread: true }, 0);
  j[Joint.WingRoot] = w.lead[0];
  j[Joint.WingRoot + 1] = w.lead[1];
  j[Joint.WingRoot + 2] = w.lead[2] - 0.1;
  yz(Joint.Nose, s.head[5], false);
  return j;
}

/** Heights the animator needs: top of the back, underside of the belly. */
export interface Frame {
  joints: Float32Array;
  back: number;
  belly: number;
}

export interface Model {
  lods: { geometry: THREE.InstancedBufferGeometry; morphs: THREE.DataTexture; vertices: number; triangles: number }[];
  /** The plain body's joints, and each trait's change to them. */
  base: Frame;
  delta: Frame[];
}

export const MORPH_WIDTH = 1024;

type Lod = Model['lods'][number];
const built: (Lod | undefined)[] = [];
let shapesCache: Shape[] | undefined;

/** The shared body at every level of detail, built once per page. `simple` uses the middling body in place of the finest. */
export function creatureModel(simple = false): Model {
  const shapes = (shapesCache ??= traitShapes());
  const base = plain();
  const lods = [simple ? 1 : 0, 1, 2].map((k) => (built[k] ??= buildLod(DETAIL[k], base, shapes)));
  const frame = (s: Shape): Frame => ({ joints: joints(s), back: s.spine[4][0] + s.spine[4][3], belly: s.spine[4][0] - s.spine[4][4] });
  const b = frame(base);
  const delta = shapes.slice(0, GENE_TRAITS).map((s) => {
    const f = frame(s);
    return { joints: f.joints.map((v, i) => v - b.joints[i]), back: f.back - b.back, belly: f.belly - b.belly };
  });
  return { lods, base: b, delta };
}

/** Build the bodies ahead of need, a piece at a time, so that the page stays alive meanwhile. */
export async function warmModels(simple: boolean): Promise<void> {
  const shapes = (shapesCache ??= traitShapes());
  for (const k of simple ? [1, 2] : [2, 1, 0]) {
    await new Promise((r) => setTimeout(r, 0));
    built[k] ??= buildLod(DETAIL[k], plain(), shapes);
  }
}

function traitShapes(): Shape[] {
  return Array.from({ length: TRAITS }, (_, t) => {
    if (t === Trait.Spread) {
      const s = shaped(Trait.Wing);
      s.spread = true;
      return s;
    }
    return shaped(t as Trait);
  });
}

function buildLod(d: Detail, base: Shape, shapes: Shape[]): Lod {
  const half = THREE.DataUtils.toHalfFloat;
  const m0 = assemble(base, d);
  const f0 = finish(m0, base, d);
  const n = m0.n;
  const height = Math.ceil((n * TRAITS) / MORPH_WIDTH);
  const data = new Uint32Array(MORPH_WIDTH * height * 4);
  const put = (t: number, from: typeof f0, to: typeof f0, only?: number) => {
    for (let i = 0; i < n; i++) {
      if (only !== undefined && m0.skin[i * 4] !== only) continue;
      const o = (t * n + i) * 4;
      const h = [0, 0, 0, 0, 0, 0];
      for (let k = 0; k < 3; k++) {
        h[k] = half(to.pos[i * 3 + k] - from.pos[i * 3 + k]);
        h[k + 3] = half(to.nor[i * 3 + k] - from.nor[i * 3 + k]);
      }
      data[o] = (h[0] | (h[1] << 16)) >>> 0;
      data[o + 1] = (h[2] | (h[3] << 16)) >>> 0;
      data[o + 2] = (h[4] | (h[5] << 16)) >>> 0;
    }
  };
  const redrawn = shapes.map((s, t) => finish(assemble(s, d), s, d, t >= Trait.Ram && t <= Trait.Sail ? f0 : undefined));
  for (let t = 0; t < GENE_TRAITS; t++) put(t, f0, redrawn[t]);
  // Opening the wings starts from folded ones, and moves nothing else.
  put(Trait.Spread, redrawn[Trait.Wing], redrawn[Trait.Spread], Mat.Wing);
  const morphs = new THREE.DataTexture(data, MORPH_WIDTH, height, THREE.RGBAIntegerFormat, THREE.UnsignedIntType);
  morphs.internalFormat = 'RGBA32UI';
  morphs.needsUpdate = true;
  const geometry = new THREE.InstancedBufferGeometry();
  const skin = Float32Array.from(m0.skin);
  for (let i = 0; i < n; i++) {
    skin[i * 4 + 3] = f0.ao[i];
    // "Around" runs from back (0) to belly (1) by which way the surface faces, so blended parts agree where they meet.
    if (m0.soft[i] >= 0) skin[i * 4 + 2] = Math.acos(Math.max(-1, Math.min(1, f0.nor[i * 3 + 1]))) / Math.PI;
  }
  geometry.setAttribute('position', new THREE.BufferAttribute(f0.pos, 3));
  geometry.setAttribute('normal', new THREE.BufferAttribute(f0.nor, 3));
  geometry.setAttribute('aRig', new THREE.BufferAttribute(Float32Array.from(m0.rig), 4));
  geometry.setAttribute('aSkin', new THREE.BufferAttribute(skin, 4));
  geometry.setIndex(new THREE.BufferAttribute(Uint16Array.from(m0.idx), 1));
  return { geometry, morphs, vertices: n, triangles: m0.idx.length / 3 };
}
