/**
 * The permanent day-by-day history, kept beside the world as plain files:
 *
 *   history/index.json           every year on record, with its totals and closing state
 *   history/e2-y0003.json.gz     the daily records of era 2, year 3 (at most 100)
 *   history/pending.json         births and deaths of the day still in progress
 *
 * Records are only ever added. A run rewrites the year it is in (with every
 * earlier day of that year kept as it was) and the index; closed years are never touched.
 */
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { gunzipSync, gzipSync } from 'node:zlib';
import { BIOMES, DEATH_NAMES, Gene, TICKS_PER_DAY, dayYear, newCensus, pickEvents, shannon, type Census, type DayEvent, type DayRecord, type DaySpecies } from '@genesis/engine';

export interface YearEntry {
  era: number;
  year: number;
  file: string;
  /** Records held, and the first and last day they cover. */
  records: number;
  first: number;
  last: number;
  /** True when every record is a real end-of-day record. */
  daily: boolean;
  births: number;
  deaths: number;
  causes: Record<string, number>;
  kills: number;
  mutations: number;
  hybrids: number;
  arose: number;
  lost: number;
  popMin: number;
  popMax: number;
  vegCover: number;
  temp: number;
  /** The year's last record, without genes or events. */
  end: DayRecord;
}
export interface HistoryIndex {
  schema: 1;
  updatedAt: number;
  /** The newest record. */
  era: number;
  lastDay: number;
  lastTick: number;
  biomes: string[];
  deathCauses: string[];
  /** Side of each era's square map when it began, in cells. Later records carry their own `size`: a growing island's map widens. */
  sizes: Record<string, number>;
  years: YearEntry[];
}
export interface Chunk {
  era: number;
  year: number;
  days: DayRecord[];
}
interface Pending {
  era: number;
  tick: number;
  births: [number, number][];
  deaths: [number, number[]][];
  kills: number;
  mutations: number;
  hybrids: number;
  arrived?: number;
  events: { type: string; title: string; significance: number }[];
}

export function addCensus(into: Census, c: Census): void {
  for (const [sp, n] of c.births) into.births.set(sp, (into.births.get(sp) ?? 0) + n);
  for (const [sp, list] of c.deaths) {
    const d = into.deaths.get(sp) ?? list.map(() => 0);
    list.forEach((n, k) => (d[k] += n));
    into.deaths.set(sp, d);
  }
  into.kills += c.kills;
  into.mutations += c.mutations;
  into.hybrids += c.hybrids;
  if (c.arrived) into.arrived = (into.arrived ?? 0) + c.arrived;
}

const yearFile = (era: number, year: number) => `e${era}-y${String(year).padStart(4, '0')}.json.gz`;

function summarise(era: number, year: number, days: DayRecord[]): YearEntry {
  const last = days[days.length - 1];
  const causes: Record<string, number> = {};
  for (const d of days) for (const [k, n] of Object.entries(d.causes)) causes[k] = (causes[k] ?? 0) + n;
  const sum = (f: (d: DayRecord) => number) => days.reduce((a, d) => a + f(d), 0);
  const mean = (f: (d: DayRecord) => number) => sum(f) / days.length;
  return {
    era,
    year,
    file: yearFile(era, year),
    records: days.length,
    first: days[0].day,
    last: last.day,
    daily: days.every((d) => d.span === 1 && !d.snap),
    births: sum((d) => d.births),
    deaths: sum((d) => d.deaths),
    causes,
    kills: sum((d) => d.kills),
    mutations: sum((d) => d.mutations),
    hybrids: sum((d) => d.hybrids),
    arose: sum((d) => d.arose.length),
    lost: sum((d) => d.lost.length),
    popMin: Math.min(...days.map((d) => d.pop)),
    popMax: Math.max(...days.map((d) => d.pop)),
    vegCover: +mean((d) => d.veg.cover).toFixed(4),
    temp: +mean((d) => d.climate.temp).toFixed(2),
    end: { ...last, events: [], species: last.species.map((s) => ({ ...s, genes: [] })) },
  };
}

export class HistoryStore {
  constructor(readonly dir: string) {}
  private p(name: string): string {
    return join(this.dir, name);
  }
  private writeAtomic(name: string, data: string | Uint8Array): void {
    mkdirSync(this.dir, { recursive: true });
    const tmp = `${this.p(name)}.tmp`;
    writeFileSync(tmp, data);
    renameSync(tmp, this.p(name));
  }
  exists(): boolean {
    return existsSync(this.p('index.json'));
  }
  index(): HistoryIndex {
    if (this.exists()) return JSON.parse(readFileSync(this.p('index.json'), 'utf8')) as HistoryIndex;
    return { schema: 1, updatedAt: 0, era: 0, lastDay: 0, lastTick: 0, biomes: [...BIOMES], deathCauses: [...DEATH_NAMES], sizes: {}, years: [] };
  }
  chunk(era: number, year: number): Chunk {
    const f = this.p(yearFile(era, year));
    if (!existsSync(f)) return { era, year, days: [] };
    return JSON.parse(gunzipSync(readFileSync(f)).toString('utf8')) as Chunk;
  }
  /** The newest day on record for an era (0 if none). */
  lastDay(era: number): number {
    return this.index().years.filter((y) => y.era === era).reduce((a, y) => Math.max(a, y.last), 0);
  }

