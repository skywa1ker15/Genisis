/**
 * One animal's dossier: what it is doing, what it needs, what it is like, whom and where it knows,
 * the story of its life and its family. Every line is read from the checkpoint and its records;
 * what is not on record is said to be missing rather than filled in.
 */
import {
  ACT_NAMES,
  DEATH_NAMES,
  GENES,
  Gene,
  TECHNIQUES,
  TICKS_PER_DAY,
  describeCell,
  describeCustom,
  describeMind,
  INSTINCT_NAMES,
  describeOrganism,
  lifeStory,
  worldDate,
  type LifeEvent,
  type MindInfo,
  type OrganismInfo,
  type Person,
  type SpellKind,
  type World,
} from '@genesis/engine';
import { PLACE_LOOK, type Place, type PlaceKind, type Tie } from './layers.ts';
import { portraitSvg } from './portrait.ts';

export type Child = Node | string | null | undefined | false;
export function h<K extends keyof HTMLElementTagNameMap>(tag: K, attrs: Record<string, string> = {}, ...children: Child[]): HTMLElementTagNameMap[K] {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (k === 'class') el.className = v;
    else el.setAttribute(k, v);
  }
  for (const c of children) if (c) el.append(c);
  return el;
}

export function meter(label: string, value: number, colour: string): HTMLElement {
  const fill = h('b', {});
  fill.style.width = `${Math.max(0, Math.min(100, value))}%`;
  fill.style.background = colour;
  return h('div', { class: 'meter' }, h('span', {}, label), h('i', {}, fill), h('em', {}, `${Math.round(value)}%`));
}

/** What a genome's fins, wings or neck let it do, in words; empty for a plain walker. */
export function planNote(genes: ArrayLike<number>): string {
  const step = (g: number, words: [string, string, string]) => {
    const v = genes[g] ?? 0;
    return v < 40 ? '' : v < 90 ? words[0] : v < 150 ? words[1] : words[2];
  };
  const parts = [
    step(Gene.Swim, ['feet beginning to web', 'webbed feet and a finned tail', 'the fins and streamlined body of a swimmer']),
    step(Gene.Wing, ['skin folds along the forelimbs', 'small wings', 'broad wings']),
    step(Gene.Neck, ['a lengthening neck', 'a long neck', 'a towering neck and long legs']),
  ].filter(Boolean);
  if (!parts.length) return '';
  const text = parts.length > 1 ? `${parts.slice(0, -1).join(', ')} and ${parts[parts.length - 1]}` : parts[0];
  return `Body: ${text}`;
}

/** Who lives where in memory, so a name can be tapped; made once per checkpoint. */
const homes = new WeakMap<World, Map<number, number>>();
export function slotOf(world: World, id: number): number {
  // Before its roll of animals has been fetched, a world knows only where the famous one stands.
  if (world.pieces && !world.pieces.detail) return id && world.legend?.id === id ? world.pieces.legendSlot : -1;
  let at = homes.get(world);
  if (!at) {
    at = new Map();
    for (let s = 0; s < world.life.count; s++) if (world.life.id[s]) at.set(world.life.id[s], s);
    homes.set(world, at);
  }
  return at.get(id) ?? -1;
}

/** An animal's kind and number, or the name it has made for itself. */
export function nameOf(world: World, id: number): string {
  if (world.legend && world.legend.id === id) return world.legend.name;
  const slot = slotOf(world, id);
  const kind = slot >= 0 ? world.life.species[slot] : world.ledger?.get(id)?.species;
  const name = kind === undefined ? undefined : world.species.find((s) => s.id === kind)?.name;
  return `${name ?? 'Unknown'} #${id}`;
}

const kindName = (world: World, id: number) => world.species.find((s) => s.id === id)?.name ?? 'an unknown kind';
const an = (word: string) => `${/^[aeiou]/i.test(word) ? 'an' : 'a'} ${word}`;
const dayOf = (tick: number) => {
  const d = worldDate(tick);
  return `Year ${d.year}, Day ${d.day}`;
};
const days = (ticks: number) => {
  const n = Math.floor(ticks / TICKS_PER_DAY);
  return `${n.toLocaleString()} day${n === 1 ? '' : 's'}`;
};

