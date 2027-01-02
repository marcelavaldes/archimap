/**
 * What the headless scripts in this folder share: finding a Playwright install,
 * reaching the page's MapLibre instance, and waiting for it to really draw.
 */
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);

/** Playwright is not a dependency of this repo — find an already-installed copy. */
export async function loadChromium() {
  const candidates = [
    ...(process.env.PLAYWRIGHT_CORE ? [process.env.PLAYWRIGHT_CORE] : []),
    'playwright-core',
    'playwright',
    `${process.env.HOME}/.bun/install/cache/playwright-core@1.57.0@@@1/index.mjs`,
  ];
  for (const c of candidates) {
    try {
      const mod = c.startsWith('/') ? await import(c) : require(c);
      if (mod?.chromium) return mod.chromium;
    } catch { /* try the next candidate */ }
  }
  throw new Error(
    'No playwright install found. Either `bun add -d playwright-core` (browsers ' +
      'must already be in ~/.cache/ms-playwright, and the package version must ' +
      'match that browser revision), or pass a path in PLAYWRIGHT_CORE.'
  );
}

/**
 * Reach the page's MapLibre instance through the React fiber tree. The map
 * lives in a useRef or a useState and is deliberately not exposed on window; walking the
 * fiber keeps this harness read-only rather than requiring a debug global in
 * shipped code.
 */
export const FIND_MAP = `(() => {
  const el = document.querySelector('.maplibregl-map');
  if (!el) return null;
  const key = Object.keys(el).find(k => k.startsWith('__reactFiber$'));
  if (!key) return null;
  let fiber = el[key];
  for (let i = 0; i < 40 && fiber; i++) {
    let hook = fiber.memoizedState;
    for (let j = 0; j < 40 && hook; j++) {
      const s = hook.memoizedState;
      if (typeof s?.getLayer === 'function') return s; // kept in a state, as the admin page does
      if (s && typeof s === 'object' && 'current' in s && s.current && typeof s.current.getLayer === 'function') return s.current;
      hook = hook.next;
    }
    fiber = fiber.return;
  }
  return null;
})()`;

/** Poll until `layerId` actually has rendered features, or give up loudly. */
export async function waitForChoropleth(page, layerId, timeoutMs = 90000) {
  const start = Date.now();
  for (;;) {
    const state = await page.evaluate(
      ([FIND, id]) => {
        const map = eval(FIND);
        if (!map || !map.getLayer(id)) return { ready: false, reason: 'no layer' };
        const rendered = map.queryRenderedFeatures({ layers: [id] }).length;
        return { ready: map.loaded() && rendered > 0, rendered, loaded: map.loaded() };
      },
      [FIND_MAP, layerId]
    );
    if (state.ready) return { ...state, waitedMs: Date.now() - start };
    if (Date.now() - start > timeoutMs) {
      throw new Error(`${layerId}: no rendered features after ${timeoutMs}ms (${JSON.stringify(state)})`);
    }
    await page.waitForTimeout(1000);
  }
}
