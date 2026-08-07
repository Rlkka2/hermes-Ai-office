import "dotenv/config";
import { Pool } from "pg";
import { readFile } from "node:fs/promises";
import { resolve } from "node:path";

async function main() {
  const pool = new Pool({
    connectionString: process.env.DATABASE_URL ?? "postgresql://postgres@127.0.0.1:55432/hermes_workspace",
  });
  try {
    const sql = await readFile(resolve(process.cwd(), "../../database/seed.sql"), "utf8");
    await pool.query(sql);
    console.log("开发机器凭证已写入");
  } finally {
    await pool.end();
  }
}

void main();
