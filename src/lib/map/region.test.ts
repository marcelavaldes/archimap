import { describe, expect, test } from 'bun:test';
import { initialArea, zoneInAddress, type MapArea } from './region';

const area = (id: string, holdsCommune = false): MapArea => ({
  id, label: id, communes: 1, bounds: [0, 0, 1, 1], version: '1', holdsCommune,
});
const [loire, limoges, pyrenees] = [area('loire'), area('limoges', true), area('pyrenees')];
const areas = [loire, limoges, pyrenees];

describe('initialArea', () => {
  test('the address wins, even over the commune it links to', () => {
    expect(initialArea(areas, 'pyrenees')).toBe(pyrenees);
  });
  test('a link to a commune opens on the area that holds it', () => {
    expect(initialArea(areas, null)).toBe(limoges);
    expect(initialArea(areas, 'deleted-since')).toBe(limoges);
  });
  test('anything else opens on the first', () => {
    expect(initialArea([loire, pyrenees], 'atlantis')).toBe(loire);
    expect(initialArea([], null)).toBeUndefined();
  });
});

describe('zoneInAddress', () => {
  test('the first area needs no zone, unless someone chose it', () => {
    expect(zoneInAddress(areas, loire, false)).toBeNull();
    expect(zoneInAddress(areas, loire, true)).toBe('loire');
  });
  test('any other is written, so that closing a profile does not lose it', () => {
    expect(zoneInAddress(areas, limoges, false)).toBe('limoges');
  });
});
