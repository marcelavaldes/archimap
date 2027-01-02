# Self-hosting: PostgreSQL + PostgREST, without Supabase or Vercel

ArchiMap used Supabase for one thing: PostgREST, its REST layer over PostgreSQL. It
used none of Supabase's auth, storage, realtime or edge functions, and the browser
never talked to the database. So the app now talks to PostgREST directly
(`src/lib/db/rest.ts`), and any PostgreSQL with PostGIS plus a PostgREST container
replaces the Supabase project.

The same code is meant to keep running against Supabase: if `POSTGREST_URL` is
unset and `NEXT_PUBLIC_SUPABASE_URL` is set, the client goes to `<url>/rest/v1`
with the Supabase keys, which is the endpoint and the headers supabase-js used.
**This path is untested**: no Supabase credentials were available when it was
written. Check it on a Vercel preview before merging to the branch Vercel deploys.
Nothing about the existing Supabase or Vercel projects was changed.

## Quick start with Docker Compose

`compose.yaml` runs the whole stack: PostgreSQL 17 + PostGIS 3.5, a one-shot
migration job, PostgREST v13, and the app built from this repository.

```bash
bash db/generate-selfhost-env.sh     # once: .env with fresh secrets (mode 0600)
docker compose up -d --build         # database, migrations, PostgREST, app

# first time only: geography, then the criteria. pipefail, so a failed download
# fails the command instead of psql reading an empty input and exiting 0.
( set -o pipefail; bun run db/load-geography.ts \
  | docker compose exec -T db psql -U postgres -d archimap -X -q -v ON_ERROR_STOP=1 )
( set -o pipefail; bun run db/load-zones.ts \
  | docker compose exec -T db psql -U postgres -d archimap -X -q -v ON_ERROR_STOP=1 )
set -a; . ./.env; set +a
POSTGREST_URL=http://127.0.0.1:3001 POSTGREST_SERVICE_JWT=$ARCHIMAP_SERVICE_JWT \
  bun run db/ingest.ts --all
```

Then open `http://localhost:3000/map`. The `/admin` password is
`ARCHIMAP_ADMIN_PASSWORD` in `.env`. Ports are `ARCHIMAP_APP_PORT` (3000) and
`ARCHIMAP_POSTGREST_PORT` (3001).

Every variable in `.env` starts with `ARCHIMAP_`. That is deliberate: Compose lets the
shell environment override `.env`, so an unrelated `JWT_SECRET` exported in your shell
would otherwise replace this stack's secret, and every write would fail with
`PGRST301 No suitable key or wrong key type`.

- **Data survives restarts** in the `db-data` volume. `docker compose up` reruns the
  migration job, which skips migrations already applied.
- **Only the app faces users.** The database publishes no port. PostgREST is bound to
  `127.0.0.1:3001` so `db/ingest.ts` can write from the host; remove that mapping if
  ingestion runs elsewhere.
- **Building needs memory.** `next build` needs more than 6 GiB of address space.
  On a small server, build the image elsewhere and pull it.
- **Ingestion runs outside the app** because the runners download national files
  (DVF, ARCEP, INSEE). The admin panel's ingestion page runs the same runners inside
  the app process, which is fine for one criterion at a time on a large machine.
- **One image serves both modes.** The data routes run on the Node runtime and read
  their environment per request, so `ARCHIMAP_FIXTURE=1` or `POSTGREST_URL` is a
  runtime choice: `docker run -e ARCHIMAP_FIXTURE=1 -p 3000:3000 <image>` serves the
  credential-free fixture demo from the same build.

## The pieces

