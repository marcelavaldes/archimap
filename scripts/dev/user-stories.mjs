/**
 * Play the user stories of docs/product/DEMO_STORIES.md against a running app,
 * in a real browser, and save a picture of how each one ends.
 *
 *   bun run test:stories -- --base http://localhost:3000 --out /tmp/stories
 *
 * Flags:
 *   --base <url>       default http://localhost:3000
 *   --out <dir>        default ./.screenshots (gitignored)
 *   --only <id,id>     play these stories only
 *   --weights <list>   the weighting to test, default propertyPrice:5,crimeRate:3
 *
 * Environment, never flags, so that no password sits in argv:
 *   SHOT_USER, SHOT_PASSWORD   HTTP basic auth of a protected deployment
 *   ADMIN_PASSWORD             plays the admin stories; skipped without it
 *
 * A story marked `gap` describes something the app cannot do yet. It is still
 * played: it reports "known gap" while the story cannot be finished, and says so
 * when it can. Anything else that goes wrong, such as a map that never draws,
 * is a failure for every story (exit code 1), so a gap cannot hide a new fault.
 *
 * Every story only reads: the one that saves an area answers the save itself.
 */
import { mkdir } from 'node:fs/promises';
import { FIND_MAP, loadChromium, waitForChoropleth } from './map-harness.mjs';

function arg(name, fallback) {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 && process.argv[i + 1] ? process.argv[i + 1] : fallback;
}

const BASE = arg('base', 'http://localhost:3000').replace(/\/+$/, '');
const OUT = arg('out', '.screenshots');
const ONLY = arg('only', '').split(',').filter(Boolean);
const WEIGHTS = arg('weights', 'propertyPrice:5,crimeRate:3');
const PARALLEL = 4; // each page tiles the communes in software WebGL
const STORY_TIMEOUT = 90_000;

const SAINT_ETIENNE = { code: '42218', name: 'Saint-Étienne' };
// The northern tip of the Loire, beyond the edge of the usual view on a laptop.
const URBISE = { code: '42317', name: 'Urbise' };
const MONTPELLIER = { code: '34172', name: 'Montpellier' };

const parseWeights = (raw) =>
  Object.fromEntries(raw.split(',').map((p) => p.split(':')).map(([id, w]) => [id, Number(w)]));
const weightedUrl = (weights = WEIGHTS) => `${BASE}/map?mode=composite&w=${weights}`;

/** The story cannot be finished: what a known gap is allowed to end with. */
class Unmet extends Error {}

function check(condition, message) {
  if (!condition) throw new Unmet(message);
}

// --- what a person does on the page ----------------------------------------

async function openMap(page, url = `${BASE}/map`, layer = 'regions-fill') {
  await page.goto(url, { waitUntil: 'domcontentloaded' });
  await waitForChoropleth(page, layer, STORY_TIMEOUT);
}

async function pickCriterion(page, category, criterion) {
  const button = page.getByRole('button', { name: criterion });
  if (!(await button.isVisible())) await page.getByRole('button', { name: category }).click();
  await button.click();
  await waitForChoropleth(page, 'communes-fill', STORY_TIMEOUT);
}

/** Viewport position of a point inside a commune drawn by `layer`. */
async function pointOn(page, layer, where) {
  const point = await page.evaluate(
    ([FIND, id, { code, unscored }]) => {
      const map = eval(FIND);
      const box = map.getContainer().getBoundingClientRect();
      // Scan rather than take a centroid: a commune can be concave, and what
      // matters is a pixel where this commune, not a neighbour, is on top.
      for (let y = 4; y < box.height; y += 4) {
        for (let x = 4; x < box.width; x += 4) {
          const f = map.queryRenderedFeatures([x, y], { layers: [id] })[0];
          if (!f) continue;
          const wanted = code ? f.properties.code === code : unscored && f.properties.criterionScore == null;
          if (!wanted) continue;
          const target = document.elementFromPoint(box.left + x, box.top + y);
          if (target !== map.getCanvas()) continue; // a legend is in the way
          return { x: box.left + x, y: box.top + y, code: f.properties.code, name: f.properties.nom };
        }
      }
      return null;
    },
    [FIND_MAP, layer, where]
  );
  check(point, `no visible pixel for ${JSON.stringify(where)} on ${layer}`);
  return point;
}

