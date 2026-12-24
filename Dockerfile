# syntax=docker/dockerfile:1
#
# The whole backend as one image: the API, the job worker inside it, and the
# built web app it serves. Render builds this (render.yaml); locally:
#
#   docker build -t second-self .
#
# The API finds migrations/, rulebooks/ and config/ by walking up from
# apps/api/dist (apiRoot() in apps/api/src/config.ts), and the web app at
# apps/app/dist, so the image keeps the repository's layout under /app.

ARG NODE_IMAGE=node:22-bookworm-slim

# --- Build: every dependency, then the web app and the API bundle. ---
FROM ${NODE_IMAGE} AS build
WORKDIR /app
COPY package.json package-lock.json ./
COPY apps/api/package.json apps/api/
COPY apps/app/package.json apps/app/
COPY packages/shared/package.json packages/shared/
RUN npm ci --no-audit --no-fund
COPY . .
# Expo's export reads nothing from the network; EXPO_NO_TELEMETRY keeps it quiet.
RUN EXPO_NO_TELEMETRY=1 npm run build

# --- Production dependencies of the API only (no Expo, no build tools). ---
FROM ${NODE_IMAGE} AS deps
WORKDIR /app
COPY package.json package-lock.json ./
COPY apps/api/package.json apps/api/
COPY apps/app/package.json apps/app/
COPY packages/shared/package.json packages/shared/
RUN npm ci --omit=dev --workspace @second-self/api --no-audit --no-fund \
  && npm cache clean --force

# --- Runtime. ---
FROM ${NODE_IMAGE}
# ffmpeg and ffprobe pull audio out of voice and video entries (apps/api/src/media.ts).
# heif-convert (libheif-examples) makes the JPEG shown for an imported HEIC photo,
# which Debian 12's ffmpeg cannot open; a tiny one is converted here, so that an
# image that cannot read them fails to build. prlimit (util-linux) caps its memory.
#
# pg_dump for the nightly backup (apps/api/src/backup). It must be at least as
# new as the database server (Render Postgres 17), and Debian's own is 15, so
# it comes from PostgreSQL's apt repository (PGDG), set up the manual way its
# page describes (https://www.postgresql.org/download/linux/debian/). Its
# signing key is in the repository (docker/pgdg-apt.asc), fingerprint
# B97B0AFCAA1A47F044F244A07FCC7D46ACCC4CF8, as that page lists it, so the build
# fetches no key. Bump PG_CLIENT when the database's major version goes up.
ARG PG_CLIENT=17
COPY docker/pgdg-apt.asc /usr/share/postgresql-common/pgdg/apt.postgresql.org.asc
COPY apps/api/test/support/photo.heic /tmp/photo.heic
RUN apt-get update \
  && apt-get install -y --no-install-recommends ffmpeg ca-certificates libheif-examples util-linux \
  && prlimit --as=536870912 heif-convert -q 92 /tmp/photo.heic /tmp/photo.jpg \
  && test -s /tmp/photo.jpg \
  && rm /tmp/photo.jpg \
  && . /etc/os-release \
  && printf 'Types: deb\nURIs: https://apt.postgresql.org/pub/repos/apt\nSuites: %s-pgdg\nComponents: main\nSigned-By: /usr/share/postgresql-common/pgdg/apt.postgresql.org.asc\n' "$VERSION_CODENAME" \
     > /etc/apt/sources.list.d/pgdg.sources \
  && apt-get update \
  && apt-get install -y --no-install-recommends "postgresql-client-${PG_CLIENT}" \
  && pg_dump --version | grep -q " ${PG_CLIENT}\." \
  && rm -rf /var/lib/apt/lists/*

ENV NODE_ENV=production \
    PORT=3000 \
    BACKUP_PG_DUMP=/usr/lib/postgresql/${PG_CLIENT}/bin/pg_dump \
    STORAGE_ROOT=/var/data/storage
WORKDIR /app

COPY --from=deps /app/package.json ./
COPY --from=deps /app/node_modules ./node_modules
COPY --from=deps /app/apps/api/package.json apps/api/
COPY --from=build /app/apps/api/dist apps/api/dist
COPY --from=build /app/apps/api/migrations apps/api/migrations
COPY --from=build /app/apps/api/rulebooks apps/api/rulebooks
COPY --from=build /app/apps/api/config apps/api/config
COPY --from=build /app/apps/app/dist apps/app/dist
COPY docker/entrypoint.sh /usr/local/bin/second-self-entrypoint

# The application files belong to root and are read-only to the server. The
# server runs as the image's unprivileged `node` user; the entrypoint starts as
# root only to hand the storage folder (a mounted disk is root's) to that user.
# There is no USER line, so whatever bypasses the entrypoint runs as root:
# Render's dashboard Shell, and a Docker Command set in the service's settings
# (keep that empty). docker/entrypoint.sh says how it copes.
RUN chmod 0755 /usr/local/bin/second-self-entrypoint \
  && mkdir -p "$STORAGE_ROOT" && chown node:node "$STORAGE_ROOT"

EXPOSE 3000
ENTRYPOINT ["/usr/local/bin/second-self-entrypoint"]
CMD ["node", "apps/api/dist/server.js"]