const SPELL_WORDS: Record<SpellKind, string> = {
  hurricane: 'a hurricane', blizzard: 'a blizzard', heatwave: 'a heatwave', deluge: 'a flood', thunder: 'a dry lightning storm', plague: 'a plague', blight: 'a blight', bloom: 'a great bloom', winter: 'an impact winter',
  swarm: 'a swarm of locusts', redtide: 'a red tide', radiance: 'the strange lights', frenzy: 'a blood frenzy', exodus: 'a great trek', anomaly: 'something nobody can explain',
};

/** Where its inherited leanings depart most from neutral, in words. */
function instincts(values: number[]): Child[] {
  const far = values.map((v, k) => ({ v: Math.round(((v - 128) / 128) * 100), name: INSTINCT_NAMES[k] })).filter((q) => Math.abs(q.v) >= 8).sort((a, b) => Math.abs(b.v) - Math.abs(a.v)).slice(0, 5);
  if (!far.length) return [h('p', { class: 'doss-note' }, 'All close to neutral.')];
  return [h('p', { class: 'doss-note' }, 'Born with these, and passes them on. They decide how it weighs one need against another.'), ...far.map((q) => h('p', { class: 'doss-line' }, `${q.v > 0 ? 'Stronger' : 'Weaker'} ${q.name}`, h('small', {}, ` · ${q.v > 0 ? '+' : '−'}${Math.abs(q.v)} of 100`)))];
}

/** One event of a life as a plain sentence. `who` turns an identity into a name (or a button that goes to it). */
export function tellEvent(world: World, e: LifeEvent, who: (id: number) => Child): Child[] {
  const kind = (id: number) => kindName(world, id);
  const technique = (k: number) => TECHNIQUES[k]?.name ?? 'a technique';
  switch (e.kind) {
    case 'born':
      return e.a ? ['Born to ', who(e.a), '.'] : ['Its life began.'];
    case 'orphaned':
      return e.a ? ['Lost its mother, ', who(e.a), ', before it was grown.'] : ['Lost its mother before it was grown.'];
    case 'grown':
      return ['Came of age.'];
    case 'mated':
      return e.a ? ['Mated with ', who(e.a), '.'] : ['Mated.'];
    case 'young':
      return [e.a === 1 ? 'Had one young.' : `Had ${e.a} young.`];
    case 'discovered':
      return [`Worked out ${technique(e.a)}, with nobody to show it.`];
    case 'learned': {
      // Only the low bits of the teacher's number are kept: find the animal on record that they fit.
      const low = e.a & 0xffffff;
      let id = low;
      for (let k = low; k < world.nextOrgId; k += 0x1000000) if (slotOf(world, k) >= 0 || world.ledger?.get(k)) id = k;
      return low ? [`Learned ${technique(e.a >>> 24)} by watching `, who(id), '.'] : [`Learned ${technique(e.a >>> 24)} from another.`];
    }
    case 'escaped':
      return [`Got away from ${an(kind(e.a))} that was hunting it.`];
    case 'hurt':
      return [`Was hurt by ${an(kind(e.a))}.`];
    case 'befriended':
      return ['Became friends with ', who(e.a), '.'];
    case 'friend-lost':
      return ['Lost its friend ', who(e.a), '.'];
    case 'rival':
      return ['Fell out with ', who(e.a), ': the two are rivals.'];
    case 'won':
      return ['Fought ', who(e.a), ' and won.'];
    case 'lost':
      return ['Fought ', who(e.a), ' and lost.'];
    case 'trek':
      return [e.a ? `Made a long journey of ${e.a.toLocaleString()} cells.` : 'Set out on a long journey.'];
    case 'settled': {
      const x = Math.min(world.size - 1, e.a >>> 16);
      const y = Math.min(world.size - 1, e.a & 0xffff);
      return [`Made its home in the ${describeCell(world, x, y).region}.`];
    }
    case 'sick':
      return ['Fell sick.'];
    case 'recovered':
      return ['Got over the sickness.'];
    case 'starving':
      return ['Came close to starving.'];
    case 'disaster': {
      const s = world.spells.find((x) => x.id === e.a);
      return [s ? `Was caught in ${SPELL_WORDS[s.kind] ?? 'a disaster'}${s.name ? ` (${s.name})` : ''} and lived.` : 'Was caught in a disaster and lived.'];
    }
    case 'led':
      return [`Had ${e.a.toLocaleString()} others following it.`];
    case 'kill':
      return [`Brought down ${an(kind(e.a))}.`];
    case 'washed':
      return ['Washed ashore from beyond the map.'];
    case 'invented':
      return ['Fell into a habit no animal had before.'];
    default:
      return [`${String((e as LifeEvent).kind || 'something happened').replace(/^./, (c) => c.toUpperCase())}.`]; // an event newer than this page
  }
}

