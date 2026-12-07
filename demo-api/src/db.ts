// Can Arda Yetiş
import { drizzle, type LibSQLDatabase } from "drizzle-orm/libsql";
import { migrate as runMigrations } from "drizzle-orm/libsql/migrator";
import { type Client, createClient } from "@libsql/client";
import * as schema from "./schema.ts";
import { Pool } from "./pool.ts";

export type Drizzle = LibSQLDatabase<typeof schema>;
type Connection = { client: Client; db: Drizzle };

export type Db = {
  /** The main connection: migrations, scripts and background jobs. */
  db: Drizzle;
  client: Client;
  /** Bonus 6: request handlers borrow one pooled connection for their work. */
  pool: Pool<Connection>;
  use<R>(fn: (db: Drizzle) => Promise<R>): Promise<R>;
  close(): void;
};

export type DbOptions = {
  authToken?: string;
  poolSize?: number;
  /** Called with the SQL of every query Drizzle sends (tests count reads with it). */
  onQuery?: (sql: string) => void;
};

const isLocalFile = (url: string) => url.startsWith("file:");

/**
 * Per-connection settings for a local SQLite file. WAL lets readers work while one
 * connection writes; busy_timeout waits up to 5 s for a lock instead of failing at once;
 * foreign_keys makes SQLite enforce REFERENCES. libSQL hands a connection to a
 * transaction and opens a new one afterwards, so the settings are applied on every
 * borrow (a few microseconds on a local file), not only once.
 */
async function prepare({ client }: Connection, url: string) {
  if (!isLocalFile(url)) return; // a hosted libSQL server manages this itself
  await client.execute("PRAGMA foreign_keys = ON");
  await client.execute("PRAGMA busy_timeout = 5000");
}

/** Open a database: one main connection plus a pool for requests. */
export function createDb(url: string, options: DbOptions = {}): Db {
  const open = (): Connection => {
    const client = createClient({ url, authToken: options.authToken });
    const logger = options.onQuery
      ? { logQuery: (query: string) => options.onQuery?.(query) }
      : undefined;
    return { client, db: drizzle(client, { schema, logger }) };
  };
  const main = open();
  const conns = Array.from({ length: options.poolSize ?? 4 }, open);
  const pool = new Pool(conns);
  return {
    ...main,
    pool,
    use: (fn) =>
      pool.use(async (conn) => {
        await prepare(conn, url);
        return fn(conn.db);
      }),
    close: () => [main, ...conns].forEach((c) => c.client.close()),
  };
}

/** The generated migration files, found relative to this file (works from any cwd). */
export const MIGRATIONS_FOLDER = new URL("../drizzle", import.meta.url).pathname;

/**
 * Bring the database up to date. Bonus 1: the SQL is no longer written by hand here;
 * `deno task db:generate` writes it into ./drizzle from schema.ts, so the two always
 * agree. Drizzle records applied files in __drizzle_migrations and runs each one once.
 */
export async function migrate({ db, client }: Pick<Db, "db" | "client">) {
  // Local SQLite file only: WAL is stored in the file, so setting it once is enough. A
  // hosted libSQL server (Turso, Bonus 19) manages its own journal and connections.
  if (!isRemote(client)) {
    const mode = String((await client.execute("PRAGMA journal_mode")).rows[0]?.[0] ?? "");
    if (mode !== "wal" && mode !== "memory") {
      await client.execute("PRAGMA journal_mode = WAL");
    }
  }
  await client.execute("PRAGMA foreign_keys = ON");
  await runMigrations(db, { migrationsFolder: MIGRATIONS_FOLDER });
}

/** libSQL clients for a server speak HTTP or WebSocket; local files use "file". */
const isRemote = (client: Client) => client.protocol !== "file";
