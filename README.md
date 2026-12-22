# GENESIS

A persistent, autonomous artificial world. It lives on GitHub, advances three times a day whether or not anyone is watching, and can be visited from a phone as an installable app.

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

The workflow **Daily island** (`.github/workflows/island.yml`) runs about three times a day, and also on demand. GitHub's own schedule is unreliable on a quiet repository, so each run starts the **Island timer** workflow (`.github/workflows/island-timer.yml`), which waits about 7 hours and then starts the next run. The 20-minute schedule stays as a backup, and a quick `due` job skips it unless 7 hours have passed since the last run:

1. Checks out the `world-data` branch, which holds the whole world as plain files: the checkpoint (`world.gns.gz`, plus `previous.gns.gz` for recovery), the chronicle, statistics, run log and one picture of the island per day.
2. Simulates the world up to "now" — one world year per real day, so each run advances about a third of a year. The day's picture and statistics are updated by each run. Missed days are made up on the next run (up to three days per run).
3. Draws today's top-down picture of the island (terrain, vegetation, water, fires, storms and every creature) as a PNG.
4. Saves everything back to `world-data` as a single commit, so the branch never grows without bound.
5. Builds the static app and publishes it, with the world data, to GitHub Pages.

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
- **Era 3**: the same island, still alive, on a 1024×1024 map where it goes on growing. An era 2 world is carried over with every creature, plant and record and the same clock; nothing restarts.

From era 3 on, geology runs by itself. Sea floor rises along the coasts, rivers build deltas at their mouths, new islets surface offshore (and may later be joined to the island by a land bridge), and strong eruptions can send lava into the sea. Waves wear the newer shores back. New land comes up bare, with thin soil, and is colonised by wind-blown seed and by animals. Growth is about 10,000 cells a world year at first and slows as the sea fills, settling near 70% of the map; it never reaches the edge.

The terrain itself is never stored. Both the runner and the viewer rebuild it from the seed and a short list of landforms (`packages/engine/src/geology.ts`, `relief.ts`), which moves on every fifth world day.

### Evolution

Every birth copies the parents' genes with occasional errors (the rate is itself a gene). Kinds whose populations drift far from their founders evolve into a new kind; a population that drifts on its own in one part of the island splits off. Females that are not choosy may mate with a different but related kind: distinct parents found a named hybrid kind, close sister kinds merge back. Creatures also learn in life (foraging and hunting skill, wariness after escapes, where water was found) and pass some of it to their young.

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

The world clock is tied to real time: 600 ticks per real hour, which is **one world year per real day**. A run simulates up to "now", so late or skipped runs are made up automatically.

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