const EVENT_TONE: Partial<Record<LifeEvent['kind'], string>> = {
  discovered: 'gold', invented: 'gold', learned: 'gold', led: 'gold', won: 'good', recovered: 'good', young: 'good', befriended: 'good', escaped: 'good', orphaned: 'bad', 'friend-lost': 'bad', hurt: 'bad', lost: 'bad', sick: 'bad', starving: 'bad', disaster: 'bad', rival: 'bad',
};

/** Forebears by generation, nearest first, each animal once even where lines meet again. */
export function forebears(world: World, id: number, depth = 5): { id: number; line: string; person: Person | null }[][] {
  const seen = new Set([id]);
  let front = [{ id, line: '' }];
  const out: { id: number; line: string; person: Person | null }[][] = [];
  const parents = (of: number): [number, number] => {
    const p = world.ledger?.get(of);
    if (p) return [p.mother, p.father];
    const s = slotOf(world, of);
    return s >= 0 ? [world.life.motherId[s], world.life.fatherId[s]] : [0, 0];
  };
  for (let g = 0; g < depth; g++) {
    const next: { id: number; line: string }[] = [];
    for (const f of front) {
      parents(f.id).forEach((p, k) => {
        if (!p || seen.has(p)) return;
        seen.add(p);
        next.push({ id: p, line: f.line ? `${f.line}’s ${k ? 'father' : 'mother'}` : k ? 'Father' : 'Mother' });
      });
    }
    if (!next.length) break;
    out.push(next.map((n) => ({ ...n, person: world.ledger?.get(n.id) ?? null })));
    front = next;
  }
  return out;
}

type Page = 'now' | 'mind' | 'life' | 'family';
const PAGES: [Page, string][] = [['now', 'Now'], ['mind', 'Mind'], ['life', 'Life story'], ['family', 'Family']];

export interface TrackerHooks {
  world(): World | null;
  /** The act on screen at this moment of the recording, or -1 when the animal is not in it. */
  act(slot: number): number;
  /** Fetch the life records; false if there are none for this checkpoint. */
  records(): Promise<boolean>;
  /** Fetch whatever is still missing about an animal. */
  ready(slot: number): Promise<boolean>;
  /** Genes of any living animal, for its portrait. */
  genes(slot: number): number[];
  /** Turn the camera to an animal. */
  select(slot: number, follow: boolean): void;
  visit(x: number, y: number): void;
  marks(places: Place[], ties: Tie[]): void;
  openKind(id: number): void;
  observe(): void;
  closed(): void;
}

export class Tracker {
  slot = -1;
  /** Its identity, which outlives the checkpoint; 0 when nobody is shown. */
  id = 0;
  following = false;
  private page: Page = 'now';
  private tall = false;
  /** Null until asked for. */
  private annals: 'loading' | 'here' | 'none' | null = null;
  private annalsFor: World | null = null;
  private doing: HTMLElement | null = null;
  private lastDoing = '';

  constructor(private readonly box: HTMLElement, private readonly on: TrackerHooks) {}

  get open(): boolean {
    return !this.box.hidden;
  }
  get name(): string {
    const w = this.on.world();
    return w && this.slot >= 0 && w.life.id[this.slot] ? nameOf(w, w.life.id[this.slot]) : '';
  }

  show(slot: number, follow: boolean, page?: Page): void {
    const w = this.on.world();
    if (!w || !w.life.id[slot]) return;
    this.slot = slot;
    this.id = w.life.id[slot];
    this.following = follow;
    if (page) this.page = page;
    this.on.select(slot, follow);
    this.box.hidden = false;
    this.fetchRecords(w);
    this.render();
    this.pin();
  }

