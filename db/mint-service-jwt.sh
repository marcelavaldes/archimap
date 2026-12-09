#!/usr/bin/env bash
#
# Print an HS256 JWT that makes PostgREST act as `service_role`.
#
#   JWT_SECRET=… bash db/mint-service-jwt.sh
#
# The secret is read from the environment, not from this script's arguments.
# It does reach openssl's command line (-macopt key:…), where another user on the
# same host can read it in the process list while openssl runs; run this on a
# machine whose other users you trust. The token has no
# expiry, like a Supabase service-role key: rotate it by rotating JWT_SECRET,
# which invalidates every token minted with the old one.
#
# This token bypasses row-level security. It belongs only in the app's server
# environment (POSTGREST_SERVICE_JWT) and in an operator's shell for ingestion,
# never in a browser bundle or a NEXT_PUBLIC_ variable.

set -euo pipefail
: "${JWT_SECRET:?set JWT_SECRET}"

b64url() { openssl base64 -A | tr '+/' '-_' | tr -d '='; }

header="$(printf '%s' '{"alg":"HS256","typ":"JWT"}' | b64url)"
payload="$(printf '{"role":"service_role","iss":"archimap","iat":%s}' "$(date +%s)" | b64url)"
sig="$(printf '%s.%s' "$header" "$payload" \
  | openssl dgst -sha256 -mac HMAC -macopt "key:$JWT_SECRET" -binary | b64url)"

printf '%s.%s.%s\n' "$header" "$payload" "$sig"
