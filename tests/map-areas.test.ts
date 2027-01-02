/** The areas of the map: what may be saved, what a click does, and how the zones are read. */
import { describe, expect, test } from 'bun:test';
import JSZip from 'jszip';
import {
  EMPTY_SELECTION, MAX_COMMUNES, addNeighbours, areaId, parseArea, sizeProblem, toggleCommune,
} from '@/lib/admin/areas';
import { findNeighbours, readComposition, readSheets } from '../db/load-zones';

describe('parseArea', () => {
  test('keeps the codes once each, and trims the name', () => {
    expect(parseArea({ label: ' Limoges ', zones: ['7517', '7507', '7517'], id: 'x', position: 9 })).toEqual({
      ...EMPTY_SELECTION, label: 'Limoges', enabled: true, zones: ['7507', '7517'],
    });
  });
  test('accepts Corsican and overseas codes', () => {
    expect(parseArea({ label: 'a', departements: ['2A', '974'], added_communes: ['2B033', '97411'] })).not.toHaveProperty('error');
  });
  test.each([
    [null], [[]], [{}], [{ label: '  ' }], [{ label: 'x'.repeat(41) }], [{ label: 'a', zones: '7517' }],
    [{ label: 'a', zones: ["7517'"] }], [{ label: 'a', added_communes: [87085] }], [{ label: 'a', enabled: 'yes' }],
  ])('refuses %j', (body) => {
    expect(parseArea(body)).toHaveProperty('error');
  });
});

test('an area that is empty or too large for the map is refused', () => {
  expect(sizeProblem(0)).not.toBeNull();
  expect(sizeProblem(MAX_COMMUNES)).toBeNull();
  expect(sizeProblem(MAX_COMMUNES + 1)).not.toBeNull();
});

test('areaId makes a short name for links, and never the same twice', () => {
  expect(areaId('Pyrénées (est)', [])).toBe('pyrenees-est');
  expect(areaId('Limoges', ['limoges', 'limoges-2'])).toBe('limoges-3');
  expect(areaId('!!!', [])).toBe('zone');
  expect(areaId('a'.repeat(33) + ' bcd', [])).toMatch(/^[a-z0-9][a-z0-9-]{0,39}$/);
});

describe('toggleCommune', () => {
  const s = { ...EMPTY_SELECTION, zones: ['7517'] };
  test('a commune of a zone is left out, then comes back', () => {
    const out = toggleCommune(s, '87085', true);
    expect(out.excluded_communes).toEqual(['87085']);
    expect(toggleCommune(out, '87085', false)).toEqual(s);
  });
  test('a commune from elsewhere is added, then taken back', () => {
    const more = toggleCommune(s, '75056', false);
    expect(more.added_communes).toEqual(['75056']);
    expect(toggleCommune(more, '75056', true)).toEqual(s);
  });
});

test('addNeighbours adds the zones around the chosen ones, once', () => {
  const around = new Map([['1', ['2', '3']], ['2', ['1', '3']], ['3', ['4']]]);
  expect(addNeighbours({ ...EMPTY_SELECTION, zones: ['1', '2'] }, around).zones).toEqual(['1', '2', '3']);
});

describe('db/load-zones.ts', () => {
  test('reads INSEE’s workbook: shared strings, empty cells, accents', async () => {
    const zip = new JSZip();
    zip.file('xl/sharedStrings.xml',
      '<sst><si><t>CODGEO</t></si><si><t>LIBGEO</t></si><si><t>ZE2020</t></si><si><t>LIBZE2020</t></si>' +
      '<si><t>01001</t></si><si><r><t>L&apos;Aber</t></r><r><t>gement</t></r></si><si><t>8405</t></si><si><t>Mâcon &amp; co</t></si></sst>');
    const row = (...cells: (number | null)[]) =>
      `<row r="1">${cells.map((c) => (c === null ? '<c r="A1" s="2"/>' : `<c r="A1" t="s"><v>${c}</v></c>`)).join('')}</row>`;
    zip.file('xl/worksheets/sheet1.xml', `<sheetData>${row(7)}</sheetData>`);
    zip.file('xl/worksheets/sheet2.xml', `<sheetData>${row(1)}${row(0, 1, 2, 3)}${row(4, null, 6, 7)}</sheetData>`);
    const { zoneOf, names } = readComposition(await readSheets(await zip.generateAsync({ type: 'uint8array' })));
    expect([...zoneOf]).toEqual([['01001', '8405']]);
    expect([...names]).toEqual([['8405', 'Mâcon & co']]);
  });
  test('stops when INSEE changes the columns', () => {
    expect(() => readComposition([[['CODGEO', 'ZE2030']]])).toThrow(/Unexpected columns/);
    expect(() => readComposition([[['autre']]])).toThrow(/No sheet/);
  });
  test('two zones touch when their communes share a border point', () => {
    const square = (code: string, x: number) => ({
      properties: { code },
      geometry: { type: 'Polygon', coordinates: [[[x, 0], [x + 1, 0], [x + 1, 1], [x, 1], [x, 0]]] },
    });
    const neighbours = findNeighbours([square('a', 0), square('b', 1), square('c', 5)], new Map([['a', 'A'], ['b', 'B'], ['c', 'C']]));
    expect([...neighbours.get('A')!]).toEqual(['B']);
    expect(neighbours.has('C')).toBe(false);
  });
});
