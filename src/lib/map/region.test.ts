import { describe, expect, test } from 'bun:test';
import { initialArea, zoneInAddress } from './region';

describe('initialArea', () => {
  test('the address wins, even over the commune it links to', () => {
    expect(initialArea('pyrenees', '42218').id).toBe('pyrenees');
  });
  test('a link to a commune opens on the area that holds it', () => {
    expect(initialArea(null, '81163').id).toBe('mazamet');
    expect(initialArea(null, '87085').id).toBe('limoges');
  });
  test('anything else opens on the Loire', () => {
    expect(initialArea(null).id).toBe('loire');
    expect(initialArea('atlantis', '75056').id).toBe('loire');
    expect(initialArea(null, '97411').id).toBe('loire');
  });
});

describe('zoneInAddress', () => {
  const limoges = initialArea(null, '87085');

  test('a commune link that opens on the right area needs no zone', () => {
    expect(zoneInAddress(limoges, false, '87085')).toBeNull();
    expect(zoneInAddress(initialArea(null), false)).toBeNull();
  });
  test('closing the commune, or opening one from elsewhere, keeps the area', () => {
    expect(zoneInAddress(limoges, false)).toBe('limoges');
    expect(zoneInAddress(initialArea(null, '64445'), false, '11069')).toBe('pyrenees');
  });
  test('a chosen area is always written, the default one too', () => {
    expect(zoneInAddress(initialArea(null), true)).toBe('loire');
    expect(zoneInAddress(limoges, true, '87085')).toBe('limoges');
  });
});
