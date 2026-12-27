/** Reads outcomes off finished runs by the criteria in plan.ts. Nothing here can see a result before its rule was written. */
import { LEAST, turnovers, type Result, type Sample, type TestId, type TestSpec } from './plan.ts';

export interface Verdict {
  id: TestId;
  title: string;
  question: string;
  method: string;
  outcome: 'supported' | 'not supported' | 'mixed';
  findings: string[];
  measures: { label: string; value: string }[];
}
/** The one thing borrowed from the engine: how far apart two mean genomes are. */
export type Distance = (a: ArrayLike<number>, ao: number, b: ArrayLike<number>, bo: number) => number;

/** Share of seeds a check must hold in. */
const MOST = 2 / 3;

type Arms = Record<string, Result>;
interface Ctx {
  spec: TestSpec;
  /** Seeds with every arm finished and enough animals, in order. */
  seeds: { seed: number; arms: Arms }[];
  checks: Map<string, (boolean | null)[]>;
  findings: string[];
  measures: Verdict['measures'];
  distance: Distance;
}

const fix = (v: number, d = 1) => (Number.isFinite(v) ? v.toFixed(d) : 'n/a');
const whole = (v: number) => (Number.isFinite(v) ? Math.round(v).toLocaleString('en') : 'n/a');
const pct = (v: number, d = 1) => (Number.isFinite(v) ? `${(v * 100).toFixed(d)}%` : 'n/a');
const change = (v: number) => (Number.isFinite(v) ? `${v >= 0 ? '+' : ''}${((Math.exp(v) - 1) * 100).toFixed(0)}%` : 'n/a');
const sum = (a: number[]) => a.reduce((x, y) => x + y, 0);
const mean = (a: number[]) => (a.length ? sum(a) / a.length : NaN);
const over = (r: Result | Sample[], f: (s: Sample) => number) => mean((Array.isArray(r) ? r : r.series).filter((s) => s.pop > 0).map(f));
const per = (s: Sample[], f: (s: Sample) => number) => { const d = sum(s.map((x) => x.animalDays)); return d ? sum(s.map(f)) / d : NaN; };
const vector = (s: Sample[], f: (s: Sample) => number[] | undefined): number[] => {
  const rows = s.map(f).filter((v): v is number[] => !!v && v.some((x) => x !== 0));
  return rows.length ? rows[0].map((_, k) => mean(rows.map((r) => r[k] ?? 0))) : [];
};
/** Total variation distance between two ways of spending time: the share of time that would have to be spent differently. */
const apart = (a: number[], b: number[]) => (a.length && b.length ? sum(a.map((v, k) => Math.abs(v - (b[k] ?? 0)))) / 2 : NaN);
const widest = (a: number[], b: number[]) => (a.length && b.length ? Math.max(...a.map((v, k) => Math.abs(v - b[k]))) : NaN);
const part = (s: Sample[], n: number, k: number) => s.slice(Math.floor((s.length * k) / n), Math.max(Math.floor((s.length * k) / n) + 1, Math.floor((s.length * (k + 1)) / n)));
const known = (s: Sample) => (s.pop ? Math.max(...s.holders) / s.pop : 0);
const at = (s: Sample[], day: number) => s.reduce((a, b) => (Math.abs(b.day - day) < Math.abs(a.day - day) ? b : a));
const MIND = ['boldness', 'curiosity', 'temper', 'warmth'];
const each = (c: Ctx, f: (arms: Arms, seed: number) => string) => c.seeds.map(({ arms, seed }) => `seed ${seed}: ${f(arms, seed)}`).join('; ');
const check = (c: Ctx, name: string, f: (arms: Arms) => boolean | null) => c.checks.set(name, c.seeds.map(({ arms }) => f(arms)));
const passed = (c: Ctx, name: string) => {
  if (c.spec.id === 'F') return 'over all copies';
  const v = c.checks.get(name)!; return `${v.filter((x) => x === true).length} of ${v.length} seeds`;
};

