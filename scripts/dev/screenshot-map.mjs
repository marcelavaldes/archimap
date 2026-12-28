/**
 * Screenshot /map without credentials.
 *
 * Why this exists: the repo ships no .env, so every data route 500s and the map
 * renders an empty shell. That made the map effectively unobservable, and its
 * behaviour got reasoned about from source instead of looked at. Combined with
 * ARCHIMAP_FIXTURE=1 (see src/lib/fixture/), this gives a repeatable way to put
 * a real picture of the running app in front of a human or an agent.
 *
 *   bun run fixture:build                 # once — downloads real geometry
 *   ARCHIMAP_FIXTURE=1 bun run dev        # or put it in .env.local
 *   node scripts/dev/screenshot-map.mjs --out /tmp/shots
 *
 * Flags:
 *   --base <url>     default http://localhost:3000
 *   --out <dir>      default ./.screenshots (gitignored)
 *   --scenario <id>  single | composite | all   (default all)
 *
 * Behind HTTP basic auth (a protected demo deployment), set SHOT_USER and
 * SHOT_PASSWORD in the environment. They are read from the environment rather
 * than flags so the password never sits in argv, where `ps` shows it.
 *
 * IMPORTANT — waiting. MapLibre tiles ~25 MB of commune GeoJSON in a worker,
 * which under software WebGL takes ~15 s on a modest box. A fixed sleep will
 * photograph an empty map and invite the conclusion that the choropleth is
 * broken; it is not. waitForChoropleth() below polls the live map object for
 * actually-rendered features instead of guessing, so a slow machine produces a
 * late screenshot rather than a wrong one.
 */
import { mkdir } from 'node:fs/promises';
import { loadChromium, waitForChoropleth } from './map-harness.mjs';

function arg(name, fallback) {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 && process.argv[i + 1] ? process.argv[i + 1] : fallback;
}

const BASE = arg('base', 'http://localhost:3000');
const OUT = arg('out', '.screenshots');
const SCENARIO = arg('scenario', 'all');

const chromium = await loadChromium();
await mkdir(OUT, { recursive: true });

const browser = await chromium.launch();
const httpCredentials = process.env.SHOT_USER
  ? { username: process.env.SHOT_USER, password: process.env.SHOT_PASSWORD ?? '' }
  : undefined;
const page = await browser.newPage({ viewport: { width: 1440, height: 900 }, httpCredentials });
const noise = /WebGL|GroupMarker|DevTools|HMR|Fast Refresh|SwiftShader/;
page.on('console', (m) => {
  if (m.type() === 'error' && !noise.test(m.text())) console.log('  [console.error]', m.text());
});
page.on('pageerror', (e) => console.log('  [pageerror]', e.message));

async function shot(name) {
  await page.screenshot({ path: `${OUT}/${name}.png` });
  console.log(`  saved ${OUT}/${name}.png`);
}

if (SCENARIO === 'single' || SCENARIO === 'all') {
  console.log('single-criterion mode');
  await page.goto(`${BASE}/map`, { waitUntil: 'networkidle', timeout: 120000 });
  await waitForChoropleth(page, 'regions-fill');
  await shot('single-00-regions');

  await page.getByRole('button', { name: 'Température moyenne' }).click();
  const t = await waitForChoropleth(page, 'communes-fill');
  console.log(`  temperature: ${t.rendered} features in ${t.waitedMs}ms`);
  await shot('single-01-temperature');
}

if (SCENARIO === 'composite' || SCENARIO === 'all') {
  console.log('weighted composite mode');
  // Deep-link straight into a weighting to prove URL round-tripping works.
  await page.goto(`${BASE}/map?mode=composite&w=temperature:5,employmentRate:1`, {
    waitUntil: 'networkidle',
    timeout: 120000,
  });
  const c = await waitForChoropleth(page, 'composite-fill');
  console.log(`  climate-heavy: ${c.rendered} features in ${c.waitedMs}ms`);
  await shot('composite-01-climate-heavy');

  // Invert the weighting via the sliders and confirm the map recolours.
  // Categories render expanded, so the sliders are already reachable — do not
  // click the category headers, which would collapse them.
  await page.getByLabel('Poids de Température moyenne').fill('1');
  await page.getByLabel("Poids de Taux d'emploi").fill('5');
  await page.waitForTimeout(3000);
  await shot('composite-02-employment-heavy');
  console.log('  url after slider drag:', page.url());

  // Weight every rendered slider equally — the "balanced" view, and the one
  // that exercises missing-data renormalisation hardest. Driven off the DOM
  // rather than a hardcoded list, so it tracks whatever the fixture shipped.
  const sliders = await page.getByRole('slider').all();
  for (const s of sliders) await s.fill('3');
  await page.waitForTimeout(3000);
  await shot('composite-03-balanced');
}

await browser.close();
console.log('done');
