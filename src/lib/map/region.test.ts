import { describe, expect, test } from 'bun:test';
import { initialArea } from './region';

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
