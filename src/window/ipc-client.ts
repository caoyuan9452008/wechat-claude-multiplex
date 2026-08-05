import net from "node:net";
import { EventEmitter } from "node:events";
import { encodeNdjson, NdjsonDecoder } from "../protocol/framing.js";
import { parseIpcMessage, type IpcMessage } from "../protocol/messages.js";

export interface IpcClientEvents {
  message: (msg: IpcMessage) => void;
  disconnect: () => void;
  error: (err: Error) => void;
}

export class IpcClient extends EventEmitter {
  private socket: net.Socket | null = null;
  private decoder = new NdjsonDecoder();
  private pipePath: string | null = null;

  async connect(pipePath: string, timeoutMs = 5_000): Promise<void> {
    const socket = net.createConnection(pipePath);

    await new Promise<void>((resolve, reject) => {
      const t = setTimeout(() => {
        socket.destroy();
        reject(new Error("ipc connect timeout"));
      }, timeoutMs);
      socket.once("connect", () => {
        clearTimeout(t);
        resolve();
      });
      socket.once("error", (err) => {
        clearTimeout(t);
        reject(err);
      });
    });

    this.pipePath = pipePath;
    this.attachSocket(socket);
  }

  /**
   * Take over `other`'s underlying socket. Used by reconnect logic so existing
   * holders of this IpcClient (e.g. McpChannelServer) keep working while the
   * physical connection is swapped out underneath.
   */
  adoptFrom(other: IpcClient): void {
    const next = other.socket;
    if (!next) throw new Error("cannot adopt: source IpcClient has no socket");
    other.socket = null;
    other.decoder = new NdjsonDecoder();
    if (other.pipePath) this.pipePath = other.pipePath;
    this.detachCurrentSocket();
    this.decoder = new NdjsonDecoder();
    this.attachSocket(next);
  }

  getPipePath(): string | null {
    return this.pipePath;
  }

  private attachSocket(socket: net.Socket): void {
    this.socket = socket;

    socket.on("data", (chunk) => {
      try {
        for (const raw of this.decoder.push(chunk)) {
          this.emit("message", parseIpcMessage(raw));
        }
      } catch (err) {
        this.emit("error", err instanceof Error ? err : new Error(String(err)));
      }
    });

    const onDisconnect = () => {
      if (this.socket === socket) {
        this.socket = null;
        this.emit("disconnect");
      }
    };
    socket.on("end", onDisconnect);
    socket.on("close", onDisconnect);
    socket.on("error", (err) => this.emit("error", err));
  }

  private detachCurrentSocket(): void {
    const s = this.socket;
    if (!s) return;
    s.removeAllListeners("data");
    s.removeAllListeners("end");
    s.removeAllListeners("close");
    s.removeAllListeners("error");
    try {
      s.destroy();
    } catch {
      /* ignore */
    }
    this.socket = null;
  }

  send(msg: IpcMessage): void {
    const s = this.socket;
    if (!s || s.destroyed) {
      // Connection is down (likely awaiting reconnect). Drop the message
      // silently — heartbeats are periodic and outbound replies during a
      // disconnect window are vanishingly rare.
      return;
    }
    s.write(encodeNdjson(msg));
  }

  close(): void {
    this.detachCurrentSocket();
    this.pipePath = null;
  }
}
