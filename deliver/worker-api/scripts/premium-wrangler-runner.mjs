/**
 * Run the repository-pinned Wrangler CLI directly through the current Node
 * executable. Avoid npx.cmd/cmd.exe and shell argument concatenation on Windows:
 * paths containing spaces and SQL arguments must remain single argv entries.
 */
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, resolve } from "node:path";
import { spawnSync } from "node:child_process";

export function buildWranglerInvocation(cliPath, args) {
  return {
    command: process.execPath,
    args: [cliPath, ...args],
    options: { shell: false },
  };
}

export function resolveWranglerCli(cwd, readFile = readFileSync) {
  const requireFromWorker = createRequire(resolve(cwd, "package.json"));
  const packageJsonPath = requireFromWorker.resolve("wrangler/package.json");
  const packageJson = JSON.parse(readFile(packageJsonPath, "utf8"));
  const bin = typeof packageJson.bin === "string"
    ? packageJson.bin
    : packageJson.bin?.wrangler;
  if (typeof bin !== "string" || !bin) {
    throw new Error("The installed Wrangler package does not declare its CLI binary");
  }
  return resolve(dirname(packageJsonPath), bin);
}

export function runWranglerCli(args, {
  cwd,
  accountId,
  spawn = spawnSync,
  env = process.env,
  maxBuffer = 8 * 1024 * 1024,
} = {}) {
  const cliPath = resolveWranglerCli(cwd);
  const invocation = buildWranglerInvocation(cliPath, args);
  const result = spawn(invocation.command, invocation.args, {
    ...invocation.options,
    cwd,
    encoding: "utf8",
    env: {
      ...env,
      ...(accountId ? { CLOUDFLARE_ACCOUNT_ID: accountId } : {}),
    },
    maxBuffer,
  });
  return {
    status: result.status ?? 1,
    stdout: result.stdout ?? "",
    stderr: result.stderr ?? "",
    error: result.error ?? null,
  };
}
