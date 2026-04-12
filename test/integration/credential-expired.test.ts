import { describe, it, expect, beforeEach, afterEach } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { RouterDaemon } from "../../src/router/daemon.js";
import { MockChannelAdapter } from "../../src/channel/mock.js";
import { IpcClient } from "../../src/window/ipc-client.js";
import { pipePath } from "../../src/router/paths.js";
import { saveConfig } from "../../src/util/config.js";

describe("credential expired broadcast", () => {
  let dir: string;
  let daemon: RouterDaemon | null = null;
  let channel: MockChannelAdapter;

  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "ccwm-ce-"));
    process.env.CCWM_DATA_DIR = dir;
    saveConfig({ allowedSenders: ["owner"] });
    channel = new MockChannelAdapter();
  });

  afterEach(async () => {
    if (daemon) await daemon.stop();
  });

  it("pushes credential-expired to all connected windows", async () => {
    daemon = new RouterDaemon({ channel });
    await daemon.start();

    const c = new IpcClient();
    const seen: unknown[] = [];
    c.on("message", (m) => seen.push(m));
    await c.connect(pipePath());
    c.send({ type: "register", cwd: "D:\\a", name: "a", pid: 1, version: "1.0.0" });
    await new Promise((r) => setTimeout(r, 100));

    channel.injectError({
      kind: "credential-expired",
      code: "E_AUTH",
      message: "401",
    });
    await new Promise((r) => setTimeout(r, 100));

    expect(
      seen.some((m) => (m as { type: string }).type === "credential-expired")
    ).toBe(true);

    c.close();
  });
});