/** Point at a spot and read what the page now says there. */
async function hoverText(page, point, expected) {
  await page.mouse.move(point.x - 1, point.y);
  await page.mouse.move(point.x, point.y);
  const label = page.locator('.fixed.pointer-events-none').filter({ hasText: expected });
  await label.waitFor().catch(() => {
    throw new Unmet(`pointing at ${point.name} does not say "${expected}"`);
  });
  return (await label.innerText()).replace(/\s+/g, ' ');
}

async function expectProfile(page, name) {
  await page.getByRole('heading', { name, exact: true }).waitFor({ timeout: 25000 }).catch(() => {
    throw new Unmet(`the profile of ${name} is not open`);
  });
  await page.getByRole('heading', { name: 'Détail des critères' }).waitFor({ timeout: 25000 }).catch(() => {
    throw new Unmet(`the profile of ${name} lists no criteria`);
  });
}

async function signIn(page, path = '/admin') {
  await page.goto(`${BASE}${path}`, { waitUntil: 'domcontentloaded' });
  await page.getByLabel('Mot de passe admin').fill(process.env.ADMIN_PASSWORD);
  await page.getByRole('button', { name: 'Connexion' }).click();
}

/** The admin page of the areas, with the Loire open and counted. */
async function openAreaEditor(page) {
  page.setDefaultTimeout(STORY_TIMEOUT); // its map is slow to draw beside other stories
  await signIn(page, '/admin/areas');
  await page.getByRole('button', { name: /^Loire/ }).click();
  await page.getByText(/^320 communes, /).waitFor();
  // The map first moves to the area; a story that moves it must come after.
  await page.waitForFunction(
    (FIND) => { const map = eval(FIND); return map?.getLayer('chosen-line') && map.getZoom() > 7 && !map.isMoving(); },
    FIND_MAP, { timeout: STORY_TIMEOUT }
  );
}

async function showCommunes(page) {
  await page.evaluate((FIND) => eval(FIND).jumpTo({ center: [4.39, 45.44], zoom: 10 }), FIND_MAP);
  await page.getByRole('button', { name: 'Communes', exact: true }).click();
  await page.waitForFunction(
    (FIND) => eval(FIND).queryRenderedFeatures({ layers: ['communes-fill'] }).length > 0, FIND_MAP, { timeout: STORY_TIMEOUT }
  );
}

const sliderValues = (page) =>
  page.getByRole('slider').evaluateAll((all) => all.map((s) => `${s.id.replace('weight-', '')}:${s.value}`).join(','));

/** The weighted score the map painted a commune with. */
const paintedScore = (page, code) =>
  page.evaluate(
    ([FIND, id]) => eval(FIND).getFeatureState({ source: 'composite', id }).composite,
    [FIND_MAP, code]
  );

// --- the stories ------------------------------------------------------------

