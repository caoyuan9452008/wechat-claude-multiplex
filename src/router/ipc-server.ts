import net from "node:net";
import { randomUUID } from "node:crypto";
import { encodeNdjson, NdjsonDecoder } from "../protocol/framing.js";
import { parseIpcMessage, type IpcMessage } from "../protocol/messages.js";

export interface IpcConnection {
  id: string;
  send: (msg: IpcMessage) => void;
  close: () => void;
}

export interface IpcServerOptions {
  pipePath: string;
}

type MessageHandler = (conn: IpcConnection, msg: IpcMessage) => void;
type CloseHandler = (conn: IpcConnection) => void;

export class IpcServer {
  private readonly pipePath: string;
  private server: net.Server | null = null;
  private messageHandlers: MessageHandler[] = [];
  private closeHandlers: CloseHandler[] = [];
  private connections = new Map<string, IpcConnection>();

  constructor(opts: IpcServerOptions) {
    this.pipePath = opts.pipePath;
  }

  onMessage(h: MessageHandler): void {
    this.messageHandlers.push(h);
  }

  onClose(h: CloseHandler): void {
    this.closeHandlers.push(h);
  }

  async listen(): Promise<void> {
    const server = net.createServer((socket) => this.handleSocket(socket));
    this.server = server;
    await new Promise<void>((resolve, reject) => {
      const onError = (err: Error) => reject(err);
      server.once("error", onError);
      server.listen(this.pipePath, () => {
        server.removeListener("error", onError);
        resolve();
      });
    });
  }

  private handleSocket(socket: net.Socket): void {
    const id = randomUUID();
    const decoder = new NdjsonDecoder();
    const conn: IpcConnection = {
      id,
      send: (msg) => {
        socket.write(encodeNdjson(msg));
      },
      close: () => {
        socket.destroy();
      },
    };
    this.connections.set(id, conn);

    socket.on("data", (chunk) => {
      try {
        for (const raw of decoder.push(chunk)) {
          const msg = parseIpcMessage(raw);
          for (const h of this.messageHandlers) h(conn, msg);
        }
      } catch (err) {
        conn.send({
          type: "error",
          code: "E_PARSE",
          message: err instanceof Error ? err.message : String(err),
        });
      }
    });

    let done = false;
    const onDone = () => {
      if (done) return;
      done = true;
      this.connections.delete(id);
      for (const h of this.closeHandlers) h(conn);
    };
    socket.on("end", onDone);
    socket.on("close", onDone);
    socket.on("error", () => onDone());
  }

  async close(): Promise<void> {
    for (const c of this.connections.values()) c.close();
    this.connections.clear();
    if (!this.server) return;
    const server = this.server;
    this.server = null;
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
}
