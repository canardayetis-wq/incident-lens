#!/usr/bin/env bash
# First start of the Superset container: metadata database, admin user, roles, demo objects.
# Every step is safe to repeat, so a restart runs it again and changes nothing.
set -euo pipefail
superset db upgrade
superset fab create-admin --username "${ADMIN_USERNAME:-admin}" --firstname Admin --lastname Local \
  --email admin@localhost.invalid --password "${ADMIN_PASSWORD:-admin}" || true
superset init
python /app/incident-lens/provision.py
