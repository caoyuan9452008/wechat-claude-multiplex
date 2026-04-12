#!/usr/bin/env node
import path from "node:path";
import url from "node:url";
import { bootstrap } from "../window/bootstrap.js";

const here = path.dirname(url.fileURLToPath(import.meta.url));
const routerEntry = path.resolve(here, "./router.js");

void bootstrap({ routerEntry }).catch((err) => {
  console.error("ccwm bootstrap failed:", err);
  process.exit(1);
});
