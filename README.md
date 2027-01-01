# GENESIS

A persistent, autonomous artificial world. It lives on GitHub, advances about eight times a day whether or not anyone is watching, and can be visited from a phone as an installable app.

**Island (GitHub Pages):** https://skywa1ker15.github.io/Genisis/ · **Daily timeline:** https://skywa1ker15.github.io/Genisis/timeline.html

## Status

| Phase | Scope | State |
|---|---|---|
| 1 | Infrastructure, living planet (terrain, climate, vegetation, storms, drought, wildfire), cloud runner, login, 3D viewer, PWA shell | Deployed 26 Nov 2026 |
| 2 | Creatures with genomes, energy, water and health; grazing, hunting, scavenging; mating, gestation, parental care and inheritance; parasites, seed dispersal; replay of each run | Deployed 26 Nov 2026 |
| 3 | Era 2 island (768×768, volcano, 20 biomes); mutation, cross-breeding and hybrid kinds, regional speciation and anagenesis, extinction | Deployed 8 Dec 2026 |
| 4 | Memory and learning (foraging/hunting skill, wariness, remembered water, learning from mothers and herd), social behaviour; construction | Learning deployed 8 Dec 2026; construction planned |
| 5 | Tools, knowledge, communication, settlements | Planned |
| 6 | Visual development (creature models, animation, shadows, underground view) | Gene-driven models (armour, tail, crest, markings), walk/graze/rest animation, ground shadows, tree species, volcano smoke and lava glow deployed 8 Dec 2026; underground view planned |
| 7 | Observer system (daily reports, analytics, notifications) | Planned |
| 8 | Mobile polish and final acceptance | Planned |

## How it runs: entirely on GitHub

The workflow **Daily island** (`.github/workflows/island.yml`) runs about every 3 hours, and also on demand. GitHub's own schedule is unreliable on a quiet repository, so each run starts the **Island timer** workflow (`.github/workflows/island-timer.yml`), which waits just under 3 hours and then starts the next run. The 20-minute schedule stays as a backup, and a quick `due` job skips it unless 4 hours have passed since the last run:

1. Checks out the `world-data` branch, which holds the whole world as plain files: the checkpoint (`world.gns.gz`, plus `previous.gns.gz` for recovery), the chronicle, statistics, run log and one picture of the island per day.
2. Simulates the world up to "now" — ten world years per real day, so each run advances a little over a year. The day's picture and statistics are updated by each run. Missed time is made up by the next runs: one run simulates up to three real days' worth, or 5 hours of computing, whichever comes first.
3. Draws today's top-down picture of the island (terrain, vegetation, water, fires, storms and every creature) as a PNG.
4. Saves everything back to `world-data` as a single commit, so the branch never grows without bound.
5. Builds the static app and publishes it, with the world data, to GitHub Pages. Visitors never download the whole world: a small `view.bin.gz` draws the island, `replay.bin.gz` plays while it arrives, and exact fields, single animals (`life/`) and family records are fetched only when somebody asks for them (`packages/engine/src/view.ts`). Background workers prepare the picture, and the graphics card moves the crowd, so the page's own work follows what is in view, not how many animals are alive.

Nothing outside GitHub is used: no database, no API key, no AI. The site has five pages:

- **3D island** (`/`) — the full viewer: terrain, forests, weather, and creatures replaying the last stretch of the latest run.
- **History** (`/history.html`) — every simulated day on record. The runner files a full record at the end of each world day (animals by kind, births and deaths by cause, plants, food chain, climate, resources, land and events) under `history/` on the `world-data` branch, one gzipped file per world year plus an index; records are only ever added. The page charts the trends, opens any recorded day in full and compares any two days.
- **Evolution** (`/evolution.html`) — the tree of life: every kind on a time axis, branching from its parent, with a portrait drawn from its genes, its ancestry and what set it apart gene by gene. Below it, milestones (the first swimmers, flyers and long necks, marked only once the simulation records them), how average traits have drifted, and how the island has grown. Lineages come from `data/species.json` and land from `data/geology.json`, both written from the checkpoint on every run.
- **Chronicle** (`/story.html`) — the island's story in chapters, written by fixed rules from the same records.
- **Pictures** (`/timeline.html`) — every day's picture with a timelapse, a before/after divider, a map of where plants grew or were lost, daily statistics and that day's notable events.

Run the same thing locally:

