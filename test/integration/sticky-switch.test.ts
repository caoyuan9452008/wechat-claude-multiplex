import { describe, it, expect, beforeEach, afterEach } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { RouterDaemon } from "../../src/router/daemon.js";
import { MockChannelAdapter } from "../../src/channel/mock.js";
import { IpcClient } from "../../src/window/ipc-client.js";
import { pipePath } from "../../src/router/paths.js";
import { saveConfig } from "../../src/util/config.js";

describe("sticky switch routing", () => {
  let dir: string;
  let daemon: RouterDaemon | null = null;
  let channel: MockChannelAdapter;

  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "ccwm-ss-"));
    process.env.CCWM_DATA_DIR = dir;
    saveConfig({ allowedSenders: ["owner"] });
    channel = new MockChannelAdapter();
  });

  afterEach(async () => {
    if (daemon) await daemon.stop();
  });

  it("routes messages to the currently sticky window", async () => {
    daemon = new RouterDaemon({ channel });
    await daemon.start();

    const cA = new IpcClient();
    const cB = new IpcClient();
    const seenA: unknown[] = [];
    const seenB: unknown[] = [];
    cA.on("message", (m) => seenA.push(m));
    cB.on("message", (m) => seenB.push(m));
    await cA.connect(pipePath());
    await cB.connect(pipePath());
    cA.send({ type: "register", cwd: "D:\\a", name: "a", pid: 1, version: "1.0.0" });
    cB.send({ type: "register", cwd: "D:\\b", name: "b", pid: 2, version: "1.0.0" });
    await new Promise((r) => setTimeout(r, 100));

    channel.inject({ text: "/switch a", from: "owner", messageId: "m0" });
    await new Promise((r) => setTimeout(r, 100));
    channel.inject({ text: "to a", from: "owner", messageId: "m1" });
    await new Promise((r) => setTimeout(r, 100));

    expect(seenA.some((m) => (m as { type: string }).type === "inbound-message")).toBe(true);
    expect(seenB.some((m) => (m as { type: string }).type === "inbound-message")).toBe(false);

    channel.inject({ text: "/switch b", from: "owner", messageId: "m2" });
    await new Promise((r) => setTimeout(r, 100));
    channel.inject({ text: "to b", from: "owner", messageId: "m3" });
    await new Promise((r) => setTimeout(r, 100));

    expect(seenB.some((m) => (m as { type: string }).type === "inbound-message")).toBe(true);

    cA.close();
    cB.close();
  });
});
