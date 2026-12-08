/**
 * next.config.ts must not set Cache-Control on the public API routes.
 *
 * A header from the config is written before the route handler's own, and Next
 * keeps the first one, so a config rule silently overrides each route's policy:
 * fixture `no-store`, shorter lifetimes, and error answers that must not be
 * cached. Found by /reviewPR on PR #10: /api/criteria in fixture mode declared
 * `no-store` and was served `public, max-age=3600`.
 */
import { describe, expect, test } from 'bun:test';
import nextConfig from '../next.config';

describe('next.config headers()', () => {
  test('only the admin API gets a config-level Cache-Control', async () => {
    const rules = (await nextConfig.headers?.()) ?? [];
    const cacheRules = rules.filter((r) =>
      r.headers.some((h) => h.key.toLowerCase() === 'cache-control'),
    );
    expect(cacheRules.map((r) => r.source)).toEqual(['/api/admin/:path*']);
  });

  test('the admin API is never stored', async () => {
    const rules = (await nextConfig.headers?.()) ?? [];
    const admin = rules.find((r) => r.source === '/api/admin/:path*');
    expect(admin?.headers).toContainEqual({ key: 'Cache-Control', value: 'private, no-store' });
  });
});
