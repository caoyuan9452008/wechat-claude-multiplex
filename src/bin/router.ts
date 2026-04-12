#!/usr/bin/env node
import { RouterDaemon } from "../router/daemon.js";
import { IlinkAdapter } from "../channel/ilink.js";

async function main(): Promise<void> {
  const channel = new IlinkAdapter();
  const daemon = new RouterDaemon({ channel });
  await daemon.start();
  process.on("SIGINT", () => void daemon.stop().then(() => process.exit(0)));
  process.on("SIGTERM", () => void daemon.stop().then(() => process.exit(0)));
}

void main().catch((err) => {
  console.error(err);
  process.exit(1);
});