const READ: Record<TestId, (c: Ctx) => void> = {
  A(c) {
    const ends = (a: Arms) => [part(a.world.series, 5, 0), part(a.world.series, 5, 4)] as const;
    const swing = (a: Arms) => { const p = a.world.series.map((s) => s.pop); return Math.max(...p) / Math.max(1, Math.min(...p)); };
    check(c, 'numbers', (a) => swing(a) >= 1.5);
    const act = (a: Arms) => { const [x, y] = ends(a); return apart(vector(x, (s) => s.acts), vector(y, (s) => s.acts)); };
    check(c, 'activities', (a) => act(a) >= 0.05);
    const tech = (a: Arms) => {
      const [x, y] = ends(a);
      const share = (w: Sample[], k: number) => over(w, (s) => s.holders[k] / s.pop) || 0;
      const n = a.world.names.techs.length;
      const moves = Array.from({ length: n }, (_, k) => ({ k, from: share(x, k), to: share(y, k) }));
      return { max: moves.reduce((p, q) => (Math.abs(q.to - q.from) > Math.abs(p.to - p.from) ? q : p)), come: moves.filter((m) => m.from === 0 && m.to > 0).length, gone: moves.filter((m) => m.from > 0 && m.to === 0).length };
    };
    check(c, 'techniques', (a) => { const t = tech(a); return Math.abs(t.max.to - t.max.from) >= 0.05 || t.come + t.gone > 0; });
    const mind = (a: Arms) => { const [x, y] = ends(a); return [vector(x, (s) => s.mind), vector(y, (s) => s.mind)] as const; };
    check(c, 'personality', (a) => { const [x, y] = mind(a); return x.length && y.length ? widest(x, y) >= 5 : null; });
    const fresh = (a: Arms) => {
      const last = a.world.series.at(-1)!;
      if (!last.pop) return NaN;
      const arose = new Set(a.world.kinds.filter((k) => k.from > startDay(a.world)).map((k) => k.id));
      return sum(last.top.filter(([id]) => arose.has(id)).map(([, n]) => n)) / last.pop;
    };
    check(c, 'kinds', (a) => { const f = fresh(a); return Number.isFinite(f) ? f >= 0.25 : null; });
    c.findings.push(
      `Population, lowest to highest: ${each(c, (a) => { const p = a.world.series.map((s) => s.pop); return `${whole(Math.min(...p))} to ${whole(Math.max(...p))}, ${whole(p.at(-1)!)} at the end`; })}.`,
      `Time spent on different activities in the last fifth than in the first: ${each(c, (a) => { const [x, y] = ends(a).map((w) => vector(w, (s) => s.acts)); const k = x.length && y.length ? x.map((v, j) => Math.abs(v - y[j])).reduce((m, v, j, all) => (v > all[m] ? j : m), 0) : -1; return `${pct(act(a))}${k >= 0 ? ` (most: ${a.world.names.acts[k].toLowerCase()}, ${pct(x[k])} to ${pct(y[k])})` : ''}`; })}.`,
      `Largest change in who knows what: ${each(c, (a) => { const t = tech(a); return t.max.from === 0 && t.max.to === 0 ? 'no animal knew any technique' : `${a.world.names.techs[t.max.k]}, ${pct(t.max.from)} to ${pct(t.max.to)} of animals; ${t.come} techniques newly held, ${t.gone} lost`; })}.`,
      `Largest shift in mean personality (of 255): ${each(c, (a) => { const [x, y] = mind(a); if (!x.length || !y.length) return 'no personalities recorded'; const k = x.map((v, j) => Math.abs(v - y[j])).reduce((m, v, j, all) => (v > all[m] ? j : m), 0); return `${MIND[k]} ${fix(x[k])} to ${fix(y[k])}`; })}.`,
      `Animals at the end belonging to kinds that arose or came ashore during the run: ${each(c, (a) => pct(fresh(a), 0))}.`,
    );
    c.measures.push({ label: 'Mean generation reached', value: each(c, (a) => fix(a.world.series.at(-1)!.gen.mean)) }, { label: 'Turnovers of life (time over mothers’ mean age at birth)', value: each(c, (a) => fix(turnovers(a.world.series))) }, { label: 'Kinds at start and end', value: each(c, (a) => `${a.world.series[0].kinds} and ${a.world.series.at(-1)!.kinds}`) });
  },

  B(c) {
    const arm = 'no-hunters';
    compare(c, arm, [
      { name: 'prey', what: 'Plant-eaters', f: (s) => over(s, (x) => x.plant + 1), sign: 1, least: 1.1, show: whole },
      { name: 'vegetation', what: 'Plant growth on land (0–255)', f: (s) => over(s, (x) => x.veg), sign: -1, least: 1 / 0.95, show: (v) => fix(v) },
      { name: 'soil', what: 'Soil quality (0–255)', f: (s) => over(s, (x) => x.soil), sign: 0, least: 1.02, show: (v) => fix(v) },
      { name: 'other hunters', what: 'Mixed feeders', f: (s) => over(s, (x) => x.mixed + 1), sign: 1, least: 1.1, show: whole },
    ]);
    c.findings.push(
      `Meat-eaters taken away: ${each(c, (a) => whole(Number(a[arm].done.removed)))}. Meat-eaters alive at the end: ${each(c, (a) => `${whole(a[arm].series.at(-1)!.meat)} (control ${whole(a.control.series.at(-1)!.meat)})`)}.`,
      `Kills per 100 animals and day: ${each(c, (a) => `${fix(per(a[arm].series, (s) => s.kills) * 100, 2)} (control ${fix(per(a.control.series, (s) => s.kills) * 100, 2)})`)}.`,
    );
  },

  C(c) {
    const D = (a: Arms, x: string, y: string, k: number, of = 3) => {
      const p = part(a[x].series, of, k);
      return mean(p.map((s) => { const o = a[y].series.find((v) => v.day === s.day); return s.line?.pop && o?.line?.pop ? c.distance(s.line.genes, 0, o.line.genes, 0) : NaN; }).filter(Number.isFinite));
    };
    const last = (a: Arms, x: string, f: (s: Sample) => number[] | undefined) => vector(part(a[x].series, 3, 2).filter((s) => s.line?.pop), f);
    check(c, 'genes part', (a) => { const e = D(a, 'cold', 'source', 2); return Number.isFinite(e) ? e >= 3.5 && e > D(a, 'cold', 'source', 0) : null; });
    check(c, 'habitat matters', (a) => { const x = D(a, 'cold', 'source', 2), y = D(a, 'same', 'source', 2); return Number.isFinite(x) && Number.isFinite(y) ? x > y : null; });
    const warmth = (a: Arms, x: string) => { const g = last(a, x, (s) => s.line!.genes); return g.length ? -5 + (40 * g[6]) / 255 : NaN; };
    check(c, 'climate selects', (a) => { const x = warmth(a, 'cold'), y = warmth(a, 'same'); return Number.isFinite(x) && Number.isFinite(y) ? x <= y - 1 : null; });
    const acts = (a: Arms, x: string) => apart(last(a, x, (s) => s.line!.acts), last(a, 'source', (s) => s.line!.acts));
    check(c, 'activities', (a) => { const v = acts(a, 'cold'); return Number.isFinite(v) ? v >= 0.1 : null; });
    const mind = (a: Arms, x: string) => widest(last(a, x, (s) => s.line!.mind), last(a, 'source', (s) => s.line!.mind));
    check(c, 'personality', (a) => { const v = mind(a, 'cold'); return Number.isFinite(v) ? v >= 5 : null; });
    const end = (r: Result) => r.series.at(-1)!.line?.pop ?? 0;
    c.findings.push(
      `Genetic distance from the source, first third to last third: cold land, ${each(c, (a) => `${fix(D(a, 'cold', 'source', 0))} to ${fix(D(a, 'cold', 'source', 2))}`)}. Same climate, ${each(c, (a) => `${fix(D(a, 'same', 'source', 0))} to ${fix(D(a, 'same', 'source', 2))}`)}.`,
      `Preferred temperature at the end (°C), cold land against same climate against source: ${each(c, (a) => `${fix(warmth(a, 'cold'))} / ${fix(warmth(a, 'same'))} / ${fix(warmth(a, 'source'))}`)}.`,
      `Time spent differently from the source at the end: cold ${each(c, (a) => pct(acts(a, 'cold')))}; same climate ${each(c, (a) => pct(acts(a, 'same')))}.`,
      `Largest personality difference from the source (of 255): cold ${each(c, (a) => fix(mind(a, 'cold')))}; same climate ${each(c, (a) => fix(mind(a, 'same')))}.`,
      `Descendants alive at the end, cold / same climate / source: ${each(c, (a) => `${whole(end(a.cold))} / ${whole(end(a.same))} / ${whole(end(a.source))}`)}. Where a line died out it cannot be compared, and does not count as a pass.`,
    );
    c.measures.push({ label: 'Animals sent', value: each(c, (a) => whole(Number(a.cold.done.sent))) }, { label: 'Mean generation at the end, cold land', value: each(c, (a) => fix(a.cold.series.at(-1)!.gen.native)) });
  },

  D(c) {
    const arm = 'famine';
    const fight = (r: Result) => r.names.acts.indexOf('Fighting');
    const k = c.seeds.length ? fight(c.seeds[0].arms[arm]) : 15;
    const dead = (s: Sample[], i: number) => { const all = sum(s.map((x) => sum(x.deaths))); return all ? sum(s.map((x) => x.deaths[i])) / all : NaN; };
    compare(c, arm, [
      { name: 'competition', what: 'Share of time spent fighting', f: (s) => over(s, (x) => x.acts[k] ?? 0), sign: 1, least: 1.1, show: (v) => pct(v, 2) },
      { name: 'movement', what: 'Cells moved in 10 days', f: (s) => over(s, (x) => x.moved), sign: 1, least: 1.1, show: (v) => fix(v) },
      { name: 'births', what: 'Births per 1,000 animals and day', f: (s) => per(s, (x) => x.births), sign: -1, least: 1.1, show: (v) => fix(v * 1000) },
      { name: 'starvation', what: 'Share of deaths by starvation', f: (s) => dead(s, 0), sign: 1, least: 1.1, show: (v) => pct(v, 0) },
      { name: 'numbers', what: 'Population', f: (s) => over(s, (x) => x.pop), sign: -1, least: 1.1, show: whole },
    ]);
    c.findings.push(
      `Deaths by cause, famine against control: ${each(c, (a) => a[arm].names.deaths.map((n, i) => `${n} ${pct(dead(a[arm].series, i), 0)}/${pct(dead(a.control.series, i), 0)}`).join(', '))}.`,
      `Share of time trekking, famine against control: ${each(c, (a) => { const t = a[arm].names.acts.indexOf('Trekking'); return `${pct(over(a[arm], (s) => s.acts[t] ?? 0), 2)}/${pct(over(a.control, (s) => s.acts[t] ?? 0), 2)}`; })}.`,
      `Plant growth on land, famine against control (0–255): ${each(c, (a) => `${fix(over(a[arm], (s) => s.veg))}/${fix(over(a.control, (s) => s.veg))}`)}.`,
    );
  },

  E(c) {
    const end = (r: Result) => r.series.at(-1)!;
    check(c, 'learned, not found', ({ seeded: r }) => { const t = end(r).trace!; return t.learned + t.discovered ? t.learned > t.discovered : false; });
    const later = (r: Result) => r.series.filter((s) => s.day >= 100);
    check(c, 'outlasts', ({ seeded: r }) => (later(r).length ? later(r).some((s) => s.trace!.fromGroup >= 30) : null));
    const share = (r: Result) => over(part(r.series, 3, 2), (s) => s.holders[r.job.tech] / s.pop) || 0;
    check(c, 'more than without', (a) => share(a.seeded) > share(a.unseeded));
    const reach = (r: Result) => Math.max(...r.series.map((s) => s.trace!.areas)) / Math.max(1, r.series[0].trace!.groupAreas);
    check(c, 'new places', ({ seeded: r }) => (Number(r.done.group ?? 0) ? reach(r) >= 3 : null));
    c.findings.push(
      `Technique followed: ${c.seeds.length ? c.seeds[0].arms.seeded.names.techs[c.seeds[0].arms.seeded.job.tech] : 'none'}. Given to ${each(c, (a) => `${a.seeded.done.group ?? 0} ${a.seeded.done['group kind'] ?? ''}`)}.`,
      `Since then in the seeded world: ${each(c, (a) => { const t = end(a.seeded).trace!; return `learned from another ${whole(t.learned)}, worked out alone ${whole(t.discovered)}`; })}. In the unseeded one: ${each(c, (a) => { const t = end(a.unseeded).trace!; return `learned ${whole(t.learned)}, worked out ${whole(t.discovered)}`; })}.`,
      `Living holders at the end whose knowledge goes back to the group: ${each(c, (a) => { const t = end(a.seeded).trace!; return `${whole(t.fromGroup)} (most at any reading ${whole(Math.max(...a.seeded.series.map((s) => s.trace!.fromGroup)))}); to other discoverers ${whole(t.fromOthers)}; not traceable ${whole(t.unknown)}`; })}.`,
      `Share of animals knowing it in the last third, seeded against unseeded: ${each(c, (a) => `${pct(share(a.seeded))} / ${pct(share(a.unseeded))}`)}.`,
      `Areas reached by the group’s knowledge, as a multiple of the group’s own: ${each(c, (a) => `×${fix(reach(a.seeded))}`)}.`,
    );
    const tally = (r: Result) => `${whole(end(r).found[r.job.tech] - r.before.found[r.job.tech])} found, ${whole(end(r).taught[r.job.tech] - r.before.taught[r.job.tech])} taught`;
    c.measures.push({ label: 'The engine’s own tally since the start, seeded', value: each(c, (a) => tally(a.seeded)) }, { label: 'Longest chain of learning', value: each(c, (a) => `${Math.max(...a.seeded.series.map((s) => s.trace!.deepest))} steps`) });
    for (const day of [50, 100, 200, 300, 400]) if (c.seeds.length && c.seeds[0].arms.seeded.series.at(-1)!.day >= day) c.measures.push({ label: `Holders on day ${day}, seeded / unseeded`, value: each(c, (a) => `${whole(at(a.seeded.series, day).holders[a.seeded.job.tech])} / ${whole(at(a.unseeded.series, day).holders[a.unseeded.job.tech])}`) });
  },

  F(c) {
    const runs = c.seeds.map((s) => s.arms.dice);
    const all = (name: string, v: boolean | null) => c.checks.set(name, [v]);
    const repeat = c.seeds.find((s) => s.arms.repeat);
    all('repeatable', repeat ? repeat.arms.repeat.hash === repeat.arms.dice.hash : null);
    const pops = runs.map((r) => r.series.at(-1)!.pop);
    all('numbers', runs.length > 1 ? Math.max(...pops) / Math.max(1, Math.min(...pops)) >= 1.5 : null);
    const mix = (s: Sample) => new Map(s.roots.map(([id, n]) => [id, n / s.pop]));
    /** Castaways share numbers between copies by accident, not descent: their lines count as different. */
    const pairs = (s: (r: Result) => Sample) => {
      const out: number[] = [];
      for (let i = 0; i < runs.length; i++) for (let j = i + 1; j < runs.length; j++) {
        const a = mix(s(runs[i])), b = mix(s(runs[j]));
        const founders = new Set(runs[i].kinds.filter((k) => k.origin === 'founder').map((k) => k.id));
        out.push(1 - sum([...founders].map((id) => Math.min(a.get(id) ?? 0, b.get(id) ?? 0))));
      }
      return mean(out);
    };
    const spread = pairs((r) => r.series.at(-1)!);
    all('lineages', runs.length > 1 ? spread >= 0.25 : null);
    const lead = runs.map((r) => { const s = r.series.at(-1)!; if (!s.pop) return 'nothing alive'; const k = r.kinds.find((x) => x.id === s.roots[0][0])!; return k.origin === 'founder' ? k.name : `castaways ${k.name} (copy ${r.job.seed})`; });
    all('kinds', runs.length > 1 ? new Set(lead).size > 1 : null);
    const label = (f: (r: Result, k: number) => string) => runs.map((r, k) => `dice ${r.job.seed}: ${f(r, k)}`).join('; ');
    c.findings.push(
      repeat ? `The same dice twice ${repeat.arms.repeat.hash === repeat.arms.dice.hash ? 'gave the identical world, byte for byte' : 'did NOT give the same world: differences between copies cannot be put down to chance alone'}.` : 'The repeat run is missing.',
      `Animals at the end: ${label((r) => whole(r.series.at(-1)!.pop))}.`,
      `Founding line of the most animals at the end: ${label((_, k) => lead[k])}.`,
      `Kinds alive at the end, and kinds lost on the way: ${label((r) => `${r.series.at(-1)!.kinds} and ${r.kinds.filter((k) => k.until !== null).length}`)}.`,
      `Mean difference between copies in the mix of founding lines as time passes: ${[0.1, 0.25, 0.5, 0.75, 1].map((q) => Math.round(q * runs[0].series.at(-1)!.day)).map((d) => `day ${d} ${pct(pairs((r) => at(r.series, d)), 0)}`).join(', ')}.`,
    );
    c.measures.push({ label: 'Plant growth on land at the end (0–255)', value: label((r) => fix(r.series.at(-1)!.veg)) }, { label: 'Great events', value: label((r) => whole(r.notable.length)) });
  },

  G(c) {
    const share = (s: Sample, r: Result) => (s.pop ? s.holders[Number(r.done.technique)] / s.pop : 0);
    const knew = (a: Arms) => Number(a.holders.done['holders before']) > 0;
    check(c, 'lost for a year', (a) => { if (!knew(a) || a.holders.series.at(-1)!.day < 100) return null; const x = share(at(a.holders.series, 100), a.holders), y = share(at(a.random.series, 100), a.random); return y > 0 ? x < y / 2 : null; });
    check(c, 'lost for good', (a) => { if (!knew(a)) return null; const y = share(a.random.series.at(-1)!, a.random); return y > 0 ? share(a.holders.series.at(-1)!, a.holders) === 0 : null; });
    const early = (r: Result) => mean(r.series.filter((s) => s.day <= 100).map((s) => share(s, r)));
    check(c, 'elders carry it', (a) => { if (!knew(a)) return null; const y = early(a['random-e']); return y > 0 ? early(a.elders) <= 0.8 * y : null; });
    const back = (r: Result) => { const s = r.series.find((x) => share(x, r) > 0); return s ? `known again by day ${s.day}` : 'never known again'; };
    const half = (r: Result) => { const s = r.series.find((x) => share(x, r) >= Number(r.done['holders before']) / Number(r.done['animals before']) / 2); return s ? `half its old share by day ${s.day}` : 'half its old share never regained'; };
    c.findings.push(
      `Technique: ${each(c, (a) => (knew(a) ? `${a.holders.names.techs[Number(a.holders.done.technique)]}, known by ${whole(Number(a.holders.done['holders before']))} of ${whole(Number(a.holders.done['animals before']))} animals` : 'nobody knew any technique, so nothing could be tested'))}.`,
      `After all holders were taken away: ${each(c, (a) => (knew(a) ? `${back(a.holders)}, ${half(a.holders)}` : 'not applicable'))}.`,
      `Share knowing it on day ${c.seeds.length ? at(c.seeds[0].arms.holders.series, 100).day : 100}, holders gone against as many at random: ${each(c, (a) => `${pct(share(at(a.holders.series, 100), a.holders))} / ${pct(share(at(a.random.series, 100), a.random))}`)}; in the last reading ${each(c, (a) => `${pct(share(a.holders.series.at(-1)!, a.holders))} / ${pct(share(a.random.series.at(-1)!, a.random))}`)}.`,
      `Share over the first 100 days, elders gone against as many at random: ${each(c, (a) => `${pct(early(a.elders))} / ${pct(early(a['random-e']))} (${whole(Number(a.elders.done.removed))} taken; ${whole(Number(a.elders.done['holders removed']))} and ${whole(Number(a['random-e'].done['holders removed']))} of them holders)`)}.`,
    );
    const since = (r: Result, k: 'found' | 'taught') => r.series.at(-1)![k][Number(r.done.technique)] - r.before[k][Number(r.done.technique)];
    c.measures.push({ label: 'Found again alone / taught, after the holders were gone', value: each(c, (a) => `${whole(since(a.holders, 'found'))} / ${whole(since(a.holders, 'taught'))}`) });
  },

  H(c) {
    const end = (r: Result) => r.series.at(-1)!;
    const target = (a: Arms) => a.world.job.gens;
    check(c, '1,000 generations', (a) => end(a.world).gen.mean >= target(a));
    check(c, 'unbroken', (a) => a.world.series.every((s) => s.pop > 0));
    check(c, 'varied', (a) => end(a.world).firmKinds >= 2);
    const span = (a: Arms) => { const from = startDay(a.world); const days = end(a.world).day; return [from + days * 0.75, from + days] as const; };
    check(c, 'still arising', (a) => { const [x, y] = span(a); return a.world.kinds.some((k) => k.origin !== 'sea' && k.from > x && k.from <= y); });
    const died = (r: Result) => { const into = new Set(r.kinds.filter((k) => k.origin === 'split').map((k) => `${k.parent}@${k.from}`)); return r.kinds.filter((k) => k.until !== null && !into.has(`${k.id}@${k.until}`)); };
    check(c, 'still dying out', (a) => { const [x, y] = span(a); return died(a.world).some((k) => k.until! > x && k.until! <= y); });
    const crashes = (r: Result) => {
      let n = 0;
      let quietUntil = 0;
      for (const s of r.series) {
        if (s.day < quietUntil) continue;
        const high = Math.max(...r.series.filter((x) => x.day >= s.day - 100 && x.day <= s.day).map((x) => x.pop));
        if (s.pop <= high / 2) n++, (quietUntil = s.day + 100);
      }
      return n;
    };
    c.findings.push(
      `Generations reached (mean of the living): ${each(c, (a) => { const e = end(a.world); return `${whole(e.gen.mean)} after ${whole(e.day / 100)} years (native lines alone ${whole(e.gen.native)}, longest line ${whole(e.gen.max)}); ${a.world.ended === 'generations' ? (e.gen.mean >= target(a) ? 'stopped at the target' : 'stopped after 1.25 times as many turnovers of life as the target') : a.world.ended === 'empty' ? 'ended with no animal alive' : a.world.ended === 'time' ? 'stopped when the real time allowed for the run was up' : 'the years allowed ran out'}`; })}.`,
      `Turnovers of life there (time passed over the mothers’ mean age at birth): ${each(c, (a) => `${whole(turnovers(a.world.series))}, one every ${fix(end(a.world).day / Math.max(1e-9, turnovers(a.world.series)), 0)} days`)}.`,
      `Readings with no animal alive: ${each(c, (a) => `${a.world.series.filter((s) => !s.pop).length} of ${a.world.series.length}`)}.`,
      `Kinds that arose on the island, came from the sea, and died out (a kind that evolved whole into another is not counted as lost): ${each(c, (a) => `${whole(a.world.kinds.filter((k) => k.origin === 'split' || k.origin === 'hybrid').length)}, ${whole(a.world.kinds.filter((k) => k.origin === 'sea').length)} and ${whole(died(a.world).length)}`)}.`,
      `Crashes to half or less within a year: ${each(c, (a) => whole(crashes(a.world)))}. Population, lowest and highest: ${each(c, (a) => { const p = a.world.series.map((s) => s.pop); return `${whole(Math.min(...p))} and ${whole(Math.max(...p))}`; })}.`,
      `Diversity (Shannon index of kinds), mean of each quarter: ${each(c, (a) => [0, 1, 2, 3].map((k) => fix(over(part(a.world.series, 4, k), (s) => s.shannon), 2)).join(', '))}.`,
      `Founding lines still alive at the end: ${each(c, (a) => { const f = new Set(a.world.kinds.filter((k) => k.origin === 'founder').map((k) => k.id)); return `${end(a.world).roots.filter(([id]) => f.has(id)).length} of ${f.size}`; })}.`,
    );
    c.measures.push({ label: 'Kinds with ten animals or more at the end', value: each(c, (a) => whole(end(a.world).firmKinds)) }, { label: 'Largest share of animals knowing one technique, at the end', value: each(c, (a) => pct(known(end(a.world)))) }, { label: 'Speed', value: each(c, (a) => `${whole(a.world.ticksPerSecond)} ticks per second`) });
  },
};

