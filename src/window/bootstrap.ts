import path from "node:path";
import { electAndConnect } from "./election.js";
import { IpcClient } from "./ipc-client.js";
import { McpChannelServer } from "./mcp-channel.js";
import { FileLogger } from "../util/logger.js";

export interface BootstrapOptions {
  routerEntry: string;
}

const RECONNECT_INITIAL_DELAY_MS = 1_000;
const RECONNECT_MAX_DELAY_MS = 30_000;

export async function bootstrap(opts: BootstrapOptions): Promise<void> {
  const cwd = process.cwd();
  const name = path.basename(cwd);
  const logger = new FileLogger(`window-${name}.log`);

  const { client } = await electAndConnect({ routerEntry: opts.routerEntry });

  const sendRegister = () => {
    client.send({
      type: "register",
      cwd,
      name,
      pid: process.pid,
      version: "1.0.0",
    });
  };

  sendRegister();

  // Heartbeat loop (send is a safe no-op when socket is down)
  const hb = setInterval(() => {
    client.send({ type: "heartbeat" });
  }, 30_000);
  hb.unref?.();

  // Reconnect loop: if router restarts or the pipe closes, keep re-electing
  // and re-registering until we're back online. This is what keeps a window
  // visible in `/list` for the lifetime of the Claude Code process.
  let reconnecting = false;
  client.on("disconnect", () => {
    if (reconnecting) return;
    reconnecting = true;
    logger.warn("ipc disconnected, will attempt reconnect");
    void reconnectLoop({
      client,
      routerEntry: opts.routerEntry,
      onRegistered: () => {
        reconnecting = false;
        sendRegister();
        logger.info("ipc reconnected, re-registered", { window: name });
      },
      logger,
    });
  });

  // Surface unexpected errors but don't crash the process — disconnect
  // handler will drive recovery.
  client.on("error", (err) => {
    logger.warn("ipc error", { err: err.message });
  });

  // Start MCP server on stdio
  const mcp = new McpChannelServer({ ipc: client, windowName: name });
  await mcp.run();
}

interface ReconnectLoopArgs {
  client: IpcClient;
  routerEntry: string;
  onRegistered: () => void;
  logger: FileLogger;
}

async function reconnectLoop(args: ReconnectLoopArgs): Promise<void> {
  let delay = RECONNECT_INITIAL_DELAY_MS;
  // Loop forever — the Claude Code process owns our lifetime; if the user
  // exits Claude, this whole node process dies with it.
  // eslint-disable-next-line no-constant-condition
  while (true) {
    await sleep(delay);
    try {
      const { client: fresh } = await electAndConnect({
        routerEntry: args.routerEntry,
      });
      // Move the freshly connected socket into the long-lived client
      // instance held by McpChannelServer.
      args.client.adoptFrom(fresh);
      args.onRegistered();
      return;
    } catch (err) {
      args.logger.warn("reconnect attempt failed", {
        err: err instanceof Error ? err.message : String(err),
        nextDelayMs: delay,
      });
      delay = Math.min(delay * 2, RECONNECT_MAX_DELAY_MS);
    }
  }
}

function sleep(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms));
}
