# Deploying the demo

> **Database-backed, self-hosted:** the app also runs on real data from a self-hosted
> PostgreSQL + PostgREST, without Supabase or Vercel (`compose.yaml`).
> See [SELF_HOSTING.md](./SELF_HOSTING.md). This page describes the credential-free
> **fixture** demo, which still works (`ARCHIMAP_FIXTURE=1`, now a runtime setting of the
> same image).

The public demo runs in **fixture mode**: it serves committed static files and never
contacts Supabase. That is deliberate, and it is what makes it deployable today.

The real pipeline is blocked on tasket `20260826-1606`, which is human-gated — it needs the
Supabase service-role key rotated, migrations applied to the live project, and a full
re-ingest, none of which can be done from this repository. The demo does not wait on any of
that.

## What ships

Committed under `public/fixtures/` (~2.4 MB):

| File | Contents |
|------|----------|
| `geo/communes-42.geojson` | 320 real commune contours for Loire, from `geo.api.gouv.fr` |
| `geo/regions.geojson` | 13 region outlines, for the no-criterion overview |
| `criteria.json` | only the criteria that have real data |
| `scores.json` | real values and **nationally** scaled scores (2nd–98th percentile clip) |
| `communes.json` | name / population / département |
| `manifest.json` | per-criterion source, coverage and resolution — drives the demo banner |

The fixture is committed rather than generated during the build on purpose: a deploy should
not fail because `geo.api.gouv.fr` is having a bad afternoon.

## The one manual step

Set **`ARCHIMAP_FIXTURE=1`** in the Vercel project.

**Scope it to Preview, not Production.** Setting it on Production would put the real
deployment into demo mode, which is exactly the confusion this flag exists to avoid.

    Vercel → Project → Settings → Environment Variables
      Key:          ARCHIMAP_FIXTURE
      Value:        1
      Environments: ☑ Preview   ☐ Production   ☐ Development

Then push the branch; Vercel builds a preview per branch automatically. Redeploy if the
branch was already built before the variable existed — env changes do not retrigger a build.

## Verifying it worked

    curl -s -D - -o /dev/null https://<preview-url>/api/criteria | grep -i x-archimap-fixture

Expect `x-archimap-fixture: 1`. If you get
*"Your project's URL and Key are required to create a Supabase client!"*, the variable is
not set on that environment.

On `/map` the amber **Démo** banner should be visible at the top. If it is missing, either
the app is not in fixture mode or `/fixtures/manifest.json` failed to load. The banner renders only when `/api/criteria` answers with
`X-Archimap-Fixture: 1`; the manifest file alone is not the signal, because it is committed
and therefore served by every deployment, live ones included.

## What a viewer sees, and what they should be told

- **Loire (42) only.** Not a France-wide map. The PRD's MVP scope is all 35,000 communes,
  which the current architecture cannot serve — `/api/geo` assembles GeoJSON in Postgres per
  request and France is ~50 MB. Splitting geometry out to tiles is tasket `20260826-1610`.
- **Real open data, partial coverage.** Only the criteria listed in the banner have data.
  The rest are named as unavailable and are **not** simulated.
- **Scores are scaled nationally, and they are not percentile ranks.** Each criterion maps
  linearly onto 0–100 between the values of the 2nd- and 98th-percentile communes in France,
  with 100 always the favourable end (`scoreFromBounds` in `src/lib/admin/scoring.ts`). A
  score of 30 places a commune 30% of the way from the least to the most favourable end of
  that national range (rounded, and clipped at both ends), not within Loire, and says nothing direct about how many communes rank below it. This matters when reading the map: a département that is
  uniformly middling nationally will look uniformly middling here, and that is correct.
- **Some sources are coarse.** The banner's *Nuances* column is how many distinct values a
  source resolves across the département. Sunshine resolves 5, because it comes from 189
  heliograph stations for all of France (`manifest.json`). Anything under 10 is flagged amber.

## Regenerating the fixture

```bash
bun run scripts/fixture/capture-real.ts --dept 42   # slow: national download, real sources
bun run fixture:build                                # assembles public/fixtures/
```

Change the scope in `src/lib/map/region.ts` — one place, read by the map, the fixture
builder and the fixture server. `build-fixture` prunes geometry for départements the config
no longer lists.

## Not this

Do **not** deploy fixture mode to Production as a way of making the site "look finished".
The banner makes it honest for a viewer who reads it; a production URL serving one
département of partially-covered data under no banner would not be.