/** World day (tick ÷ 144) on which the experiment began: kinds are dated from the world's birth. */
const startDay = (r: Result) => (r.done['start day'] as number) ?? 0;

interface Line { name: string; what: string; f: (s: Sample[]) => number; sign: -1 | 0 | 1; least: number; show: (v: number) => string }
/** Arm against control, seed by seed, with the untouched world's difference from its own repeat as the yardstick of chance. */
function compare(c: Ctx, arm: string, lines: Line[]): void {
  for (const { name, what, f, sign, least, show } of lines) {
    const log = (a: Arms, x: string, y: string) => { const p = f(a[x].series), q = f(a[y].series); return p > 0 && q > 0 ? Math.log(p / q) : p === q ? 0 : p > 0 ? Infinity : q > 0 ? -Infinity : NaN; };
    const noises = c.seeds.map(({ arms }) => log(arms, 'control-b', 'control')).filter(Number.isFinite);
    const noise = noises.length ? Math.sqrt(mean(noises.map((v) => v * v))) : 0;
    check(c, name, (a) => {
      const e = log(a, arm, 'control');
      if (Number.isNaN(e) || (f(a[arm].series) === 0 && f(a.control.series) === 0)) return null; // it never happened in either: nothing to compare
      return (sign === 0 ? Math.abs(e) : sign * e) > Math.max(Math.log(least), noise);
    });
    c.findings.push(`${what}: ${each(c, (a) => { const e = log(a, arm, 'control'); return `${show(f(a[arm].series))} against ${show(f(a.control.series))}${Number.isFinite(e) ? ` (${change(e)})` : ''}`; })}. Two untouched worlds differ by about ${change(noise).replace('+', '')}.`);
  }
}