```bash
npm run simulate:github -- --state state            # create or advance the world in ./state
npm run build:static
npm run simulate:github -- --state state --site apps/web/dist/data --publish-only
npx vite preview apps/web                            # open /timeline.html
```

### Eras

A change to the island itself is a new **era**. When the runner finds a world from an older era it first archives its checkpoint (`archive/era1-world.gns.gz` and so on, on `world-data`); the chronicle, statistics, daily history and pictures always run straight through.

- **Era 1**: the first island (512×512).
- **Era 2**: a new, larger island (768×768) with a volcano, reefs, mangroves, savanna, alpine meadow, moorland and badlands.
- **Era 3**: the same island, still alive, on a map that began at 1024×1024 and widens as the island grows. An era 2 world is carried over with every creature, plant and record and the same clock; nothing restarts.

From era 3 on, geology runs by itself. Sea floor rises along the coasts, rivers build deltas at their mouths, new islets surface offshore (and may later be joined to the island by a land bridge), and strong eruptions can send lava into the sea. Waves wear the newer shores back. New land comes up bare, with thin soil, and is colonised by wind-blown seed and by animals. Growth is about 10,000 cells a world year while the island is young and slows as it gets larger, but never stops: once land covers half the map, the next run widens the sea around it (`widenMap`), so there is no largest size.

The terrain itself is never stored. Both the runner and the viewer rebuild it from the seed and a short list of landforms (`packages/engine/src/geology.ts`, `relief.ts`), which moves on every fifth world day.

### Evolution

Once in about 300 births comes a freak: not a small slip but a leap, with one to three features (horns, venom, living light, a sail, wings, fins, size, diet) at values its line has never tried. Most die out; a few found something new. Plagues follow bloodlines and strike the commonest kinds hardest, so no single way of life can take the island over for good, and now and then castaways of an unknown, randomly drawn kind wash ashore.

### Minds, societies and culture

No animal follows a script (`packages/engine/src/mind.ts`). Each has a character of its own (bold, curious, hot-tempered, warm), drawn from its genes and from chance and shifted by what happens to it. At every look around it weighs thirst, hunger, company, courtship, a rival on its ground, the pull of the unknown and more by how much *this* animal cares, and the strongest wins for now. It remembers places it was hurt and places it did well, knows a few others as individuals (friends, rivals, a leader it chose and can leave), fights over food and ground, and sets out on journeys to places it remembers or into the unknown.

Nothing is known at birth. Eight techniques (digging roots, beachcombing, bark stripping, caching, ambush, pack hunting, mobbing, refuges) exist only in the heads that hold them. An animal has to stumble on one; others can copy it by watching, never quite exactly, so ways of doing it drift and improve; and when the last holder dies the knowledge is gone.

`annals.ts` keeps each animal's own life record and a family ledger (the living and five generations of forebears). `observatory.ts` takes readings every ten days and recognises crashes, explosions, invasions, migrations, lost and spreading crafts and shifts in the food web *after* they happen, with causes read off the same numbers; it never makes anything happen. Everything is simulated in full wherever it is: what varies is how often an animal looks around (every other tick in danger, every sixth at rest).

`npx tsx apps/lab/src/run.ts` repeats the emergence experiments (see `apps/lab`); their last results are in `apps/lab/results/validation.json` and on the Observatory page.

### Upheaval and chance

`packages/engine/src/upheaval.ts` throws the dice every world day for hurricanes, blizzards, heatwaves, floods, dry lightning, plagues, blights, great flowerings, meteorites, earthquakes and the tsunamis they raise. How hard each strikes is heavy-tailed: most are modest, a few are catastrophes, and a large enough impact darkens the sun for months. Locusts, red tides, blood frenzies, lava fissures and great treks of a whole kind strike the same way; plagues can mutate and leap to a new host; strange lights in the sky make freak births twenty times as common. Some of them build: strong earthquakes heave the sea floor up into new coast, and undersea volcanoes raise whole new islands within weeks, on top of the island's ordinary growth. The world itself has moods: `climate.unrest` multiplies all the odds, from long quiets to ages of upheaval, for as long as chance decides. Now and then one animal becomes a legend, and is followed by name until it dies. Every few years the climate also sets out for somewhere new, as far as an ice age or a hothouse age. At the start of every run the runner stirs true random numbers into the world's generator (`stir`), so nothing that follows can be predicted, not even from the saved world.

