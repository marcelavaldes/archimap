import { createDbClient, type DbClient } from '@/lib/db/rest';

/**
 * Read-only database client for public routes and pages (PostgREST `anon` role).
 *
 * Kept under this path and name so the call sites did not change when the app
 * stopped depending on Supabase; see src/lib/db/rest.ts for the backends.
 * Async for the same reason: callers already `await` it.
 */
export async function createClient(): Promise<DbClient> {
  return createDbClient('anon');
}
