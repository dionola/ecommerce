#!/usr/bin/env bash
# Print the Neon connection URI (with password) for a role to stdout.
# Usage: NEON_API_KEY=<key> ./neon-connection-uri.sh <project_id> <branch_id> <role>
# Requires: curl, python3. The caller must treat stdout as a secret
# (the deploy workflow masks it and pipes it straight into Fly secrets).
set -euo pipefail

PROJECT="${1:?usage: neon-connection-uri.sh <project_id> <branch_id> <role>}"
BRANCH="${2:?usage: neon-connection-uri.sh <project_id> <branch_id> <role>}"
ROLE="${3:?usage: neon-connection-uri.sh <project_id> <branch_id> <role>}"

if [ -z "${NEON_API_KEY:-}" ]; then
  echo "Set NEON_API_KEY (Neon console > Account settings > API keys)." >&2
  exit 1
fi

curl -fsS -H "Authorization: Bearer $NEON_API_KEY" -H "Accept: application/json" \
  "https://console.neon.tech/api/v2/projects/${PROJECT}/branches/${BRANCH}/roles/${ROLE}/connection_uri?sslmode=require" \
  | python3 -c "import sys,json; print(json.load(sys.stdin)['uri'])"
