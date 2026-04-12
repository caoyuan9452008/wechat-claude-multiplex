import { describe, it, expect, beforeEach, afterEach } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { IpcClient } from "../../src/window/ipc-client.js";
import { pipePath } from "../../src/router/paths.js";
import { saveConfig } from "../../src/util/config.js";
import { RouterDaemon } from "../../src/router/daemon.js";
import { MockChannelAdapter } from "../../src/channel/mock.js";

describe("race-free startup", () => {
  let dir: string;
  let daemon: RouterDaemon | null = null;
  let channel: MockChannelAdapter;

  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "ccwm-race-"));
    process.env.CCWM_DATA_DIR = dir;
    saveConfig({ allowedSenders: ["owner"] });
    channel = new MockChannelAdapter();
  });

  afterEach(async () => {
    if (daemon) await daemon.stop();
  });

  it("two clients both connect to a single router instance", async () => {
    // Start router in-process (stand-in for spawn)
    daemon = new RouterDaemon({ channel });
    await daemon.start();

    const c1 = new IpcClient();
    const c2 = new IpcClient();
    await Promise.all([c1.connect(pipePath()), c2.connect(pipePath())]);

    c1.send({ type: "register", cwd: "D:\\a", name: "a", pid: 1, version: "1.0.0" });
    c2.send({ type: "register", cwd: "D:\\b", name: "b", pid: 2, version: "1.0.0" });
    await new Promise((r) => setTimeout(r, 100));

    channel.inject({ text: "/list", from: "owner", messageId: "m1" });
    await new Promise((r) => setTimeout(r, 100));
    const listOutput = channel.sent.find((s) => s.includes("a") && s.includes("b"));
    expect(listOutput).toBeDefined();

    c1.close();
    c2.close();
  });
});
