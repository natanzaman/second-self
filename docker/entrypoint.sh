#!/bin/sh
# Starts the given command as the unprivileged `node` user.
#
# A persistent disk is mounted over the storage folder at run time and belongs
# to root. Anything started without this entrypoint runs as root, because the
# image has no USER line: Render's dashboard Shell does, and so may a Docker
# Command set in the service's settings (leave that empty; the image's CMD is
# the right one). Files such a root process writes there would then be
# unreadable or unwritable for the server. So, while still root, this makes
# STORAGE_ROOT and gives all of it to `node` on every start: at one owner's
# scale that is a quick walk. Then it drops to `node` and replaces itself with
# the command, so the server is PID 1 and gets the platform's SIGTERM directly.
set -eu

if [ "$(id -u)" = "0" ]; then
  if [ -n "${STORAGE_ROOT:-}" ]; then
    mkdir -p "$STORAGE_ROOT"
    chown -R node:node "$STORAGE_ROOT"
  fi
  export HOME=/home/node
  exec setpriv --reuid=node --regid=node --init-groups -- "$@"
fi

exec "$@"
