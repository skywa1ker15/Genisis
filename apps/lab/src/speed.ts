/** How fast worlds of several sizes run on this machine, and how long 1,000 generations would take: `run.ts --measure`. */
import { TICKS_PER_DAY, step } from '../../../packages/engine/src/index.ts';
import { found } from './treat.ts';

const [size, seconds, seed] = process.argv.slice(2).map(Number);
const world = found(seed, size);
const gens = () => {
  let sum = 0;
  for (let s = 0; s < world.life.count; s++) if (world.life.id[s]) sum += world.life.gen[s];
  return world.life.alive ? sum / world.life.alive : 0;
};
const from = Date.now();
let days = 0;
let animals = 0;
while (Date.now() - from < seconds * 1000) {
  step(world, TICKS_PER_DAY * 5);
  world.events = [];
  days += 5;
  animals += world.life.alive * 5;
}
const secs = (Date.now() - from) / 1000;
process.stdout.write(JSON.stringify({ size, days, animals: Math.round(animals / days), ticksPerSecond: Math.round((days * TICKS_PER_DAY) / secs), generationsPerYear: +((gens() / days) * 100).toFixed(2), kinds: new Set(world.species.filter((s) => s.extinctTick === null).map((s) => s.id)).size }));
