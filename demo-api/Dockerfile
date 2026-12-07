# Can Arda Yetiş
# Bonus 17: the API in a container; the database and KV live on the /data volume.
FROM denoland/deno:2.6.3

WORKDIR /app

# Dependencies first: `deno install` downloads every package of the import map before
# any source file is copied, so this layer is reused until deno.json or deno.lock change
# and editing the source does not download the packages again.
COPY deno.json deno.lock ./
RUN deno install --frozen

# Then the source; caching main.ts here only compiles it (the packages are already there).
COPY src ./src
COPY drizzle ./drizzle
RUN deno cache --frozen src/main.ts

# Run as the unprivileged "deno" user, who owns only /data.
RUN mkdir /data && chown deno:deno /data
USER deno

ENV APP_ENV=production \
    PORT=8000 \
    DATABASE_URL=file:/data/tasks.db \
    KV_PATH=/data/kv.sqlite3 \
    UPLOAD_DIR=/data/uploads
EXPOSE 8000

# --cached-only: start from the packages cached at build time, never download at start-up
# (the container also starts without network access).
# --allow-net: listen and answer; --allow-env: read the settings; --allow-read/write: the
# database, KV and uploads files; --allow-ffi + --allow-sys: the native libSQL driver.
CMD ["run", "--cached-only", "--unstable-kv", "--unstable-cron", "--allow-net", "--allow-env", \
     "--allow-read", "--allow-write", "--allow-ffi", "--allow-sys", "src/main.ts"]
