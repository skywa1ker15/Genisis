# GENESIS

A persistent, autonomous artificial world. It lives in the cloud, advances about once an hour whether or not anyone is watching, and can be visited from a phone as an installable app.

**Live app:** https://genesis-world.pages.dev

## Status

| Phase | Scope | State |
|---|---|---|
| 1 | Infrastructure, living planet (terrain, climate, vegetation, storms, drought, wildfire), cloud runner, login, 3D viewer, PWA shell | Deployed 26 Nov 2026 |
| 2 | Creatures with genomes, energy, water and health; grazing, hunting, scavenging; mating, gestation, parental care and inheritance; parasites, seed dispersal; replay of each run | Deployed 26 Nov 2026 |
| 3 | Genetics, mutation, selection, speciation, extinction | Planned |
| 4 | Memory, learning, social behaviour, construction | Planned |
| 5 | Tools, knowledge, communication, settlements | Planned |
| 6 | Visual development (creature models, animation, shadows, underground view) | Planned |
| 7 | Observer system (daily reports, analytics, notifications) | Planned |
| 8 | Mobile polish and final acceptance | Planned |

## How it works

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
