/** How hotDaysAt moves stations to a commune's altitude and averages them. */
import { describe, expect, test } from 'bun:test';
import { hotDaysAt, type SummerStation } from '@/lib/admin/ingestion-runners';

const station = (over: Partial<SummerStation> = {}): SummerStation =>
  ({ lat: 45.5, lon: 4.3, altitude: 400, days25: 60, days30: 30, days35: 6, ...over });
const place = (altitude: number) => ({ lat: 45.5, lon: 4.3, altitude });

describe('hotDaysAt', () => {
  test('at the altitude of the station, it is what the station measured', () => {
    expect(hotDaysAt(place(400), [station()])).toBe(30);
  });

  test('625 m higher is 5 °C cooler: the days that reached 35 °C below', () => {
    expect(hotDaysAt(place(1025), [station()])).toBe(6);
  });

  test('lower is hotter: halfway to 25 °C counts halfway between the two', () => {
    expect(hotDaysAt(place(400 - 312.5), [station()])).toBe(45);
  });

  test('never below zero nor above the length of a summer', () => {
    expect(hotDaysAt(place(3000), [station()])).toBe(0);
    expect(hotDaysAt(place(0), [station({ altitude: 1500, days25: 90, days30: 80 })])).toBe(92);
  });

  test('the nearest station weighs most', () => {
    const near = station({ lat: 45.52, days30: 30 });
    const far = station({ lat: 45.9, days30: 0, days25: 0, days35: 0 });
    expect(hotDaysAt(place(400), [far, near])!).toBeGreaterThan(29);
  });

  test('without a station within 60 km there is no value', () => {
    expect(hotDaysAt(place(400), [station({ lat: 46.2 })])).toBeNull();
    expect(hotDaysAt(place(400), [station({ lon: 5.2 })])).toBeNull();
  });

  test('south of the equator there is no value: June to August is winter there', () => {
    const reunion = { lat: -21.1, lon: 55.5 };
    expect(hotDaysAt({ ...reunion, altitude: 50 }, [station({ ...reunion, days25: 60, days30: 0, days35: 0 })])).toBeNull();
  });
});
