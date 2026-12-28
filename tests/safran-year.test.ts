/**
 * Temperature and rainfall must come from a calendar year covered in full. The
 * archive of the year in progress is published too, so twelve rows are not
 * enough: they have to be the twelve months of the year the file is named after.
 *
 * This drives the real runner with the network and the database client stubbed.
 */
import { afterAll, expect, mock, test } from 'bun:test';
import { gzipSync } from 'node:zlib';

// Above EXPECTED_MIN_COMMUNES, or the runner refuses the reference set.
const codes = Array.from({ length: 30_000 }, (_, i) => String(i).padStart(5, '0'));
const upserted: { value: number; source: string }[] = [];

const communes = {
  select: () => communes,
  order: () => communes,
  range: async (from: number, to: number) => ({
    data: codes.slice(from, to + 1).map((code) => ({ code })),
    error: null,
  }),
};
mock.module('@/lib/admin/supabase', () => ({
  createAdminClient: () => ({
    from: (table: string) =>
      table === 'communes'
        ? communes
        : {
            upsert: async (rows: typeof upserted) => {
              upserted.push(...rows);
              return { error: null };
            },
          },
  }),
}));

const MONTHS = ['01', '02', '03', '04', '05', '06', '07', '08', '09', '10', '11', '12'];
const archive = (dates: string[], temp: number) =>
  gzipSync(['LAMBX;LAMBY;DATE;PRETOTM;T', ...dates.map((d) => `600;24010;${d};50.0;${temp}`)].join('\r\n'));

// Neither file holds December: one repeats November, the other has a row of the
// year before.
const files: Record<string, Buffer> = {
  2027: archive([...MONTHS.slice(0, 11).map((m) => `2027${m}`), '202711'], 27),
  2026: archive([...MONTHS.slice(0, 11).map((m) => `2026${m}`), '202512'], 26),
  2025: archive(MONTHS.map((m) => `2025${m}`), 25),
};

const realFetch = globalThis.fetch;
globalThis.fetch = (async (input: string | URL | Request) => {
  const url = String(input);
  const year = /MENS_SIM2_(\d{4})\.csv\.gz$/.exec(url)?.[1];
  if (year) return new Response(new Uint8Array(files[year]));
  if (url.includes('?prefix=')) {
    const keys = Object.keys(files).map((y) => `<Key>data/REF_CC/SIM_MENS/MENS_SIM2_${y}.csv.gz</Key>`);
    return new Response(keys.join(''));
  }
  if (url.includes('coordonnees_grille')) {
    return new Response('LAMBX;LAMBY;LAT_DG;LON_DG\n600;24010;45,5;4,2');
  }
  if (url.startsWith('https://geo.api.gouv.fr/communes')) {
    return Response.json(codes.map((code) => ({ code, centre: { coordinates: [4.2, 45.5] } })));
  }
  throw new Error(`Unexpected request: ${url}`);
}) as typeof fetch;
afterAll(() => {
  globalThis.fetch = realFetch;
});

const { ingestionRunners } = await import('@/lib/admin/ingestion-runners');

test('a year is complete only with its own twelve months', async () => {
  await ingestionRunners.temperature(() => {});
  expect(upserted).toHaveLength(codes.length);
  expect(upserted[0].value).toBe(25);
  expect(upserted[0].source).toContain('(2025)');
});
