/**
 * The experiments: what each asks, how it is done, and the criteria its outcome is read from. The criteria
 * are fixed here, before anything runs, and are written out with the results; assess.ts only applies them.
 * No engine code is imported, so the plan can be printed and the results read while the engine is changing.
 */
export type TestId = 'A' | 'B' | 'C' | 'D' | 'E' | 'F' | 'G' | 'H';

export interface TestSpec {
  id: TestId;
  title: string;
  question: string;
  method: string;
  /** What must hold in a seed for each check to count. Supported = every check holds in at least two thirds of the seeds. */
  criteria: Record<string, string>;
  /** Side of the map in cells, years lived before the experiment begins, years of the experiment, days between readings. */
  size: number;
  warm: number;
  years: number;
  every: number;
  seeds: number[];
  arms: string[];
}

export interface Job {
  test: TestId;
  seed: number;
  /** Seed of the island itself: the seed, except in F, where one island is given different dice. */
  island: number;
  arm: string;
  size: number;
  warm: number;
  years: number;
  every: number;
  /** Technique E and G work with (index into TECHNIQUES); G picks one itself when it is -1. */
  tech: number;
  /** H stops once the mean generation of the living reaches this, or life there has turned over a quarter more times than this. */
  gens: number;
  /** A saved world to start from in place of a new one. */
  start: string;
}

/** Fewer animals than this when an experiment is to begin and there is nothing to experiment on: the seed is left out, and said to be. */
export const LEAST = 100;
const NOISE = 'by more than chance';
const BRANCH = 'Each seed is one world, lived in untouched for the warm-up years and then copied: every arm starts from the same animals, plants and ground. ';
const REPEAT = '“control-b” is the untouched world again with other dice, and shows how far apart chance alone sets two worlds: “more than chance” means a larger difference than that (root mean square over the seeds, on a ratio scale). ';

