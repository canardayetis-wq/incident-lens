# Superset 6.1.0 with the Incident Lens chart plugin (../superset-plugin) built into its frontend.
# Stage 1 builds the frontend from the Superset source of the same release; stage 2 puts the
# built assets into the official image. The frontend build gives Node a 6 GB heap, so Docker needs
# about 8 GB of memory (Docker Desktop: Settings → Resources).
ARG SUPERSET_VERSION=6.1.0

FROM node:22-bookworm-slim AS frontend-deps
ARG SUPERSET_VERSION
RUN apt-get update && apt-get install -y --no-install-recommends git ca-certificates python3 make g++ zstd \
    && rm -rf /var/lib/apt/lists/*
RUN git clone --depth 1 --branch ${SUPERSET_VERSION} https://github.com/apache/superset.git /src
WORKDIR /src/superset-frontend
# The locked dependencies of this Superset release, before the plugin is added.
RUN --mount=type=cache,target=/root/.npm npm ci --no-audit --no-fund
COPY --from=plugin . plugins/plugin-chart-incident-lens
# The Deno test of the analysis module uses Deno imports; Superset's type check must not see it.
RUN rm -f plugins/plugin-chart-incident-lens/test/analysis_test.ts
COPY install-plugin.mjs /tmp/install-plugin.mjs
RUN node /tmp/install-plugin.mjs .

# Optional: docker build --target plugin-test ... type-checks the plugin against Superset's sources
# and runs its Jest tests with Superset's setup. Superset's own files have type errors of their own
# under this check, so only errors in the plugin's files, or errors without a file (configuration),
# fail it. A check that read none of the plugin's files fails too.
FROM frontend-deps AS plugin-test
RUN npx tsc -p plugins/plugin-chart-incident-lens/tsconfig.check.json --listFiles > /tmp/tsc.txt 2>&1; \
    if grep -E '^(plugins/plugin-chart-incident-lens/.*error TS|error TS)' /tmp/tsc.txt; then exit 1; fi; \
    grep -q 'plugin-chart-incident-lens/src/IncidentLensChart.tsx' /tmp/tsc.txt || { echo "type check did not run"; exit 1; }; \
    echo "type check: no errors in the plugin's files"
RUN npx jest --ci plugins/plugin-chart-incident-lens

FROM frontend-deps AS frontend
# The production build only transpiles; the type check is in the plugin-test stage.
RUN NODE_ENV=production BABEL_ENV=production NODE_OPTIONS=--max_old_space_size=6144 npx webpack --mode production

FROM apache/superset:${SUPERSET_VERSION}
COPY --from=frontend /src/superset/static/assets /app/superset/static/assets
COPY superset_config.py /app/pythonpath/superset_config.py
COPY --chmod=755 loader.py provision.py init.sh /app/incident-lens/