const STORIES = [
  {
    id: 'first-look',
    title: 'Marcela opens the map for the first time and picks a criterion',
    async play(page) {
      await openMap(page);
      const empty = await page.locator('aside').getByRole('button').count() === 5;
      await pickCriterion(page, 'Coût de la Vie', 'Prix immobilier');
      return empty ? 'the category that opens first is empty and does not say why' : '';
    },
  },
  {
    id: 'cheap-homes',
    title: 'Gui looks for the cheapest homes in the Loire',
    async play(page) {
      await openMap(page);
      await pickCriterion(page, 'Coût de la Vie', 'Prix immobilier');
      const priced = await hoverText(page, await pointOn(page, 'communes-fill', { code: SAINT_ETIENNE.code }), '€/m²');
      const grey = await pointOn(page, 'communes-fill', { unscored: true });
      await hoverText(page, grey, 'pas de donnée');
      // Its profile, opened under another criterion, must not lend that one's value to the price.
      await pickCriterion(page, 'Qualité de Vie', 'Taux de criminalité');
      const same = await pointOn(page, 'communes-fill', { code: grey.code });
      await page.mouse.click(same.x, same.y);
      await expectProfile(page, grey.name);
      await pickCriterion(page, 'Coût de la Vie', 'Prix immobilier');
      const price = page.locator('section').filter({ has: page.getByRole('heading', { name: 'Prix immobilier' }) });
      check((await price.innerText()).includes('Données non disponibles'), `the profile of ${grey.name} gives a price it does not have`);
      return `${priced}; ${grey.name} says it has no price`;
    },
  },
  {
    id: 'our-weighting',
    title: 'They weigh what matters to them and the map recolours',
    async play(page) {
      await openMap(page);
      await page.getByRole('tab', { name: 'Pondéré' }).click();
      const wanted = parseWeights(WEIGHTS);
      for (const [id, weight] of Object.entries(wanted)) {
        const slider = page.locator(`#weight-${id}`);
        check(await slider.count(), `the app offers no slider for ${id}`);
        await slider.fill(String(weight));
      }
      await waitForChoropleth(page, 'composite-fill', STORY_TIMEOUT);
      // Recompute one commune by hand: the colour must be the promised average.
      const { criteria } = await page.evaluate(
        (code) => fetch(`/api/commune/${code}`).then((r) => r.json()), SAINT_ETIENNE.code
      );
      const present = Object.entries(wanted).filter(([id]) => criteria[id]);
      const total = present.reduce((sum, [, w]) => sum + w, 0);
      const expected = present.reduce((sum, [id, w]) => sum + w * criteria[id].score, 0) / total;
      const painted = await paintedScore(page, SAINT_ETIENNE.code);
      check(Math.abs(painted - expected) < 0.01, `painted ${painted}, expected ${expected}`);
      await page.locator(`#weight-${Object.keys(wanted)[0]}`).fill('1');
      await page.waitForTimeout(500);
      const after = await paintedScore(page, SAINT_ETIENNE.code);
      check(after !== painted, 'moving a slider did not change the score');
      return `${SAINT_ETIENNE.name}: ${painted.toFixed(1)}, then ${after.toFixed(1)} with the first weight at 1`;
    },
  },
  {
    id: 'name-a-place',
    title: 'Gui points at a colour to learn which commune it is, and clicks for its profile',
    async play(page) {
      await openMap(page, weightedUrl(), 'composite-fill');
      const point = await pointOn(page, 'composite-fill', { code: SAINT_ETIENNE.code });
      const label = await hoverText(page, point, SAINT_ETIENNE.name);
      check(label.includes('Score pondéré'), 'the label does not give the weighted score');
      // The weights can change without the pointer moving: the label follows the colour.
      await page.locator(`#weight-${Object.keys(parseWeights(WEIGHTS))[0]}`).fill('1');
      const score = Math.round(await paintedScore(page, SAINT_ETIENNE.code));
      await page.locator('.fixed.pointer-events-none').filter({ hasText: `Score pondéré: ${score}/100` })
        .waitFor().catch(() => {
          throw new Unmet(`the label under a still pointer does not follow the weights to ${score}/100`);
        });
      await page.mouse.click(point.x, point.y);
      await expectProfile(page, SAINT_ETIENNE.name);
      return label;
    },
  },
  {
    id: 'share-a-find',
    title: 'Gui shares a find: one link with the weighting, the commune and its profile',
    async play(page, context) {
      await openMap(page, weightedUrl(), 'composite-fill');
      const point = await pointOn(page, 'composite-fill', { code: SAINT_ETIENNE.code });
      await page.mouse.click(point.x, point.y);
      await expectProfile(page, SAINT_ETIENNE.name);
      await page.waitForURL(`**/map/commune/${SAINT_ETIENNE.code}?*w=*`, { timeout: 10000 }).catch(() => {
        throw new Unmet(`the address does not carry the commune: ${page.url()}`);
      });
      const other = await context.newPage();
      await openMap(other, page.url(), 'composite-fill');
      check((await sliderValues(other)) === (await sliderValues(page)), 'the weights differ');
      await expectProfile(other, SAINT_ETIENNE.name);
      await waitForChoropleth(other, 'selected-line', 30000);
      // On screen, not hidden behind its own profile.
      await pointOn(other, 'composite-fill', { code: SAINT_ETIENNE.code });
      await page.getByRole('button', { name: 'Fermer' }).click();
      await page.waitForFunction(() => window.location.pathname === '/map', null, { timeout: 20000 });
      return other;
    },
  },
  {
    id: 'commune-link',
    title: 'Marcela opens a link to one commune, in the Loire or elsewhere',
    async play(page) {
      await page.goto(`${BASE}/map/commune/99999`, { waitUntil: 'domcontentloaded' });
      await page.getByRole('heading', { name: 'Commune introuvable' }).waitFor({ timeout: 25000 }).catch(() => {
        throw new Unmet('a code that does not exist is not reported as such');
      });
      for (const { code, name } of [MONTPELLIER, SAINT_ETIENNE]) {
        await page.goto(`${BASE}/map/commune/${code}`, { waitUntil: 'domcontentloaded' });
        await expectProfile(page, name);
        await waitForChoropleth(page, 'selected-line', STORY_TIMEOUT);
      }
      return `${MONTPELLIER.name} and ${SAINT_ETIENNE.name} open outlined; an unknown code says so`;
    },
  },
  {
    id: 'edge-link',
    title: 'A weighted link to the edge of the Loire opens with the commune on a laptop screen',
    context: { viewport: { width: 1366, height: 680 } },
    async play(page) {
      await openMap(page, `${BASE}/map/commune/${URBISE.code}?mode=composite&w=${WEIGHTS}`, 'composite-fill');
      await expectProfile(page, URBISE.name);
      await waitForChoropleth(page, 'selected-line', STORY_TIMEOUT);
      await page.waitForFunction(
        ([FIND]) => !eval(FIND).isMoving(), [FIND_MAP], { timeout: STORY_TIMEOUT }
      );
      await pointOn(page, 'composite-fill', { code: URBISE.code });
    },
  },
  {
    id: 'broken-profile',
    title: 'A profile that cannot be fetched is not reported as a commune that does not exist',
    async play(page) {
      for (const answer of [(r) => r.fulfill({ status: 500, json: { error: 'down' } }), (r) => r.abort()]) {
        await page.unroute('**/api/commune/*');
        await page.route('**/api/commune/*', answer);
        await page.goto(`${BASE}/map/commune/${SAINT_ETIENNE.code}`, { waitUntil: 'domcontentloaded' });
        await page.getByRole('heading', { name: 'Profil indisponible' }).waitFor({ timeout: 25000 }).catch(() => {
          throw new Unmet('a failed request is not reported as such');
        });
      }
    },
  },
  {
    id: 'search',
    title: "Marcela types a town's name to see how it scores",
    gap: 'the search box is a placeholder',
    async play(page) {
      await openMap(page);
      const box = page.getByRole('textbox', { name: /recherche/i });
      check(await box.count(), 'there is no search box to type in');
      await box.fill('saint etienne');
      await page.getByRole('option', { name: SAINT_ETIENNE.name }).first().click();
      await expectProfile(page, SAINT_ETIENNE.name);
    },
  },
  {
    id: 'phone',
    title: 'Marcela opens the link on her phone',
    gap: 'the side panel covers most of a small screen',
    context: { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true },
    async play(page) {
      await openMap(page, weightedUrl(), 'composite-fill');
      const width = await page.locator('.maplibregl-map').evaluate((el) => el.clientWidth);
      check(width >= 300, `the map is ${width} pixels wide on a 390-pixel screen`);
    },
  },
  {
    id: 'beyond-the-loire',
    title: 'They switch to another area, and share it',
    async play(page, context) {
      await openMap(page, weightedUrl(), 'composite-fill');
      const drawn = (on) => on.evaluate(
        ([FIND]) => [...new Set(eval(FIND).querySourceFeatures('composite').map((f) => f.properties.code_departement))],
        [FIND_MAP]
      );
      const town = { Mazamet: ['81', '81163'], Limoges: ['87', '87085'], Pyrénées: ['65', '65440'] };
      for (const [label, [departement, code]] of Object.entries(town)) {
        const button = page.getByRole('button', { name: label, exact: true });
        check(await button.count(), `there is no way to look at ${label}`);
        await button.click();
        await page.waitForFunction(
          ([FIND, d]) => {
            const map = eval(FIND);
            return map.getSource('composite') && !map.isMoving()
              && map.querySourceFeatures('composite').some((f) => f.properties.code_departement === d);
          }, [FIND_MAP, departement], { timeout: STORY_TIMEOUT }
        );
        await waitForChoropleth(page, 'composite-fill', STORY_TIMEOUT);
        check(!(await drawn(page)).includes('42'), `the Loire is still drawn under ${label}`);
        await pointOn(page, 'composite-fill', { code });
        check((await paintedScore(page, code)) > 0, `${code} has no weighted score`);
      }
      check((await drawn(page)).includes('64') && !(await page.evaluate(
        ([FIND, bayonne]) => eval(FIND).querySourceFeatures('composite').some((f) => f.properties.code === bayonne),
        [FIND_MAP, '64102']
      )), 'Pyrénées should have its west without the coast');
      const other = await context.newPage();
      await openMap(other, page.url(), 'composite-fill');
      check((await drawn(other)).includes('65'), 'the link does not open on the same area');
      return other;
    },
  },
  {
    id: 'climate',
    title: 'Marcela looks for sunshine and little rain',
    async play(page) {
      await openMap(page);
      const climate = page.getByRole('button', { name: /ensoleillement|pluviom|précipitations/i });
      check(await climate.count(), 'the climate category is empty');
      await climate.first().click();
      await waitForChoropleth(page, 'communes-fill', STORY_TIMEOUT);
    },
  },
  {
    id: 'sample-data-area',
    title: 'A link to another area is opened on the offline sample data',
    async play(page) {
      const { headers } = await page.request.get(`${BASE}/api/criteria`).then((r) => ({ headers: r.headers() }));
      if (headers['x-archimap-fixture'] !== '1') return 'nothing to see: this server has a database';
      await openMap(page, `${weightedUrl()}&zone=pyrenees`, 'composite-fill');
      check((await paintedScore(page, SAINT_ETIENNE.code)) > 0, 'the map is empty, with no button to leave the area');
    },
  },
  {
    id: 'compare',
    title: 'They compare two finalists side by side',
    gap: 'nothing is built for it',
    async play(page) {
      await openMap(page, weightedUrl(), 'composite-fill');
      check(await page.getByRole('button', { name: /comparer/i }).count(), 'there is no way to compare');
    },
  },
  {
    id: 'leave-out-villages',
    title: 'They leave out communes under 2,000 inhabitants',
    gap: 'the map has no population filter',
    async play(page) {
      await openMap(page, weightedUrl(), 'composite-fill');
      check(await page.getByLabel(/population|habitants/i).count(), 'there is no population filter');
    },
  },
  {
    id: 'admin-look',
    title: 'Gui signs in to the admin page and checks the data, changing nothing',
    needs: 'ADMIN_PASSWORD',
    async play(page) {
      await signIn(page);
      await page.getByRole('heading', { name: 'Couverture par critère' }).waitFor({ timeout: 20000 });
      return (await page.locator('main').last().innerText()).replace(/\s+/g, ' ').slice(0, 160);
    },
  },
  {
    id: 'admin-areas-save',
    title: 'Gui keeps typing while an area is being saved, and keeps what was typed',
    needs: 'ADMIN_PASSWORD',
    async play(page) {
      await openAreaEditor(page);
      // The save is answered here, late, so that nothing is written.
      await page.route('**/api/admin/areas/loire', async (route) => {
        await new Promise((r) => setTimeout(r, 1500));
        const areas = await (await page.request.get(`${BASE}/api/admin/areas`)).json();
        await route.fulfill({ json: { ...areas.find((a) => a.id === 'loire'), ...route.request().postDataJSON() } });
      });
      const name = page.getByLabel('Nom sur le bouton');
      await name.fill('Loire 1');
      await page.getByRole('button', { name: 'Enregistrer' }).click();
      const isListed = page.waitForResponse((r) => r.url().endsWith('/api/admin/areas'), { timeout: STORY_TIMEOUT });
      await name.fill('Loire 2');
      await isListed;
      await page.waitForTimeout(1000); // the page reads the list, then shows it
      check((await name.inputValue()) === 'Loire 2', `the name went back to "${await name.inputValue()}"`);
      await page.locator('button:enabled', { hasText: 'Enregistrer' }).waitFor().catch(() => {
        throw new Unmet('what was typed cannot be saved');
      });
    },
  },
  {
    id: 'admin-areas-click',
    title: 'Gui clicks a commune before the area is counted again, and it is not taken the wrong way',
    needs: 'ADMIN_PASSWORD',
    async play(page) {
      await openAreaEditor(page);
      await showCommunes(page);
      const point = await pointOn(page, 'communes-fill', { code: SAINT_ETIENNE.code });
      // Once the département is taken out, the area no longer holds the commune:
      // leaving it out is the opposite of what the click asks for.
      await page.evaluate(async ({ x, y }) => {
        document.querySelector('[aria-label="Retirer Loire"]').click();
        await new Promise((r) => setTimeout(r, 50)); // as fast as a hand gets, and before the count starts
        const canvas = document.elementFromPoint(x, y);
        for (const type of ['mousedown', 'mouseup', 'click']) {
          canvas.dispatchEvent(new MouseEvent(type, { clientX: x, clientY: y, bubbles: true, button: 0 }));
        }
      }, point);
      await page.waitForTimeout(1500);
      check((await page.getByText('Communes retirées').count()) === 0, 'the click left out a commune the area does not hold');
    },
  },
  {
    id: 'admin-areas-pan',
    title: 'Gui moves the map before the outlines have come, and gets those of the new view',
    needs: 'ADMIN_PASSWORD',
    async play(page) {
      const views = { paris: [2.35, 48.85], limoges: [1.26, 45.83] };
      await openAreaEditor(page);
      await showCommunes(page);
      // Paris is answered only once Limoges, asked for after it, has been.
      const answered = { limoges: Promise.withResolvers(), paris: Promise.withResolvers() };
      await page.route('**/api/geo/communes?bbox=*', async (route) => {
        const [west, , east] = new URL(route.request().url()).searchParams.get('bbox').split(',').map(Number);
        const view = Object.keys(views).find((v) => west < views[v][0] && views[v][0] < east);
        const response = await route.fetch();
        if (view === 'paris') {
          await answered.limoges.promise;
          await new Promise((r) => setTimeout(r, 1000));
        }
        await route.fulfill({ response }).catch(() => {}); // a page may drop a request it no longer needs
        answered[view]?.resolve();
      });
      await page.evaluate(([FIND, centers]) => {
        for (const center of centers) eval(FIND).jumpTo({ center, zoom: 10 });
      }, [FIND_MAP, [views.paris, views.limoges]]);
      await answered.paris.promise;
      await page.waitForTimeout(1000); // the page reads it, then MapLibre cuts it into tiles
      await page.waitForFunction((FIND) => eval(FIND).loaded(), FIND_MAP, { timeout: STORY_TIMEOUT });
      const shown = await page.evaluate(
        (FIND) => eval(FIND).querySourceFeatures('communes').map((f) => f.properties.code), FIND_MAP
      );
      check(shown.includes('87085'), 'the outlines shown are not those of the view');
    },
  },
];

