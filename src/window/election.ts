import fs from "node:fs";
import { spawn } from "node:child_process";
import lockfile from "proper-lockfile";
import { IpcClient } from "./ipc-client.js";
import { lockFile, pipePath } from "../router/paths.js";
import { ensureDataDir } from "../util/config.js";

export interface ElectionResult {
  role: "creator" | "joiner";
  client: IpcClient;
}

export interface ElectionOptions {
  routerEntry: string; // path to bin/router.js (built) or router.ts (dev)
  waitReadyTimeoutMs?: number;
  bunExecutable?: string;
}

/**
 * Either spawns a detached router (if this process wins the lock),
 * or connects to an existing router. Returns a connected IpcClient.
 */
export async function electAndConnect(opts: ElectionOptions): Promise<ElectionResult> {
  ensureDataDir();
  const lock = lockFile();
  if (!fs.existsSync(lock)) {
    fs.writeFileSync(lock, JSON.stringify({ placeholder: true }), { mode: 0o600 });
  }

  let release: (() => Promise<void>) | null = null;
  try {
    release = await lockfile.lock(lock, { stale: 10_000, retries: 0 });
  } catch {
    // lock failed → somebody else is router; try to connect
    const client = await waitForRouterAndConnect(opts.waitReadyTimeoutMs ?? 5_000);
    return { role: "joiner", client };
  }

  // We have the lock → spawn router process
  const exec = opts.bunExecutable ?? process.execPath;
  const child = spawn(exec, [opts.routerEntry], {
    detached: true,
    stdio: "ignore",
    env: process.env,
  });
  child.unref();

  // Write lock content with pid
  fs.writeFileSync(
    lock,
    JSON.stringify({ pid: child.pid, pipe: pipePath(), startedAt: Date.now() }),
    { mode: 0o600 }
  );

  // Release the advisory lock immediately; router now owns the pipe.
  await release();
  release = null;

  const client = await waitForRouterAndConnect(opts.waitReadyTimeoutMs ?? 5_000);
  return { role: "creator", client };
}

async function waitForRouterAndConnect(timeoutMs: number): Promise<IpcClient> {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    try {
      const client = new IpcClient();
      await client.connect(pipePath(), 1_000);
      return client;
    } catch {
      await new Promise((r) => setTimeout(r, 200));
    }
  }
  throw new Error("router not reachable after timeout");
}
