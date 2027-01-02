/**
 * Each ingested criterion's direction: is a higher raw value better?
 *
 * The code is the source of truth (decision of 2026-12-09, issues #5 and #19).
 * A direction is a property of the data, known when its runner is written, and
 * every stored score and rank is derived from it, so it is not editable after a
 * criterion exists:
 *
 * - the runners score with this table (src/lib/admin/ingestion-runners.ts);
 * - PUT /api/admin/criteria/[id] refuses to change `higher_is_better`;
 * - both ingestion entry points refuse to run when the database's flag
 *   disagrees with this table (see directionMismatch);
 * - tests/criterion-directions.test.ts checks this table against the migrations
 *   that create criteria, so a fresh database starts in agreement.
 *
 * To change a direction: edit it here and in a new migration that updates
 * `criteria.higher_is_better`, list that migration in
 * KNOWN_DIRECTION_MIGRATIONS in tests/criterion-directions.test.ts, then
 * re-ingest the criterion.
 */
export const CRITERION_DIRECTIONS = {
  temperature: true, // warmer is "better" for livability
  sunshine: true,
  rainfall: false, // less rain is "better" for livability
  hotDays: false, // fewer days at 30 °C is better
  waterRestrictions: false, // fewer days without water to irrigate is better
  propertyPrice: false,
  localTax: false,
  medianIncome: true,
  employmentRate: true,
  internetSpeed: true,
  hospitalAccess: false, // lower distance is better
  publicTransport: true,
  stationDistance: false, // lower distance is better
  culturalVenues: true,
  crimeRate: false,
} as const satisfies Record<string, boolean>;

export type IngestedCriterionId = keyof typeof CRITERION_DIRECTIONS;

/**
 * Why a stored flag must stop an ingestion, or null when it agrees with the code.
 * Criteria without a runner (created in the admin for CSV data) are not in the
 * table; their stored flag, set once at creation, is their direction.
 */
export function directionMismatch(criterionId: string, stored: boolean): string | null {
  const expected = (CRITERION_DIRECTIONS as Record<string, boolean>)[criterionId];
  if (expected === undefined || expected === stored) return null;
  return (
    `criteria.higher_is_better is ${stored} for "${criterionId}" but the code says ${expected} ` +
    `(src/lib/admin/directions.ts). Scores written now would disagree with the flag the map ` +
    `colours by. Set the stored flag back to ${expected} in the database, then ingest again.`
  );
}
