import "dotenv/config";
import { Pool } from "pg";
import { readFile, readdir } from "node:fs/promises";
import { resolve } from "node:path";

async function main() {
  const pool = new Pool({ connectionString: process.env.SHARE_DATABASE_URL ?? "postgresql://postgres@127.0.0.1:55432/hermes_workspace" });
  const migrationsDir = resolve(process.cwd(), "migrations");
  try {
    await pool.query(`CREATE TABLE IF NOT EXISTS share_schema_migrations (
      version text PRIMARY KEY, applied_at timestamptz NOT NULL DEFAULT now()
    )`);
    const files = (await readdir(migrationsDir)).filter((name) => name.endsWith(".sql")).sort();
    for (const file of files) {
      const applied = await pool.query("SELECT 1 FROM share_schema_migrations WHERE version=$1", [file]);
      if (applied.rowCount) continue;
      await pool.query(await readFile(resolve(migrationsDir, file), "utf8"));
      await pool.query("INSERT INTO share_schema_migrations(version) VALUES($1)", [file]);
      console.log(`已应用分享服务迁移: ${file}`);
    }
  } finally {
    await pool.end();
  }
}

void main();
