#!/usr/bin/env bash
# Runs one browser check against the built server and a fresh, empty database.
#
#   apps/app/e2e/run.sh phase2-screens.cjs          # seeded rows, no model needed
#   apps/app/e2e/run.sh phase2-journey.cjs          # needs a language model
#   SKIP_BUILD=1 apps/app/e2e/run.sh journey.cjs    # reuse the last build
#
# It drops and recreates the database second_self_e2e, starts the production
# build on port 3300 with local storage under apps/api/tmp, runs the script and
# stops the server. The server takes its models from your shell (AI_* settings
# and keys, see apps/api/README.md); with none, set-up and typed entries work.
# In a cloud session whose keys are network secrets, add:
#   NODE_USE_ENV_PROXY=1 SECOND_SELF_OPENAI_API_KEY=proxy-injected \
#   SECOND_SELF_GEMINI_API_KEY=proxy-injected SECOND_SELF_ASSEMBLYAI_API_KEY=proxy-injected \
#   SECOND_SELF_DEEPGRAM_API_KEY=proxy-injected
# Needs `playwright` resolvable by Node (preinstalled in cloud sessions) and
# Postgres with pgvector (on the Mac: PGHOST=/tmp PGPORT=5433).
set -u
script=${1:?usage: run.sh <script.cjs>}
root=$(cd "$(dirname "$0")/../../.." && pwd)
db=${E2E_DB:-second_self_e2e}
port=${E2E_PORT:-3300}
out="$root/apps/api/tmp/e2e"
mkdir -p "$out/shots"
cd "$root"
if [ -z "${SKIP_BUILD:-}" ]; then npm run build >"$out/build.log" 2>&1 || { tail -20 "$out/build.log"; exit 1; }; fi
dropdb --if-exists "$db" && createdb "$db" || exit 1
rm -rf "$out/storage"
(
  cd apps/api
  NODE_ENV=production DATABASE_URL="postgres:///$db" PORT="$port" \
    SECRET_KEY_BASE=e2e-only-secret-key-base-0123456789abcdef0123456789abcdef \
    SETUP_TOKEN=let-me-in FORCE_SSL=false MIGRATE_ON_BOOT=true \
    STORAGE_ROOT="$out/storage" WEB_DIST="$root/apps/app/dist" \
    exec node dist/server.js >"$out/server.log" 2>&1
) &
server=$!
trap 'kill $server 2>/dev/null' EXIT
for _ in $(seq 1 40); do curl -s -o /dev/null "localhost:$port/up" && break; sleep 1; done
SETUP_TOKEN=let-me-in BASE="http://localhost:$port" SEED_DB="$db" \
  MEDIA="$root/apps/app/e2e/media" SHOTS="$out/shots" SCALE="${SCALE:-1}" \
  node "apps/app/e2e/$script"
status=$?
echo "exit=$status (server log: apps/api/tmp/e2e/server.log)"
exit $status
