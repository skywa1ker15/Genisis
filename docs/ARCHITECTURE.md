# Architecture

## Simulation model (phase 1)

**Time.** One tick is 10 simulated minutes. 144 ticks make a day, 100 days a year, four seasons of 25 days. The clock runs at 600 ticks per real hour.

**Planet.** A 512 × 512 grid generated from a single seed: fractal continents, ridged mountain belts, priority-flood lakes, flow-accumulation rivers, a latitude and altitude temperature gradient, and a climatic rainfall map. The generator uses only integer hashing and basic arithmetic so Node and the browser produce the identical planet; the terrain is therefore never stored or downloaded. Terrain changes made by inhabitants (later phases) are stored as sparse deltas.

**Living fields.** Each land cell carries vegetation biomass, soil quality and soil moisture (one byte each).

- *Climate, hourly:* rainfall (seasonal, reduced in drought), evaporation by temperature, drainage, and a moisture floor near water. Storm systems cross the map and drench what is under them.
- *Wildfire, hourly:* ignites only in hot, dry, well-fuelled cells, spreads to dry neighbours, consumes biomass and leaves ash-enriched soil.
- *Plants, daily:* logistic growth toward a carrying capacity set by moisture, soil, slope and altitude; die-back under drought and hard frost. **Bare ground stays bare** until a living neighbour seeds it — destroyed vegetation never reappears on its own.
- *Soil, daily:* built by plant litter, stripped from bare wet slopes.

Biomes are not stored; they are derived from the current fields, so a forest that burns stops being a forest.

**Determinism.** Fields are bytes updated with stochastic rounding from a serialised PRNG. The in-memory world is exactly what a checkpoint stores, so resuming is indistinguishable from never stopping (tested).

## Life (phase 2)

**Individuals.** Every creature has its own identity, parents, sex, age, energy, water, health, parasite load and a 24-gene genome (one byte per gene; nine are reserved for later phases). Nothing is looked up from a species template: body mass, speed, sensing range, diet, litter size, parental care, preferred temperature, aggression, sociality, lifespan, water economy and caution are all derived from the individual's own genes, and each has a cost — bigger, faster, sharper-sensed bodies burn more energy at rest.

**Energy and water.** Existing costs energy (scaling with mass^0.75), moving costs more, sprinting much more. Plants give energy in proportion to how much an animal can crop, which rises steeply with how lush the sward is; meat gives energy from a kill or a carcass. Water is lost continuously (faster in heat) and regained by drinking at rivers and lakes. An animal at zero energy or water loses health and dies; the cause of every death is recorded.

**Feeding niches.** Small grazers feed on low growth, which thins out under a closed canopy; tall browsers can reach the canopy. Specialists digest their food well, generalists digest both foods poorly but can scavenge.

**Behaviour.** Each creature repeatedly weighs its needs — danger, thirst, hunger, climate discomfort, family, courtship, company — and acts on the most pressing. It flees hunters (earlier if cautious, later if desperate), follows a gradient to fresh water, picks grazing patches that repay the effort, hunts prey small enough for its size and aggression, and prefers the young, weak and old. Hunters learn a *search image*: they look first for the kind of prey they last caught, which shields rare species.

**Reproduction and inheritance.** A well-fed adult female finds a male by sight, or by calls and scent over a longer range. She carries his genes through gestation; each gene of each offspring comes from one parent or the other. Litter size trades off against the reserves each newborn starts with, and devoted parents breed less often. Young follow and are nursed by their mother according to her Care gene. Mutation arrives in phase 3.

**Ecological links.**
- Grazing removes vegetation, so herds change the land and can strip it.
- Predators and scavengers depend on prey and carcasses; removing them lets prey multiply (tested).
- Carcasses and dung enrich soil; plant-eaters carry seeds onto bare ground.
- Parasites spread in crowds and from carrion, and a well-fed body fights them off.
- Territorial hunters stop breeding where too many adults share the ground.

