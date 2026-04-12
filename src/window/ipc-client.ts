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
  private readonly decoder = new NdjsonDecoder();

  async connect(pipePath: string, timeoutMs = 5_000): Promise<void> {
    const socket = net.createConnection(pipePath);
    this.socket = socket;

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

    socket.on("data", (chunk) => {
      try {
        for (const raw of this.decoder.push(chunk)) {
          this.emit("message", parseIpcMessage(raw));
        }
      } catch (err) {
        this.emit("error", err instanceof Error ? err : new Error(String(err)));
      }
    });
    socket.on("end", () => this.emit("disconnect"));
    socket.on("close", () => this.emit("disconnect"));
    socket.on("error", (err) => this.emit("error", err));
  }

  send(msg: IpcMessage): void {
    if (!this.socket) throw new Error("not connected");
    this.socket.write(encodeNdjson(msg));
  }

  close(): void {
    this.socket?.destroy();
    this.socket = null;
  }
}
