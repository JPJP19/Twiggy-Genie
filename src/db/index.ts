import { drizzle } from "drizzle-orm/node-postgres";
import { Pool } from "pg";
import * as schema from "./schema";

declare global {
  var __twiggyPgPool: Pool | undefined;
}

function createPool(): Pool {
  const connectionString = process.env.DATABASE_URL;
  if (!connectionString) {
    throw new Error("DATABASE_URL environment variable is not set");
  }
  return new Pool({
    connectionString,
    max: 10,
    ssl: connectionString.includes("localhost")
      ? undefined
      : { rejectUnauthorized: false },
  });
}

export function getPool(): Pool {
  if (!globalThis.__twiggyPgPool) {
    globalThis.__twiggyPgPool = createPool();
  }
  return globalThis.__twiggyPgPool;
}

export function getDb() {
  return drizzle(getPool(), { schema });
}