  /** Show another animal once all about it has come in. */
  private async goTo(slot: number): Promise<void> {
    if (await this.on.ready(slot).catch(() => false)) this.show(slot, true);
  }

  close(tell = true): void {
    if (this.box.hidden) return;
    this.box.hidden = true;
    this.slot = -1;
    this.id = 0;
    this.following = false;
    this.doing = null;
    if (tell) this.on.closed();
  }

  /** What it is doing at this moment of the recording, in a few words. */
  activity(): string {
    const a = this.slot < 0 ? -1 : this.on.act(this.slot);
    return a < 0 ? 'Not born yet at this point of the recording' : (ACT_NAMES[a] ?? 'Idle');
  }

  /** Called as the recording plays. */
  tick(): void {
    if (!this.doing || this.box.hidden) return;
    const now = this.activity();
    if (now === this.lastDoing) return;
    this.lastDoing = now;
    this.doing.textContent = now;
  }

  private fetchRecords(w: World): void {
    if (this.annalsFor === w && this.annals && this.annals !== 'none') return;
    this.annalsFor = w;
    // A world grown on this device, or an unsplit checkpoint, already holds them.
    if (w.ledger?.size) {
      this.annals = 'here';
      return;
    }
    this.annals = 'loading';
    void this.on
      .records()
      .catch(() => false)
      .then((ok) => {
        if (this.annalsFor !== w) return;
        this.annals = ok ? 'here' : 'none';
        if (this.open && (this.page === 'life' || this.page === 'family')) this.render();
      });
  }

  /** Mark what this animal has in mind on the map. */
  private pin(): void {
    const w = this.on.world()!;
    const mind = w.life.mindless ? null : describeMind(w, this.slot);
    const ties: Tie[] = [];
    for (const b of mind?.bonds ?? []) if (b.slot >= 0) ties.push({ slot: b.slot, colour: b.value >= 0 ? '#ffd27a' : '#ff6a5a' });
    if (mind?.leader && slotOf(w, mind.leader.id) >= 0) ties.push({ slot: slotOf(w, mind.leader.id), colour: '#7fd0ff' });
    this.on.marks(this.places(w, mind).map(({ kind, x, y }) => ({ kind, x, y })), ties);
  }

  private places(w: World, mind: MindInfo | null): (Place & { label: string; note: string })[] {
    const L = w.life;
    const s = this.slot;
    const out: (Place & { label: string; note: string })[] = [];
    const add = (kind: PlaceKind, x: number, y: number, label: string) => {
      const c = describeCell(w, Math.min(w.size - 1, x), Math.min(w.size - 1, y));
      const far = Math.round(Math.hypot(x - L.x[s], y - L.y[s]));
      out.push({ kind, x: c.x, y: c.y, label, note: `the ${c.region} · ${far < 2 ? 'it is there now' : `${far.toLocaleString()} cells away`}` });
    };
    if (mind?.home) add('home', mind.home.x, mind.home.y, 'Home');
    for (const p of mind?.goodPlaces ?? []) add('good', p.x, p.y, `Did well here, returns (${p.strength}%)`);
    for (const p of mind?.dangers ?? []) add('danger', p.x, p.y, `Fears this place (${p.strength}%)`);
    if (L.memX[s]) add('water', L.memX[s], L.memY[s], 'Remembers water');
    if (mind && mind.hoard > 0 && L.hoardX[s]) add('store', L.hoardX[s], L.hoardY[s], `Buried food (${mind.hoard}%)`);
    return out;
  }

  /** A name that can be tapped if its owner is alive. */
  private who = (id: number): Child => {
    const w = this.on.world()!;
    const slot = slotOf(w, id);
    const name = nameOf(w, id);
    if (slot < 0 || slot === this.slot) return h('span', { class: 'who gone' }, name);
    const b = h('button', { type: 'button', class: 'who' }, name);
    b.addEventListener('click', () => void this.goTo(slot));
    return b;
  };

