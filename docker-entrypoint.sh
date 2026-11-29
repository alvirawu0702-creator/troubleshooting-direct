#!/bin/sh
set -eu

if [ "$(id -u)" = 0 ]; then
  # Railway mounts the data volume as root. Only its mount point needs ownership.
  if [ -d /data ]; then
    chown node:node /data
  fi
  exec setpriv --reuid=node --regid=node --init-groups -- "$@"
fi
exec "$@"
