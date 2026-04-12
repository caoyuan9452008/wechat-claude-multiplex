import fs from "node:fs";
import path from "node:path";
import { logDir } from "../router/paths.js";

export type LogLevel = "info" | "warn" | "error" | "debug";

export class FileLogger {
  private stream: fs.WriteStream;

  constructor(fileName: string) {
    fs.mkdirSync(logDir(), { recursive: true });
    this.stream = fs.createWriteStream(path.join(logDir(), fileName), { flags: "a" });
  }

  log(level: LogLevel, msg: string, meta: Record<string, unknown> = {}): void {
    const line =
      JSON.stringify({ ts: new Date().toISOString(), level, msg, ...meta }) + "\n";
    this.stream.write(line);
    if (level === "error" || process.env.CCWM_DEBUG) {
      process.stderr.write(line);
    }
  }

  info(msg: string, meta?: Record<string, unknown>): void {
    this.log("info", msg, meta);
  }
  warn(msg: string, meta?: Record<string, unknown>): void {
    this.log("warn", msg, meta);
  }
  error(msg: string, meta?: Record<string, unknown>): void {
    this.log("error", msg, meta);
  }

  close(): void {
    this.stream.end();
  }
}
