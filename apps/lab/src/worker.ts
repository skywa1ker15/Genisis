/**
 * One world of one experiment, in a process of its own: `worker.ts <task.json>`. Saves the world, the readings
 * so far and the experiment's own state every minute or so, and carries on from there when started again.
 */
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { gunzipSync, gzipSync } from 'node:zlib';
import { ACT_NAMES, DEATH_NAMES, GENE_NAMES, TECHNIQUES, TICKS_PER_DAY, decodeSnapshot, encodeSnapshot, step, type World } from '../../../packages/engine/src/index.ts';
import { Meter, kindsOf } from './measure.ts';
import { chill, daily, extra, found, newTrace, saveTrace, shake, treat, type Lab } from './treat.ts';
import { LEAST, turnovers, type Job, type Result, type Sample } from './plan.ts';

export interface Task {
  /** Grow the starting world of a seed, or run one arm of an experiment. */
  what: 'world' | 'arm';
  name: string;
  job: Job;
  /** Folder for this task's working files, the file to start from ('' = found a new island), and the file to write at the end. */
  dir: string;
  from: string;
  to: string;
  engine: string;
  /** Real seconds between saves. */
  save: number;
  /** Real minutes a run may take in all; it stops at the next reading after that (0 = no limit). */
  minutes?: number;
}
interface State { snapshot: string; lab: Lab; before: Sample; series: Sample[]; notable: [number, string][]; ms: number }

const read = (file: string): World => {
  const bytes = readFileSync(file);
  return decodeSnapshot(new Uint8Array(bytes[0] === 0x1f && bytes[1] === 0x8b ? gunzipSync(bytes) : bytes));
};
const write = (file: string, data: string | Uint8Array): void => {
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(`${file}.part`, data);
  renameSync(`${file}.part`, file);
};
const pack = (world: World) => gzipSync(encodeSnapshot(world), { level: 1 });

function run({ what, job, dir, from, to, engine, save, minutes = 0 }: Task): void {
  const stateFile = join(dir, 'state.json');
  let days = (what === 'world' ? job.warm : job.years) * 100;
  // Growing a starting world, every experiment that shares it must get the same one.
  const plain: Job = { ...job, test: 'A', arm: 'world', every: 10 };
  const task = what === 'world' ? plain : job;
  let world: World;
  let state: State;
  if (existsSync(stateFile)) {
    state = JSON.parse(readFileSync(stateFile, 'utf8')) as State;
    world = read(join(dir, state.snapshot));
    chill(world, state.lab.colder);
  } else {
    world = from ? read(from) : found(job.island, job.size);
    if (what === 'arm' && (job.start || job.test === 'F')) shake(world, job.seed);
    const lab: Lab = { startTick: world.tick, kind: 0, colder: 0, famine: 0, tech: 0, known: [], groupAreas: 0, done: { 'start day': world.tick / TICKS_PER_DAY } };
    world.events = [];
    const before = new Meter(world, task.every, lab.startTick).read();
    if (what === 'arm' && before.pop < LEAST) days = 0;
    else if (what === 'arm') world = treat(world, job, lab, TECHNIQUES[Math.max(0, job.tech)].key);
    state = { snapshot: '', lab, before, series: [], notable: [], ms: 0 };
  }
  const { lab, series } = state;
  newTrace(lab);
  const meter = new Meter(world, task.every, lab.startTick, lab.kind);
  meter.notable.push(...state.notable);
  const firstDay = series.at(-1)?.day ?? 0;
  const begun = Date.now();
  const parent = process.ppid;
  let saved = begun;
  let ended: Result['ended'] = 'years';
  for (let day = firstDay; day < days; ) {
    step(world, TICKS_PER_DAY, meter.look);
    day++;
    meter.endDay();
    if (what === 'arm') daily(world, job, lab);
    if (day % 100 === 0) world.ledger.prune();
    if (day % task.every !== 0 && day < days) continue;
    const sample = meter.read();
    if (what === 'arm') extra(world, job, lab, sample);
    series.push(sample);
    if (what === 'arm' && job.test === 'H' && (sample.gen.mean >= job.gens || turnovers(series) >= job.gens * 1.25)) {
      ended = 'generations';
      break;
    }
    if (what === 'arm' && minutes && state.ms + Date.now() - begun > minutes * 60_000) {
      ended = 'time';
      break;
    }
    if (Date.now() - saved > save * 1000) {
      saveTrace(lab);
      const snapshot = `day-${day}.gns.gz`;
      write(join(dir, snapshot), pack(world));
      write(stateFile, JSON.stringify({ snapshot, lab, before: state.before, series, notable: meter.notable, ms: state.ms + Date.now() - begun } satisfies State));
      if (state.snapshot && state.snapshot !== snapshot) rmSync(join(dir, state.snapshot), { force: true });
      state.snapshot = snapshot;
      saved = Date.now();
    }
    if (process.ppid !== parent) process.exit(3); // whoever started this has gone: stop here, the last save is kept
    process.send?.({ day, days, pop: sample.pop, gen: sample.gen.mean, rate: ((day - firstDay) * TICKS_PER_DAY) / Math.max(0.001, (Date.now() - begun) / 1000) });
  }
  if (world.life.alive === 0 && ended === 'years') ended = 'empty';
  const bytes = encodeSnapshot(world);
  if (what === 'world') write(to, gzipSync(bytes, { level: 1 }));
  else {
    const ms = state.ms + Date.now() - begun;
    const result: Result = {
      job, engine, before: state.before, series, kinds: kindsOf(world), notable: meter.notable, done: lab.done, ended,
      hash: createHash('sha256').update(bytes).digest('hex'), ticksPerSecond: Math.round(((series.at(-1)?.day ?? 0) * TICKS_PER_DAY) / Math.max(0.001, ms / 1000)),
      names: { acts: [...ACT_NAMES], techs: TECHNIQUES.map((t) => t.name), deaths: [...DEATH_NAMES], genes: [...GENE_NAMES] },
    };
    write(to, JSON.stringify(result));
  }
  rmSync(dir, { recursive: true, force: true });
}

if (process.argv[2]) run(JSON.parse(readFileSync(process.argv[2], 'utf8')) as Task);