  render(): void {
    const w = this.on.world();
    const info = w && this.slot >= 0 ? describeOrganism(w, this.slot) : null;
    if (!w || !info) return this.close();
    const L = w.life;
    const mind = L.mindless ? null : describeMind(w, this.slot);
    const scroll = this.box.querySelector('.doss-body')?.scrollTop ?? 0;
    const same = this.box.dataset.at === `${info.id}:${this.page}`;
    this.box.dataset.at = `${info.id}:${this.page}`;

    const close = h('button', { type: 'button', class: 'icon-btn', 'aria-label': 'Close' }, '✕');
    close.addEventListener('click', () => this.close());
    const grip = h('button', { type: 'button', class: 'doss-grip', 'aria-label': this.tall ? 'Make the panel smaller' : 'Make the panel taller', 'aria-expanded': String(this.tall) }, h('i', {}));
    grip.addEventListener('click', () => {
      this.tall = !this.tall;
      this.box.classList.toggle('tall', this.tall);
      grip.setAttribute('aria-expanded', String(this.tall));
    });
    const star = w.legend && w.legend.id === info.id ? w.legend : null;
    this.lastDoing = this.activity();
    this.doing = h('b', {}, this.lastDoing);
    const follow = h('button', { type: 'button', class: `mini${this.following ? ' on' : ''}`, 'aria-pressed': String(this.following) }, this.following ? 'Following' : 'Follow');
    follow.addEventListener('click', () => {
      this.following = !this.following;
      this.on.select(this.slot, this.following);
      this.pin();
      this.render();
    });
    const observe = h('button', { type: 'button', class: 'mini' }, '◉ Observe');
    observe.addEventListener('click', () => this.on.observe());
    const kind = h('button', { type: 'button', class: 'mini' }, `${info.speciesName} ›`);
    kind.addEventListener('click', () => this.on.openKind(info.speciesId));

    const tabs = h('div', { class: 'doss-tabs', role: 'tablist' });
    for (const [id, label] of PAGES) {
      const b = h('button', { type: 'button', role: 'tab', 'aria-selected': String(id === this.page), class: id === this.page ? 'on' : '' }, label);
      b.addEventListener('click', () => {
        this.page = id;
        this.render();
      });
      tabs.append(b);
    }
    const body = h('div', { class: 'doss-body', role: 'tabpanel' }, ...this.pageOf(w, info, mind).filter((c): c is Node | string => !!c));
    this.box.replaceChildren(
      grip,
      h(
        'div',
        { class: 'doss-head' },
        h('span', { class: 'species-pic' }, portraitSvg(info.genes, `${info.speciesName}, ${info.kind}`)),
        h(
          'div',
          { class: 'cell-text' },
          h('div', { class: 'cell-title' }, star ? `⭐ ${star.name}` : `${info.speciesName} #${info.id}`),
          h('div', { class: 'cell-sub' }, star ? `${info.speciesName} #${info.id}, named as ${star.deed}` : `${info.sex}, ${info.adult ? 'adult' : 'young'} · ${info.kind}`),
        ),
        close,
      ),
      h('div', { class: 'doss-doing' }, h('span', {}, 'On screen'), this.doing),
      h('div', { class: 'doss-actions' }, follow, observe, kind),
      tabs,
      body,
    );
    if (same) body.scrollTop = scroll;
  }

  private pageOf(w: World, info: OrganismInfo, mind: MindInfo | null): Child[] {
    if (this.page === 'now') return this.nowPage(w, info, mind);
    if (this.page === 'mind') return this.mindPage(w, info, mind);
    return this.page === 'life' ? this.lifePage(w, info) : this.familyPage(w, info);
  }

