import { spawn } from "node:child_process";
import { dbContainer } from "./helpers";

/** SQL straight in this checkout's local database, as its superuser (on either stack). */
export function psql(statements: string): Promise<{ out: string; failed: string }> {
  return new Promise((resolve) => {
    const child = spawn("docker", [
      "exec",
      "-i",
      dbContainer(),
      "psql",
      "-U",
      "postgres",
      "-qAt",
      "-v",
      "ON_ERROR_STOP=1",
    ]);
    let out = "";
    let err = "";
    child.stdout.on("data", (chunk) => (out += chunk));
    child.stderr.on("data", (chunk) => (err += chunk));
    child.on("error", (error) => resolve({ out, failed: String(error) }));
    child.on("close", (code) =>
      resolve({ out: out.trim(), failed: code === 0 ? "" : err || "failed" }),
    );
    child.stdin.end(statements);
  });
}

/** A text as a quoted SQL literal. */
export const q = (value: string) => `'${value.replaceAll("'", "''")}'`;
