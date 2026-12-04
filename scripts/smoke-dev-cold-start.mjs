#!/usr/bin/env node
// Cold-start smoke for `astro dev` (EV-59).
//
// Deletes node_modules/.vite, starts `astro dev`, and waits for HTTP 200 on /.
// Fails if the dev server exits before answering, if it never answers within
// the timeout, or if the log shows the Vite optimizer "file does not exist ...
// optimize deps directory" error or any late re-optimization ("optimized
// dependencies changed"). Repeats the cycle --runs times.
//
// Usage:
//   node scripts/smoke-dev-cold-start.mjs [--root <dir>] [--port 24321]
//                                         [--runs 3] [--timeout 90] [--node <bin>]
//
// WARNING: it deletes <root>/node_modules/.vite. Do not point it at a checkout
// whose dev server is running.
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const OPTIMIZER_ERROR = /does not exist at .*optimize deps directory/s;
// The crash follows a late re-optimization; any of them is a regression risk.
const REOPTIMIZED = /optimized dependencies changed/;

function parseArgs(argv) {
  const opts = {
    root: path.resolve(path.dirname(fileURLToPath(import.meta.url)), ".."),
    port: 24321,
    runs: 3,
    timeout: 90,
    // Node binary that runs astro (defaults to the one running this script).
    node: process.execPath,
  };
  for (let i = 0; i < argv.length; i += 1) {
    const key = argv[i];
    const value = argv[i + 1];
    if (key === "--root") opts.root = path.resolve(value);
    else if (key === "--port") opts.port = Number(value);
    else if (key === "--runs") opts.runs = Number(value);
    else if (key === "--timeout") opts.timeout = Number(value);
    else if (key === "--node") opts.node = value;
    else throw new Error(`unknown argument ${key}`);
    i += 1;
  }
  return opts;
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function probe(url) {
  try {
    const res = await fetch(url, { signal: AbortSignal.timeout(5000), redirect: "manual" });
    await res.arrayBuffer();
    return res.status;
  } catch {
    return 0;
  }
}

async function stop(child) {
  if (child.exitCode !== null || child.signalCode !== null) return;
  child.kill("SIGTERM");
  for (let i = 0; i < 20 && child.exitCode === null && child.signalCode === null; i += 1) {
    await sleep(250);
  }
  if (child.exitCode === null && child.signalCode === null) child.kill("SIGKILL");
}

async function coldRun(opts, n) {
  const viteCache = path.join(opts.root, "node_modules", ".vite");
  rmSync(viteCache, { recursive: true, force: true });
  // A stale lock from a killed run makes astro refuse with "Dev server already running".
  rmSync(path.join(opts.root, ".astro", "dev.json"), { force: true });

  const astroBin = path.join(opts.root, "node_modules", "astro", "bin", "astro.mjs");
  // --ignore-lock keeps astro in the foreground: when it detects an AI agent it
  // otherwise re-spawns itself in the background and hides the server log.
  const astroArgs = [astroBin, "dev", "--port", String(opts.port), "--ignore-lock"];
  const child = spawn(opts.node, astroArgs, {
    cwd: opts.root,
    env: {
      ...process.env,
      // astro dev starts helper processes with `node` from PATH: keep them on
      // the same Node as the parent.
      PATH: `${path.dirname(opts.node)}${path.delimiter}${process.env.PATH ?? ""}`,
      EVENTIAPP_PUBLIC_PORT: String(opts.port),
    },
    stdio: ["ignore", "pipe", "pipe"],
  });
  let log = "";
  child.stdout.on("data", (d) => (log += d));
  child.stderr.on("data", (d) => (log += d));

  const started = Date.now();
  const url = `http://localhost:${opts.port}/`;
  let status = 0;
  let outcome = "timeout";
  while (Date.now() - started < opts.timeout * 1000) {
    await sleep(1000);
    if (child.exitCode !== null || child.signalCode !== null) {
      outcome = "exited";
      break;
    }
    status = await probe(url);
    if (status === 200) {
      // Stay up a few seconds more: the failure happens on the optimizer's
      // reload right after the first request.
      await sleep(5000);
      const alive = child.exitCode === null && child.signalCode === null;
      const again = alive ? await probe(url) : 0;
      outcome = alive && again === 200 ? "ok" : "died-after-200";
      status = again;
      break;
    }
  }
  const seconds = Math.round((Date.now() - started) / 1000);
  await stop(child);

  const optimizerError = OPTIMIZER_ERROR.test(log);
  const reoptimized = REOPTIMIZED.test(log);
  const ok = outcome === "ok" && !optimizerError && !reoptimized;
  // .astro/ is gitignored.
  const logDir = path.join(opts.root, ".astro");
  mkdirSync(logDir, { recursive: true });
  const logFile = path.join(logDir, `smoke-dev-cold-${n}.log`);
  writeFileSync(logFile, log);
  console.log(
    `run ${n}: ${ok ? "PASS" : "FAIL"} outcome=${outcome} status=${status} ` +
      `seconds=${seconds} optimizerError=${optimizerError} reoptimized=${reoptimized} log=${logFile}`,
  );
  return ok;
}

const opts = parseArgs(process.argv.slice(2));
if (!existsSync(path.join(opts.root, "node_modules", "astro"))) {
  console.error(`no node_modules/astro under ${opts.root}; run npm ci first`);
  process.exit(2);
}
let failures = 0;
for (let n = 1; n <= opts.runs; n += 1) {
  if (!(await coldRun(opts, n))) failures += 1;
}
console.log(`${opts.runs - failures}/${opts.runs} cold starts answered 200 on /`);
process.exit(failures === 0 ? 0 : 1);
