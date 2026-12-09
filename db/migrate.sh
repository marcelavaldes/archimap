#!/usr/bin/env bash
#
# Apply supabase/migrations/*.sql, in filename order, to a self-hosted Postgres.
#
#   DATABASE_URL=postgres://… AUTHENTICATOR_PASSWORD=… bash db/migrate.sh [--dry-run]
#
# Runs db/bootstrap.sql first (roles, `extensions` schema, ledger), then every
# migration not yet recorded in public.schema_migrations, each in its own
# transaction, recording it in the same transaction. A failure stops the run and
# leaves the failing migration unrecorded and unapplied.
#
# Not for the live Supabase project. That one is migrated by the human-gated
# tasket 20260826-1606, and issue #7 constrains the order there. On a fresh
# database it does not bite: criterion_values starts empty, so the internetSpeed
# relabel cannot present old 100 Mbit/s values as gigabit fibre. This script
# asserts that emptiness after applying the relabel migration on a fresh run.

set -euo pipefail

: "${DATABASE_URL:?set DATABASE_URL}"
DIR="$(cd "$(dirname "$0")/.." && pwd)"
DRY=0
[ "${1:-}" = "--dry-run" ] && DRY=1

PSQL=(psql "$DATABASE_URL" -X -q -v ON_ERROR_STOP=1)

if [ "$DRY" = 0 ]; then
  : "${AUTHENTICATOR_PASSWORD:?set AUTHENTICATOR_PASSWORD (the PostgREST login password)}"
  # The password reaches psql as a variable on stdin, not in argv.
  { printf '\\set authenticator_password %s\n' "'${AUTHENTICATOR_PASSWORD//\'/\'\'}'"
    cat "$DIR/db/bootstrap.sql"; } | "${PSQL[@]}" -f -
fi

applied="$("${PSQL[@]}" -At -c 'SELECT version FROM public.schema_migrations' 2>/dev/null || true)"
fresh_values="$("${PSQL[@]}" -At -c "SELECT to_regclass('public.criterion_values') IS NULL" 2>/dev/null || echo t)"

for f in "$DIR"/supabase/migrations/*.sql; do
  v="$(basename "$f" .sql)"
  if grep -qxF "$v" <<<"$applied"; then
    echo "  skip    $v"
    continue
  fi
  if [ "$DRY" = 1 ]; then echo "  pending $v"; continue; fi
  { echo 'BEGIN;'
    cat "$f"
    echo
    printf "INSERT INTO public.schema_migrations(version) VALUES ('%s');\n" "$v"
    echo 'COMMIT;'; } | "${PSQL[@]}" -f - >/dev/null
  echo "  applied $v"
done

[ "$DRY" = 1 ] && exit 0

# Issue #7 guard: on a database that started without criterion_values, the
# relabelled internetSpeed criterion must hold no rows until the gigabit
# re-ingest writes them.
if [ "$fresh_values" = "t" ]; then
  n="$("${PSQL[@]}" -At -c "SELECT count(*) FROM criterion_values WHERE criterion_id = 'internetSpeed'")"
  [ "$n" = "0" ] || { echo "internetSpeed has $n rows on a fresh database: refusing" >&2; exit 1; }
  echo "  check   internetSpeed holds 0 rows (issue #7 cannot bite on a fresh database)"
fi

# PostgREST caches the schema; tell any listening instance to reload it.
"${PSQL[@]}" -c "NOTIFY pgrst, 'reload schema'" >/dev/null
echo "  done"
