/**
 * Test G2: does knowledge die with those who hold it? Run on a copy of the real island, where one technique is widespread.
 *
 *   npx tsx apps/lab/src/lost-knowledge.ts WORLD.gns.gz OUT.json [days] [seeds] [engine index.ts]
 *
 * One arm loses every animal that knows the commonest technique; the control loses the same number of animals taken at random.
 * Criterion, set before the first run: supported if, in every seed, right after the removal nobody in the first arm knows it, and
 * on the last day the share who know it there is still less than a tenth of the control's; not supported if it is more than half of
 * the control's in every seed; otherwise mixed. Whether, when and how it comes back is reported either way.
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';

const [, , src, out, days = '40', seeds = '1,2', from] = process.argv;
const E = (await import(from ?? '@genesis/engine')) as typeof import('@genesis/engine');
const T = E.TECHS;
interface Row { day: number; alive: number; holders: number }
const results = [];
for (const seed of seeds.split(',').map(Number)) {
  const arms: Record<string, Row[]> = {};
  let tech = -1;
  let removed = 0;
  let found = 0;
  let taught = 0;
  for (const arm of ['holders', 'random'] as const) {
    const w = E.decodeSnapshot(new Uint8Array(gunzipSync(readFileSync(src))));
    E.stir(w, [seed, 31, 7, 5]);
    const L = w.life;
    const count = (k: number) => { let n = 0; for (let s = 0; s < L.count; s++) if (L.id[s] && L.know[s * T + k]) n++; return n; };
    if (tech < 0) for (let k = 0, most = 0; k < T; k++) if (count(k) > most) most = count((tech = k));
    const who = Array.from({ length: L.count }, (_, s) => s).filter((s) => L.id[s] !== 0);
    const holders = who.filter((s) => L.know[s * T + tech]);
    removed = holders.length;
    if (arm === 'random') for (let k = who.length - 1; k > 0; k--) { const j = w.rng.int(k + 1); [who[k], who[j]] = [who[j], who[k]]; }
    for (const s of arm === 'holders' ? holders : who.slice(0, removed)) L.release(s);
    const craft = () => w.watch.crafts.find((c) => c.tech === tech)!;
    const at = { found: craft().found, taught: craft().taught };
    const rows: Row[] = [{ day: 0, alive: L.alive, holders: count(tech) }];
    for (let d = 1; d <= Number(days); d++) {
      E.step(w, E.TICKS_PER_DAY);
      E.drainEvents(w);
      E.drainCensus(w);
      if (d % 5 === 0) rows.push({ day: d, alive: L.alive, holders: count(tech) });
    }
    if (arm === 'holders') [found, taught] = [craft().found - at.found, craft().taught - at.taught];
    arms[arm] = rows;
    writeFileSync(`${out}.part-${seed}-${arm}`, JSON.stringify(rows));
  }
  results.push({ seed, technique: E.TECHNIQUES[tech].short, removed, arms, afterwards: { found, taught } });
}
const share = (r: Row) => r.holders / r.alive;
const ratio = results.map((r) => share(r.arms.holders.at(-1)!) / share(r.arms.random.at(-1)!));
const gone = results.every((r) => r.arms.holders[0].holders === 0);
const outcome = gone && ratio.every((q) => q < 0.1) ? 'supported' : ratio.every((q) => q > 0.5) ? 'not supported' : 'mixed';
writeFileSync(out, JSON.stringify({ outcome, days: Number(days), results }, null, 1));
