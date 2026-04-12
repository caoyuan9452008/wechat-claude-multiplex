import { describe, it, expect, afterEach } from "vitest";
import net from "node:net";
import path from "node:path";
import os from "node:os";
import fs from "node:fs";
import { IpcServer } from "../../src/router/ipc-server.js";
import { encodeNdjson, NdjsonDecoder } from "../../src/protocol/framing.js";

function tmpPipePath(): string {
  if (process.platform === "win32") {
    return `\\\\.\\pipe\\ccwm-test-${Date.now()}-${Math.random()}`;
  }
  return path.join(fs.mkdtempSync(path.join(os.tmpdir(), "ccwm-ipc-")), "sock");
}

describe("IpcServer loopback", () => {
  let server: IpcServer | null = null;
  afterEach(async () => {
    if (server) await server.close();
    server = null;
  });

  it("accepts a client, receives a message, echoes back", async () => {
    const pipe = tmpPipePath();
    server = new IpcServer({ pipePath: pipe });

    const received: unknown[] = [];
    server.onMessage((conn, msg) => {
      received.push(msg);
      conn.send({
        type: "command-ack",
        command: "echo",
        result: JSON.stringify(msg),
      });
    });

    await server.listen();

    const client = await new Promise<net.Socket>((resolve, reject) => {
      const s = net.createConnection(pipe);
      s.once("connect", () => resolve(s));
      s.once("error", reject);
    });

    const decoder = new NdjsonDecoder();
    const incoming: unknown[] = [];
    client.on("data", (chunk) => {
      for (const m of decoder.push(chunk)) incoming.push(m);
    });

    client.write(
      encodeNdjson({
        type: "register",
        cwd: "D:\\a",
        name: "a",
        pid: 1,
        version: "1.0.0",
      })
    );

    await new Promise((r) => setTimeout(r, 100));

    expect(received.length).toBe(1);
    expect(incoming.length).toBe(1);
    client.destroy();
  });

  it("removes connection on client disconnect", async () => {
    const pipe = tmpPipePath();
    server = new IpcServer({ pipePath: pipe });
    const closed: string[] = [];
    server.onClose((conn) => closed.push(conn.id));

    await server.listen();

    const client = net.createConnection(pipe);
    await new Promise((r) => client.once("connect", r));
    client.destroy();
    await new Promise((r) => setTimeout(r, 100));

    expect(closed.length).toBe(1);
  });

  it("IpcClient round trip with IpcServer", async () => {
    const pipe = tmpPipePath();
    server = new IpcServer({ pipePath: pipe });
    server.onMessage((conn, msg) => {
      if (msg.type === "register") {
        conn.send({ type: "command-ack", command: "register", result: "ok" });
      }
    });
    await server.listen();

    const { IpcClient } = await import("../../src/window/ipc-client.js");
    const client = new IpcClient();
    const seen: unknown[] = [];
    client.on("message", (m) => seen.push(m));
    await client.connect(pipe);
    client.send({
      type: "register",
      cwd: "D:\\a",
      name: "a",
      pid: 1,
      version: "1.0.0",
    });

    await new Promise((r) => setTimeout(r, 100));
    expect(seen.length).toBe(1);
    client.close();
  });
});