  // ---- now ----
  private nowPage(w: World, info: OrganismInfo, mind: MindInfo | null): Child[] {
    const L = w.life;
    const state: string[] = [
      mind?.sick ? `sick, with about ${L.ill[this.slot]} hours to go` : '',
      info.pregnant ? 'carrying young' : '',
      info.parasites > 25 ? `parasites (${info.parasites}%)` : '',
      mind && mind.hoard > 0 ? 'has food buried' : '',
    ].filter(Boolean);
    const notes = [
      info.hybrid ? 'a hybrid of two kinds' : '',
      info.genes[Gene.Armor] > 110 ? 'armoured' : '',
      info.genes[Gene.Crest] > 150 ? 'tall-crested' : '',
      info.genes[Gene.Tail] > 170 ? 'long-tailed' : '',
      planNote(info.genes).replace('Body: ', 'has '),
    ].filter(Boolean);
    const at = describeCell(w, info.x, info.y);
    return [
      h('p', { class: 'doss-when' }, `Measured ${dayOf(w.tick)}, at the end of the recording, when it was ${info.activity.toLowerCase()}.`),
      h('div', { class: 'meters' }, meter('Food', info.energy, '#e8b45a'), meter('Water', info.water, '#5aa2cc'), meter('Health', info.health, '#6fcf8e')),
      state.length > 0 && h('p', { class: `doss-state${mind?.sick ? ' bad' : ''}` }, state.join(' · ').replace(/^./, (c) => c.toUpperCase())),
      h(
        'dl',
        { class: 'facts' },
        ...this.fact('Age', `${info.ageDays.toLocaleString()} of about ${info.lifespanDays.toLocaleString()} days`),
        ...this.fact('Born', dayOf(w.tick - L.age[this.slot])),
        ...this.fact('Generation', info.generation.toLocaleString()),
        ...(mind ? this.fact('Young so far', mind.young.toLocaleString()) : []),
        ...this.fact('Where', `the ${at.region}`),
        ...this.fact('Standing on', at.biome.toLowerCase()),
      ),
      notes.length > 0 && h('p', { class: 'doss-note' }, `Body: ${notes.join(' · ')}`),
    ];
  }
  private fact = (label: string, value: string): Node[] => [h('dt', {}, label), h('dd', {}, value)];

