import { describe, it, expect, beforeEach, afterEach } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { RouterDaemon } from "../../src/router/daemon.js";
import { MockChannelAdapter } from "../../src/channel/mock.js";
import { IpcClient } from "../../src/window/ipc-client.js";
import { pipePath } from "../../src/router/paths.js";
import { saveConfig } from "../../src/util/config.js";

describe("router daemon reconnect tolerance", () => {
  let dir: string;
  let daemon: RouterDaemon | null = null;
  let channel: MockChannelAdapter;

  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "ccwm-rc-"));
    process.env.CCWM_DATA_DIR = dir;
    saveConfig({ allowedSenders: ["owner"] });
    channel = new MockChannelAdapter();
  });

  afterEach(async () => {
    if (daemon) await daemon.stop();
  });

  it("accepts a second register with the same name (reconnect scenario)", async () => {
    daemon = new RouterDaemon({ channel, idleShutdownMs: 60_000 });
    await daemon.start();

    const c1 = new IpcClient();
    c1.on("error", () => {});
    const acks1: unknown[] = [];
    c1.on("message", (m) => acks1.push(m));
    await c1.connect(pipePath());
    c1.send({
      type: "register",
      cwd: "D:\\proj\\a",
      name: "a",
      pid: 100,
      version: "1.0.0",
    });
    await new Promise((r) => setTimeout(r, 100));
    expect(acks1.some(isOkAck)).toBe(true);

    // Simulate the window's MCP client reconnecting on a new socket while
    // router hasn't yet processed the close on the old one. The router
    // should evict the stale entry and accept the new registration.
    const c2 = new IpcClient();
    c2.on("error", () => {});
    const acks2: unknown[] = [];
    c2.on("message", (m) => acks2.push(m));
    await c2.connect(pipePath());
    c2.send({
      type: "register",
      cwd: "D:\\proj\\a",
      name: "a",
      pid: 100,
      version: "1.0.0",
    });
    await new Promise((r) => setTimeout(r, 200));

    expect(acks2.some(isOkAck)).toBe(true);
    expect(acks2.some(isDuplicateErr)).toBe(false);

    // Sending an inbound message should now reach c2, not c1.
    channel.inject({ text: "/switch a", from: "owner", messageId: "s1" });
    await new Promise((r) => setTimeout(r, 50));
    channel.inject({ text: "hi", from: "owner", messageId: "m1" });
    await new Promise((r) => setTimeout(r, 100));

    expect(
      acks2.some(
        (m) =>
          typeof m === "object" &&
          m !== null &&
          "type" in m &&
          (m as { type: string }).type === "inbound-message"
      )
    ).toBe(true);

    c1.close();
    c2.close();
  });
});

function isOkAck(m: unknown): boolean {
  return (
    typeof m === "object" &&
    m !== null &&
    "type" in m &&
    (m as { type: string }).type === "command-ack" &&
    "command" in m &&
    (m as { command: string }).command === "register" &&
    "result" in m &&
    (m as { result: string }).result === "ok"
  );
}

function isDuplicateErr(m: unknown): boolean {
  return (
    typeof m === "object" &&
    m !== null &&
    "type" in m &&
    (m as { type: string }).type === "error" &&
    "code" in m &&
    (m as { code: string }).code === "E_DUPLICATE_NAME"
  );
}