// --- the run ----------------------------------------------------------------

const chromium = await loadChromium();
await mkdir(OUT, { recursive: true });
const browser = await chromium.launch();
const httpCredentials = process.env.SHOT_USER
  ? { username: process.env.SHOT_USER, password: process.env.SHOT_PASSWORD ?? '' }
  : undefined;

async function run(story) {
  if (story.needs && !process.env[story.needs]) return { story, status: 'skipped', detail: `${story.needs} is not set` };
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, httpCredentials, ...story.context });
  context.setDefaultTimeout(20000);
  const page = await context.newPage();
  const crashes = [];
  context.on('weberror', (e) => crashes.push(e.error().message));
  let picture = page;
  const started = Date.now();
  try {
    let detail = await story.play(page, context);
    if (detail?.screenshot) { picture = detail; detail = ''; } // the story ended in another window
    if (crashes.length) throw new Error();
    return { story, status: story.gap ? 'NOW WORKS' : 'pass', detail };
  } catch (e) {
    // Before the gap: a crash may be the very reason the story could not be finished.
    if (crashes.length) return { story, status: 'FAIL', detail: `the page crashed: ${crashes[0]}` };
    return { story, status: story.gap && e instanceof Unmet ? 'known gap' : 'FAIL', detail: e.message.split('\n')[0] };
  } finally {
    await picture.screenshot({ path: `${OUT}/${story.id}.png` }).catch(() => {});
    await context.close();
    story.seconds = ((Date.now() - started) / 1000).toFixed(0);
  }
}

const queue = STORIES.filter((s) => ONLY.length === 0 || ONLY.includes(s.id));
const results = [];
await Promise.all(Array.from({ length: PARALLEL }, async () => {
  for (let story = queue.shift(); story; story = queue.shift()) results.push(await run(story));
}));
await browser.close();

for (const { story, status, detail } of STORIES.flatMap((s) => results.filter((r) => r.story === s))) {
  console.log(`${status.padEnd(10)} ${story.id.padEnd(19)} ${String(story.seconds ?? '-').padStart(3)}s  ${detail || story.title}`);
}
console.log(`\nweighting ${WEIGHTS} · pictures in ${OUT}`);
process.exit(results.some((r) => r.status === 'FAIL') ? 1 : 0);
