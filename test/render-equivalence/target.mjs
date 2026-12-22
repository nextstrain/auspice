/**
 * Which build of auspice the suite runs against, and making sure it really is
 * that build.
 *
 * - The current checkout (default): uses the shared timers-enabled `dist/` and the
 *   :4000 server from ../profiling/buildAndServe.mjs. That build is reused
 *   regardless of which commit produced it, so when recording we stamp dist/ with
 *   the checkout's label and rebuild if the stamp doesn't match.
 * - Another commit (`--commit <ref>`): checked out into a git worktree outside the
 *   repo, built there and served from there on its own port.
 *
 * In both cases a reused server is checked to be serving the expected bundle.
 */

import { spawn, execFileSync } from "node:child_process";
import { existsSync, readFileSync, readdirSync, writeFileSync, symlinkSync, openSync, mkdirSync } from "node:fs";
import { createHash } from "node:crypto";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { ensureTimingBuild, startServer, stopServer, BASE_URL, ROOT } from "../profiling/buildAndServe.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const STAMP = ".render-equiv-build.json";
const WORKTREE_PORT = 4001;

/**
 * Worktrees live outside the repo: inside it jest would collect their tests, and
 * under node_modules/ babel-loader would refuse to transpile their src/.
 */
const WORKTREE_DIR = process.env.AUSPICE_RENDER_EQUIV_WORKTREES
  || path.join(os.tmpdir(), "auspice-render-equiv-worktrees");

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const git = (args, cwd = ROOT) => execFileSync("git", args, { cwd, encoding: "utf8" }).trim();

/** Name of the main bundle in a dist/ directory (its hash changes with the code). */
function mainBundle(appDir) {
  const distDir = path.join(appDir, "dist");
  if (!existsSync(distDir)) return null;
  return readdirSync(distDir).find((f) => /^auspice\.main\.bundle\.[0-9a-f]+\.js$/.test(f)) || null;
}

function readStamp(appDir) {
  try { return JSON.parse(readFileSync(path.join(appDir, "dist", STAMP), "utf8")); } catch { return null; }
}

function writeStamp(appDir, label) {
  writeFileSync(path.join(appDir, "dist", STAMP), JSON.stringify({ label, mainBundle: mainBundle(appDir) }, null, 2));
}

function stampMatches(appDir, label) {
  const s = readStamp(appDir);
  return !!s && s.label === label && s.mainBundle === mainBundle(appDir);
}

/**
 * Label for the current checkout: the short commit, plus a hash of any
 * uncommitted changes outside test/ (which don't affect the app). Untracked
 * files are not included.
 */
function checkoutLabel() {
  const sha = git(["rev-parse", "--short=12", "HEAD"]);
  const diff = git(["diff", "HEAD", "--", ".", ":(exclude)test"]);
  if (!diff) return sha;
  return `${sha}-dirty-${createHash("sha1").update(diff).digest("hex").slice(0, 8)}`;
}

function run(cmd, args, cwd) {
  return new Promise((resolve, reject) => {
    console.log(`[build] (${cwd}) ${cmd} ${args.join(" ")}`);
    const proc = spawn(cmd, args, { cwd, stdio: "inherit" });
    proc.on("exit", (code) => (code === 0 ? resolve() : reject(new Error(`${cmd} ${args.join(" ")} exited with code ${code}`))));
    proc.on("error", reject);
  });
}

/** Fetch the served index.html and return the main bundle it references. */
async function servedBundle(baseUrl) {
  try {
    const r = await fetch(`${baseUrl}/`);
    if (!r.ok) return null;
    const m = (await r.text()).match(/auspice\.main\.bundle\.[0-9a-f]+\.js/);
    return m ? m[0] : null;
  } catch {
    return null;
  }
}

async function assertServing(baseUrl, appDir) {
  const expected = mainBundle(appDir);
  const served = await servedBundle(baseUrl);
  if (served !== expected) {
    throw new Error(`server at ${baseUrl} serves ${served}, but ${appDir}/dist has ${expected}. ` +
      "Stop the other server (or let this script start its own) and retry.");
  }
}

/* ---------------------------------------------------------------- checkout */

