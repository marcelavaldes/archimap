/**
 * A criterion's direction lives in src/lib/admin/directions.ts and is fixed once
 * the criterion exists (decision of 2026-12-09; issues #5 and #19).
 *
 * - The table agrees with the seed migration, so a fresh database starts in
 *   agreement with the code, and it covers exactly the criteria with a runner.
 * - PUT /api/admin/criteria/[id] refuses a changed direction and accepts the
 *   unchanged value the editor resubmits on every save.
 * - directionMismatch stops an ingestion when the stored flag disagrees.
 */
import { beforeEach, describe, expect, mock, test } from 'bun:test';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { NextRequest } from 'next/server';
import { CRITERION_DIRECTIONS, directionMismatch } from '@/lib/admin/directions';

const MIGRATIONS = join(import.meta.dir, '..', 'supabase', 'migrations');

/** Migrations that insert criteria. They set a direction, they do not change one. */
const CREATE_CRITERIA = [
  '20260226000100_seed_criteria.sql',
  '20261228170000_add_station_distance_and_hot_days.sql',
  '20270102140000_add_water_restrictions.sql',
];

describe('the direction table', () => {
  test('agrees with the migrations that create criteria, for every criterion', () => {
    const seed = CREATE_CRITERIA.map((f) => readFileSync(join(MIGRATIONS, f), 'utf8')).join('\n');
    // Each seeded row: ('id', ... 'YYYY-MM-DD', <higher_is_better>, '#color', ...
    const seeded = new Map<string, boolean>();
    for (const m of seed.matchAll(/\(\s*'([A-Za-z]+)'[\s\S]*?'\d{4}-\d{2}-\d{2}',\s*(true|false),\s*'#/g)) {
      seeded.set(m[1], m[2] === 'true');
    }
    expect(Object.fromEntries(seeded)).toEqual({ ...CRITERION_DIRECTIONS });
  });

  test('no later migration changes a direction without the table knowing', () => {
    // A migration that changes a direction is listed here once directions.ts
    // has been updated with it (the procedure in src/lib/admin/directions.ts).
    // The seed check above then stops being the whole truth, so update it too.
    const KNOWN_DIRECTION_MIGRATIONS: string[] = [];
    const later = readdirSync(MIGRATIONS)
      .filter((f) => f > '20260226000100_seed_criteria.sql' && f.endsWith('.sql'))
      .filter((f) => /higher_is_better/.test(readFileSync(join(MIGRATIONS, f), 'utf8')))
      .filter((f) => !KNOWN_DIRECTION_MIGRATIONS.includes(f) && !CREATE_CRITERIA.includes(f));
    expect(later).toEqual([]);
  });

  test('covers exactly the criteria that have a runner', async () => {
    const { ingestionRunners } = await import('@/lib/admin/ingestion-runners');
    expect(Object.keys(CRITERION_DIRECTIONS).sort()).toEqual(Object.keys(ingestionRunners).sort());
  });
});

describe('directionMismatch', () => {
  test('agreement and criteria without a runner pass', () => {
    expect(directionMismatch('rainfall', false)).toBeNull();
    expect(directionMismatch('myCsvCriterion', true)).toBeNull();
  });

  test('a flipped stored flag stops the ingestion, naming both values', () => {
    expect(directionMismatch('rainfall', true)).toMatch(/is true for "rainfall" but the code says false/);
  });
});

// ── PUT /api/admin/criteria/[id] ────────────────────────────────────────────
let stored = { id: 'rainfall', higher_is_better: false };
let updates: Record<string, unknown>[] = [];
let readError: { code?: string; message: string } | null = null;
let inserted: Record<string, unknown>[] = [];
const client = {
  from: () => {
    let pending: Record<string, unknown> | null = null;
    const q = {
      select: () => q,
      eq: () => q,
      update: (data: Record<string, unknown>) => {
        pending = data;
        return q;
      },
      insert: (data: Record<string, unknown>) => {
        inserted.push(data);
        return { select: () => ({ single: async () => ({ data, error: null }) }) };
      },
      single: async () => {
        if (pending) {
          updates.push(pending);
          return { data: { ...stored, ...pending }, error: null };
        }
        if (readError) return { data: null, error: readError };
        return { data: stored, error: null };
      },
    };
    return q;
  },
};

// Real authentication with a minted token: mocking the auth module would leak
// into the auth tests that share this bun test process.
process.env.ADMIN_SESSION_SECRET = 'd'.repeat(64);
mock.module('@/lib/admin/supabase', () => ({ createAdminClient: () => client }));
const { mintToken } = await import('@/lib/admin/session');
const { PUT } = await import('@/app/api/admin/criteria/[id]/route');
const { POST } = await import('@/app/api/admin/criteria/route');
const token = await mintToken(process.env.ADMIN_SESSION_SECRET, Date.now());

function put(body: unknown) {
  const req = new NextRequest('http://localhost/api/admin/criteria/rainfall', {
    method: 'PUT',
    body: JSON.stringify(body),
    headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
  });
  return PUT(req, { params: Promise.resolve({ id: 'rainfall' }) });
}

describe('PUT /api/admin/criteria/[id] and the direction', () => {
  beforeEach(() => {
    stored = { id: 'rainfall', higher_is_better: false };
    updates = [];
    readError = null;
    delete process.env.ARCHIMAP_FIXTURE;
  });

  test('a changed direction is refused and nothing is written', async () => {
    const res = await put({ name: 'Pluie', higher_is_better: true });
    expect(res.status).toBe(409);
    expect(updates).toHaveLength(0);
  });

  test('the unchanged direction the form resubmits is accepted, and not written', async () => {
    const res = await put({ name: 'Pluie', higher_is_better: false });
    expect(res.status).toBe(200);
    expect(updates).toEqual([{ name: 'Pluie' }]);
  });

  test('a non-boolean direction is refused', async () => {
    const res = await put({ higher_is_better: 'true' });
    expect(res.status).toBe(400);
    expect(((await res.json()) as { error: string }).error).toMatch(/must be a boolean/);
  });

  test('a failed read of the stored direction is a 500, not "not found"', async () => {
    readError = { code: '08006', message: 'connection failure' };
    const res = await put({ name: 'Pluie', higher_is_better: false });
    expect(res.status).toBe(500);
    expect(((await res.json()) as { error: string }).error).toMatch(/connection failure/);
    expect(updates).toHaveLength(0);
  });

  test('a missing criterion is still a 404', async () => {
    readError = { code: 'PGRST116', message: 'JSON object requested, multiple (or no) rows returned' };
    const res = await put({ name: 'Pluie', higher_is_better: false });
    expect(res.status).toBe(404);
  });
});

// ── POST /api/admin/criteria ────────────────────────────────────────────────
function create(body: unknown) {
  const req = new NextRequest('http://localhost/api/admin/criteria', {
    method: 'POST',
    body: JSON.stringify(body),
    headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
  });
  return POST(req);
}

describe('POST /api/admin/criteria and the direction', () => {
  beforeEach(() => {
    inserted = [];
    delete process.env.ARCHIMAP_FIXTURE;
  });

  test('a criterion with a runner cannot be created with the other direction', async () => {
    const res = await create({ id: 'rainfall', name: 'Pluie', higher_is_better: true });
    expect(res.status).toBe(409);
    expect(inserted).toHaveLength(0);
  });

  test('a criterion with a runner created without a direction takes the code one', async () => {
    const res = await create({ id: 'rainfall', name: 'Pluie' });
    expect(res.status).toBe(201);
    expect(inserted[0]?.higher_is_better).toBe(false);
  });

  test('a criterion without a runner keeps the direction it is created with', async () => {
    const res = await create({ id: 'myCsvCriterion', name: 'CSV', higher_is_better: false });
    expect(res.status).toBe(201);
    expect(inserted[0]?.higher_is_better).toBe(false);
  });

  test('a non-boolean direction is refused', async () => {
    const res = await create({ id: 'myCsvCriterion', name: 'CSV', higher_is_better: 'false' });
    expect(res.status).toBe(400);
    expect(inserted).toHaveLength(0);
  });
});
