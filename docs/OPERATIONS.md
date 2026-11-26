# Operations

## How it is deployed

GENESIS is a **Cloudflare Pages** project (`genesis-world`): the built app in `apps/web/dist` plus the API in `functions/`. It is not a Worker.

- Publishing is done by the GitHub Actions workflow *Verify and deploy*, which runs the checks, applies database migrations and then runs `wrangler pages deploy`. Nothing needs to be built by Cloudflare.
- Do **not** connect this repository to a Worker in the Cloudflare dashboard ("Import a repository", Workers Builds). That flow runs `npx wrangler deploy`, which is the Worker command and fails in this repository by design.
- To publish by hand: `npm run deploy` (needs `CLOUDFLARE_API_TOKEN` and `CLOUDFLARE_ACCOUNT_ID` in the environment).

| Setting | Value |
|---|---|
| Application package | `@genesis/web` in `apps/web` |
| Build command | `npm run build` (from the repository root) |
| Output directory | `apps/web/dist` |
| Deploy command | `npx wrangler pages deploy --project-name genesis-world --branch main` |

## Is the world running?

- **In the app:** Settings → Recent cloud runs, and "Last advanced" under Simulation.
- **On GitHub:** Actions → *Simulate*. Each run's summary shows its status, ticks simulated and missed runs caught up.

Statuses: `committed` (world advanced), `genesis` (world created), `skipped` (already up to date), `busy` (another run was active), `failed` (nothing was changed; the next run retries).

## Run it now

Actions → *Simulate* → **Run workflow**. Safe at any time: it only simulates the world time that is actually due.

## If scheduled runs stop

GitHub can delay or skip scheduled runs, and it disables schedules on a public repository after 60 days without a commit. The world simply catches up when runs resume. To resume: Actions → *Simulate* → **Enable workflow**, then **Run workflow**.

## Secrets

| Where | Name | Purpose |
|---|---|---|
| GitHub → Settings → Secrets → Actions | `CLOUDFLARE_API_TOKEN` | Deploying, and reading/writing the world database. Needs Account → Cloudflare Pages: Edit, D1: Edit, Workers Scripts: Edit |
| Cloudflare Pages project `genesis-world` | `SESSION_SECRET` | Signs login sessions. Generated at setup; rotate it to sign everyone out |

To rotate the Cloudflare token: roll it in the Cloudflare dashboard and update the GitHub secret.

## Forgotten passphrase

The passphrase cannot be recovered. To reset it, delete the login row and claim the world again from the app:

```bash
npx wrangler d1 execute genesis --remote --command "DELETE FROM auth"
```

## Backups

```bash
CLOUDFLARE_API_TOKEN=… CLOUDFLARE_ACCOUNT_ID=cb4ca16c570f7bdd17425530e7f38284 \
D1_DATABASE_ID=bbd7681c-c034-4e29-a598-3ae92ae25416 npm run export -- --out my-backup
```

This writes the live checkpoint, the full chronicle and the statistics history. Cloudflare also keeps 7 days of point-in-time recovery for the database (`wrangler d1 time-travel`), and the database itself retains the last 24 hourly checkpoints plus one per day for 14 days.

Backups are not uploaded as GitHub artifacts on purpose: artifacts of a public repository can be downloaded by other GitHub users.