There is no most for animals or for kinds: food, water, room and hunters set the numbers. Every birth copies the parents' genes with occasional errors (the rate is itself a gene). Nothing about the outcome is scripted: a trait spreads only if the animals that carry it leave more young. Creatures also learn in life (foraging and hunting skill, wariness after escapes, where water was found) and pass some of it to their young.

Three limb genes open different ways of living. The first steps help a little, and each has its price:

| Gene | Early on | Fully developed | Price |
|---|---|---|---|
| Swimming | Better feeding on marshy ground, quicker river crossings, wading for pondweed and seagrass at the edge | Crosses and grazes the shallows, drinks salt water, bears young at sea, at last swims the open sea | Slower and clumsier on land, poorer grazing there, energy |
| Wings | Warmth, longer leaps from hunters, a reach into the lower branches | Real flight over water and fire, food in the canopy, a wider view | Only for light, lightly armoured bodies; energy, slower running, a gut that gets less from plants |
| Neck | Reaches a little higher | Browses the closed canopy whatever its size | Energy, poorer grazing on short turf, easier for hunters to see and seize |

Limb genes mutate more often and in larger steps than the others (a few master genes shape a whole limb), but every step still has to pay its way. Animals with very different limbs do not court each other. Water plants grow in the shallow sea and the shallow edges of lakes, and settle bare beds by themselves.

New kinds are recognised from populations, never from single animals. A kind that has drifted far from its founders has evolved into a new kind; part of a kind splits off when it has changed on its own in one region, on a small island, or by taking to a different body plan. Changes of temperament alone count for less than changes of body or diet. Females that are not choosy may mate with a different but related kind: distinct parents found a named hybrid kind, close sister kinds merge back. When a kind first becomes a swimmer, a flyer or long-necked, the chronicle records it as an adaptation.

On its first run, if the `CLOUDFLARE_API_TOKEN` secret is still set, the workflow carries over the world kept by the older Cloudflare runner (same seed, clock, chronicle and statistics) instead of starting a new one. After that the secret is never used by the island again.

## The original Cloudflare setup

```
GitHub Actions (hourly)                Cloudflare
┌──────────────────────────┐          ┌──────────────────────────────┐
│ runner: load checkpoint  │  D1 API  │ D1 database "genesis"        │
│  → simulate to "now"     │ ───────► │  checkpoints · chronicle ·   │
│  → atomic commit         │          │  statistics · run log        │
└──────────────────────────┘          │            ▲                 │
                                      │            │ read-only       │
Phone / browser  ◄───── HTTPS ──────► │ Pages: 3D app + /api         │
                                      └──────────────────────────────┘
```

- **`packages/engine`** — the simulation. Pure, deterministic TypeScript with no dependency on Node, the browser or Cloudflare. Same snapshot + same tick count = same world.
- **`apps/runner`** — runs the engine in the cloud (or locally) and persists the result. Handles leases, compare-and-swap commits, catch-up, retries, recovery and pruning.
- **`apps/api`** + **`functions/`** — the read-only API behind a passphrase login, served by Cloudflare Pages Functions.
- **`apps/web`** — the Three.js viewer and PWA. It draws persisted state only; it never simulates your world. Creatures move by playing back a recording of the latest cloud run.
- **`migrations/`** — the D1 schema.

The world clock is tied to real time: 6,000 ticks per real hour, which is **ten world years per real day** (`WORLD_YEARS_PER_REAL_DAY` in `apps/runner/src/github.ts`, or set `GENESIS_YEARS_PER_DAY`). Until 22 Dec 2026 it was one year per real day. `clock` in `meta.json` marks where the current pace took over, so earlier dates stand. A run simulates up to "now", so late or skipped runs are made up automatically.

No AI service, model or API is used at runtime.

## Run it locally

```bash
npm ci
npm run verify              # type-check, tests, build

# A private world in a local SQLite file
npm run simulate:local              # first call creates the world
npm run simulate:local -- --ticks 600   # advance one world-hour batch

# The full stack (app + API + local D1)
npm run build
echo "SESSION_SECRET=local-dev-only" > .dev.vars
npx wrangler d1 migrations apply genesis --local
npx wrangler pages dev      # http://localhost:8788
```

Open `/?preview` on any deployment to see a throwaway world generated on the device, with no login and nothing saved.

## Documentation

- [Architecture](docs/ARCHITECTURE.md) — simulation model, data model, security, free-tier budget.
- [Operations](docs/OPERATIONS.md) — monitoring, recovery, backups, secrets.