  /**
   * File new records. A day already on record is never replaced: anything not
   * later than the era's newest day is dropped. Returns how many were added.
   */
  append(era: number, records: DayRecord[], now: number, size?: number): number {
    const index = this.index();
    index.sizes ??= {};
    if (size) index.sizes[String(era)] ??= size;
    let newest = index.years.filter((y) => y.era === era).reduce((a, y) => Math.max(a, y.last), 0);
    const fresh: DayRecord[] = [];
    for (const r of [...records].sort((a, b) => a.day - b.day)) {
      if (r.day <= newest) continue;
      fresh.push(r);
      newest = r.day;
    }
    const byYear = new Map<number, DayRecord[]>();
    for (const r of fresh) byYear.set(dayYear(r), [...(byYear.get(dayYear(r)) ?? []), r]);
    for (const [year, add] of byYear) {
      const chunk = this.chunk(era, year);
      chunk.days.push(...add);
      this.writeAtomic(yearFile(era, year), gzipSync(JSON.stringify(chunk), { level: 9 }));
      const entry = summarise(era, year, chunk.days);
      index.years = [...index.years.filter((y) => !(y.era === era && y.year === year)), entry];
    }
    if (fresh.length === 0 && this.exists()) return 0;
    index.years.sort((a, b) => a.era - b.era || a.year - b.year);
    const tail = index.years[index.years.length - 1];
    if (tail) {
      index.era = tail.era;
      index.lastDay = tail.last;
      index.lastTick = tail.end.tick;
    }
    index.updatedAt = now;
    this.writeAtomic('index.json', JSON.stringify(index));
    return fresh.length;
  }

  /** The unfinished day's counts left by the previous run, if they belong to this exact moment. */
  takePending(era: number, tick: number): { census: Census; events: Pending['events'] } | null {
    if (!existsSync(this.p('pending.json'))) return null;
    const p = JSON.parse(readFileSync(this.p('pending.json'), 'utf8')) as Pending;
    if (p.era !== era || p.tick !== tick) return null;
    return { census: { births: new Map(p.births), deaths: new Map(p.deaths), kills: p.kills, mutations: p.mutations, hybrids: p.hybrids, arrived: p.arrived }, events: p.events };
  }
  savePending(era: number, tick: number, c: Census, events: Pending['events']): void {
    if (tick % TICKS_PER_DAY === 0) {
      rmSync(this.p('pending.json'), { force: true });
      return;
    }
    const p: Pending = { era, tick, births: [...c.births], deaths: [...c.deaths], kills: c.kills, mutations: c.mutations, hybrids: c.hybrids, arrived: c.arrived, events };
    this.writeAtomic('pending.json', JSON.stringify(p));
  }
}

// --------------------------------------------------------------- backfill ---
interface OldStat {
  version: number;
  simTick: number;
  realTime: number;
  data: {
    landCells: number;
    vegCover: number;
    meanBiomass: number;
    meanMoisture: number;
    meanSoil: number;
    meanTemp: number;
    burningCells: number;
    activeFires: number;
    activeStorms: number;
    drought: boolean;
    biomes: Record<string, number>;
    population?: number;
    species?: {
      id: number; name: string; kind: string; population: number; juveniles: number; extinct: boolean; genes: number[]; meanEnergy: number; meanAgeDays: number;
      maxGeneration: number; x: number; y: number; parent?: number | null; hybridOf?: [number, number] | null; originTick?: number; forageSkill?: number; huntSkill?: number; drift?: number;
    }[];
    census?: { births: Record<string, number>; deaths: Record<string, Record<string, number>>; kills: number; mutations?: number; hybrids?: number };
  };
}
interface OldEvent {
  simTick: number;
  realTime: number;
  type: string;
  title: string;
  significance: number;
}

/**
 * Before daily tracking existed the runner saved one snapshot per run. Turn
 * those into records (marked `snap`, with `span` saying how many days their
 * counts cover) so the earlier history is not lost. Nothing is interpolated.
 */
