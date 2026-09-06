/**
 * PUT /api/admin/criteria/[id] — the higher_is_better flip (GH #5).
 *
 * `score` and `rank_national` are both functions of the criterion's direction,
 * fixed at ingest time. Flipping the flag inverts what every stored number
 * means without changing any of them, so the map keeps rendering — backwards.
 * These exercise the real handler over an in-memory PostgREST stand-in and
 * assert on the rows it leaves behind, not on call spies.
 */
import { beforeEach, describe, expect, test, mock } from 'bun:test';
import { NextRequest } from 'next/server';
import { deriveScoresAndRanks } from '@/lib/admin/scoring';
import { mintToken } from '@/lib/admin/session';
import { interpolateColor } from '@/lib/map/colors';
import type { Criterion } from '@/types/criteria';
import { createFakeSupabase, type FakeDatabase, type Row } from './fake-supabase';

const SECRET = 'f'.repeat(64);
process.env.ADMIN_SESSION_SECRET = SECRET;

let client: ReturnType<typeof createFakeSupabase>;

// Must be registered before the route module is loaded, hence the dynamic
// import below. Both the handler and scoring.ts reach the database only
// through createAdminClient, so one mock covers the whole path.
mock.module('@/lib/admin/supabase', () => ({
  createAdminClient: () => client,
}));

const { PUT } = await import('@/app/api/admin/criteria/[id]/route');
const token = await mintToken(SECRET);

/** Rainfall in mm: 01001 is the driest commune, 01005 the wettest. */
const RAINFALL: { commune_code: string; value: number; source: string | null; source_date: string | null }[] = [
  { commune_code: '01001', value: 500, source: 'meteo', source_date: '2026-01-01' },
  { commune_code: '01002', value: 700, source: 'meteo', source_date: '2026-01-01' },
  { commune_code: '01003', value: 900, source: 'meteo', source_date: '2026-01-01' },
  { commune_code: '01004', value: 1100, source: 'meteo', source_date: '2026-01-01' },
  { commune_code: '01005', value: 1500, source: 'meteo', source_date: '2026-01-01' },
];

function criterionRow(higherIsBetter: boolean): Row {
  return {
    id: 'rainfall',
    name: 'Pluviométrie',
    name_en: 'Rainfall',
    category: 'climate',
    description: 'mm/an',
    unit: 'mm',
    source: 'meteo',
    last_updated: '2026-01-01',
    higher_is_better: higherIsBetter,
    color_scale_low: '#ff0000',
    color_scale_mid: '#ffff00',
    color_scale_high: '#00ff00',
    enabled: true,
    display_order: 1,
    ingestion_type: 'api',
    api_config: null,
  };
}

/**
 * Seed a lower-is-better criterion whose stored scores and ranks are exactly
 * what ingestion would have produced — derived, not hand-written, so the
 * "before" state cannot drift from the real derivation.
 */
function seed(options: { withValues?: boolean; failUpsert?: (call: number) => string | null } = {}) {
  const withValues = options.withValues ?? true;
  const db: FakeDatabase = {
    criteria: [criterionRow(false)],
    criterion_values: withValues
      ? (deriveScoresAndRanks('rainfall', RAINFALL, false) as unknown as Row[]).map((r) => ({ ...r }))
      : [],
  };
  client = createFakeSupabase(db, options.failUpsert);
  return db;
}

/** The full editor form — the admin UI resubmits every field on every save. */
function form(overrides: Row = {}): Row {
  return { ...criterionRow(false), ...overrides };
}

function put(body: Row, id = 'rainfall') {
  const request = new NextRequest(`http://localhost/api/admin/criteria/${id}`, {
    method: 'PUT',
    headers: { cookie: `admin_token=${token}`, 'content-type': 'application/json' },
    body: JSON.stringify(body),
  } as never);
  return PUT(request, { params: Promise.resolve({ id }) });
}

const byCode = (db: FakeDatabase, code: string) =>
  db.criterion_values.find((r) => r.commune_code === code)!;

/** Rebuild the map-side Criterion from the stored row, as the map page does. */
function asCriterion(row: Row): Criterion {
  return {
    id: row.id as string,
    name: row.name as string,
    nameEn: row.name_en as string,
    category: 'climate',
    description: row.description as string,
    unit: row.unit as string,
    source: row.source as string,
    lastUpdated: row.last_updated as string,
    higherIsBetter: row.higher_is_better as boolean,
    colorScale: {
      low: row.color_scale_low as string,
      mid: row.color_scale_mid as string,
      high: row.color_scale_high as string,
    },
  };
}

