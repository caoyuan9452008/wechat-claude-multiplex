import { describe, it, expect, beforeEach, afterEach } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { RouterDaemon } from "../../src/router/daemon.js";
import { MockChannelAdapter } from "../../src/channel/mock.js";
import { IpcClient } from "../../src/window/ipc-client.js";
import { pipePath } from "../../src/router/paths.js";
import { saveConfig } from "../../src/util/config.js";

describe("window death clears sticky and notifies", () => {
  let dir: string;
  let daemon: RouterDaemon | null = null;
  let channel: MockChannelAdapter;

  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "ccwm-wd-"));
    process.env.CCWM_DATA_DIR = dir;
    saveConfig({ allowedSenders: ["owner"] });
    channel = new MockChannelAdapter();
  });

  afterEach(async () => {
    if (daemon) await daemon.stop();
  });

  it("sends notice when sticky window disconnects", async () => {
    daemon = new RouterDaemon({ channel, idleShutdownMs: 60_000 });
    await daemon.start();

    const c = new IpcClient();
    await c.connect(pipePath());
    c.send({ type: "register", cwd: "D:\\a", name: "a", pid: 1, version: "1.0.0" });
    await new Promise((r) => setTimeout(r, 100));

    channel.inject({ text: "/switch a", from: "owner", messageId: "m0" });
    await new Promise((r) => setTimeout(r, 100));

    c.close();
    await new Promise((r) => setTimeout(r, 300));

    expect(channel.sent.some((s) => s.includes("已关闭"))).toBe(true);
  });
});
