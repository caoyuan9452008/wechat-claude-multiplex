import { describe, it, expect, beforeEach } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { loadConfig, saveConfig, addAllowedSender } from "../../src/util/config.js";

function tmpDir(): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), "ccwm-cfg-"));
}

describe("util/config", () => {
  let dir: string;
  beforeEach(() => {
    dir = tmpDir();
    process.env.CCWM_DATA_DIR = dir;
  });

  it("loadConfig returns defaults when missing", () => {
    const cfg = loadConfig();
    expect(cfg.allowedSenders).toEqual([]);
  });

  it("saveConfig then loadConfig round trips", () => {
    saveConfig({ allowedSenders: ["user1"] });
    expect(loadConfig().allowedSenders).toEqual(["user1"]);
  });

  it("addAllowedSender deduplicates", () => {
    addAllowedSender("u1");
    addAllowedSender("u1");
    addAllowedSender("u2");
    expect(loadConfig().allowedSenders).toEqual(["u1", "u2"]);
  });
});