describe('higher_is_better flip recomputes stored scores and ranks', () => {
  let db: FakeDatabase;

  beforeEach(() => {
    db = seed();
  });

  test('the seeded lower-is-better state is what it claims: the driest commune scores 100 and ranks 1', () => {
    expect(byCode(db, '01001').score).toBe(100);
    expect(byCode(db, '01001').rank_national).toBe(1);
    expect(byCode(db, '01005').score).toBe(0);
    expect(byCode(db, '01005').rank_national).toBe(5);
  });

  test('flipping to higher-is-better re-derives every score and rank under the new direction', async () => {
    const response = await put(form({ higher_is_better: true }));
    expect(response.status).toBe(200);

    const body = await response.json();
    expect(body.higher_is_better).toBe(true);
    expect(body.recompute).toMatchObject({ rows: 5, updated: 5, errors: 0 });

    // The stored numbers must now mean what the new direction says: more rain
    // is "better", so the wettest commune is the good one.
    expect(byCode(db, '01005').score).toBe(100);
    expect(byCode(db, '01005').rank_national).toBe(1);
    expect(byCode(db, '01001').score).toBe(0);
    expect(byCode(db, '01001').rank_national).toBe(5);

    // score and rank agree on which commune is best — they are derived from
    // the same direction, so they cannot point in opposite directions.
    const best = db.criterion_values.reduce((a, b) =>
      (a.score as number) >= (b.score as number) ? a : b
    );
    expect(best.rank_national).toBe(1);

    // The raw value is direction-agnostic and must survive untouched — it is
    // the only thing that makes the flip recoverable at all.
    for (const seeded of RAINFALL) {
      expect(byCode(db, seeded.commune_code).value).toBe(seeded.value);
    }
  });

  test('a commune renders the same colour before and after the flip — the bug this fixes', async () => {
    const before = interpolateColor(byCode(db, '01001').score as number, asCriterion(db.criteria[0]));

    // The un-recomputed state, for contrast: keep the old score, apply the new
    // direction. This is exactly what the handler used to leave behind.
    const stale = interpolateColor(
      byCode(db, '01001').score as number,
      asCriterion({ ...db.criteria[0], higher_is_better: true })
    );

    await put(form({ higher_is_better: true }));
    const after = interpolateColor(byCode(db, '01001').score as number, asCriterion(db.criteria[0]));

    // colorScale is authored in raw-value order, so the driest commune sits at
    // colorScale.low whichever direction the criterion declares. Flipping the
    // flag changes what "good" means, not how much rain fell.
    expect(after).toBe(before);
    expect(after).toBe('#ff0000');
    expect(stale).toBe('#00ff00'); // the driest commune rendered as the wettest
    expect(stale).not.toBe(before);
  });

  test('a form resubmission that leaves the direction alone rewrites nothing', async () => {
    const snapshot = JSON.stringify(db.criterion_values);

    const response = await put(form({ name: 'Pluviométrie annuelle', higher_is_better: false }));
    expect(response.status).toBe(200);

    const body = await response.json();
    expect(body.name).toBe('Pluviométrie annuelle');
    expect(body.recompute).toBeNull();

    expect(client.stats.upsertCalls).toBe(0);
    expect(JSON.stringify(db.criterion_values)).toBe(snapshot);
  });

  test('an edit that omits higher_is_better entirely rewrites nothing', async () => {
    const snapshot = JSON.stringify(db.criterion_values);
    const response = await put({ name: 'Pluie' });

    expect(response.status).toBe(200);
    expect(client.stats.upsertCalls).toBe(0);
    expect(JSON.stringify(db.criterion_values)).toBe(snapshot);
  });

  test('a non-boolean higher_is_better is rejected, not coerced', async () => {
    // "false" is truthy; coercing it would invert every score in the criterion
    // while looking like a correct save.
    const response = await put(form({ higher_is_better: 'false' }));

    expect(response.status).toBe(400);
    expect((await response.json()).error).toMatch(/higher_is_better must be a boolean/);
    expect(client.stats.upsertCalls).toBe(0);
    expect(db.criteria[0].higher_is_better).toBe(false);
  });
});

describe('higher_is_better flip on a criterion with no ingested values', () => {
  test('succeeds, writes no values, and still flips the flag', async () => {
    const db = seed({ withValues: false });

    const response = await put(form({ higher_is_better: true }));
    expect(response.status).toBe(200);

    const body = await response.json();
    expect(body.higher_is_better).toBe(true);
    expect(body.recompute).toMatchObject({ rows: 0, updated: 0, errors: 0 });

    expect(client.stats.upsertCalls).toBe(0);
    expect(db.criterion_values).toHaveLength(0);
    expect(db.criteria[0].higher_is_better).toBe(true);
  });
});

describe('a failed recompute leaves the flip retryable', () => {
  test('the flag is not moved when the values cannot be rewritten', async () => {
    const db = seed({ failUpsert: () => 'connection reset' });

    const response = await put(form({ higher_is_better: true }));
    expect(response.status).toBe(500);
    expect((await response.json()).error).toMatch(/retry the save/);

    // The flag staying put is what makes the retry possible: the handler
    // detects a flip by comparing the body against the stored row, so a
    // half-applied flip would be invisible to the next save.
    expect(db.criteria[0].higher_is_better).toBe(false);
    expect(client.stats.updateCalls).toBe(0);
  });
});
