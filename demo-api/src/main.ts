// Can Arda Yetiş
import { createApp } from "./app.ts";
import { ConfigError, loadConfig } from "./config.ts";
import { createDb, migrate } from "./db.ts";
import { purgeOldDone } from "./jobs.ts";

// Bonus 11: read and check the whole configuration once; stop with a clear message.
let config;
try {
  config = loadConfig(Deno.env.toObject());
} catch (err) {
  if (!(err instanceof ConfigError)) throw err;
  console.error(err.message);
  Deno.exit(1);
}

const database = createDb(config.DATABASE_URL, {
  authToken: config.DATABASE_AUTH_TOKEN,
  poolSize: config.DB_POOL_SIZE,
});
await migrate(database);

const kv = await Deno.openKv(config.KV_PATH); // cache (Bonus 16) and login rate limit (Bonus 15)
const app = createApp(database, { config, kv });

// Bonus 14: every night at 03:00 UTC, remove tasks that were done more than 30 days ago.
Deno.cron("purge old done tasks", "0 3 * * *", async () => {
  const removed = await purgeOldDone(database.db, 30, config.UPLOAD_DIR);
  console.log(JSON.stringify({ time: new Date().toISOString(), job: "purge", removed }));
});

Deno.serve({ port: config.PORT }, app.fetch);
