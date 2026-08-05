import { describe, it, expect, afterEach } from "vitest";
import path from "node:path";
import os from "node:os";
import fs from "node:fs";
import { IpcServer } from "../../src/router/ipc-server.js";
import { IpcClient } from "../../src/window/ipc-client.js";

function tmpPipePath(): string {
  if (process.platform === "win32") {
    return `\\\\.\\pipe\\ccwm-test-${Date.now()}-${Math.random()}`;
  }
  return path.join(fs.mkdtempSync(path.join(os.tmpdir(), "ccwm-recon-")), "sock");
}

describe("IpcClient reconnect via adoptFrom", () => {
  let server: IpcServer | null = null;
  afterEach(async () => {
    if (server) await server.close();
    server = null;
  });

  it("survives server restart by adopting a fresh socket into the existing client", async () => {
    const pipe = tmpPipePath();

    // Phase 1: server up, client connects, receives an ack.
    server = new IpcServer({ pipePath: pipe });
    server.onMessage((conn, msg) => {
      if (msg.type === "register") {
        conn.send({ type: "command-ack", command: "register", result: "ok" });
      }
    });
    await server.listen();

    const longLivedClient = new IpcClient();
    const seen: unknown[] = [];
    const disconnects: number[] = [];
    longLivedClient.on("message", (m) => seen.push(m));
    longLivedClient.on("disconnect", () => disconnects.push(Date.now()));
    // Swallow expected "ECONNRESET / EPIPE" noise from forced server close.
    longLivedClient.on("error", () => {});

    await longLivedClient.connect(pipe);
    longLivedClient.send({
      type: "register",
      cwd: "D:\\a",
      name: "a",
      pid: 1,
      version: "1.0.0",
    });

    await new Promise((r) => setTimeout(r, 100));
    expect(seen.length).toBe(1);

    // Phase 2: simulate router restart by closing the server, then bringing
    // a fresh server up on the same pipe.
    await server.close();
    await new Promise((r) => setTimeout(r, 100));
    expect(disconnects.length).toBeGreaterThanOrEqual(1);

    server = new IpcServer({ pipePath: pipe });
    let secondRegisters = 0;
    server.onMessage((conn, msg) => {
      if (msg.type === "register") {
        secondRegisters++;
        conn.send({ type: "command-ack", command: "register", result: "ok" });
      }
    });
    await server.listen();

    // Phase 3: emulate what bootstrap's reconnect loop does — create a
    // fresh IpcClient, then adopt its socket into the long-lived one. The
    // McpChannelServer would already be holding `longLivedClient`.
    const transient = new IpcClient();
    transient.on("error", () => {});
    await transient.connect(pipe);
    longLivedClient.adoptFrom(transient);

    longLivedClient.send({
      type: "register",
      cwd: "D:\\a",
      name: "a",
      pid: 1,
      version: "1.0.0",
    });

    await new Promise((r) => setTimeout(r, 100));
    expect(secondRegisters).toBe(1);
    // Should have received a fresh ack on the long-lived client.
    expect(seen.length).toBe(2);

    longLivedClient.close();
  });

  it("send is a safe no-op while disconnected", async () => {
    const client = new IpcClient();
    // No connect call → no socket. Send must not throw.
    expect(() =>
      client.send({
        type: "heartbeat",
      })
    ).not.toThrow();
  });
});
