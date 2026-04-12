import path from "node:path";
import os from "node:os";
import crypto from "node:crypto";

export function dataDir(): string {
  return process.env.CCWM_DATA_DIR ?? path.join(os.homedir(), ".ccwm");
}

function dataDirHash(): string {
  return crypto.createHash("sha256").update(dataDir()).digest("hex").slice(0, 10);
}

export function lockFile(): string {
  return path.join(dataDir(), "router.lock.json");
}

export function configFile(): string {
  return path.join(dataDir(), "config.json");
}

export function ilinkAccountFile(): string {
  return path.join(dataDir(), "ilink", "account.json");
}

export function logDir(): string {
  return path.join(dataDir(), "logs");
}

export function pipePath(): string {
  if (process.platform === "win32") {
    return `\\\\.\\pipe\\ccwm-router-${dataDirHash()}`;
  }
  return path.join(dataDir(), "router.sock");
}