export const TESTS: TestSpec[] = [
  {
    id: 'A', title: 'A world left alone', question: 'Left alone for many generations, does the world keep changing: its numbers, what animals do, what they know, their personalities and their kinds?',
    method: 'Founding islands grown and populated as the live one was, never touched, with all upheavals. The first fifth of the run (after the warm-up) is compared with the last fifth. There is no control arm: each world is compared with its own past.',
    criteria: {
      numbers: 'the largest population is at least 1.5 times the smallest',
      activities: 'at least 5% of all time is spent on different activities in the last fifth than in the first (total variation distance ≥ 0.05)',
      techniques: 'the share of animals knowing some technique changes by at least 5 percentage points, or a technique is newly found or lost',
      personality: 'the mean of boldness, curiosity, temper or warmth moves by at least 5 of 255',
      kinds: 'at least a quarter of the animals alive at the end belong to kinds that did not exist at the start',
    },
    size: 256, warm: 1, years: 25, every: 10, seeds: [1, 2, 3], arms: ['world'],
  },
  {
    id: 'B', title: 'Without meat-eaters', question: 'When every meat-eater is taken away, what happens to prey, vegetation, soil and the hunters that are left?',
    method: `${BRANCH}In one arm every animal whose Diet gene is 60% or more is taken off the island once, leaving no carcasses. Mixed feeders (25 to 60%), which also hunt, stay: they are the “other hunters”. Nothing stops meat-eaters from evolving again or coming ashore. ${REPEAT}Means over the whole experiment are compared.`,
    criteria: {
      prey: `plant-eaters are more numerous by at least 10%, and ${NOISE}`,
      vegetation: `plant growth on land is lower by at least 5%, and ${NOISE}`,
      soil: `soil quality differs, either way, by at least 2%, and ${NOISE}`,
      'other hunters': `mixed feeders are more numerous by at least 10%, and ${NOISE}`,
    },
    size: 256, warm: 6, years: 6, every: 10, seeds: [1, 2, 3], arms: ['control', 'control-b', 'no-hunters'],
  },
  {
    id: 'C', title: 'Cut off in a colder land', question: 'Does a group cut off in a different habitat grow apart from the population it came from, in its genes and in its ways?',
    method: `${BRANCH}Up to 120 random animals of its commonest plant-eating kind are copied to an empty island elsewhere, at one place, with no other animals. In “cold” that island is 8 °C colder; “same” is the same island at its ordinary climate and shows what isolation and a small founding group do by themselves. “source” is the original world, undisturbed. Upheavals happen everywhere; castaways can land everywhere, but only descendants of the chosen kind (by the record of kinds, through the mother) are measured. The empty islands do not grow. Distance is the engine’s own geneticDistance between mean genomes; 7 is about where the engine names a new kind.`,
    criteria: {
      'genes part': 'the genetic distance between cold and source is at least 3.5 in the last third of the run and larger than in the first third',
      'habitat matters': 'cold ends further from the source than the same-climate island does',
      'climate selects': 'the preferred temperature of the cold group ends at least 1 °C below that of the same-climate group',
      activities: 'the cold group spends at least 10% of its time differently from the source (total variation distance ≥ 0.10, last third)',
      personality: 'the mean of boldness, curiosity, temper or warmth differs from the source by at least 5 of 255 (last third)',
    },
    size: 256, warm: 6, years: 15, every: 15, seeds: [1, 2, 3], arms: ['source', 'cold', 'same'],
  },
  {
    id: 'D', title: 'A long famine', question: 'When food stays short, do animals compete more, move further, breed less and starve more?',
    method: `${BRANCH}In one arm 12% of all plant growth, on land and in the shallows, is taken away at the end of every day for the whole experiment. ${REPEAT}Rates are per animal and day over the whole experiment.`,
    criteria: {
      competition: `the share of time spent fighting is at least 10% higher, and ${NOISE}`,
      movement: `animals end up at least 10% further from where they were 10 days before, and ${NOISE}`,
      births: `births per animal and day are at least 10% lower, and ${NOISE}`,
      starvation: `the share of deaths that are starvation is at least 10% higher, and ${NOISE}`,
      numbers: `the population is at least 10% smaller, and ${NOISE}`,
    },
    size: 256, warm: 6, years: 3, every: 10, seeds: [1, 2, 3], arms: ['control', 'control-b', 'famine'],
  },
  {
    id: 'E', title: 'One group that knows', question: 'If one group alone knows a technique, does it spread to others by learning?',
    method: `${BRANCH}The technique is first wiped from every memory in both arms. In “seeded” the 30 adults nearest the densest spot of the commonest suitable kind are then given it. In “unseeded” nobody is, which shows how much animals find out by themselves. Every day each new holder’s own life record is read: whether it worked the technique out or learned it, and from whom, so knowledge is traced back to the group or to another discoverer.`,
    criteria: {
      'learned, not found': 'more animals learned it from another than worked it out themselves in the seeded world',
      outlasts: 'a year or more after the start, at least 30 living animals that were not in the group know it, by a chain of learning that begins in the group',
      'more than without': 'over the last third the seeded world has a larger share of holders than the unseeded one',
      'new places': 'animals knowing it by learning from the group’s line occupy at least three times as many 16-cell areas as the group did',
    },
    size: 256, warm: 6, years: 4, every: 5, seeds: [1, 2, 3], arms: ['seeded', 'unseeded'],
  },
  {
    id: 'F', title: 'The same start, other dice', question: 'How differently does the same world turn out when only chance differs?',
    method: 'One island, lived in untouched for the warm-up years if there are any, then copied, each copy stirred with other random numbers at the moment of copying; here a seed is a set of dice, and the island is always that of the first seed. “repeat” runs the first copy a second time with the same dice.',
    criteria: {
      repeatable: 'with the same dice the final worlds are identical to the last byte, so any difference between copies comes from the dice',
      numbers: 'the largest final population among the copies is at least 1.5 times the smallest',
      lineages: 'the mix of founding lines at the end differs by at least 25% between copies on average (Bray–Curtis dissimilarity ≥ 0.25)',
      kinds: 'the commonest kind at the end is not descended from the same founding line in every copy',
    },
    size: 256, warm: 0, years: 10, every: 10, seeds: [1, 2, 3, 4, 5], arms: ['dice', 'repeat'],
  },
  {
    id: 'G', title: 'Losing those who know', question: 'When all who know a technique die, or all the older adults, does the knowledge vanish?',
    method: `${BRANCH}The technique is the most widely held one that at most half of the animals know (or the commonest, if none qualifies). “holders” loses every animal that knows it; “random” loses as many animals drawn at random. “elders” loses every animal past half of its lifespan; “random-e” loses as many at random. Removed animals leave no carcasses. Shares are of all living animals.`,
    criteria: {
      'lost for a year': 'a year after the holders are gone, the share of holders is below half of what it is where as many were removed at random',
      'lost for good': 'nobody knows the technique in the last reading of the world that lost its holders, while somebody does where as many were removed at random',
      'elders carry it': 'over the first 100 days after the elders are gone, the share of holders is at least 20% lower than where as many were removed at random',
    },
    size: 256, warm: 6, years: 4, every: 5, seeds: [1, 2, 3], arms: ['holders', 'random', 'elders', 'random-e'],
  },
  {
    id: 'H', title: 'A thousand generations', question: 'Over at least 1,000 generations on a small island, does life last, does it stay varied, and do kinds go on arising and dying out?',
    method: 'Small islands left alone with all upheavals until the mean generation number of the living reaches 1,000. An animal’s generation is its mother’s plus one; founders and castaways count as 0, so arrivals from the sea pull the mean down and it is never an overcount. The mean of the native lines alone is reported beside it, and so is how many times life there has turned over: time passed divided by the mothers’ mean age at the births of that time, which does not start again when castaways replace a line. A run also stops at 1.25 times the target in turnovers, because then newcomers have kept the mean from getting there. A crash is a fall of the population to half or less of what it was within the year before; a run stops if the years allowed run out first.',
    criteria: {
      '1,000 generations': 'the mean generation number of the living reaches 1,000 (or the target given on the command line)',
      unbroken: 'the island is never without animals',
      varied: 'at least two kinds with ten or more animals are alive at the end',
      'still arising': 'new kinds (other than castaways) arise in the last quarter of the run',
      'still dying out': 'kinds die out in the last quarter of the run',
    },
    size: 128, warm: 0, years: 1500, every: 50, seeds: [1, 2, 3], arms: ['world'],
  },
];