/**
 * Where a design turned out too weak to answer its question. These rules were added after the first results
 * had been seen; they only add a remark and can change neither a check nor an outcome.
 */
function weaknesses(c: Ctx): string[] {
  const out: string[] = [];
  const arms = c.seeds;
  if (c.spec.id === 'A') {
    const sea = arms.map(({ arms: a }) => { const s = a.world.series.at(-1)!; const from = new Set(a.world.kinds.filter((k) => k.origin === 'sea').map((k) => k.id)); return s.pop ? sum(s.roots.filter(([id]) => from.has(id)).map(([, n]) => n)) / s.pop : NaN; });
    out.push(`these checks ask only whether things change, which chance alone can bring about; they do not show that the change was adaptive. New kinds include castaways from the sea: their descendants are ${sea.map((v) => pct(v, 0)).join(', ')} of the animals at the end`);
  }
  if (c.spec.id === 'B') {
    const few = arms.filter(({ arms: a }) => Number(a['no-hunters'].done.removed) < 0.05 * a.control.before.pop);
    if (few.length) out.push(`in ${few.length} of ${arms.length} worlds meat-eaters were under 5% of all animals when they were taken away (${arms.map(({ seed, arms: a }) => `seed ${seed}: ${a['no-hunters'].done.removed} of ${whole(a.control.before.pop)}`).join(', ')}), so there was little to remove; where none was, the two arms are the same world twice. Islands this small hardly keep hunters, and the question needs a larger one`);
  }
  if (c.spec.id === 'C') {
    const thin = arms.flatMap(({ seed, arms: a }) => ['source', 'cold', 'same'].filter((x) => (a[x].series.at(-1)!.line?.pop ?? 0) < 30).map((x) => `${x} in seed ${seed}`));
    if (thin.length) out.push(`some lines ended with fewer than 30 animals or none (${thin.join(', ')}); means over so few are mostly chance, and a line that died out says nothing about divergence`);
    out.push('the source shares its island with hunters and rivals and the sent group does not, so the cold is not the only difference between those two');
  }
  if (c.spec.id === 'D') {
    const left = mean(arms.map(({ arms: a }) => over(a.famine, (s) => s.veg)));
    if (left < 5) out.push(`the famine was far harsher than meant: with 12% taken every day the plants fell to ${fix(left)} of 255 on average, so this shows a collapse of the food supply and not a shortage`);
    const k = arms[0]?.arms.control.names.acts.indexOf('Fighting') ?? -1;
    if (k >= 0 && mean(arms.map(({ arms: a }) => over(a.control, (s) => s.acts[k]))) < 0.001) out.push('fights are over so quickly that they take less than 0.1% of the time even in untouched worlds; time spent fighting is too rough a measure of competition');
  }
  if (c.spec.id === 'E') out.push('the group was given the technique at more than ordinary skill (150 of 255, where 128 is ordinary), which may have helped it to last');
  if (c.spec.id === 'F') out.push(`${arms.length} copies are few to measure a spread with`);
  if (c.spec.id === 'G') {
    const thin = arms.filter(({ arms: a }) => Number(a.holders.done['holders before']) < 20);
    if (thin.length) out.push(`only ${arms.length - thin.length} of ${arms.length} worlds had 20 or more animals that knew the technique (${arms.map(({ seed, arms: a }) => `seed ${seed}: ${whole(Number(a.holders.done['holders before']))}`).join(', ')}), so ${arms.length - thin.length === 1 ? 'only that one says' : 'only those say'} anything about losing knowledge; it should have begun from worlds where a technique was already widespread`);
    const real = arms.filter((x) => !thin.includes(x));
    if (real.length && real.every(({ arms: a }) => Number(a.elders.done['holders removed']) <= Number(a['random-e'].done['holders removed']))) out.push('the elders were no likelier than others to know it, so taking them away does not test whether elders carry knowledge');
  }
  return out.map((x) => `Weakness of the test, noted after the results were seen (the outcome is left as it was): ${x}`);
}

