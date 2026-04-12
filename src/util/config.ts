import fs from "node:fs";
import path from "node:path";
import { configFile, dataDir } from "../router/paths.js";

export interface Config {
  allowedSenders: string[];
}

const DEFAULT: Config = { allowedSenders: [] };

export function loadConfig(): Config {
  const file = configFile();
  if (!fs.existsSync(file)) return { ...DEFAULT };
  const parsed = JSON.parse(fs.readFileSync(file, "utf8")) as Partial<Config>;
  return { ...DEFAULT, ...parsed };
}

export function saveConfig(cfg: Config): void {
  const file = configFile();
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(cfg, null, 2), { mode: 0o600 });
}

export function addAllowedSender(userId: string): void {
  const cfg = loadConfig();
  if (!cfg.allowedSenders.includes(userId)) {
    cfg.allowedSenders.push(userId);
    saveConfig(cfg);
  }
}

export function ensureDataDir(): void {
  fs.mkdirSync(dataDir(), { recursive: true });
}
