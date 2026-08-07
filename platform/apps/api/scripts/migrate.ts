import "dotenv/config";
import { Pool } from "pg";
import { readFile, readdir } from "node:fs/promises";
import { resolve } from "node:path";

async function main() {
  const databaseUrl = process.env.DATABASE_URL ?? "postgresql://postgres@127.0.0.1:55432/hermes_workspace";
  const migrationsDir = resolve(process.cwd(), "../../database/migrations");
  const pool = new Pool({ connectionString: databaseUrl });
  try {
    await pool.query(`CREATE TABLE IF NOT EXISTS schema_migrations (
      version text PRIMARY KEY, applied_at timestamptz NOT NULL DEFAULT now()
    )`);
    const files = (await readdir(migrationsDir)).filter((name) => name.endsWith(".sql")).sort();
    for (const file of files) {
      const applied = await pool.query("SELECT 1 FROM schema_migrations WHERE version=$1", [file]);
      if (applied.rowCount) continue;
      const sql = await readFile(resolve(migrationsDir, file), "utf8");
      await pool.query(sql);
      await pool.query("INSERT INTO schema_migrations(version) VALUES($1)", [file]);
      console.log(`已应用迁移: ${file}`);
    }
  } finally {
    await pool.end();
  }
}

void main();
