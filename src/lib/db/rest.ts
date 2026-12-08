import { PostgrestClient } from '@supabase/postgrest-js';

/**
 * The app's only way to the database: a PostgREST client.
 *
 * ArchiMap never used Supabase's auth, storage or realtime — only its REST
 * layer, which is PostgREST. So the app talks to PostgREST directly, and the
 * same `.from()` / `.rpc()` calls work against either backend:
 *
 *   Self-hosted (compose.yaml): POSTGREST_URL, plus POSTGREST_SERVICE_JWT for admin.
 *     Anonymous requests carry no token; PostgREST runs them as `anon`.
 *
 *   Supabase (legacy):     NEXT_PUBLIC_SUPABASE_URL + NEXT_PUBLIC_SUPABASE_ANON_KEY,
 *     plus SUPABASE_SERVICE_ROLE_KEY for admin. Reached at <url>/rest/v1.
 *
 * POSTGREST_URL wins when both are set. All of these are read per call, at
 * runtime, on the server: no route that uses this module runs on the Edge
 * runtime, so nothing is inlined into a bundle at build time.
 */

export type Role = 'anon' | 'service';

export type DbClient = PostgrestClient;

export class DatabaseNotConfiguredError extends Error {
  constructor(detail: string) {
    super(`Database not configured: ${detail}`);
    this.name = 'DatabaseNotConfiguredError';
  }
}

export function createDbClient(role: Role): DbClient {
  const postgrestUrl = process.env.POSTGREST_URL;
  if (postgrestUrl) {
    const headers: Record<string, string> = {};
    if (role === 'service') {
      const jwt = process.env.POSTGREST_SERVICE_JWT;
      if (!jwt) {
        throw new DatabaseNotConfiguredError('POSTGREST_URL is set but POSTGREST_SERVICE_JWT is missing');
      }
      headers.Authorization = `Bearer ${jwt}`;
    }
    return new PostgrestClient(postgrestUrl.replace(/\/+$/, ''), { headers });
  }

  const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL;
  if (supabaseUrl) {
    const key =
      role === 'service'
        ? process.env.SUPABASE_SERVICE_ROLE_KEY
        : process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
    if (!key) {
      throw new DatabaseNotConfiguredError(
        role === 'service'
          ? 'NEXT_PUBLIC_SUPABASE_URL is set but SUPABASE_SERVICE_ROLE_KEY is missing'
          : 'NEXT_PUBLIC_SUPABASE_URL is set but NEXT_PUBLIC_SUPABASE_ANON_KEY is missing',
      );
    }
    return new PostgrestClient(`${supabaseUrl.replace(/\/+$/, '')}/rest/v1`, {
      headers: { apikey: key, Authorization: `Bearer ${key}` },
    });
  }

  throw new DatabaseNotConfiguredError(
    'set POSTGREST_URL (self-hosted) or NEXT_PUBLIC_SUPABASE_URL (Supabase), or ARCHIMAP_FIXTURE=1 for the credential-free demo',
  );
}
