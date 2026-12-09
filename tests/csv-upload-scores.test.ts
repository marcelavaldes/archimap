/**
 * POST /api/admin/data/[criterionId]/upload must derive every stored score
 * from the raw value and the criterion's direction (issue #4).
 *
 * Before the fix, a CSV with a `score` column had that column written as is,
 * so an upload for a lower-is-better criterion could store 100 on its worst
 * commune and break the "100 means good" invariant (src/lib/map/colors.ts).
 * These tests drive the real handler with the database client stubbed.
 */
import { beforeEach, describe, expect, mock, test } from 'bun:test';
import { NextRequest } from 'next/server';

type Row = Record<string, unknown>;
let upserted: Row[] = [];
let storedDirection = false;

const client = {
  from(table: string) {
    if (table === 'criteria') {
      const q = {
        select: () => q,
        eq: () => q,
        single: async () => ({
          data: { id: 'rainfall', higher_is_better: storedDirection, source: 'test' },
          error: null,
        }),
      };
      return q;
    }
    return {
      upsert: async (rows: Row[]) => {
        upserted.push(...rows);
        return { error: null };
      },
    };
  },
};

// Real authentication with a minted token: mocking the auth module would leak
// into the auth tests that share this bun test process.
process.env.ADMIN_SESSION_SECRET = 'c'.repeat(64);
mock.module('@/lib/admin/supabase', () => ({ createAdminClient: () => client }));

const { mintToken } = await import('@/lib/admin/session');
const { POST } = await import('@/app/api/admin/data/[criterionId]/upload/route');
const token = await mintToken(process.env.ADMIN_SESSION_SECRET, Date.now());

function upload(csv: string) {
  const form = new FormData();
  form.set('file', new File([csv], 'data.csv', { type: 'text/csv' }));
  const req = new NextRequest('http://localhost/api/admin/data/rainfall/upload', {
    method: 'POST',
    body: form,
    headers: { authorization: `Bearer ${token}` },
  });
  return POST(req, { params: Promise.resolve({ criterionId: 'rainfall' }) });
}

describe('CSV upload scores (issue #4)', () => {
  beforeEach(() => {
    upserted = [];
    storedDirection = false;
    delete process.env.ARCHIMAP_FIXTURE;
  });

  test('a CSV with a score column is refused and nothing is written', async () => {
    // 01002 is the wettest commune; for a lower-is-better criterion it must
    // not be stored as 100, which is what this file asks for.
    const res = await upload('commune_code,value,score\n01001,500,0\n01002,1500,100\n');
    expect(res.status).toBe(400);
    expect(upserted).toHaveLength(0);
  });

  test('scores are derived from value under the criterion direction', async () => {
    const res = await upload('commune_code,value\n01001,500\n01002,1500\n');
    expect(res.status).toBe(200);
    const byCode = new Map(upserted.map((r) => [r.commune_code, r]));
    expect(byCode.get('01001')?.score).toBe(100);
    expect(byCode.get('01001')?.rank_national).toBe(1);
    expect(byCode.get('01002')?.score).toBe(0);
    expect(byCode.get('01002')?.rank_national).toBe(2);
  });

  test('a stored direction that disagrees with the code is refused (issue #19)', async () => {
    // rainfall is lower-is-better in src/lib/admin/directions.ts; scores derived
    // under a flipped flag would be undone, inverted, by the next ingest.
    storedDirection = true;
    const res = await upload('commune_code,value\n01001,500\n01002,1500\n');
    expect(res.status).toBe(409);
    expect(((await res.json()) as { error: string }).error).toMatch(/but the code says false/);
    expect(upserted).toHaveLength(0);
  });
});
