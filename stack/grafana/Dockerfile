# Can Arda Yetiş
# Grafana with the Incident Lens plugins (two panels, one data source) built from source, so `docker compose up --build`
# works from a clean checkout without a host Node toolchain or a prebuilt plugin/dist.
# The `plugin` build context is ../plugin (see docker-compose.yml). Files are listed one by
# one so the host's node_modules and dist never enter the image.
FROM node:24-alpine AS build
WORKDIR /plugin
COPY --from=plugin package.json package-lock.json .npmrc ./
RUN npm ci --no-audit --no-fund
COPY --from=plugin .cprc.json tsconfig.json webpack.config.ts README.md CHANGELOG.md LICENSE ./
COPY --from=plugin .config ./.config
COPY --from=plugin src ./src
RUN npm run build

FROM grafana/grafana:13.2.4
COPY --from=build /plugin/dist /var/lib/grafana/plugins/canardayetis-incidentlens-panel