  // ---- mind ----
  private mindPage(w: World, info: OrganismInfo, mind: MindInfo | null): Child[] {
    const learned = [h('h3', {}, 'Learned in life'), h('div', { class: 'meters' }, meter('Foraging', info.forageSkill, '#9fd36a'), info.genes[Gene.Diet] > 90 && meter('Hunting', info.huntSkill, '#e07a5f'), meter('Wariness', info.wariness, '#b59be0'))];
    const places = this.places(w, mind);
    const placeRows = places.map((p) => {
      const look = PLACE_LOOK[p.kind];
      const dot = h('i', { class: 'pin', 'aria-hidden': 'true' }, look.glyph);
      dot.style.color = look.colour;
      dot.style.borderColor = look.colour;
      const b = h('button', { type: 'button', class: 'tie' }, dot, h('span', {}, h('b', {}, p.label), h('small', {}, p.note)), h('em', {}, 'View ›'));
      b.addEventListener('click', () => {
        this.following = false;
        this.on.visit(p.x, p.y);
        this.render();
      });
      return b;
    });
    const placeBlock = [h('h3', {}, 'Places it knows'), ...(placeRows.length ? [h('p', { class: 'doss-note' }, 'Pinned on the map while it is selected.'), ...placeRows] : [h('p', { class: 'doss-note' }, 'It has no place in mind.')])];
    if (!mind) return [h('p', { class: 'doss-note' }, 'This checkpoint was saved before animals had personalities, friends or techniques. They get them in the next update.'), ...learned, ...placeBlock];

    const trait = (low: string, high: string, v: number) => {
      const dot = h('b', {});
      dot.style.left = `${Math.max(3, Math.min(97, v))}%`;
      return h('div', { class: 'poles', role: 'img', 'aria-label': `${low} to ${high}: ${v} of 100` }, h('span', { class: v < 40 ? 'is' : '' }, low), h('i', {}, dot), h('span', { class: v > 60 ? 'is' : '' }, high));
    };
    const word = (v: number) => (v >= 85 ? 'closest friend' : v >= 45 ? 'friend' : v > 0 ? 'familiar' : v > -45 ? 'uneasy with it' : 'rival');
    const tie = (id: number, note: string, tone: string) => {
      const slot = slotOf(w, id);
      const row = h(slot >= 0 ? 'button' : 'div', { class: `tie ${tone}` }, slot >= 0 ? h('span', { class: 'species-pic small' }, portraitSvg(this.on.genes(slot))) : h('i', { class: 'pin', 'aria-hidden': 'true' }, '✝'), h('span', {}, h('b', {}, nameOf(w, id)), h('small', {}, slot >= 0 ? note : `${note} · dead or gone`)), slot >= 0 && h('em', {}, 'Go ›'));
      if (slot >= 0) row.addEventListener('click', () => void this.goTo(slot));
      return row;
    };
    const friends = mind.bonds.filter((b) => b.value > 0);
    const rivals = mind.bonds.filter((b) => b.value <= 0).reverse();
    return [
      h('h3', {}, 'Personality'),
      trait('Shy', 'Bold', mind.bold),
      trait('Set in its ways', 'Curious', mind.curious),
      trait('Placid', 'Hot-tempered', mind.temper),
      trait('Aloof', 'Warm', mind.warmth),
      h('h3', {}, 'Inherited instincts'),
      ...instincts(mind.instincts),
      h('h3', {}, 'Standing'),
      h('p', { class: 'doss-line' }, mind.rank >= 70 ? 'High' : mind.rank >= 56 ? 'Above most' : mind.rank > 44 ? 'Middling, or untested' : mind.rank > 30 ? 'Below most' : 'Low', h('small', {}, ` · rank ${mind.rank} of 100 among those it has met`)),
      h('p', { class: 'doss-line' }, mind.leader ? 'Follows ' : 'Follows nobody', mind.leader && this.who(mind.leader.id), h('small', {}, ` · ${mind.followers ? `${mind.followers.toLocaleString()} follow${mind.followers === 1 ? 's' : ''} it` : 'nobody follows it'}`)),
      h('h3', {}, 'Techniques'),
      ...(mind.techniques.length
        ? mind.techniques.map((t) => {
            const name = TECHNIQUES[t.tech];
            return h('div', { class: 'craft' }, h('div', {}, h('b', {}, name.short), h('small', {}, name.name)), h('div', { class: 'meters' }, meter('Sure of it', t.sureness, '#e8b45a'), meter('Quality', t.quality, '#9ccbe8')));
          })
        : [h('p', { class: 'doss-note' }, 'It knows none of the techniques that have to be worked out or learned.')]),
      h('h3', {}, 'Customs'),
      ...(mind.customs.length
        ? mind.customs.map((k) => {
            const c = w.customs.live[k];
            return c ? h('div', { class: 'craft' }, h('div', {}, h('b', {}, `The ${c.name}`), h('small', {}, describeCustom(c))), h('small', {}, `${c.holders.toLocaleString()} kept it at the last count${c.parent ? ` · grew out of the ${c.parent}` : ''}`)) : null;
          })
        : [h('p', { class: 'doss-note' }, 'It keeps none of the habits animals here have come up with.')]),
      h('h3', {}, 'Friends and rivals'),
      ...(mind.bonds.length ? [...friends.map((b) => tie(b.id, `${word(b.value)} (${b.value})`, 'good')), ...rivals.map((b) => tie(b.id, `${word(b.value)} (${String(b.value).replace('-', '−')})`, 'bad'))] : [h('p', { class: 'doss-note' }, 'It knows nobody in particular.')]),
      ...placeBlock,
      ...learned,
    ];
  }

  private missing(what: string): Child[] {
    return [h('p', { class: 'doss-note' }, this.annals === 'loading' ? 'Fetching the records…' : what)];
  }

  // ---- life story ----
  private lifePage(w: World, info: OrganismInfo): Child[] {
    const L = w.life;
    const born = w.tick - L.age[this.slot];
    if (this.annals !== 'here') return this.missing(`No life records are published for this checkpoint. It was born on ${dayOf(born)}, ${info.ageDays.toLocaleString()} days before the recording ends.`);
    const events = lifeStory(w, this.slot).sort((a, b) => a.tick - b.tick);
    if (!events.length) return [h('p', { class: 'doss-note' }, `Nothing is on record for it yet. It was born on ${dayOf(born)}; records of single lives began later, or nothing has happened to it since.`)];
    let last = '';
    return [
      h(
        'ol',
        { class: 'story' },
        ...events.map((e) => {
          const date = dayOf(e.tick);
          const row = h('li', { class: EVENT_TONE[e.kind] ?? '' }, h('time', {}, date === last ? '' : date, date !== last && h('small', {}, e.tick <= born ? 'birth' : `aged ${days(e.tick - born)}`)), h('p', {}, ...tellEvent(w, e, this.who)));
          last = date;
          return row;
        }),
        h('li', { class: 'end' }, h('time', {}, dayOf(w.tick), h('small', {}, `aged ${days(L.age[this.slot])}`)), h('p', {}, `Alive, and ${info.activity.toLowerCase()}.`)),
      ),
      h('p', { class: 'doss-note' }, 'Each animal keeps its latest events; the oldest passing ones make room, but its birth and discoveries stay.'),
    ];
  }

