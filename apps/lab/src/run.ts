/**
 * The experiment runner. Every world runs in a process of its own (at most three at once), saves itself as it
 * goes and carries on after an interruption: run the same command again. The engine is copied into the output
 * folder the first time, and every run there uses that copy, so all arms are always the same engine.
 *
 *   npx tsx apps/lab/src/run.ts --test A,B --size 160 --years 5 --seeds 1,2,3 --out .local/lab
 *   --warm Y       years lived before the experiment begins   --workers N   worlds at once (1–3)
 *   --tech NAME    technique for E and G (roots, shore…)      --gens N      generations H runs to (1000)
 *   --engine DIR   take the engine from this folder, not packages/engine
 *   --start FILE   begin from a saved world, not a new island --save S      seconds between saves (60)
 *   --years A:20,B:4   years test by test        --dice 1,2,3,4   sets of dice for F, if not --seeds
 *   --minutes N    stop any run at its next reading after N real minutes, and judge what there is
 *   --worlds       grow the starting worlds only, say how many animals each holds, and stop
 *   --plan         print questions, criteria and runs, and stop
 *   --assess       read outcomes from the runs already finished in --out, and stop
 *   --fresh        throw away everything in --out first       --measure     time several sizes, and stop
 */
import { fork, spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { copyFileSync, cpSync, existsSync, mkdirSync, openSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { cpus } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { createRequire } from 'node:module';
import { execFileSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import { gunzipSync } from 'node:zlib';
import { assess, type Distance, type Verdict } from './assess.ts';
import { jobName, testOf, worldName, type Job, type Result, type TestSpec } from './plan.ts';
import type { Task } from './worker.ts';

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO = resolve(HERE, '../../..');
const TSX = pathToFileURL(createRequire(import.meta.url).resolve('tsx')).href;
const TECH_KEYS = ['roots', 'shore', 'bark', 'cache', 'ambush', 'pack', 'mob', 'refuge'];

const { values: arg } = parseArgs({
  options: {
    test: { type: 'string', default: 'A,B,C,D,E,F,G,H' }, size: { type: 'string' }, years: { type: 'string' }, warm: { type: 'string' }, seeds: { type: 'string' }, out: { type: 'string', default: join(REPO, '.local/lab') },
    workers: { type: 'string', default: '3' }, tech: { type: 'string' }, gens: { type: 'string', default: '1000' }, start: { type: 'string', default: '' }, save: { type: 'string', default: '60' },
    plan: { type: 'boolean', default: false }, assess: { type: 'boolean', default: false }, fresh: { type: 'boolean', default: false }, engine: { type: 'string', default: join(REPO, 'packages/engine') }, measure: { type: 'boolean', default: false }, dice: { type: 'string' }, minutes: { type: 'string', default: '0' }, worlds: { type: 'boolean', default: false },
  },
});
const number = (name: 'minutes' | 'size' | 'warm' | 'workers' | 'gens' | 'save'): number | undefined => {
  const v = arg[name];
  if (v === undefined) return undefined;
  const n = Number(v);
  if (!Number.isFinite(n) || n < 0) throw new Error(`--${name} must be a number, not "${v}"`);
  return n;
};
const out = resolve(arg.out);
const atOnce = Math.max(1, Math.min(3, cpus().length, number('workers')!));
if (arg.tech !== undefined && !TECH_KEYS.includes(arg.tech)) throw new Error(`--tech must be one of ${TECH_KEYS.join(', ')}`);
if (arg.start && (number('warm') ?? 0) > 0) throw new Error('--start begins from a world that has already lived: leave out --warm');
const specs = arg.test.toUpperCase().split(',').map((id) => {
  const spec = testOf(id.trim());
  const size = number('size') ?? spec.size;
  if (size < 64 || size % 1) throw new Error('--size must be a whole number of at least 64');
  const own = arg.years?.includes(':') ? arg.years.toUpperCase().split(',').find((x) => x.startsWith(`${spec.id}:`))?.slice(2) : arg.years;
  const years = own === undefined ? spec.years : Number(own);
  if (!(years > 0)) throw new Error('--years must be a number above 0, or a list such as A:20,B:4');
  const warm = arg.start ? 0 : number('warm') ?? spec.warm;
  if (![years, warm].every((y) => Number.isInteger(+(y * 100).toFixed(6)))) throw new Error('--years and --warm must come to whole days (100 to a year)');
  return { ...spec, size, years, warm, seeds: (spec.id === 'F' && arg.dice ? arg.dice : arg.seeds)?.split(',').map(Number) ?? spec.seeds };
});

const jobsOf = (spec: TestSpec): Job[] => spec.seeds.flatMap((seed, k) => spec.arms.filter((arm) => arm !== 'repeat' || k === 0).map((arm) => ({
  test: spec.id, seed, island: spec.id === 'F' && !arg.start ? spec.seeds[0] : seed, arm, size: spec.size, warm: spec.warm, years: spec.years, every: Math.min(spec.every, Math.max(1, Math.floor(spec.years * 20))),
  tech: arg.tech ? TECH_KEYS.indexOf(arg.tech) : spec.id === 'E' ? 0 : -1, gens: number('gens')!, start: arg.start ? resolve(arg.start) : '',
})));

const write = (file: string, text: string): void => {
  writeFileSync(`${file}.part`, text);
  renameSync(`${file}.part`, file);
};
const say = (text: string) => console.log(`${new Date().toISOString().slice(11, 19)}  ${text}`);
const span = (s: number) => (s > 5400 ? `${(s / 3600).toFixed(1)} h` : s > 90 ? `${Math.round(s / 60)} min` : `${Math.round(s)} s`);

/** Copy the engine (once) and the lab (every time, so that mending the lab needs no new worlds) into the output folder. */
function freeze(): { lab: string; engine: string } {
  const root = join(out, 'engine');
  const noteFile = join(out, 'engine.json');
  const kept = join(root, 'packages/engine/src');
  if (!existsSync(noteFile)) {
    rmSync(root, { recursive: true, force: true });
    cpSync(join(resolve(arg.engine), 'src'), kept, { recursive: true });
    const sum = createHash('sha256');
    for (const f of readdirSync(kept).sort()) sum.update(f).update(readFileSync(join(kept, f)));
    let commit = 'unknown';
    let changed = false;
    try {
      commit = execFileSync('git', ['rev-parse', '--short', 'HEAD'], { cwd: REPO, encoding: 'utf8' }).trim();
      const same = (f: string) => { try { return execFileSync('git', ['show', `HEAD:packages/engine/src/${f}`], { cwd: REPO, stdio: ['ignore', 'pipe', 'ignore'] }).equals(readFileSync(join(kept, f))); } catch { return false; } };
      changed = !readdirSync(kept).every(same);
    } catch { /* not a git checkout: the checksum still says which engine it was */ }
    const schema = /SNAPSHOT_SCHEMA = (\d+)/.exec(readFileSync(join(kept, 'world.ts'), 'utf8'))?.[1] ?? '?';
    writeFileSync(join(root, 'package.json'), '{ "type": "module" }\n');
    write(noteFile, JSON.stringify({ note: `GENESIS engine ${commit}${changed ? ' with uncommitted changes' : ''}, save format ${schema}, SHA-256 of its sources ${sum.digest('hex').slice(0, 16)}`, copiedAt: new Date().toISOString() }));
  }
  const lab = join(root, 'apps/lab/src');
  mkdirSync(lab, { recursive: true });
  for (const f of readdirSync(HERE)) if (f.endsWith('.ts')) copyFileSync(join(HERE, f), join(lab, f));
  return { lab, engine: (JSON.parse(readFileSync(noteFile, 'utf8')) as { note: string }).note };
}

const resultFile = (j: Job) => join(out, 'runs', `${jobName(j)}.json`);

async function judge(lab: string, engine: string, chosen: TestSpec[]): Promise<void> {
  const { geneticDistance } = (await import(pathToFileURL(join(lab, '../../../packages/engine/src/organisms.ts')).href)) as { geneticDistance: Distance };
  const file = join(out, 'validation.json');
  // Outcomes of tests run earlier into the same folder (with the same engine copy) are kept.
  const verdicts = new Map<string, Verdict>(existsSync(file) ? (JSON.parse(readFileSync(file, 'utf8')) as { tests: Verdict[] }).tests.map((t) => [t.id, t]) : []);
  for (const spec of chosen) {
    const jobs = jobsOf(spec);
    const done = jobs.filter((j) => existsSync(resultFile(j)));
    if (!done.length) continue;
    const results = done.map((j) => JSON.parse(readFileSync(resultFile(j), 'utf8')) as Result);
    const verdict = assess(spec, results, jobs.filter((j) => !done.includes(j)).map((j) => `${j.arm} (seed ${j.seed})`), geneticDistance);
    verdicts.set(spec.id, verdict);
    write(join(out, `${spec.id}.json`), JSON.stringify({ engine, verdict, criteria: spec.criteria, runs: results }));
    say(`${spec.id}. ${spec.title}: ${verdict.outcome.toUpperCase()}\n${verdict.findings.map((f) => `            - ${f}`).join('\n')}`);
  }
  write(file, `${JSON.stringify({ generatedAt: new Date().toISOString(), engine, tests: [...verdicts.values()].sort((a, b) => a.id.localeCompare(b.id)) }, null, 1)}\n`);
  say(`written: ${file}`);
}

interface Progress { day: number; days: number; pop: number; gen: number; rate: number }
const now = new Map<string, Progress>();
let left = 0;
function tell(): void {
  const rows = [...now].map(([name, p]) => ({ name, ...p, secondsLeft: Math.round(((p.days - p.day) * 144) / Math.max(1, p.rate)) }));
  write(join(out, 'progress.json'), JSON.stringify({ at: new Date().toISOString(), waiting: left - rows.length, running: rows }, null, 1));
  for (const r of rows) say(`${r.name}: day ${r.day} of ${r.days}, ${r.pop.toLocaleString('en')} animals, generation ${r.gen}, ${Math.round(r.rate)} ticks/s, at most ${span(r.secondsLeft)} left`);
}

const children = new Set<ReturnType<typeof fork>>();
async function work(tasks: Task[], lab: string): Promise<string[]> {
  const failed: string[] = [];
  const queue = [...tasks];
  left = queue.length;
  const clock = setInterval(tell, 60_000);
  await Promise.all(Array.from({ length: Math.min(atOnce, queue.length) }, async () => {
    for (let t = queue.shift(); t; t = queue.shift()) {
      const task = t;
      mkdirSync(task.dir, { recursive: true });
      const file = join(task.dir, 'task.json');
      write(file, JSON.stringify(task));
      const log = join(out, 'logs', `${task.name}.log`);
      const fd = openSync(log, 'a');
      say(`${existsSync(join(task.dir, 'state.json')) ? 'resuming' : 'starting'} ${task.name}`);
      const from = Date.now();
      const code = await new Promise<number>((done) => {
        const child = fork(join(lab, 'worker.ts'), [file], { cwd: out, execArgv: ['--import', TSX, '--max-old-space-size=4096'], stdio: ['ignore', fd, fd, 'ipc'] });
        children.add(child);
        child.on('message', (m) => now.set(task.name, m as Progress));
        child.on('exit', (c) => { children.delete(child); done(c ?? 1); });
        child.on('error', () => done(1));
      });
      now.delete(task.name);
      left--;
      if (code === 0 && existsSync(task.to)) say(`finished ${task.name} in ${span((Date.now() - from) / 1000)}`);
      else failed.push(task.name), say(`FAILED ${task.name} (see ${log})`);
    }
  }));
  clearInterval(clock);
  write(join(out, 'progress.json'), JSON.stringify({ at: new Date().toISOString(), waiting: 0, running: [] }));
  return failed;
}
for (const signal of ['SIGINT', 'SIGTERM'] as const) process.on(signal, () => {
  for (const c of children) c.kill('SIGTERM');
  say('stopped; the same command carries on from the last save');
  process.exit(130);
});

async function measure(lab: string): Promise<void> {
  const sizes = number('size') ? [number('size')!] : [128, 160, 192, 256];
  const seconds = 40;
  say(`timing ${sizes.join(', ')} for ${seconds} s each, one at a time on an otherwise ${children.size ? 'busy' : 'free'} machine`);
  for (const size of sizes) {
    const text = await new Promise<string>((done) => {
      const p = spawn(process.execPath, ['--import', TSX, join(lab, 'speed.ts'), String(size), String(seconds), arg.seeds?.split(',')[0] ?? '1'], { cwd: out, stdio: ['ignore', 'pipe', 'inherit'] });
      let s = '';
      p.stdout.on('data', (d) => (s += d));
      p.on('exit', () => done(s));
    });
    if (!text) continue;
    const r = JSON.parse(text) as { days: number; animals: number; ticksPerSecond: number; generationsPerYear: number; kinds: number };
    const years = number('gens')! / Math.max(0.01, r.generationsPerYear);
    say(`size ${size}: ${r.ticksPerSecond} ticks/s with ${r.animals} animals over ${r.days} days; ${r.generationsPerYear} generations a year, so ${number('gens')} generations ≈ ${Math.round(years)} years ≈ ${span((years * 14400) / Math.max(1, r.ticksPerSecond))}`);
  }
}

async function main(): Promise<void> {
  if (arg.plan) {
    for (const s of specs) {
      console.log(`\n${s.id}. ${s.title}\n   ${s.question}\n   ${s.method}\n${Object.entries(s.criteria).map(([k, v]) => `   [${k}] ${v}`).join('\n')}\n   ${jobsOf(s).length} runs of ${s.years} years on ${arg.start ? 'the saved world' : `a ${s.size}-cell map`}${s.warm ? ` after ${s.warm} years` : ''}, seeds ${s.seeds.join(', ')}`);
    }
    return;
  }
  if (arg.fresh && existsSync(out)) {
    if (!existsSync(join(out, 'engine.json')) && readdirSync(out).length) throw new Error(`${out} does not look like a lab folder: not emptying it`);
    rmSync(out, { recursive: true, force: true });
  }
  mkdirSync(join(out, 'runs'), { recursive: true });
  mkdirSync(join(out, 'logs'), { recursive: true });
  mkdirSync(join(out, 'worlds'), { recursive: true });
  const { lab, engine } = freeze();
  say(engine);
  if (arg.measure) return measure(lab);
  if (!arg.assess) {
    const jobs = specs.flatMap(jobsOf);
    const save = number('save')!;
    const worldFile = (j: Job) => join(out, 'worlds', `${worldName(j)}.gns.gz`);
    const worlds = new Map(jobs.filter((j) => j.warm > 0 && !existsSync(resultFile(j)) && !existsSync(worldFile(j))).map((j) => [worldName(j), j]));
    const lost = await work([...worlds].map(([name, job]): Task => ({ what: 'world', name: `world-${name}`, job, dir: join(out, 'work', `world-${name}`), from: '', to: worldFile(job), engine, save })), lab);
    if (arg.worlds) {
      const { decodeSnapshot } = (await import(pathToFileURL(join(lab, '../../../packages/engine/src/index.ts')).href)) as { decodeSnapshot: (b: Uint8Array) => { life: { alive: number } } };
      for (const j of new Map(jobs.map((x) => [worldName(x), x])).values()) if (existsSync(worldFile(j))) say(`${worldName(j)}: ${decodeSnapshot(new Uint8Array(gunzipSync(readFileSync(worldFile(j))))).life.alive} animals`);
      return;
    }
    // The longest first, so that no worker is left alone with one at the end.
    const todo = jobs.sort((a, b) => b.years - a.years).filter((j) => !existsSync(resultFile(j)) && !(j.warm > 0 && !existsSync(worldFile(j))));
    say(`${jobs.length} runs: ${jobs.length - todo.length} already done or without a world, ${todo.length} to go, ${atOnce} at once`);
    const failed = [...lost, ...(await work(todo.map((job): Task => ({ what: 'arm', name: jobName(job), job, dir: join(out, 'work', jobName(job)), from: job.start || (job.warm > 0 ? worldFile(job) : ''), to: resultFile(job), engine, save, minutes: number('minutes') })), lab))];
    if (failed.length) process.exitCode = 1;
  }
  await judge(lab, engine, specs);
}

await main();
