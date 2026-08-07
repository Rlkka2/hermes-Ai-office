import { openSync } from "node:fs";
import { spawn } from "node:child_process";
import { resolve } from "node:path";

const projectRoot = resolve(import.meta.dirname, "..");
const service = process.argv[2];
let executable;
let args;
let stdoutName;
let stderrName;

if (service === "postgres") {
  const postgresRoot = process.env.POSTGRES_ROOT || "D:\\pgsql";
  executable = resolve(postgresRoot, "bin", "postgres.exe");
  args = ["-D", resolve(projectRoot, ".postgres-data"), "-p", "55432", "-h", "127.0.0.1"];
  stdoutName = "postgres.stdout.log";
  stderrName = "postgres.stderr.log";
} else if (service === "api" || service === "web" || service === "share-server") {
  executable = process.env.ComSpec || "C:\\Windows\\System32\\cmd.exe";
  args = ["/d", "/s", "/c", service === "share-server" ? "npm.cmd run start -w @hermes/share-server" : `npm.cmd run dev:${service}`];
  stdoutName = `${service}.stdout.log`;
  stderrName = `${service}.stderr.log`;
} else {
  throw new Error("Usage: node launch-detached.mjs <postgres|api|web|share-server>");
}

const child = spawn(executable, args, {
  cwd: projectRoot,
  detached: true,
  windowsHide: true,
  stdio: ["ignore", openSync(resolve(projectRoot, stdoutName), "a"), openSync(resolve(projectRoot, stderrName), "a")],
});
child.unref();
console.log(`${service} process started: ${child.pid}`);
