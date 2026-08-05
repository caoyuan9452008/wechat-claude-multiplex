import fs from "node:fs";
import { WindowRegistry } from "./registry.js";
import { RouterCore } from "./core.js";
import { IpcServer, type IpcConnection } from "./ipc-server.js";
import { lockFile, pipePath } from "./paths.js";
import { loadConfig, ensureDataDir } from "../util/config.js";
import { FileLogger } from "../util/logger.js";
import type { ChannelAdapter } from "../channel/adapter.js";
import type { IpcMessage, RegisterMsg } from "../protocol/messages.js";

export interface DaemonOptions {
  channel: ChannelAdapter;
  heartbeatSweepMs?: number;
  idleShutdownMs?: number;
}

export class RouterDaemon {
  private readonly channel: ChannelAdapter;
  private readonly registry = new WindowRegistry();
  private readonly core: RouterCore;
  private readonly ipc: IpcServer;
  private readonly logger = new FileLogger("router.log");
  private readonly connByWindowName = new Map<string, string>();
  private sweepTimer: NodeJS.Timeout | null = null;
  private shutdownTimer: NodeJS.Timeout | null = null;
  private readonly idleShutdownMs: number;
  private readonly heartbeatSweepMs: number;
  private stopped = false;

  constructor(opts: DaemonOptions) {
    this.channel = opts.channel;
    this.heartbeatSweepMs = opts.heartbeatSweepMs ?? 60_000;
    this.idleShutdownMs = opts.idleShutdownMs ?? 60_000;
    const cfg = loadConfig();
    this.core = new RouterCore({
      registry: this.registry,
      allowedSenders: cfg.allowedSenders,
      sendToChannel: (t) => this.channel.sendMessage(t),
    });
    this.ipc = new IpcServer({ pipePath: pipePath() });
  }

  async start(): Promise<void> {
    ensureDataDir();
    fs.writeFileSync(
      lockFile(),
      JSON.stringify({ pid: process.pid, pipe: pipePath(), startedAt: Date.now() }, null, 2),
      { mode: 0o600 }
    );

    this.ipc.onMessage((conn, msg) => this.handleIpcMessage(conn, msg));
    this.ipc.onClose((conn) => this.handleIpcClose(conn));
    await this.ipc.listen();

    this.channel.onMessage((m) => {
      void this.core.route({
        type: "inbound-message",
        from: m.from,
        text: m.text,
        messageId: m.messageId,
      }).then((result) => {
        if (result.kind === "command-handled" && result.stopTarget) {
          const w = this.registry.get(result.stopTarget);
          if (w) {
            w.send({ type: "cancel-request" });
            this.logger.info("cancel-request sent", { target: result.stopTarget });
          }
        }
      });
    });
    this.channel.onError((err) => {
      if (err.kind === "credential-expired") {
        for (const w of this.registry.list()) {
          w.send({ type: "credential-expired" });
        }
        this.logger.warn("credential expired, entering idle");
      }
    });
    await this.channel.start();

    this.sweepTimer = setInterval(() => this.sweep(), this.heartbeatSweepMs);
    this.startShutdownTimerIfEmpty();
    this.logger.info("daemon started");
  }

  async stop(): Promise<void> {
    if (this.stopped) return;
    this.stopped = true;
    if (this.sweepTimer) clearInterval(this.sweepTimer);
    if (this.shutdownTimer) clearTimeout(this.shutdownTimer);
    await this.ipc.close();
    await this.channel.stop();
    try {
      fs.rmSync(lockFile());
    } catch {
      /* ignore */
    }
    this.logger.info("daemon stopped");
    this.logger.close();
  }

  private handleIpcMessage(conn: IpcConnection, msg: IpcMessage): void {
    switch (msg.type) {
      case "register":
        this.handleRegister(conn, msg);
        return;
      case "heartbeat": {
        const name = this.findNameByConn(conn.id);
        if (name) this.registry.markHeartbeat(name);
        return;
      }
      case "outbound-reply": {
        const sendPromise =
          msg.to !== undefined
            ? this.channel.sendMessage(msg.text, msg.to)
            : this.channel.sendMessage(msg.text);
        void sendPromise.catch((err) =>
          this.logger.error("channel send failed", { err: String(err) })
        );
        return;
      }
      case "outbound-media": {
        const sendPromise = this.channel.sendMedia(msg.filePath, msg.to, {
          ...(msg.kind ? { kind: msg.kind } : {}),
          ...(msg.caption !== undefined ? { caption: msg.caption } : {}),
        });
        void sendPromise.catch((err) =>
          this.logger.error("channel sendMedia failed", {
            err: String(err),
            filePath: msg.filePath,
          })
        );
        return;
      }
      default:
        this.logger.warn("unexpected ipc msg from window", { type: msg.type });
    }
  }

  private handleRegister(conn: IpcConnection, msg: RegisterMsg): void {
    let result = this.registry.register({
      name: msg.name,
      cwd: msg.cwd,
      pid: msg.pid,
      registeredAt: Date.now(),
      lastSeen: Date.now(),
      send: (m) => conn.send(m),
      close: () => conn.close(),
    });
    if (result.kind === "duplicate-name") {
      // Likely a reconnect from the same window where the old socket's close
      // event hasn't been processed yet. Evict the stale entry and accept the
      // new connection so reconnects always succeed.
      const existingConnId = this.connByWindowName.get(msg.name);
      this.registry.unregister(msg.name);
      if (existingConnId) this.connByWindowName.delete(msg.name);
      this.core.onWindowRemoved(msg.name);
      this.logger.info("evicted stale registration for reconnect", {
        name: msg.name,
      });
      result = this.registry.register({
        name: msg.name,
        cwd: msg.cwd,
        pid: msg.pid,
        registeredAt: Date.now(),
        lastSeen: Date.now(),
        send: (m) => conn.send(m),
        close: () => conn.close(),
      });
    }
    if (result.kind === "ok") {
      this.connByWindowName.set(msg.name, conn.id);
      conn.send({
        type: "command-ack",
        command: "register",
        result: "ok",
      });
      this.cancelShutdownTimer();
      this.logger.info("window registered", { name: msg.name, pid: msg.pid });
    } else {
      conn.send({
        type: "error",
        code: "E_DUPLICATE_NAME",
        message: `name ${msg.name} already registered`,
      });
    }
  }

  private handleIpcClose(conn: IpcConnection): void {
    if (this.stopped) return;
    const name = this.findNameByConn(conn.id);
    if (!name) return;
    this.registry.unregister(name);
    this.connByWindowName.delete(name);
    this.core.onWindowRemoved(name);
    this.logger.info("window disconnected", { name });
    this.startShutdownTimerIfEmpty();
  }

  private findNameByConn(connId: string): string | null {
    for (const [name, id] of this.connByWindowName.entries()) {
      if (id === connId) return name;
    }
    return null;
  }

  private sweep(): void {
    const dead = this.registry.sweepDead(90_000);
    for (const name of dead) {
      this.connByWindowName.delete(name);
      this.core.onWindowRemoved(name);
      this.logger.warn("window swept (heartbeat timeout)", { name });
    }
    this.startShutdownTimerIfEmpty();
  }

  private startShutdownTimerIfEmpty(): void {
    if (!this.registry.isEmpty()) return;
    if (this.shutdownTimer) return;
    this.shutdownTimer = setTimeout(() => {
      void this.stop().then(() => process.exit(0));
    }, this.idleShutdownMs);
  }

  private cancelShutdownTimer(): void {
    if (this.shutdownTimer) {
      clearTimeout(this.shutdownTimer);
      this.shutdownTimer = null;
    }
  }
}
