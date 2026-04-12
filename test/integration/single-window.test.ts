import { describe, it, expect, beforeEach, afterEach } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { RouterDaemon } from "../../src/router/daemon.js";
import { MockChannelAdapter } from "../../src/channel/mock.js";
import { IpcClient } from "../../src/window/ipc-client.js";
import { pipePath } from "../../src/router/paths.js";
import { saveConfig } from "../../src/util/config.js";

describe("single window happy path", () => {
  let dir: string;
  let daemon: RouterDaemon | null = null;
  let channel: MockChannelAdapter;

  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "ccwm-sw-"));
    process.env.CCWM_DATA_DIR = dir;
    saveConfig({ allowedSenders: ["owner"] });
    channel = new MockChannelAdapter();
  });

  afterEach(async () => {
    if (daemon) await daemon.stop();
  });

  it("registers a window, routes a message, echoes a reply", async () => {
    daemon = new RouterDaemon({ channel, idleShutdownMs: 60_000 });
    await daemon.start();

    const client = new IpcClient();
    const received: unknown[] = [];
    client.on("message", (m) => received.push(m));
    await client.connect(pipePath());
    client.send({
      type: "register",
      cwd: "D:\\proj\\a",
      name: "a",
      pid: 100,
      version: "1.0.0",
    });
    await new Promise((r) => setTimeout(r, 100));

    // Select this window
    channel.inject({ text: "/switch a", from: "owner", messageId: "m0" });
    await new Promise((r) => setTimeout(r, 100));
    expect(channel.sent.some((s) => s.includes("已切换到 a"))).toBe(true);

    // Send a plain message → window should receive inbound-message
    channel.inject({ text: "hello", from: "owner", messageId: "m1" });
    await new Promise((r) => setTimeout(r, 100));
    expect(
      received.some(
        (m) =>
          typeof m === "object" &&
          m !== null &&
          "type" in m &&
          (m as { type: string }).type === "inbound-message"
      )
    ).toBe(true);

    // Window replies via outbound-reply → channel.sent should grow
    client.send({ type: "outbound-reply", text: "pong" });
    await new Promise((r) => setTimeout(r, 100));
    expect(channel.sent).toContain("pong");

    client.close();
  });
});