export function recordsFromRuns(stats: OldStat[], events: OldEvent[], currentEra: number): Map<number, DayRecord[]> {
  const out = new Map<number, DayRecord[]>();
  const rows = [...stats].sort((a, b) => a.version - b.version);
  let era = 1;
  const eraOf = rows.map((r, k) => (k > 0 && r.simTick < rows[k - 1].simTick ? ++era : era));
  // The newest snapshot belongs to the island that exists now; count the earlier ones back from it.
  const shift = currentEra - era;
  eraOf.forEach((e, k) => (eraOf[k] = Math.max(1, e + shift)));
  const starts = new Map<number, number>();
  rows.forEach((r, k) => {
    if (!starts.has(eraOf[k])) starts.set(eraOf[k], r.realTime);
  });
  const eraOfEvent = (e: OldEvent) => {
    let found = 1;
    for (const [n, t] of starts) if (e.realTime >= t - 1000) found = Math.max(found, n);
    return found;
  };
  rows.forEach((r, k) => {
    const day = Math.floor(r.simTick / TICKS_PER_DAY);
    if (day < 1 || !r.data) return;
    const list = out.get(eraOf[k]) ?? [];
    out.set(eraOf[k], list);
    const prev = list[list.length - 1];
    const prevRow = k > 0 && eraOf[k - 1] === eraOf[k] ? rows[k - 1] : null;
    const d = r.data;
    const c = d.census;
    const causes: Record<string, number> = {};
    const diedOf = new Map<string, number>();
    let deaths = 0;
    for (const [sp, per] of Object.entries(c?.deaths ?? {})) {
      for (const [cause, n] of Object.entries(per)) {
        causes[cause] = (causes[cause] ?? 0) + n;
        diedOf.set(sp, (diedOf.get(sp) ?? 0) + n);
        deaths += n;
      }
    }
    const births = Object.values(c?.births ?? {}).reduce((a, b) => a + b, 0);
    const wasExtinct = new Set((prevRow?.data.species ?? []).filter((s) => s.extinct).map((s) => s.id));
    const all = d.species ?? [];
    const lost = prevRow ? all.filter((s) => s.extinct && !wasExtinct.has(s.id)).map((s) => s.id) : [];
    const sinceTick = prevRow?.simTick ?? 0;
    const arose = all.filter((s) => (s.originTick ?? 0) > sinceTick).map((s) => s.id);
    const diet: [number, number, number] = [0, 0, 0];
    const species: DaySpecies[] = [];
    for (const s of all) {
      if (s.population === 0 && !lost.includes(s.id)) continue;
      const g = (s.genes[Gene.Diet] ?? 0) / 255;
      const cls = g < 0.25 ? 0 : g < 0.6 ? 1 : 2;
      diet[cls] += s.population;
      species.push({
        id: s.id, name: s.name, kind: s.kind, pop: s.population, juv: s.juveniles, births: c?.births[String(s.id)] ?? 0, deaths: diedOf.get(String(s.id)) ?? 0, x: s.x, y: s.y,
        energy: s.meanEnergy, age: s.meanAgeDays, gen: s.maxGeneration, drift: s.drift ?? 0, forage: s.forageSkill ?? 0, hunt: s.huntSkill ?? 0, diet: cls, genes: s.genes, parent: s.parent ?? null, hybridOf: s.hybridOf ?? null,
      });
    }
    const mine: DayEvent[] = pickEvents(events.filter((e) => e.simTick > sinceTick && e.simTick <= r.simTick && eraOfEvent(e) === eraOf[k]));
    const rec: DayRecord = {
      day,
      tick: r.simTick,
      at: r.realTime,
      span: Math.max(1, day - (prev?.day ?? 0)),
      snap: true,
      pop: species.reduce((a, s) => a + s.pop, 0),
      kinds: species.filter((s) => s.pop > 0).length,
      births,
      deaths,
      causes,
      kills: c?.kills ?? 0,
      mutations: c?.mutations ?? 0,
      hybrids: c?.hybrids ?? 0,
      arose,
      lost,
      species,
      diet,
      diversity: shannon(species.map((s) => s.pop)),
      veg: { cover: d.vegCover, biomass: d.meanBiomass },
      res: { moisture: d.meanMoisture, soil: d.meanSoil, freshwater: (d.biomes.Lake ?? 0) + (d.biomes.River ?? 0) },
      climate: { temp: d.meanTemp, season: Math.min(3, Math.floor((((r.simTick - 1) % 14400) / 14400) * 4)), drought: d.drought, storms: d.activeStorms, fires: d.activeFires, burning: d.burningCells },
      land: { cells: d.landCells, biomes: BIOMES.map((b) => d.biomes[b] ?? 0) },
      events: mine,
    };
    if (prev && prev.day === day) {
      // Two runs inside one world day: keep the later state, add the counts together.
      rec.span = prev.span;
      rec.births += prev.births;
      rec.deaths += prev.deaths;
      rec.kills += prev.kills;
      rec.mutations += prev.mutations;
      rec.hybrids += prev.hybrids;
      for (const [cause, n] of Object.entries(prev.causes)) rec.causes[cause] = (rec.causes[cause] ?? 0) + n;
      rec.arose = [...new Set([...prev.arose, ...rec.arose])];
      rec.lost = [...new Set([...prev.lost, ...rec.lost])];
      for (const s of rec.species) {
        const p = prev.species.find((x) => x.id === s.id);
        if (p) {
          s.births += p.births;
          s.deaths += p.deaths;
        }
      }
      list[list.length - 1] = rec;
    } else list.push(rec);
  });
  return out;
}

export { newCensus };
