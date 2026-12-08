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

jwt_secret="$(openssl rand -hex 32)"
admin_password="$(openssl rand -hex 10)"

( umask 077
  {
    echo "ARCHIMAP_DB_PASSWORD=$(openssl rand -hex 24)"
    echo "ARCHIMAP_AUTHENTICATOR_PASSWORD=$(openssl rand -hex 24)"
    echo "ARCHIMAP_JWT_SECRET=$jwt_secret"
    echo "ARCHIMAP_SERVICE_JWT=$(JWT_SECRET="$jwt_secret" bash db/mint-service-jwt.sh)"
    echo "ARCHIMAP_ADMIN_PASSWORD=$admin_password"
    echo "ARCHIMAP_ADMIN_SESSION_SECRET=$(openssl rand -hex 32)"
  } > .env )

echo "wrote .env (mode 0600). /admin password: $admin_password"