export function assess(spec: TestSpec, results: Result[], missing: string[], distance: Distance): Verdict {
  const by = new Map<number, Arms>();
  for (const r of results) by.set(r.job.seed, { ...by.get(r.job.seed), [r.job.arm]: r });
  const c: Ctx = { spec, seeds: [], checks: new Map(), findings: [], measures: [], distance };
  const left: string[] = [];
  for (const [seed, arms] of [...by].sort((a, b) => a[0] - b[0])) {
    const need = spec.id === 'F' ? ['dice'] : spec.arms;
    if (Object.values(arms)[0].before.pop < LEAST) left.push(`seed ${seed} is left out: only ${Object.values(arms)[0].before.pop} animals were alive when the experiment was to begin`);
    else if (need.some((x) => !arms[x]?.series.length)) left.push(`seed ${seed} is left out: not every arm finished`);
    else c.seeds.push({ seed, arms });
  }
  if (c.seeds.length) READ[spec.id](c);
  const names = Object.keys(spec.criteria);
  const holds = names.map((n) => { const v = c.checks.get(n) ?? []; return v.length > 0 && v.filter((x) => x === true).length >= v.length * MOST - 1e-9; });
  const outcome = c.seeds.length && holds.every(Boolean) ? 'supported' : holds.some(Boolean) ? 'mixed' : 'not supported';
  const verdicts = names.map((n, k) => { const v = c.checks.get(n) ?? []; const blank = v.filter((x) => x === null).length; return `${holds[k] ? 'Held' : v.length && blank < v.length ? 'Did not hold' : 'Could not be judged'}: ${spec.criteria[n]} (${v.length ? passed(c, n) : 'no data'}${blank && spec.id !== 'F' ? `; ${blank} could not be judged` : ''}).`; });
  if (!c.seeds.length) verdicts.unshift('Nothing could be tested: no seed gave a complete set of runs with enough animals. This is not evidence against the idea.');
  else if (names.every((n) => c.checks.get(n)!.every((x) => x === null))) verdicts.unshift('Nothing could be judged in these worlds. This is not evidence against the idea.');
  if (missing.length) left.push(`runs that did not finish: ${missing.join(', ')}`);
  const r = c.seeds[0] && Object.values(c.seeds[0].arms)[0];
  return {
    id: spec.id, title: spec.title, question: spec.question,
    method: `${spec.method} A check counts when it holds in at least two thirds of the seeds; the outcome is “supported” when all do, “not supported” when none does, “mixed” in between.`,
    outcome, findings: [...verdicts, ...c.findings, ...[...(c.seeds.length ? weaknesses(c) : []), ...left].map((x) => `${x[0].toUpperCase()}${x.slice(1)}.`)],
    measures: [
      ...(r ? [{ label: 'Worlds', value: `${c.seeds.length} seed${c.seeds.length === 1 ? '' : 's'} × ${spec.arms.length} arm${spec.arms.length === 1 ? '' : 's'}, ${r.job.start ? 'the live island' : `${r.job.size}-cell map`}, ${r.job.start ? '' : `${r.job.warm} years before, `}${fix(r.series.at(-1)!.day / 100, 1)} years of experiment` }] : []),
      ...(c.seeds.length ? [{ label: 'Animals at the start', value: each(c, (a) => whole(Object.values(a)[0].before.pop)) }] : []),
      ...c.measures,
    ],
  };
}