  // ---- family ----
  private relative(w: World, id: number, line: string, p: Person | null): HTMLElement {
    const slot = slotOf(w, id);
    const young = p?.young ? ` · ${p.young} young` : '';
    const life =
      slot >= 0
        ? `alive, born ${dayOf(w.tick - w.life.age[slot])}${young}`
        : p
          ? `${dayOf(p.born)} – ${p.died ? dayOf(p.died) : '?'} · ${p.died ? `died of ${(DEATH_NAMES[p.cause] ?? 'unknown causes').replace('predation', 'a hunter’s attack').replace('exposure', 'cold or heat')} at ${days(p.died - p.born)}` : 'no longer among the living'}${young}`
          : 'dead; no record kept';
    const row = h(slot >= 0 ? 'button' : 'div', { class: `tie${slot >= 0 ? ' alive' : ''}` }, h('span', {}, line && h('small', { class: 'line' }, line), h('b', {}, nameOf(w, id).replace(/^Unknown /, '')), h('small', {}, life)), slot >= 0 && h('em', {}, 'Go ›'));
    if (slot >= 0) row.addEventListener('click', () => void this.goTo(slot));
    return row;
  }

  private familyPage(w: World, info: OrganismInfo): Child[] {
    const here = this.annals === 'here';
    const lines = forebears(w, info.id);
    const names = ['Parents', 'Grandparents', 'Great-grandparents', 'Four generations back', 'Five generations back'];
    const out: Child[] = here ? [] : this.missing('No family records are published for this checkpoint: only parents and living young can be shown.');
    if (!lines.length) out.push(h('h3', {}, 'Parents'), h('p', { class: 'doss-note' }, info.generation <= 1 ? 'None: it was among the first of its kind here, or came from the sea.' : 'None on record.'));
    lines.forEach((g, k) => {
      const rows = g.map((a) => this.relative(w, a.id, a.line, a.person));
      if (k === 0) out.push(h('h3', {}, names[0]), ...rows);
      else out.push(h('details', { class: 'kin', ...(k === 1 ? { open: '' } : {}) }, h('summary', {}, names[k], h('small', {}, `${g.length} on record`)), ...rows));
    });
    const L = w.life;
    const young: { id: number; person: Person | null }[] = here ? w.ledger.children(info.id).map((p) => ({ id: p.id, person: p })) : [];
    if (!here) for (let s = 0; s < L.count; s++) if (L.id[s] && (L.motherId[s] === info.id || L.fatherId[s] === info.id)) young.push({ id: L.id[s], person: null });
    // The living first: they are the ones that can be visited.
    young.sort((a, b) => Number(slotOf(w, b.id) >= 0) - Number(slotOf(w, a.id) >= 0) || a.id - b.id);
    const alive = young.filter((c) => slotOf(w, c.id) >= 0).length;
    out.push(h('h3', {}, 'Young'));
    if (!young.length) out.push(h('p', { class: 'doss-note' }, here ? 'None on record.' : 'None living.'));
    else {
      out.push(h('p', { class: 'doss-note' }, here ? `${young.length} on record, ${alive} alive.` : `${alive} alive.`), ...young.slice(0, 8).map((c) => this.relative(w, c.id, '', c.person)));
      if (young.length > 8) {
        const more = h('button', { type: 'button', class: 'more' }, `Show all ${young.length}`);
        more.addEventListener('click', () => more.replaceWith(...young.slice(8).map((c) => this.relative(w, c.id, '', c.person))));
        out.push(more);
      }
    }
    return out;
  }
}
