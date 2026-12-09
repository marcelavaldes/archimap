import { createDbClient, type DbClient } from '@/lib/db/rest';

/**
 * Database client with write access, for authenticated admin routes and the
 * ingestion runners only. It acts as `service_role`, which bypasses RLS.
 * See src/lib/db/rest.ts for how the backend is chosen.
 */
export function createAdminClient(): DbClient {
  return createDbClient('service');
}
