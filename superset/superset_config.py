# Superset settings for the local Incident Lens stack (stack/docker-compose.yml, profile "superset").
# For local use only: the defaults below are development values, not secrets.
import os

SECRET_KEY = os.environ.get("SUPERSET_SECRET_KEY", "incident-lens-local-dev-key")
SQLALCHEMY_DATABASE_URI = "sqlite:////app/superset_home/superset.db"

# The request data is a SQLite file written by loader.py. Superset blocks SQLite connections
# unless this is off; the file lives in the container's own volume.
PREVENT_UNSAFE_DB_CONNECTIONS = False

FEATURE_FLAGS = {
    "DASHBOARD_CROSS_FILTERS": True,
}

# Charts on a dashboard refresh their data at most this often (seconds).
SUPERSET_DASHBOARD_PERIODICAL_REFRESH_LIMIT = 10