**The founders.** Life is seeded once, onto the existing planet: five simple kinds (a small herd grazer, a cold-country grazer, a large browser, an omnivore and a hunter), each individual varying slightly around its kind. Their names are invented from the world's random stream. What happens to them afterwards is not controlled.

**Replay.** The runner records every creature's position and action every 5 ticks for the last 240 ticks of each run. The app plays this back, so what you watch is what happened.

## Data model (Cloudflare D1)

| Table | Purpose |
|---|---|
| `world_meta` | One row: live version pointer, world clock, run lease |
| `snapshots`, `snapshot_chunks` | Gzipped binary checkpoints, base64 in ≤480 KB chunks, with SHA-256 |
| `events` | The chronicle: every event the engine emitted, with world time, real time and location |
| `stats` | One statistics row per committed run: environment, a census of every species (population, mean genes), and births and deaths by cause since the previous run |
| `replays` | Metadata for the recording of the newest run (its chunks share `snapshot_chunks`) |
| `runs` | Execution log (status, ticks, duration, missed runs) |
| `auth`, `rate_limits` | Observer login and auth rate limiting |

Storing the world as a few compressed chunks instead of one row per cell or creature keeps each hourly run to a few dozen row writes.

## Run safety

1. **Lease** — a run takes a 20-minute lease; a second run exits. A crashed run's lease expires.
2. **Tagged writes** — everything a run writes carries the version it is creating and is invisible to readers until that version is live.
3. **Compare-and-swap** — the version pointer moves only if it still equals the version the run started from and the run still holds the lease.
4. **Orphan cleanup** — rows from runs that never committed are deleted at the start of the next run.
5. **Idempotency** — every statement is safe to repeat, and a run with fewer than 60 ticks due does nothing.
6. **Catch-up** — up to six real hours of world time per run, with a wall-clock budget; longer gaps are made up over several runs.
7. **Recovery** — a checkpoint that fails its integrity check is skipped in favour of the newest intact one, and the chronicle records the restore.
8. **Retention** — the last 24 hourly checkpoints plus one per day for 14 days.

## Security

- The passphrase is stretched on the device (PBKDF2-SHA-256, 310 000 iterations). Only the derived key is sent; the server stores a hash of that key.
- Sessions are HMAC-signed, `HttpOnly; Secure; SameSite=Strict` cookies bound to the current passphrase hash. The signing secret is an encrypted Cloudflare secret.
- All world data requires a session. Auth endpoints are rate-limited per address. State-changing requests must be same-origin JSON.
- There is no public write endpoint for the world: the runner writes to D1 directly with a scoped Cloudflare token held in GitHub Actions secrets.
- Strict Content-Security-Policy and framing headers on every page. No credentials in the repository or in frontend code.
- Action logs are public on a public repository, so the runner prints only run metadata, never world contents.

## Free-tier budget

| Resource | Free limit | Typical use |
|---|---|---|
| GitHub Actions (public repo, standard runners) | free | 24 short runs per day |
| D1 rows written | 100 000 / day | a few hundred / day |
| D1 rows read | 5 000 000 / day | thousands / day |
| D1 database size | 500 MB | about 10 MB of checkpoints plus history |
| Workers requests | 100 000 / day | a few hundred per visit |
| Workers CPU | 10 ms / request | API only looks up rows |
| Pages builds | 500 / month | one per push |

If a D1 daily limit were ever reached, queries fail until midnight UTC; nothing is billed. No paid product is enabled.

## Measured

- World generation: about 0.4 s (512 × 512).
- One hourly batch (600 ticks) with about 5 500 creatures: about 3 s.
- Checkpoint with about 5 500 creatures: about 2 MB raw, under 1 MB compressed; replay about 250 KB compressed.
- In trials on a copy of the live planet, all five founding kinds persisted for the 3.5 world-years simulated, at 5 000 – 6 000 creatures. The live world is not that copy and may go differently.
