# Deployment

## AWS EC2 (switeaz.com)

Since 2026-10-27 `switeaz.com`, `www.`, `app.` and `api.switeaz.com` are served by one **t3.micro** in AWS `ap-south-1` (account `100137600454`): instance `i-0d08c5de5083638bf` (`ai-crm-production`), Elastic IP `35.154.69.204`, security group `ai-crm-sg` (80/443 only, no SSH; shell access is SSM Session Manager). Cloudflare has DNS-only (grey cloud) A records for those four names; the `*.switeaz.com` wildcard still points at the old staging host.

The box has 1 GB of RAM and 2 GB of swap, so nothing is built on it. Images are built elsewhere and pushed to ECR (`crm-api`, also used by the worker, `crm-web`, `crm-marketing`), tagged with the short commit SHA. On the box, `/opt/ai_crm` is a checkout of this repo and the stack is `docker-compose.staging.yml` plus `deploy/ec2/docker-compose.ec2.yml`, which swaps the builds for ECR images, sizes each process for the box and runs Caddy (`deploy/ec2/Caddyfile`) in compose.

The env file is the SecureString SSM parameter `/ai-crm/production/env` (the instance role can read `/ai-crm/*` only). `deploy.sh` writes it to `/opt/ai_crm/.env.production` on every deploy. Back the parameter up before editing it: it holds `PAYROLL_DATA_KEY` and `APP_SECRET`. A deploy without `APP_SECRET` stops at the migration step and leaves the running version up. Mail is `console` until SES is set up for the domain.