export const testOf = (id: string): TestSpec => {
  const t = TESTS.find((x) => x.id === id);
  if (!t) throw new Error(`no such test: ${id}`);
  return t;
};

/** Everything that shapes a run is in its name, so a result is never mistaken for one made another way. */
export const worldName = (j: Pick<Job, 'island' | 'size' | 'warm' | 'start'>) => `${j.start ? `from-${j.start.replace(/.*\//, '').replace(/\W+/g, '_')}` : `z${j.size}-w${j.warm}`}-s${j.island}`;
export const jobName = (j: Job) => `${j.test}-${j.arm}-${worldName(j)}-y${j.years}-e${j.every}${j.test === 'H' ? `-g${j.gens}` : ''}${j.test === 'F' || j.start ? `-d${j.seed}` : ''}${j.test === 'E' || (j.test === 'G' && j.tech >= 0) ? `-t${j.tech}` : ''}`;

/** One reading of a world. */
export interface Sample {
  /** Days since the experiment began. */
  day: number;
  pop: number;
  kinds: number;
  /** Kinds with ten animals or more. */
  firmKinds: number;
  shannon: number;
  /** Animals by what they eat (Diet gene below 25%, 25 to 60%, above). */
  plant: number;
  mixed: number;
  meat: number;
  veg: number;
  cover: number;
  soil: number;
  land: number;
  /** Since the last reading. */
  animalDays: number;
  births: number;
  deaths: number[];
  kills: number;
  hybrids: number;
  arrived: number;
  events: Record<string, number>;
  /** Generation numbers of the living; `native` leaves out lines that came ashore. */
  gen: { mean: number; median: number; max: number; native: number };
  /** Mean age in days of the mothers of the young born since the last reading and still alive (0 = none). */
  motherAge: number;
  /** Mean boldness, curiosity, temper, warmth (0..255). */
  mind: number[];
  genes: number[];
  /** Share of time spent on each activity since the last reading. */
  acts: number[];
  /** Mean distance (cells) between where animals are and where they were 10 days before, or at the last reading if that is nearer. */
  moved: number;
  /** Living holders of each technique, and times found alone and taught since the world began (the engine's count). */
  holders: number[];
  found: number[];
  taught: number[];
  society: Record<string, number>;
  /** Commonest kinds: [id, animals]. */
  top: [number, number][];
  /** Animals by the founding line they descend from: [first kind of the line, animals]. */
  roots: [number, number][];
  /** C: the chosen kind and its descendants only. */
  line?: { pop: number; genes: number[]; mind: number[]; acts: number[]; holders: number[] };
  /** E: living holders by where the knowledge came from, and how they came by it since the start. */
  trace?: { group: number; fromGroup: number; fromOthers: number; unknown: number; areas: number; groupAreas: number; learned: number; discovered: number; deepest: number };
}

/** Generations that have passed, counted by the clock: each stretch of time over the mothers' mean age at birth in it (the last known, where nothing was born). */
export function turnovers(series: Sample[]): number {
  let total = 0;
  let age = 0;
  let from = 0;
  for (const s of series) {
    if (s.motherAge) age = s.motherAge;
    if (age && s.pop) total += (s.day - from) / age;
    from = s.day;
  }
  return total;
}

export interface Kind { id: number; name: string; kind: string; origin: 'founder' | 'sea' | 'split' | 'hybrid'; parent: number | null; from: number; until: number | null; peak: number }

export interface Result {
  job: Job;
  engine: string;
  /** Reading taken before anything was done to the world, then one after every `every` days. */
  before: Sample;
  series: Sample[];
  kinds: Kind[];
  /** The most significant happenings: [day, title]. */
  notable: [number, string][];
  /** What was done, in numbers. */
  done: Record<string, number | string>;
  ended: 'years' | 'generations' | 'empty' | 'time';
  hash: string;
  ticksPerSecond: number;
  names: { acts: string[]; techs: string[]; deaths: string[]; genes: string[] };
}
