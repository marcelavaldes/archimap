#!/usr/bin/env bash
#
# Write .env for compose.yaml, with fresh random secrets. Refuses to overwrite
# an existing .env: the database password in it is baked into the volume at
# first start, so rotating it here would lock the app out of its own data.
#
#   bash db/generate-selfhost-env.sh
#
# Names carry an ARCHIMAP_ prefix so an unrelated JWT_SECRET or POSTGRES_PASSWORD
# exported in the shell cannot override them (Compose prefers the shell to .env).
# Secrets are hex, so they are safe inside URLs and psql literals. Nothing is
# printed except the admin password, which a person has to type at /admin.

set -euo pipefail
cd "$(dirname "$0")/.."

[ ! -e .env ] || { echo ".env already exists; remove it deliberately to regenerate" >&2; exit 1; }

# Every value is computed before .env is opened. `set -e` does not stop on a
# command substitution used as an argument (echo "X=$(false)" succeeds), so
# writing them inline could leave a .env with empty secrets, which this script
# then refuses to replace.
db_password="$(openssl rand -hex 24)"
authenticator_password="$(openssl rand -hex 24)"
jwt_secret="$(openssl rand -hex 32)"
service_jwt="$(JWT_SECRET="$jwt_secret" bash db/mint-service-jwt.sh)"
admin_password="$(openssl rand -hex 10)"
session_secret="$(openssl rand -hex 32)"

for v in db_password authenticator_password jwt_secret service_jwt admin_password session_secret; do
  [ -n "${!v}" ] || { echo "generating $v produced nothing; .env not written" >&2; exit 1; }
done

( umask 077
  cat > .env <<ENV
ARCHIMAP_DB_PASSWORD=$db_password
ARCHIMAP_AUTHENTICATOR_PASSWORD=$authenticator_password
ARCHIMAP_JWT_SECRET=$jwt_secret
ARCHIMAP_SERVICE_JWT=$service_jwt
ARCHIMAP_ADMIN_PASSWORD=$admin_password
ARCHIMAP_ADMIN_SESSION_SECRET=$session_secret
ENV
)

echo "wrote .env (mode 0600). /admin password: $admin_password"
