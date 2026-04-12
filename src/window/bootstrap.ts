import path from "node:path";
import { electAndConnect } from "./election.js";
import { McpChannelServer } from "./mcp-channel.js";

export interface BootstrapOptions {
  routerEntry: string;
}

export async function bootstrap(opts: BootstrapOptions): Promise<void> {
  const cwd = process.cwd();
  const name = path.basename(cwd);

  const { client } = await electAndConnect({ routerEntry: opts.routerEntry });

  // Register
  client.send({
    type: "register",
    cwd,
    name,
    pid: process.pid,
    version: "1.0.0",
  });

  // Heartbeat loop
  const hb = setInterval(() => {
    client.send({ type: "heartbeat" });
  }, 30_000);
  hb.unref?.();

  // Start MCP server on stdio
  const mcp = new McpChannelServer({ ipc: client, windowName: name });
  await mcp.run();
}
