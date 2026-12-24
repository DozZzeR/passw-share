#!/bin/sh
# First-time setup of docker/.env: copies .env.example and fills in the random secrets.
#
#   sh docker/init-env.sh [vault.example.com]
#
# Fills only empty or placeholder values (POSTGRES_PASSWORD, API_DB_PASSWORD, KEK_V1):
# a value that is already set is never replaced, so running it again is safe.
# With a domain it also sets PASSWSHARE_SITE_ADDRESS and ALLOWED_ORIGINS.
set -eu

dir=$(cd "$(dirname "$0")" && pwd)
env_file="$dir/.env"
example="$dir/.env.example"
domain=${1:-}

random_hex() {
  if command -v openssl >/dev/null 2>&1; then
    openssl rand -hex 32
  else
    od -An -N32 -tx1 /dev/urandom | tr -d ' \n'
  fi
}

# Current value of KEY in the env file ("" when absent).
current() {
  sed -n "s/^$1=//p" "$env_file" | tail -n 1
}

# Replace the KEY= line (the value is hex or a host name, so no sed escaping is needed).
set_value() {
  tmp="$env_file.tmp"
  sed "s|^$1=.*|$1=$2|" "$env_file" > "$tmp"
  cat "$tmp" > "$env_file"
  rm -f "$tmp"
}

umask 077
if [ ! -f "$env_file" ]; then
  cp "$example" "$env_file"
  echo "Created $env_file from .env.example"
fi
chmod 600 "$env_file"

kek_created=no
for key in POSTGRES_PASSWORD API_DB_PASSWORD KEK_V1; do
  if ! grep -q "^$key=" "$env_file"; then
    echo "$key=" >> "$env_file"
  fi
  value=$(current "$key")
  case "$value" in
    ''|replace-with-*)
      set_value "$key" "$(random_hex)"
      echo "Generated $key"
      [ "$key" = KEK_V1 ] && kek_created=yes
      ;;
    *)
      echo "Kept existing $key"
      ;;
  esac
done

if [ -n "$domain" ]; then
  set_value PASSWSHARE_SITE_ADDRESS "$domain"
  set_value ALLOWED_ORIGINS "https://$domain"
  echo "Set PASSWSHARE_SITE_ADDRESS=$domain and ALLOWED_ORIGINS=https://$domain"
fi

cat <<EOF

IMPORTANT: back up KEK_V1 now, outside this server and apart from database backups.
Every secret is encrypted with it. If the key is lost, the database cannot be
decrypted and no one can restore it. If it leaks together with a database dump,
the dump can be read.
  - Store it in an offline place (a password manager, a printed sheet in a safe).
  - Never commit docker/.env and never put the key next to the PostgreSQL dumps.
EOF
if [ "$kek_created" = yes ]; then
  echo
  echo "New key (shown once, copy it to your backup):"
  echo "  KEK_V1=$(current KEK_V1)"
fi

cat <<EOF

Next: set ALLOWED_ORIGINS / PASSWSHARE_SITE_ADDRESS if you did not pass a domain,
and BOOTSTRAP_ADMIN_* for the first start. Then see docker/OPERATIONS.md, section 1.
EOF
