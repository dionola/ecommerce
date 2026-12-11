#!/usr/bin/env bash
# One-time: create the R2 bucket that holds this shop's OpenTofu state.
# Usage:
#   CLOUDFLARE_ACCOUNT_ID=<id> ./bootstrap-state.sh <shop-slug>
# Requires: wrangler logged in (`npx wrangler login`) or
# CLOUDFLARE_API_TOKEN with R2 write permission.
set -euo pipefail

SHOP="${1:?usage: bootstrap-state.sh <shop-slug>}"
BUCKET="${SHOP}-tfstate"

if [ -z "${CLOUDFLARE_ACCOUNT_ID:-}" ]; then
  echo "Set CLOUDFLARE_ACCOUNT_ID (Cloudflare dashboard > Workers & Pages > Account ID)." >&2
  exit 1
fi

# Idempotent: creating an existing bucket is treated as success.
npx --yes wrangler@4 r2 bucket create "$BUCKET" 2>/dev/null \
  || echo "Bucket $BUCKET may already exist; continuing."

cat <<EOF
State bucket ready: $BUCKET
Backend endpoint: https://$CLOUDFLARE_ACCOUNT_ID.r2.cloudflarestorage.com
In GitHub repo variables set:  TFSTATE_BUCKET=$BUCKET
In GitHub repo secrets set:    R2_ACCESS_KEY_ID / R2_SECRET_ACCESS_KEY
                               (R2 API token scoped to this bucket only)
EOF
