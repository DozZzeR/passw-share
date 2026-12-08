#!/bin/sh
set -eu
umask 077
dir=${1:?Supply an existing backup directory}
[ -d "$dir" ] || { echo "Backup directory does not exist: $dir" >&2; exit 1; }
repo_dir=$(CDPATH= cd -- "$(dirname -- "$0")/.." && pwd)
compose_file=${COMPOSE_FILE:-"$repo_dir/docker/docker-compose.yml"}
env_file=${ENV_FILE:-"$repo_dir/docker/.env"}
tmp=$(mktemp "$dir/.passwshare-$(date -u +%Y%m%dT%H%M%SZ).XXXXXXXX")
trap 'rm -f -- "$tmp"' EXIT
trap 'exit 1' HUP INT TERM
docker compose -f "$compose_file" --env-file "$env_file" exec -T postgres \
  sh -c 'pg_dump -U "$POSTGRES_USER" -Fc "$POSTGRES_DB"' > "$tmp"
docker compose -f "$compose_file" --env-file "$env_file" exec -T postgres \
  pg_restore --file=/dev/null < "$tmp"
name=${tmp##*/}
mv -- "$tmp" "$dir/${name#.}.dump"
