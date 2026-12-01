#!/bin/sh
# Starts the given command as the unprivileged `node` user.
#
# A persistent disk is mounted over the storage folder at run time and belongs
# to root, so while still root this makes STORAGE_ROOT and gives that one folder
# (not its contents, which the server itself wrote) to `node`. Then it drops to
# `node` and replaces itself with the command, so the server is PID 1 and gets
# the platform's SIGTERM directly.
set -eu

if [ "$(id -u)" = "0" ]; then
  if [ -n "${STORAGE_ROOT:-}" ]; then
    mkdir -p "$STORAGE_ROOT"
    chown node:node "$STORAGE_ROOT"
  fi
  export HOME=/home/node
  exec setpriv --reuid=node --regid=node --init-groups -- "$@"
fi

exec "$@"