Deploys are started by hand; merging to `master` does not deploy. In the Actions tab, open "Deploy (EC2)" and choose Run workflow on `master`, or run `gh workflow run deploy.yml --ref master` (`.github/workflows/deploy.yml`). It runs the CI checks, assumes the `ai-crm-github-actions` role (trusted for this repo's `master` only), builds the three images with the public URLs baked in, pushes them, then runs `deploy/ec2/deploy.sh` on the box over SSM Run Command: fetch the env, pull, migrate, recreate the app services, wait for `/api/v1/health`. Postgres, Redis and Temporal are never recreated. To redeploy a tag that is already in ECR, from a shell on the box:

```bash
cd /opt/ai_crm && git fetch && git checkout --force <sha> && IMAGE_TAG=<short sha> REF=<sha> bash deploy/ec2/deploy.sh
```

Nightly backups land in `/opt/ai_crm-backups` on the same disk; the off-host copy described under Backups is still to do.

## Local deployment over a Cloudflare tunnel

To show the app to someone from this machine, run production builds locally and publish them through `cloudflared`:

```bash
pnpm local:deploy --seed     # first run: also loads the demo tenant
pnpm local:deploy            # later runs; add --skip-build to reuse the last build
node scripts/local-deploy.mjs  # same thing when pnpm isn't on PATH (goes through corepack)
```

Needs Docker Desktop running and `cloudflared` installed. The script creates `.env` and `apps/api/.env` from their examples if missing, starts postgres/redis/temporal, builds shared/api/web, runs migrations, then starts a small router on `:8080` (`/api/*` → API `:4000`, everything else → web `:3000`), the tunnel, the API, the worker and `next start`. Everything sits on one origin, so cookies need no `COOKIE_DOMAIN` and there is no CORS. The web build uses `NEXT_PUBLIC_API_URL=/api/v1`, which the browser resolves against its own origin, so a new tunnel URL doesn't need a rebuild. `PUBLIC_WEB_URL`, `PUBLIC_API_URL` and `WEB_ORIGIN` are set to the tunnel URL when the API starts.

With no token it opens a quick tunnel: a random `*.trycloudflare.com` URL that changes on every run, with no Cloudflare account needed. For a stable hostname, create a tunnel in the Cloudflare dashboard (Zero Trust → Networks → Tunnels), give it a public hostname pointing at `http://localhost:8080`, and run with `CLOUDFLARE_TUNNEL_TOKEN=<token> LOCAL_PUBLIC_URL=https://<hostname>`. Don't put the token in the repo.

The API runs with the dev secrets from `apps/api/.env` (`NODE_ENV=development`). That's fine for a demo but not for real data. Ctrl+C stops the app processes, and `pnpm db:down` stops the containers.

## Staging Host

The staging checkout lives at `/home/deploy/ai_crm` on SSH host `ismail`. The active Caddy configuration is `/etc/caddy/Caddyfile` (not `/home/deploy/Caddyfile`). Current routes are:

- `https://switeaz.com/` to the marketing site (`apps/marketing`) on `127.0.0.1:3200`. `https://www.switeaz.com/` redirects to it.
- `https://app.switeaz.com/` and `https://staging.switeaz.com/` to the CRM web container on `127.0.0.1:3100`.
- `https://api.switeaz.com/` and `https://api-staging.switeaz.com/` to the CRM API on `127.0.0.1:4100`.

The apex used to serve the app. The marketing site redirects every app path (`/q/…`, `/accept-invite`, `/dashboard`, and so on; see `apps/marketing/app-routes.mjs`) to the same path on `PUBLIC_WEB_URL`, so links already sent to customers keep working. Its own links into the app use `PUBLIC_WEB_URL` too. Set `MARKETING_SITE_URL` and, optionally, `MARKETING_CONTACT_EMAIL` in `.env.staging`; the defaults are `https://switeaz.com` and `hello@kerf.ae`. All of these are baked in at build time, so changing one means rebuilding `marketing`. Sessions survive the move between hosts because `COOKIE_DOMAIN` is `.switeaz.com`.

The canonical public web URL is `https://app.switeaz.com/`. Keep `PUBLIC_WEB_URL`, `WEB_ORIGIN`, `NEXT_PUBLIC_API_URL`, and `PUBLIC_API_URL` aligned with the environment being deployed. Do not put credentials in this document or print `.env.staging`.

## Deploy

The following commands run on the staging host. Keep `.env.staging` and its backups untracked; never reset or remove the Postgres volume during a deployment.

1. Confirm the checkout has no tracked local edits, then fast-forward to the merged release:

   ```bash
   cd /home/deploy/ai_crm
   git status --short --branch
   git pull --ff-only origin master
   ```

2. Confirm `.env.staging` has separate database credentials:

   - `DB_ADMIN_USERNAME` and `DB_ADMIN_PASSWORD` identify the existing Postgres owner and are used only for migrations and provisioning.
   - `DB_USERNAME` and `DB_PASSWORD` identify a non-superuser role with `NOBYPASSRLS` used by the API and worker.
   - `PAYROLL_DATA_KEY` is the 32-byte base64 AES key for employee bank details (`openssl rand -base64 32`). The API refuses to boot in production without it, and changing it makes existing encrypted IBANs unreadable, so back it up with `.env.staging`.
   - `APP_SECRET` encrypts saved channel, AI, email and payment credentials (`openssl rand -base64 48`). The API, the worker and migrations refuse to run in production without it. Add it once and back it up: changing it later makes the saved credentials unreadable. Credentials saved before it was set are re-encrypted on the first start.

   For a fresh volume, Compose creates the app role during Postgres initialization. For an existing volume, back up `.env.staging`, set the admin values to the existing database owner and the app values to the restricted role, then recreate only the Postgres container so it receives the new environment and SQL mount:

   ```bash
   docker compose --env-file .env.staging -f docker-compose.staging.yml up -d postgres
   ```

   Provision the app role once, only if it does not already exist:

   ```bash
   docker compose --env-file .env.staging -f docker-compose.staging.yml exec -T postgres \
     sh -c 'psql -v ON_ERROR_STOP=1 -U "$POSTGRES_USER" -d "$POSTGRES_DB" -f /docker-entrypoint-initdb.d/10-create-db-app-role.sql'
   ```

3. Build the release images:

   ```bash
   docker compose --env-file .env.staging -f docker-compose.staging.yml build api worker web marketing
   ```

4. Apply pending migrations with the admin credentials. The API service intentionally removes `DB_ADMIN_*` from its normal runtime environment, so pass them only to this one-off command:

   ```bash
   export DB_ADMIN_USERNAME="$(sed -n 's/^DB_ADMIN_USERNAME=//p' .env.staging | head -n 1)"
   export DB_ADMIN_PASSWORD="$(sed -n 's/^DB_ADMIN_PASSWORD=//p' .env.staging | head -n 1)"
   docker compose --env-file .env.staging -f docker-compose.staging.yml run --rm --no-deps \
     -e DB_ADMIN_USERNAME -e DB_ADMIN_PASSWORD api pnpm migration:run
   unset DB_ADMIN_PASSWORD
   ```

5. Recreate the application services without restarting Postgres, Redis, or Temporal:

   ```bash
   docker compose --env-file .env.staging -f docker-compose.staging.yml \
     up -d --no-deps --force-recreate api worker web marketing
   ```

After the first deploy that includes payroll, follow [PAYROLL_SETUP.md](PAYROLL_SETUP.md) for the remaining one-time steps.

## Platform admins

`/admin/companies` is for the people running Kerf. Sign up for an ordinary account, then make it a platform admin from a shell on the server:

```bash
docker compose --env-file .env.staging -f docker-compose.staging.yml \
  exec api node dist/platform-admin.js add you@example.com
```

On the production box:

```bash
cd /opt/ai_crm && docker compose -p crm --env-file .env.production \
  -f docker-compose.staging.yml -f deploy/ec2/docker-compose.ec2.yml \
  exec api node dist/platform-admin.js add you@example.com
```

`remove <email>` and `list` work the same way, and locally it is `pnpm platform-admin add you@example.com`. It takes effect on the next page load.

## Verify

Check service state and the API's database health:

```bash
docker compose --env-file .env.staging -f docker-compose.staging.yml ps
curl -fsS http://127.0.0.1:4100/api/v1/health
curl -I --max-time 10 https://switeaz.com/
curl -fsS -o /dev/null -w '%{http_code}\n' http://127.0.0.1:3200/
```

An unauthenticated web request may redirect to `/continue`; that is the expected sign-in gate. Confirm the worker logs report its task queues running and review API logs for startup or database-role errors:

```bash
docker compose --env-file .env.staging -f docker-compose.staging.yml logs --tail=50 api worker web
```

The site blocks for the web hosts (DNS is a Cloudflare wildcard, so every subdomain already points here):

```caddy
switeaz.com {
	reverse_proxy 127.0.0.1:3200
}

www.switeaz.com {
	redir https://switeaz.com{uri} permanent
}

app.switeaz.com {
	reverse_proxy 127.0.0.1:3100
}
```

If a Caddy route changes, validate and reload the active config:

```bash
sudo caddy validate --config /etc/caddy/Caddyfile
sudo systemctl reload caddy
```

Do not automatically revert database migrations during an application rollback. If a migration has run, take a database backup and assess its rollback/data implications before changing schema state.
## Backups

The `backup` service in `docker-compose.staging.yml` takes a logical backup of the CRM database every night. It is a `postgres:18-alpine` container (so `pg_dump` matches the server) running `scripts/backup/pg-backup-loop.sh`, and it connects with the existing `DB_ADMIN_*` credentials — nothing new to store.

| Setting (in `.env.staging`) | Default | Meaning |
| --- | --- | --- |
| `BACKUP_DIR` | `../backups` | Host directory the dumps land in. From `/home/deploy/ai_crm` that is `~/backups`, alongside the existing per-sprint `*.sql.gz` files, which pruning never touches. |
| `BACKUP_HOUR_UTC` | `2` | Hour of the daily run, UTC. |
| `BACKUP_RETENTION_DAYS` | `14` | Dumps older than this are deleted — only after a successful run, so a broken backup never removes the good ones. |
| `BACKUP_UID` / `BACKUP_GID` | `1000` | Owner of the files; set to `id -u` / `id -g` of the deploy user. |

Each run writes `<db>_<UTC timestamp>.dump` (`pg_dump -Fc`, checked with `pg_restore --list` before it is kept) and `globals_<timestamp>.sql` (roles, from `pg_dumpall --globals-only`). Files are mode 600. If no dump is younger than a day when the container starts, it takes one immediately. The container turns unhealthy when the newest dump is more than 26 hours old.

Start it once (and after changing its settings):

```bash
mkdir -p ~/backups
docker compose --env-file .env.staging -f docker-compose.staging.yml up -d backup
docker compose --env-file .env.staging -f docker-compose.staging.yml logs --tail=20 backup
```

Take one by hand before a risky deploy or migration:

```bash
docker compose --env-file .env.staging -f docker-compose.staging.yml exec backup \
  sh -c 'pg_dump -Fc -f "/backups/${PGDATABASE}_manual_$(date -u +%Y%m%dT%H%M%SZ).dump" "$PGDATABASE"'
```

### Restore

Test a backup by restoring it into a database that does not exist yet — safe at any time, touches nothing live:

```bash
scripts/backup/restore.sh ~/backups/crm_20261014T020000Z.dump crm_restore_check
# inspect it, then
docker compose --env-file .env.staging -f docker-compose.staging.yml exec -T postgres \
  sh -c 'dropdb -U "$POSTGRES_USER" crm_restore_check'
```

To replace the live database, stop everything that writes to it, restore, then start them again:

```bash
docker compose --env-file .env.staging -f docker-compose.staging.yml stop api worker
scripts/backup/restore.sh ~/backups/<file>.dump "$(sed -n 's/^DB_NAME=//p' .env.staging)" --replace-live
docker compose --env-file .env.staging -f docker-compose.staging.yml up -d api worker
```

The restore keeps owners and grants as dumped, so the app role (`DB_USERNAME`) must exist — it does on the same cluster. On a rebuilt cluster, restore `globals_<timestamp>.sql` first with `psql -U "$POSTGRES_USER" -d postgres -f …` inside the postgres container.

### What this does not cover yet

- **The dumps live on the same host as the database.** Losing the disk loses both. The next step is copying `~/backups` off the host daily (an `rclone`/`aws s3 sync` cron to a bucket with object versioning and its own retention).
- **Recovery point is up to 24 hours.** For point-in-time recovery, add WAL archiving (`archive_mode=on` with `pgBackRest` or `wal-g` to object storage) on top of a periodic base backup. Logical dumps then become the secondary, easy-to-inspect copy.
- **Temporal's own databases (`temporal`, `temporal_visibility`) are not dumped.** Losing them loses in-flight workflow state, not CRM data; automation executions are recorded in the CRM database.

## Temporal version

Staging pins `temporalio/auto-setup` to `TEMPORAL_VERSION` (default `1.29.3`, which is what `latest` resolved to when it was pinned). `auto-setup` migrates Temporal's schema on start and a schema cannot be downgraded, so before deploying a different pin check what is running:

```bash
docker compose --env-file .env.staging -f docker-compose.staging.yml images temporal
docker image inspect --format '{{index .RepoDigests 0}}' "$(docker inspect --format '{{.Image}}' crm_staging_temporal)"
```

If the container was started from `latest` some time ago, compare its digest with the tags on Docker Hub to find the version it really is.

Never set `TEMPORAL_VERSION` lower than the running version. Upgrade one minor version at a time, after a backup. Local development uses the in-memory CLI dev server (`temporalio/temporal:1.9.1`), which has no such constraint.

## Event outbox

CRM domain events and audit rows whose first insert failed are delivered through the `crm_event_outbox` table (migration `1789600000000-CreateCrmEventOutbox`, applied by the normal migration step). The API process drains it; the worker only writes to it. Rows that exhausted `EVENT_OUTBOX_MAX_ATTEMPTS` are kept as `DEAD` with their last error:

```bash
docker compose --env-file .env.staging -f docker-compose.staging.yml exec -T postgres \
  sh -c 'psql -U "$POSTGRES_USER" -d "$POSTGRES_DB" -c "SELECT status, kind, count(*) FROM crm_event_outbox GROUP BY 1, 2"'
```

To retry dead rows after fixing the cause: `UPDATE crm_event_outbox SET status = 'PENDING', attempts = 0, available_at = now() WHERE status = 'DEAD';`.