async function prepareCheckout({ force, record }) {
  const label = checkoutLabel();
  // Recording needs to know which code dist/ was built from.
  const needsBuild = force || (record && !stampMatches(ROOT, label));
  if (record && !force && needsBuild) {
    console.log(`[build] dist/ isn't stamped as a build of ${label}; rebuilding so recorded snapshots are labelled correctly`);
  }
  await ensureTimingBuild({ force: needsBuild });
  if (needsBuild) writeStamp(ROOT, label);
  await startServer();
  await assertServing(BASE_URL, ROOT);
  return { label, commit: git(["rev-parse", "HEAD"]), appDir: ROOT, baseUrl: BASE_URL, stop: stopServer };
}

/* ---------------------------------------------------------------- worktree */

async function ensureWorktree(sha) {
  const dir = path.join(WORKTREE_DIR, sha);
  if (existsSync(path.join(dir, ".git"))) return dir;
  mkdirSync(WORKTREE_DIR, { recursive: true });
  git(["worktree", "prune"]);
  console.log(`[worktree] git worktree add --detach ${dir} ${sha}`);
  git(["worktree", "add", "--detach", dir, sha]);
  return dir;
}

/**
 * Reuse the checkout's node_modules when the lockfiles are identical (fast);
 * otherwise install the commit's own dependencies.
 */
async function ensureDeps(dir) {
  if (existsSync(path.join(dir, "node_modules"))) return;
  const same = readFileSync(path.join(dir, "package-lock.json"), "utf8") === readFileSync(path.join(ROOT, "package-lock.json"), "utf8");
  if (same) {
    console.log("[worktree] package-lock.json matches the checkout: symlinking its node_modules");
    symlinkSync(path.join(ROOT, "node_modules"), path.join(dir, "node_modules"), "dir");
  } else {
    console.log("[worktree] package-lock.json differs from the checkout: npm ci");
    await run("npm", ["ci", "--ignore-scripts"], dir);
  }
}

let worktreeServer = null;

async function serveWorktree(dir, port) {
  const baseUrl = `http://localhost:${port}`;
  if (await servedBundle(baseUrl)) {
    console.log(`[serve] reusing server already listening on ${baseUrl}`);
    await assertServing(baseUrl, dir);
    return baseUrl;
  }
  const logPath = path.join(HERE, ".server.log");
  const out = openSync(logPath, "a");
  console.log(`[serve] starting auspice view from ${dir} on :${port} (log: ${logPath})`);
  worktreeServer = spawn("node", ["auspice.js", "view", path.join(ROOT, "test/data"), path.join(ROOT, "test/fetched-jsons")], {
    cwd: dir, stdio: ["ignore", out, out], env: { ...process.env, PORT: String(port) },
  });
  const deadline = Date.now() + 60000;
  while (Date.now() < deadline) {
    if (await servedBundle(baseUrl)) {
      await assertServing(baseUrl, dir);
      console.log(`[serve] up at ${baseUrl}`);
      return baseUrl;
    }
    if (worktreeServer.exitCode !== null) throw new Error(`[serve] server exited early (code ${worktreeServer.exitCode}); see ${logPath}`);
    await sleep(500);
  }
  throw new Error(`[serve] server did not become ready within 60s; see ${logPath}`);
}

async function stopWorktreeServer() {
  if (worktreeServer && worktreeServer.exitCode === null) {
    worktreeServer.kill("SIGTERM");
    console.log("[serve] stopped spawned server");
  }
  worktreeServer = null;
}

async function prepareCommit(ref, { force }) {
  const commit = git(["rev-parse", "--verify", `${ref}^{commit}`]);
  const label = commit.slice(0, 12);
  const dir = await ensureWorktree(commit);
  await ensureDeps(dir);
  if (force || !stampMatches(dir, label)) {
    // Same flags as the checkout build (timers only log; they don't affect rendering).
    await run("node", ["auspice.js", "build", "--includeTiming"], dir);
    if (!mainBundle(dir)) throw new Error(`[build] no main bundle in ${dir}/dist after building`);
    writeStamp(dir, label);
  } else {
    console.log(`[build] reusing ${dir}/dist (stamped as ${label})`);
  }
  const baseUrl = await serveWorktree(dir, WORKTREE_PORT);
  return { label, commit, appDir: dir, baseUrl, stop: stopWorktreeServer };
}

/**
 * Build (if needed) and serve the requested code. Returns
 * {label, commit, appDir, baseUrl, stop}.
 */
export function prepareTarget({ commit, force = false, record = true }) {
  return commit ? prepareCommit(commit, { force }) : prepareCheckout({ force, record });
}

/** Stop any server this process started (for error paths). */
export async function stopAll() {
  await stopServer();
  await stopWorktreeServer();
}

export { WORKTREE_DIR };