| File | Role |
|---|---|
| `db/bootstrap.sql` | Creates what Supabase provided and the migrations assume: the `extensions` schema and the roles `anon`, `authenticated` (SELECT only), `service_role` (BYPASSRLS) and `authenticator` (PostgREST's login). |
| `db/migrate.sh` | Applies `supabase/migrations/*.sql` in order, each in a transaction, recorded in `public.schema_migrations` so a rerun skips them. |
| `db/load-geography.ts` | Emits SQL that loads all 35,014 communes, 109 départements and 26 regions from Etalab's 2026 contours (100 m), with legal populations from geo.api.gouv.fr. |
| `db/load-zones.ts` | Emits SQL that loads INSEE's 306 employment zones. Run it after `load-geography.ts`, the same way; until then the map offers only areas made of départements or communes. |
| `db/ingest.ts` | Runs the criterion runners from a shell; the same runners as `/admin/ingestion`. |
| `db/mint-service-jwt.sh` | Mints the service-role token from the JWT secret with openssl. |
| `db/generate-selfhost-env.sh` | Writes `.env` for `compose.yaml`, and refuses to overwrite one. |

PostgREST needs `PGRST_DB_URI` (as `authenticator`), `PGRST_DB_SCHEMAS=public`,
`PGRST_DB_ANON_ROLE=anon`, `PGRST_DB_EXTRA_SEARCH_PATH=public,extensions` and
`PGRST_JWT_SECRET`. The app needs `POSTGREST_URL` and `POSTGREST_SERVICE_JWT`, plus
`ADMIN_PASSWORD` and `ADMIN_SESSION_SECRET` as before.

Verified with `compose.yaml` on 2026-12-08: anonymous reads answer 200; an anonymous
INSERT and an anonymous DELETE answer 401; a token signed with the wrong secret answers
401; the migration ledger answers 401 to anonymous callers; a write with the
service-role token succeeds; the database container publishes no port; and `/map`, the
weighted composite and `/api/admin/*` (401 without a session) behave as on Supabase.

## Issue #7 and the live Supabase project

Issue #7 warns that the `internetSpeed` relabel migration, applied to a database that
still holds the old 100 Mbit/s values, shows them as gigabit fibre until a re-ingest
replaces them. A self-hosted database built by these scripts starts with an empty
`criterion_values`, so there are no old values to mislabel. `db/migrate.sh` checks
this: on a fresh database it fails if `internetSpeed` holds any row after the relabel.
The `internetSpeed` runner then writes gigabit values directly.

The issue is still open for the **live Supabase project**, which these scripts do
not touch. Migrating it stays a separate, deliberate step, and issue #7's choice of
remedy applies there.

## What a full ingest loads (2026-12-08)

`db/ingest.ts --all` against a fresh stack:

| Criterion | Result |
|---|---|
| propertyPrice | 28,737 communes |
| localTax | 34,874 |
| medianIncome | 30,794 |
| employmentRate | 34,885 (one run hit a truncated download, `Corrupted zip`; a rerun succeeded) |
| internetSpeed (gigabit) | 34,870 |
| publicTransport | 34,969 |
| culturalVenues | 34,957 |
| crimeRate | 34,920 |
| hospitalAccess | **fails**: its INSEE BPE source returns no facilities, so the runner writes 0 rows. `db/ingest.ts` reports that as a failure. |
| temperature, rainfall | 34,746: mainland France and Corsica (repaired on 2026-12-28, see below) |
| sunshine | 34,928 (repaired on 2026-12-28, see below) |
| hotDays | 34,835 (added on 2026-12-28; takes about 3 minutes). None in Réunion and Mayotte, where June to August is winter |
| stationDistance | 34,386: mainland France (added on 2026-12-28) |

On 2026-12-08 the three climate criteria failed, because Météo-France had moved its files.
The runners read the new address since 2026-12-28. The counts above come from
`scripts/fixture/capture-real.ts`, which runs the same runners without a database; for
the Loire, all three gave exactly the values captured in September.

`hotDays`, `stationDistance` and `waterRestrictions` are created disabled. Ingest them, then enable them.

A criterion without data still appears in the sidebar and renders no colour. Hide it until
its runner works:

```sql
UPDATE criteria SET enabled = false
WHERE NOT EXISTS (SELECT 1 FROM criterion_values v WHERE v.criterion_id = criteria.id);
```

and set `enabled = true` again once a criterion has been ingested.

## Known gaps

- **Search ignores accents only partly.** `search_communes` uses `ILIKE`, so
  "Saint-Etienne" does not find "Saint-Étienne". The behaviour is the same on Supabase.
- **In fixture mode, `/api/search` answers 500.** The route has no fixture path. This
  does not affect the database-backed demo.
