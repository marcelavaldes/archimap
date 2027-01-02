/** How one commune's VigiEau history becomes a number of severe days per year. */
import { describe, expect, test } from 'bun:test';
import { severeRestrictionDays, splitCommuneRecords } from '@/lib/admin/ingestion-runners';

type Day = { SUP?: string; SOU?: string; AEP?: string };

/** Every day from 2019 to 2027, with the given ones restricted. */
function record(orders: Record<string, Day> = {}, skip: string[] = []): string {
  const restrictions = [];
  for (let t = Date.UTC(2019, 0, 1); t < Date.UTC(2027, 0, 3); t += 86_400_000) {
    const date = new Date(t).toISOString().slice(0, 10);
    if (!skip.includes(date)) restrictions.push({ AEP: null, SOU: null, SUP: null, ...orders[date], date });
  }
  return JSON.stringify({ commune: { code: '81163', nom: 'Mazamet' }, restrictions });
}

const days = (orders?: Record<string, Day>, skip?: string[]) => severeRestrictionDays(record(orders, skip), 2022, 2026);

describe('severeRestrictionDays', () => {
  test('no order is zero, not missing', () => {
    expect(days()).toBe(0);
  });

  test('counts alerte renforcée and crise, not the milder levels', () => {
    expect(days({
      '2022-07-01': { SUP: 'vigilance' },
      '2022-07-02': { SUP: 'alerte' },
      '2022-07-03': { SUP: 'alerte_renforcee' },
      '2022-07-04': { SUP: 'crise' },
    })).toBe(0.4);
  });

  test('takes the stricter of surface and groundwater, and counts a day once', () => {
    expect(days({
      '2023-08-01': { SUP: 'crise', SOU: 'crise' },
      '2023-08-02': { SOU: 'crise', SUP: 'vigilance' },
    })).toBe(0.4);
  });

  test('ignores tap water, which older years do not record', () => {
    expect(days({ '2025-08-01': { AEP: 'crise' } })).toBe(0);
  });

  test('only the years asked for count, both ends included', () => {
    expect(days({
      '2021-12-31': { SUP: 'crise' },
      '2022-01-01': { SUP: 'crise' },
      '2026-12-31': { SUP: 'crise' },
      '2027-01-01': { SUP: 'crise' },
    })).toBe(0.4);
  });

  test('a history with a hole gives no value', () => {
    expect(days({}, ['2024-02-29'])).toBeNull();
    expect(days({}, ['2022-01-01'])).toBeNull();
  });

  test('an unknown level stops the run instead of passing for no restriction', () => {
    expect(() => days({ '2024-07-01': { SUP: 'rouge' } })).toThrow(/Unknown VigiEau level/);
  });
});

describe('splitCommuneRecords', () => {
  const communes = ['01001', '42218', '81163'].map((code) => JSON.stringify({ commune: { code }, restrictions: [] }));
  const history = Buffer.from(`[${communes.join(',')}]`);

  test.each([1, 3, 7, 10, 11, 64, 10_000])('finds every commune in chunks of %d bytes', async (size) => {
    async function* chunks() {
      for (let i = 0; i < history.length; i += size) yield history.subarray(i, i + size);
    }
    const records: string[] = [];
    for await (const record of splitCommuneRecords(chunks())) records.push(record);
    expect(records).toEqual(['[', `${communes[0]},`, `${communes[1]},`, `${communes[2]}]`]);
  });
});
