# Multi-Window WeChat Bridge Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Build a Windows-first TypeScript daemon that routes a single WeChat official bot's messages to one of several running Claude Code windows via a sticky-session model, with auto-spawning router, MCP channel capability, and iLink (ClawBot) adapter.

**Architecture:** Three layers — Channel (iLink HTTP), Router (single detached daemon with IPC server + sticky state), Window (per-Claude-Code MCP server acting as IPC client that also implements `claude/channel`). First window auto-spawns router via `proper-lockfile` election; last window closure triggers 60s shutdown timer. See `docs/superpowers/specs/2026-04-11-multi-window-wechat-bridge-design.md` for full rationale.

**Tech Stack:** TypeScript strict · Bun ≥ 1.0 (Node 20+ fallback) · `@modelcontextprotocol/sdk` · `zod` · `proper-lockfile` · Node `net` (Named Pipe / Unix Socket) · `vitest` for tests

---

## File Structure

Plan creates a single package at `D:\AI Project\cc-wechat-multiplex\`. Every source file has one clear responsibility; no file exceeds ~200 lines.

```
src/
├── channel/
│   ├── adapter.ts           # ChannelAdapter interface + common types
│   ├── ilink.ts             # IlinkAdapter: HTTP longpoll + send
│   └── mock.ts              # MockChannelAdapter for tests
├── protocol/
│   ├── messages.ts          # zod schemas for all IPC messages
│   └── framing.ts           # NDJSON encode/decode helpers
├── router/
│   ├── registry.ts          # WindowRegistry (CRUD + heartbeat)
│   ├── commands.ts          # CommandHandler (/switch /list /current)
│   ├── core.ts              # RouterCore (route decision)
│   ├── ipc-server.ts        # IpcServer (Named Pipe/UDS server)
│   ├── daemon.ts            # Router process entry + assembly
│   └── paths.ts             # ~/.ccwm/* path helpers
├── window/
│   ├── ipc-client.ts        # IpcClient (connects to router)
│   ├── election.ts          # Lock-file election + spawn-or-connect
│   ├── mcp-channel.ts       # claude/channel capability implementation
│   └── bootstrap.ts         # Entry: election → connect → register → serve MCP
├── bin/
│   ├── router.ts            # Router process entry (spawned)
│   ├── mcp.ts               # MCP server entry (from .mcp.json)
│   └── login.ts             # `ccwm login` — interactive QR flow
├── util/
│   ├── logger.ts            # File logger with redaction
│   └── config.ts            # ~/.ccwm/config.json read/write
test/
├── unit/
│   ├── registry.test.ts
│   ├── commands.test.ts
│   ├── core.test.ts
│   ├── messages.test.ts
│   └── framing.test.ts
└── integration/
    ├── ipc-loopback.test.ts
    ├── single-window.test.ts
    ├── race-startup.test.ts
    ├── sticky-switch.test.ts
    ├── window-death.test.ts
    └── credential-expired.test.ts
```

---

## Task 1: Bootstrap project

**Files:**
- Create: `package.json`
- Create: `tsconfig.json`
- Create: `vitest.config.ts`
- Create: `.gitignore`
- Create: `README.md` (minimal)

- [ ] **Step 1: Create package.json**

Write to `package.json`:
```json
{
  "name": "ccwm",
  "version": "0.1.0",
  "private": true,
  "type": "module",
  "bin": {
    "ccwm-router": "./dist/bin/router.js",
    "ccwm-mcp": "./dist/bin/mcp.js",
    "ccwm": "./dist/bin/login.js"
  },
  "scripts": {
    "build": "tsc -p tsconfig.json",
    "test": "vitest run",
    "test:watch": "vitest",
    "typecheck": "tsc -p tsconfig.json --noEmit"
  },
  "dependencies": {
    "@modelcontextprotocol/sdk": "^1.0.0",
    "proper-lockfile": "^4.1.2",
    "zod": "^3.23.0"
  },
  "devDependencies": {
    "@types/node": "^20.0.0",
    "@types/proper-lockfile": "^4.1.4",
    "typescript": "^5.5.0",
    "vitest": "^2.0.0"
  }
}
```

- [ ] **Step 2: Create tsconfig.json**

Write to `tsconfig.json`:
```json
{
  "compilerOptions": {
    "target": "ES2022",
    "module": "ESNext",
    "moduleResolution": "Bundler",
    "strict": true,
    "esModuleInterop": true,
    "skipLibCheck": true,
    "resolveJsonModule": true,
    "outDir": "dist",
    "rootDir": "src",
    "declaration": true,
    "sourceMap": true,
    "noUncheckedIndexedAccess": true,
    "noImplicitOverride": true,
    "exactOptionalPropertyTypes": true
  },
  "include": ["src/**/*"],
  "exclude": ["node_modules", "dist", "test"]
}
```

- [ ] **Step 3: Create vitest.config.ts**

Write to `vitest.config.ts`:
```ts
import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    globals: false,
    environment: "node",
    include: ["test/**/*.test.ts"],
    testTimeout: 10_000,
  },
});
```

- [ ] **Step 4: Create .gitignore**

Write to `.gitignore`:
```
node_modules/
dist/
*.log
.DS_Store
.env
.env.local
```

- [ ] **Step 5: Install and typecheck**

Run: `bun install && bun run typecheck`
Expected: no output (empty src passes strict tsc).

- [ ] **Step 6: Commit**

```bash
git init
git add package.json tsconfig.json vitest.config.ts .gitignore
git commit -m "chore: bootstrap ccwm package with tsconfig and vitest"
```

---

## Task 2: Protocol schemas (zod)

**Files:**
- Create: `src/protocol/messages.ts`
- Create: `test/unit/messages.test.ts`

- [ ] **Step 1: Write failing tests**

Write to `test/unit/messages.test.ts`:
```ts
import { describe, it, expect } from "vitest";
import {
  RegisterMsg,
  OutboundReplyMsg,
  HeartbeatMsg,
  InboundMessageMsg,
  CredentialExpiredMsg,
  ErrorMsg,
  parseIpcMessage,
  PROTOCOL_VERSION,
} from "../../src/protocol/messages.js";

describe("protocol/messages", () => {
  it("RegisterMsg parses valid payload", () => {
    const r = RegisterMsg.parse({
      type: "register",
      cwd: "D:\\proj\\a",
      name: "a",
      pid: 1234,
      version: PROTOCOL_VERSION,
    });
    expect(r.name).toBe("a");
  });

  it("RegisterMsg rejects missing pid", () => {
    expect(() =>
      RegisterMsg.parse({ type: "register", cwd: "x", name: "a", version: PROTOCOL_VERSION })
    ).toThrow();
  });

  it("OutboundReplyMsg requires text", () => {
    const m = OutboundReplyMsg.parse({ type: "outbound-reply", text: "hi" });
    expect(m.text).toBe("hi");
  });

  it("HeartbeatMsg minimal", () => {
    expect(HeartbeatMsg.parse({ type: "heartbeat" }).type).toBe("heartbeat");
  });

  it("InboundMessageMsg carries message id", () => {
    const m = InboundMessageMsg.parse({
      type: "inbound-message",
      text: "hello",
      from: "u1",
      messageId: "m1",
    });
    expect(m.messageId).toBe("m1");
  });

  it("CredentialExpiredMsg minimal", () => {
    expect(CredentialExpiredMsg.parse({ type: "credential-expired" }).type).toBe(
      "credential-expired"
    );
  });

  it("ErrorMsg carries code and message", () => {
    const m = ErrorMsg.parse({ type: "error", code: "E_FOO", message: "boom" });
    expect(m.code).toBe("E_FOO");
  });

  it("parseIpcMessage dispatches by type", () => {
    const m = parseIpcMessage({ type: "heartbeat" });
    expect(m.type).toBe("heartbeat");
  });

  it("parseIpcMessage rejects unknown type", () => {
    expect(() => parseIpcMessage({ type: "nonsense" })).toThrow();
  });
});
```

- [ ] **Step 2: Run test to verify failure**

Run: `bun run test -- messages`
Expected: FAIL with "Cannot find module" for `../../src/protocol/messages.js`.

- [ ] **Step 3: Implement schemas**

Write to `src/protocol/messages.ts`:
```ts
import { z } from "zod";

export const PROTOCOL_VERSION = "1.0.0";

export const RegisterMsg = z.object({
  type: z.literal("register"),
  cwd: z.string().min(1),
  name: z.string().min(1),
  pid: z.number().int().nonnegative(),
  version: z.string(),
});
export type RegisterMsg = z.infer<typeof RegisterMsg>;

export const OutboundReplyMsg = z.object({
  type: z.literal("outbound-reply"),
  text: z.string(),
  replyTo: z.string().optional(),
});
export type OutboundReplyMsg = z.infer<typeof OutboundReplyMsg>;

export const HeartbeatMsg = z.object({
  type: z.literal("heartbeat"),
});
export type HeartbeatMsg = z.infer<typeof HeartbeatMsg>;

export const InboundMessageMsg = z.object({
  type: z.literal("inbound-message"),
  text: z.string(),
  from: z.string(),
  messageId: z.string(),
});
export type InboundMessageMsg = z.infer<typeof InboundMessageMsg>;

export const CommandAckMsg = z.object({
  type: z.literal("command-ack"),
  command: z.string(),
  result: z.string(),
});
export type CommandAckMsg = z.infer<typeof CommandAckMsg>;

export const CredentialExpiredMsg = z.object({
  type: z.literal("credential-expired"),
});
export type CredentialExpiredMsg = z.infer<typeof CredentialExpiredMsg>;

export const ErrorMsg = z.object({
  type: z.literal("error"),
  code: z.string(),
  message: z.string(),
});
export type ErrorMsg = z.infer<typeof ErrorMsg>;

export const IpcMessage = z.discriminatedUnion("type", [
  RegisterMsg,
  OutboundReplyMsg,
  HeartbeatMsg,
  InboundMessageMsg,
  CommandAckMsg,
  CredentialExpiredMsg,
  ErrorMsg,
]);
export type IpcMessage = z.infer<typeof IpcMessage>;

export function parseIpcMessage(data: unknown): IpcMessage {
  return IpcMessage.parse(data);
}
```

- [ ] **Step 4: Run tests**

Run: `bun run test -- messages`
Expected: PASS, 9 tests.

- [ ] **Step 5: Commit**

```bash
git add src/protocol/messages.ts test/unit/messages.test.ts
git commit -m "feat(protocol): zod schemas for IPC messages"
```

---

## Task 3: NDJSON framing

**Files:**
- Create: `src/protocol/framing.ts`
- Create: `test/unit/framing.test.ts`

- [ ] **Step 1: Write failing tests**

Write to `test/unit/framing.test.ts`:
```ts
import { describe, it, expect } from "vitest";
import { NdjsonDecoder, encodeNdjson } from "../../src/protocol/framing.js";

describe("framing/ndjson", () => {
  it("encodeNdjson appends newline", () => {
    expect(encodeNdjson({ a: 1 })).toBe('{"a":1}\n');
  });

  it("decoder yields single complete line", () => {
    const d = new NdjsonDecoder();
    const out = d.push(Buffer.from('{"a":1}\n'));
    expect(out).toEqual([{ a: 1 }]);
  });

  it("decoder buffers partial lines", () => {
    const d = new NdjsonDecoder();
    expect(d.push(Buffer.from('{"a":'))).toEqual([]);
    expect(d.push(Buffer.from('1}\n'))).toEqual([{ a: 1 }]);
  });

  it("decoder yields multiple lines in one chunk", () => {
    const d = new NdjsonDecoder();
    const out = d.push(Buffer.from('{"a":1}\n{"b":2}\n'));
    expect(out).toEqual([{ a: 1 }, { b: 2 }]);
  });

  it("decoder throws on invalid JSON", () => {
    const d = new NdjsonDecoder();
    expect(() => d.push(Buffer.from("not json\n"))).toThrow();
  });
});
```

- [ ] **Step 2: Run test to verify failure**

Run: `bun run test -- framing`
Expected: FAIL, module not found.

- [ ] **Step 3: Implement framing**

Write to `src/protocol/framing.ts`:
```ts
export function encodeNdjson(obj: unknown): string {
  return JSON.stringify(obj) + "\n";
}

export class NdjsonDecoder {
  private buffer = "";

  push(chunk: Buffer): unknown[] {
    this.buffer += chunk.toString("utf8");
    const results: unknown[] = [];
    let idx: number;
    while ((idx = this.buffer.indexOf("\n")) >= 0) {
      const line = this.buffer.slice(0, idx);
      this.buffer = this.buffer.slice(idx + 1);
      if (line.trim().length === 0) continue;
      results.push(JSON.parse(line));
    }
    return results;
  }
}
```

- [ ] **Step 4: Run tests**

Run: `bun run test -- framing`
Expected: PASS, 5 tests.

- [ ] **Step 5: Commit**

```bash
git add src/protocol/framing.ts test/unit/framing.test.ts
git commit -m "feat(protocol): NDJSON framing decoder and encoder"
```

---

## Task 4: Path helpers + config loader

**Files:**
- Create: `src/router/paths.ts`
- Create: `src/util/config.ts`
- Create: `test/unit/config.test.ts`

- [ ] **Step 1: Implement paths helper**

Write to `src/router/paths.ts`:
```ts
import path from "node:path";
import os from "node:os";

export function dataDir(): string {
  return process.env.CCWM_DATA_DIR ?? path.join(os.homedir(), ".ccwm");
}

export function lockFile(): string {
  return path.join(dataDir(), "router.lock.json");
}

export function configFile(): string {
  return path.join(dataDir(), "config.json");
}

export function ilinkAccountFile(): string {
  return path.join(dataDir(), "ilink", "account.json");
}

export function logDir(): string {
  return path.join(dataDir(), "logs");
}

export function pipePath(): string {
  if (process.platform === "win32") {
    return "\\\\.\\pipe\\ccwm-router";
  }
  return path.join(dataDir(), "router.sock");
}
```

- [ ] **Step 2: Write failing config tests**

Write to `test/unit/config.test.ts`:
```ts
import { describe, it, expect, beforeEach } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { loadConfig, saveConfig, addAllowedSender } from "../../src/util/config.js";

function tmpDir(): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), "ccwm-cfg-"));
}

describe("util/config", () => {
  let dir: string;
  beforeEach(() => {
    dir = tmpDir();
    process.env.CCWM_DATA_DIR = dir;
  });

  it("loadConfig returns defaults when missing", () => {
    const cfg = loadConfig();
    expect(cfg.allowedSenders).toEqual([]);
  });

  it("saveConfig then loadConfig round trips", () => {
    saveConfig({ allowedSenders: ["user1"] });
    expect(loadConfig().allowedSenders).toEqual(["user1"]);
  });

  it("addAllowedSender deduplicates", () => {
    addAllowedSender("u1");
    addAllowedSender("u1");
    addAllowedSender("u2");
    expect(loadConfig().allowedSenders).toEqual(["u1", "u2"]);
  });
});
```

- [ ] **Step 3: Implement config**

Write to `src/util/config.ts`:
```ts
import fs from "node:fs";
import path from "node:path";
import { configFile, dataDir } from "../router/paths.js";

export interface Config {
  allowedSenders: string[];
}

const DEFAULT: Config = { allowedSenders: [] };

export function loadConfig(): Config {
  const file = configFile();
  if (!fs.existsSync(file)) return { ...DEFAULT };
  const parsed = JSON.parse(fs.readFileSync(file, "utf8")) as Partial<Config>;
  return { ...DEFAULT, ...parsed };
}

export function saveConfig(cfg: Config): void {
  const file = configFile();
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(cfg, null, 2), { mode: 0o600 });
}

export function addAllowedSender(userId: string): void {
  const cfg = loadConfig();
  if (!cfg.allowedSenders.includes(userId)) {
    cfg.allowedSenders.push(userId);
    saveConfig(cfg);
  }
}

export function ensureDataDir(): void {
  fs.mkdirSync(dataDir(), { recursive: true });
}
```

- [ ] **Step 4: Run tests**

Run: `bun run test -- config`
Expected: PASS, 3 tests.

- [ ] **Step 5: Commit**

```bash
git add src/router/paths.ts src/util/config.ts test/unit/config.test.ts
git commit -m "feat(util): path helpers and config loader with allowedSenders"
```

---

## Task 5: WindowRegistry

**Files:**
- Create: `src/router/registry.ts`
- Create: `test/unit/registry.test.ts`

- [ ] **Step 1: Write failing tests**

Write to `test/unit/registry.test.ts`:
```ts
import { describe, it, expect, beforeEach, vi } from "vitest";
import { WindowRegistry, type WindowInfo } from "../../src/router/registry.js";

function mkInfo(name: string, overrides: Partial<WindowInfo> = {}): WindowInfo {
  return {
    name,
    cwd: "D:\\proj\\" + name,
    pid: 1000 + name.length,
    registeredAt: Date.now(),
    lastSeen: Date.now(),
    send: vi.fn(),
    close: vi.fn(),
    ...overrides,
  };
}

describe("WindowRegistry", () => {
  let r: WindowRegistry;
  beforeEach(() => {
    r = new WindowRegistry();
  });

  it("register ok returns { kind: 'ok' }", () => {
    expect(r.register(mkInfo("a"))).toEqual({ kind: "ok", name: "a" });
  });

  it("register duplicate returns duplicate-name", () => {
    const a = mkInfo("a");
    r.register(a);
    const result = r.register(mkInfo("a"));
    expect(result.kind).toBe("duplicate-name");
    if (result.kind === "duplicate-name") {
      expect(result.existing.name).toBe("a");
    }
  });

  it("get returns null for missing", () => {
    expect(r.get("none")).toBeNull();
  });

  it("list returns all registered", () => {
    r.register(mkInfo("a"));
    r.register(mkInfo("b"));
    expect(r.list().map((w) => w.name).sort()).toEqual(["a", "b"]);
  });

  it("unregister removes window", () => {
    r.register(mkInfo("a"));
    r.unregister("a");
    expect(r.get("a")).toBeNull();
  });

  it("markHeartbeat updates lastSeen", async () => {
    const info = mkInfo("a", { lastSeen: 0 });
    r.register(info);
    r.markHeartbeat("a");
    expect(r.get("a")!.lastSeen).toBeGreaterThan(0);
  });

  it("sweepDead removes entries older than maxAgeMs", () => {
    const now = Date.now();
    r.register(mkInfo("stale", { lastSeen: now - 200_000 }));
    r.register(mkInfo("fresh", { lastSeen: now }));
    const cleaned = r.sweepDead(90_000);
    expect(cleaned).toEqual(["stale"]);
    expect(r.get("stale")).toBeNull();
    expect(r.get("fresh")).not.toBeNull();
  });

  it("isEmpty reflects size", () => {
    expect(r.isEmpty()).toBe(true);
    r.register(mkInfo("a"));
    expect(r.isEmpty()).toBe(false);
  });
});
```

- [ ] **Step 2: Run test to verify failure**

Run: `bun run test -- registry`
Expected: FAIL, module not found.

- [ ] **Step 3: Implement registry**

Write to `src/router/registry.ts`:
```ts
import type { IpcMessage } from "../protocol/messages.js";

export interface WindowInfo {
  name: string;
  cwd: string;
  pid: number;
  registeredAt: number;
  lastSeen: number;
  send: (msg: IpcMessage) => void;
  close: () => void;
}

export type RegisterResult =
  | { kind: "ok"; name: string }
  | { kind: "duplicate-name"; existing: WindowInfo };

export class WindowRegistry {
  private windows = new Map<string, WindowInfo>();

  register(info: WindowInfo): RegisterResult {
    const existing = this.windows.get(info.name);
    if (existing) {
      return { kind: "duplicate-name", existing };
    }
    this.windows.set(info.name, info);
    return { kind: "ok", name: info.name };
  }

  unregister(name: string): void {
    this.windows.delete(name);
  }

  get(name: string): WindowInfo | null {
    return this.windows.get(name) ?? null;
  }

  list(): WindowInfo[] {
    return [...this.windows.values()];
  }

  markHeartbeat(name: string): void {
    const w = this.windows.get(name);
    if (w) w.lastSeen = Date.now();
  }

  sweepDead(maxAgeMs: number): string[] {
    const cutoff = Date.now() - maxAgeMs;
    const dead: string[] = [];
    for (const [name, w] of this.windows.entries()) {
      if (w.lastSeen < cutoff) {
        dead.push(name);
        this.windows.delete(name);
      }
    }
    return dead;
  }

  isEmpty(): boolean {
    return this.windows.size === 0;
  }
}
```

- [ ] **Step 4: Run tests**

Run: `bun run test -- registry`
Expected: PASS, 8 tests.

- [ ] **Step 5: Commit**

```bash
git add src/router/registry.ts test/unit/registry.test.ts
git commit -m "feat(router): WindowRegistry with heartbeat and sweepDead"
```

---

## Task 6: RouterCore + CommandHandler

**Files:**
- Create: `src/router/commands.ts`
- Create: `src/router/core.ts`
- Create: `test/unit/core.test.ts`

- [ ] **Step 1: Write failing tests**

Write to `test/unit/core.test.ts`:
```ts
import { describe, it, expect, beforeEach, vi } from "vitest";
import { WindowRegistry, type WindowInfo } from "../../src/router/registry.js";
import { RouterCore } from "../../src/router/core.js";

function mkWindow(name: string): WindowInfo {
  return {
    name,
    cwd: "D:\\" + name,
    pid: 1,
    registeredAt: Date.now(),
    lastSeen: Date.now(),
    send: vi.fn(),
    close: vi.fn(),
  };
}

describe("RouterCore", () => {
  let registry: WindowRegistry;
  let sends: string[];
  let core: RouterCore;

  beforeEach(() => {
    registry = new WindowRegistry();
    sends = [];
    core = new RouterCore({
      registry,
      allowedSenders: ["owner"],
      sendToChannel: async (text) => {
        sends.push(text);
      },
    });
  });

  it("drops messages from non-whitelisted sender silently", async () => {
    registry.register(mkWindow("a"));
    core.setSticky("a");
    const result = await core.route({
      type: "inbound-message",
      from: "stranger",
      text: "hi",
      messageId: "m1",
    });
    expect(result.kind).toBe("dropped");
    expect(sends).toEqual([]);
  });

  it("routes plain message to sticky window", async () => {
    const a = mkWindow("a");
    registry.register(a);
    core.setSticky("a");
    const result = await core.route({
      type: "inbound-message",
      from: "owner",
      text: "hi",
      messageId: "m1",
    });
    expect(result).toEqual({ kind: "delivered", window: "a" });
    expect(a.send).toHaveBeenCalledWith(
      expect.objectContaining({ type: "inbound-message", text: "hi" })
    );
  });

  it("replies with error when sticky is null and registry non-empty", async () => {
    registry.register(mkWindow("a"));
    registry.register(mkWindow("b"));
    const result = await core.route({
      type: "inbound-message",
      from: "owner",
      text: "hi",
      messageId: "m1",
    });
    expect(result.kind).toBe("dropped");
    expect(sends[0]).toContain("未选定活动会话");
    expect(sends[0]).toContain("a");
    expect(sends[0]).toContain("b");
  });

  it("replies with error when registry is empty", async () => {
    const result = await core.route({
      type: "inbound-message",
      from: "owner",
      text: "hi",
      messageId: "m1",
    });
    expect(result.kind).toBe("dropped");
    expect(sends[0]).toContain("没有任何窗口在线");
  });

  it("/switch to existing window sets sticky and replies ack", async () => {
    registry.register(mkWindow("a"));
    registry.register(mkWindow("b"));
    await core.route({
      type: "inbound-message",
      from: "owner",
      text: "/switch b",
      messageId: "m1",
    });
    expect(core.getSticky()).toBe("b");
    expect(sends[0]).toContain("已切换到 b");
  });

  it("/switch to missing window replies not found", async () => {
    registry.register(mkWindow("a"));
    await core.route({
      type: "inbound-message",
      from: "owner",
      text: "/switch ghost",
      messageId: "m1",
    });
    expect(core.getSticky()).toBeNull();
    expect(sends[0]).toContain("找不到窗口 ghost");
    expect(sends[0]).toContain("a");
  });

  it("/list returns all windows", async () => {
    registry.register(mkWindow("a"));
    registry.register(mkWindow("b"));
    await core.route({
      type: "inbound-message",
      from: "owner",
      text: "/list",
      messageId: "m1",
    });
    expect(sends[0]).toContain("a");
    expect(sends[0]).toContain("b");
  });

  it("/current shows sticky name", async () => {
    registry.register(mkWindow("a"));
    core.setSticky("a");
    await core.route({
      type: "inbound-message",
      from: "owner",
      text: "/current",
      messageId: "m1",
    });
    expect(sends[0]).toContain("a");
  });

  it("/current reports none when sticky is null", async () => {
    await core.route({
      type: "inbound-message",
      from: "owner",
      text: "/current",
      messageId: "m1",
    });
    expect(sends[0]).toContain("未选定");
  });

  it("unknown slash command replies usage", async () => {
    await core.route({
      type: "inbound-message",
      from: "owner",
      text: "/nope",
      messageId: "m1",
    });
    expect(sends[0]).toContain("未知命令");
  });

  it("onStickyWindowGone clears sticky and sends notice", () => {
    registry.register(mkWindow("a"));
    core.setSticky("a");
    core.onWindowRemoved("a");
    expect(core.getSticky()).toBeNull();
    expect(sends[0]).toContain("已关闭");
  });
});
```

- [ ] **Step 2: Run test to verify failure**

Run: `bun run test -- core`
Expected: FAIL.

- [ ] **Step 3: Implement CommandHandler**

Write to `src/router/commands.ts`:
```ts
import type { WindowRegistry } from "./registry.js";

export interface ParsedCommand {
  cmd: string;
  arg: string;
}

export function parseCommand(text: string): ParsedCommand | null {
  if (!text.startsWith("/")) return null;
  const space = text.indexOf(" ");
  if (space < 0) return { cmd: text.slice(1).trim(), arg: "" };
  return {
    cmd: text.slice(1, space).trim(),
    arg: text.slice(space + 1).trim(),
  };
}

export interface CommandContext {
  registry: WindowRegistry;
  getSticky: () => string | null;
  setSticky: (name: string | null) => void;
}

export function handleCommand(cmd: ParsedCommand, ctx: CommandContext): string {
  switch (cmd.cmd) {
    case "switch":
      return handleSwitch(cmd.arg, ctx);
    case "list":
      return handleList(ctx);
    case "current":
      return handleCurrent(ctx);
    default:
      return `未知命令 /${cmd.cmd}. 可用: /switch <name>, /list, /current`;
  }
}

function handleSwitch(arg: string, ctx: CommandContext): string {
  if (!arg) return "用法: /switch <window-name>";
  const target = ctx.registry.get(arg);
  if (!target) {
    const names = ctx.registry.list().map((w) => w.name);
    const avail = names.length ? names.join(", ") : "(无)";
    return `找不到窗口 ${arg}. 当前可用: ${avail}`;
  }
  ctx.setSticky(arg);
  return `已切换到 ${arg}`;
}

function handleList(ctx: CommandContext): string {
  const windows = ctx.registry.list();
  if (windows.length === 0) return "当前没有窗口在线";
  const sticky = ctx.getSticky();
  return windows
    .map((w) => `${w.name === sticky ? "* " : "  "}${w.name} (pid ${w.pid})`)
    .join("\n");
}

function handleCurrent(ctx: CommandContext): string {
  const s = ctx.getSticky();
  if (!s) return "未选定活动会话";
  return `当前: ${s}`;
}
```

- [ ] **Step 4: Implement RouterCore**

Write to `src/router/core.ts`:
```ts
import type { WindowRegistry } from "./registry.js";
import type { InboundMessageMsg } from "../protocol/messages.js";
import { parseCommand, handleCommand } from "./commands.js";

export type RouteResult =
  | { kind: "delivered"; window: string }
  | { kind: "command-handled" }
  | { kind: "dropped"; reason: string };

export interface RouterCoreOptions {
  registry: WindowRegistry;
  allowedSenders: string[];
  sendToChannel: (text: string) => Promise<void>;
}

export class RouterCore {
  private sticky: string | null = null;
  private readonly registry: WindowRegistry;
  private readonly allowedSenders: Set<string>;
  private readonly sendToChannel: (text: string) => Promise<void>;

  constructor(opts: RouterCoreOptions) {
    this.registry = opts.registry;
    this.allowedSenders = new Set(opts.allowedSenders);
    this.sendToChannel = opts.sendToChannel;
  }

  getSticky(): string | null {
    return this.sticky;
  }

  setSticky(name: string | null): void {
    this.sticky = name;
  }

  onWindowRemoved(name: string): void {
    if (this.sticky === name) {
      this.sticky = null;
      void this.sendToChannel(
        `⚠️ 当前会话 ${name} 已关闭，请用 /switch 选新的窗口`
      );
    }
  }

  async route(msg: InboundMessageMsg): Promise<RouteResult> {
    if (!this.allowedSenders.has(msg.from)) {
      return { kind: "dropped", reason: "not-whitelisted" };
    }

    const parsed = parseCommand(msg.text);
    if (parsed) {
      const reply = handleCommand(parsed, {
        registry: this.registry,
        getSticky: () => this.sticky,
        setSticky: (n) => {
          this.sticky = n;
        },
      });
      await this.sendToChannel(reply);
      return { kind: "command-handled" };
    }

    if (this.sticky === null) {
      const names = this.registry.list().map((w) => w.name);
      const reply =
        names.length === 0
          ? "⚠️ 当前没有任何窗口在线，请先打开 Claude Code"
          : `⚠️ 未选定活动会话。当前可用: ${names.join(", ")}\n请用 /switch <name> 选一个`;
      await this.sendToChannel(reply);
      return { kind: "dropped", reason: "no-sticky" };
    }

    const target = this.registry.get(this.sticky);
    if (!target) {
      this.sticky = null;
      await this.sendToChannel(
        `⚠️ 当前 sticky ${this.sticky} 不存在，已重置。请 /switch 重新选择`
      );
      return { kind: "dropped", reason: "sticky-missing" };
    }

    target.send(msg);
    return { kind: "delivered", window: target.name };
  }
}
```

- [ ] **Step 5: Run tests**

Run: `bun run test -- core`
Expected: PASS, 11 tests.

- [ ] **Step 6: Commit**

```bash
git add src/router/commands.ts src/router/core.ts test/unit/core.test.ts
git commit -m "feat(router): RouterCore with sticky routing and slash commands"
```

---

## Task 7: IpcServer

**Files:**
- Create: `src/router/ipc-server.ts`
- Create: `test/integration/ipc-loopback.test.ts`

- [ ] **Step 1: Write failing integration test**

Write to `test/integration/ipc-loopback.test.ts`:
```ts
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
});
```

- [ ] **Step 2: Run test to verify failure**

Run: `bun run test -- ipc-loopback`
Expected: FAIL, module not found.

- [ ] **Step 3: Implement IpcServer**

Write to `src/router/ipc-server.ts`:
```ts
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
      server.once("error", reject);
      server.listen(this.pipePath, () => {
        server.removeListener("error", reject);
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

    const onDone = () => {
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
    await new Promise<void>((resolve) => this.server!.close(() => resolve()));
    this.server = null;
  }
}
```

- [ ] **Step 4: Run tests**

Run: `bun run test -- ipc-loopback`
Expected: PASS, 2 tests.

- [ ] **Step 5: Commit**

```bash
git add src/router/ipc-server.ts test/integration/ipc-loopback.test.ts
git commit -m "feat(router): IpcServer over Named Pipe / Unix Socket with NDJSON"
```

---

## Task 8: IpcClient (window side)

**Files:**
- Create: `src/window/ipc-client.ts`
- Modify: `test/integration/ipc-loopback.test.ts` (add round-trip case)

- [ ] **Step 1: Implement IpcClient**

Write to `src/window/ipc-client.ts`:
```ts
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
```

- [ ] **Step 2: Add round-trip test**

Append to `test/integration/ipc-loopback.test.ts` (inside the `describe`):
```ts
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
```

- [ ] **Step 3: Run tests**

Run: `bun run test -- ipc-loopback`
Expected: PASS, 3 tests.

- [ ] **Step 4: Commit**

```bash
git add src/window/ipc-client.ts test/integration/ipc-loopback.test.ts
git commit -m "feat(window): IpcClient with EventEmitter-based receive"
```

---

## Task 9: MockChannelAdapter + ChannelAdapter interface

**Files:**
- Create: `src/channel/adapter.ts`
- Create: `src/channel/mock.ts`

- [ ] **Step 1: Define interface**

Write to `src/channel/adapter.ts`:
```ts
export interface InboundMsg {
  text: string;
  from: string;
  messageId: string;
}

export type ChannelErrorKind = "transient" | "recoverable" | "fatal" | "credential-expired";

export interface ChannelError {
  kind: ChannelErrorKind;
  code: string;
  message: string;
}

export type InboundHandler = (msg: InboundMsg) => void;
export type ErrorHandler = (err: ChannelError) => void;

export interface ChannelAdapter {
  readonly name: string;
  start(): Promise<void>;
  stop(): Promise<void>;
  sendMessage(text: string): Promise<void>;
  onMessage(h: InboundHandler): void;
  onError(h: ErrorHandler): void;
}
```

- [ ] **Step 2: Implement MockChannelAdapter**

Write to `src/channel/mock.ts`:
```ts
import type { ChannelAdapter, ChannelError, InboundHandler, ErrorHandler, InboundMsg } from "./adapter.js";

export class MockChannelAdapter implements ChannelAdapter {
  readonly name = "mock";
  private messageHandlers: InboundHandler[] = [];
  private errorHandlers: ErrorHandler[] = [];
  public readonly sent: string[] = [];
  private started = false;

  async start(): Promise<void> {
    this.started = true;
  }

  async stop(): Promise<void> {
    this.started = false;
  }

  async sendMessage(text: string): Promise<void> {
    if (!this.started) throw new Error("not started");
    this.sent.push(text);
  }

  onMessage(h: InboundHandler): void {
    this.messageHandlers.push(h);
  }

  onError(h: ErrorHandler): void {
    this.errorHandlers.push(h);
  }

  inject(msg: InboundMsg): void {
    for (const h of this.messageHandlers) h(msg);
  }

  injectError(err: ChannelError): void {
    for (const h of this.errorHandlers) h(err);
  }
}
```

- [ ] **Step 3: Typecheck**

Run: `bun run typecheck`
Expected: no errors.

- [ ] **Step 4: Commit**

```bash
git add src/channel/adapter.ts src/channel/mock.ts
git commit -m "feat(channel): ChannelAdapter interface and MockChannelAdapter"
```

---

## Task 10: Router daemon assembly

**Files:**
- Create: `src/router/daemon.ts`
- Create: `src/util/logger.ts`
- Create: `test/integration/single-window.test.ts`

- [ ] **Step 1: Implement minimal logger**

Write to `src/util/logger.ts`:
```ts
import fs from "node:fs";
import path from "node:path";
import { logDir } from "../router/paths.js";

export type LogLevel = "info" | "warn" | "error" | "debug";

export class FileLogger {
  private stream: fs.WriteStream;

  constructor(fileName: string) {
    fs.mkdirSync(logDir(), { recursive: true });
    this.stream = fs.createWriteStream(path.join(logDir(), fileName), { flags: "a" });
  }

  log(level: LogLevel, msg: string, meta: Record<string, unknown> = {}): void {
    const line =
      JSON.stringify({ ts: new Date().toISOString(), level, msg, ...meta }) + "\n";
    this.stream.write(line);
    if (level === "error" || process.env.CCWM_DEBUG) {
      process.stderr.write(line);
    }
  }

  info(msg: string, meta?: Record<string, unknown>): void {
    this.log("info", msg, meta);
  }
  warn(msg: string, meta?: Record<string, unknown>): void {
    this.log("warn", msg, meta);
  }
  error(msg: string, meta?: Record<string, unknown>): void {
    this.log("error", msg, meta);
  }

  close(): void {
    this.stream.end();
  }
}
```

- [ ] **Step 2: Implement Router daemon class**

Write to `src/router/daemon.ts`:
```ts
import fs from "node:fs";
import { WindowRegistry } from "./registry.js";
import { RouterCore } from "./core.js";
import { IpcServer, type IpcConnection } from "./ipc-server.js";
import { lockFile, pipePath, ensureDataDir } from "./paths.js";
import { loadConfig } from "../util/config.js";
import { FileLogger } from "../util/logger.js";
import type { ChannelAdapter } from "../channel/adapter.js";
import type { IpcMessage, RegisterMsg } from "../protocol/messages.js";
import { ensureDataDir as ensureDir } from "../util/config.js";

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
    ensureDir();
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
    await this.channel.stop();
    await this.ipc.close();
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
        void this.channel.sendMessage(msg.text).catch((err) =>
          this.logger.error("channel send failed", { err: String(err) })
        );
        return;
      }
      default:
        this.logger.warn("unexpected ipc msg from window", { type: msg.type });
    }
  }

  private handleRegister(conn: IpcConnection, msg: RegisterMsg): void {
    const result = this.registry.register({
      name: msg.name,
      cwd: msg.cwd,
      pid: msg.pid,
      registeredAt: Date.now(),
      lastSeen: Date.now(),
      send: (m) => conn.send(m),
      close: () => conn.close(),
    });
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
```

- [ ] **Step 3: Write integration test**

Write to `test/integration/single-window.test.ts`:
```ts
import { describe, it, expect, beforeEach, afterEach } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { RouterDaemon } from "../../src/router/daemon.js";
import { MockChannelAdapter } from "../../src/channel/mock.js";
import { IpcClient } from "../../src/window/ipc-client.js";
import { pipePath } from "../../src/router/paths.js";
import { saveConfig } from "../../src/util/config.js";

describe("single window happy path", () => {
  let dir: string;
  let daemon: RouterDaemon | null = null;
  let channel: MockChannelAdapter;

  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "ccwm-sw-"));
    process.env.CCWM_DATA_DIR = dir;
    saveConfig({ allowedSenders: ["owner"] });
    channel = new MockChannelAdapter();
  });

  afterEach(async () => {
    if (daemon) await daemon.stop();
  });

  it("registers a window, routes a message, echoes a reply", async () => {
    daemon = new RouterDaemon({ channel, idleShutdownMs: 60_000 });
    await daemon.start();

    const client = new IpcClient();
    const received: unknown[] = [];
    client.on("message", (m) => received.push(m));
    await client.connect(pipePath());
    client.send({
      type: "register",
      cwd: "D:\\proj\\a",
      name: "a",
      pid: 100,
      version: "1.0.0",
    });
    await new Promise((r) => setTimeout(r, 100));

    // Select this window
    channel.inject({ text: "/switch a", from: "owner", messageId: "m0" });
    await new Promise((r) => setTimeout(r, 100));
    expect(channel.sent.some((s) => s.includes("已切换到 a"))).toBe(true);

    // Send a plain message → window should receive inbound-message
    channel.inject({ text: "hello", from: "owner", messageId: "m1" });
    await new Promise((r) => setTimeout(r, 100));
    expect(
      received.some(
        (m) =>
          typeof m === "object" &&
          m !== null &&
          "type" in m &&
          (m as { type: string }).type === "inbound-message"
      )
    ).toBe(true);

    // Window replies via outbound-reply → channel.sent should grow
    client.send({ type: "outbound-reply", text: "pong" });
    await new Promise((r) => setTimeout(r, 100));
    expect(channel.sent).toContain("pong");

    client.close();
  });
});
```

- [ ] **Step 4: Run tests**

Run: `bun run test -- single-window`
Expected: PASS, 1 test.

- [ ] **Step 5: Commit**

```bash
git add src/router/daemon.ts src/util/logger.ts test/integration/single-window.test.ts
git commit -m "feat(router): RouterDaemon assembly with IPC, channel, sweep, idle shutdown"
```

---

## Task 11: Election (lock file, spawn or connect)

**Files:**
- Create: `src/window/election.ts`
- Create: `test/integration/race-startup.test.ts`

- [ ] **Step 1: Implement election logic**

Write to `src/window/election.ts`:
```ts
import fs from "node:fs";
import path from "node:path";
import { spawn } from "node:child_process";
import lockfile from "proper-lockfile";
import { IpcClient } from "./ipc-client.js";
import { lockFile, pipePath, ensureDataDir } from "../router/paths.js";
import { ensureDataDir as ensureCfgDir } from "../util/config.js";

export interface ElectionResult {
  role: "creator" | "joiner";
  client: IpcClient;
}

export interface ElectionOptions {
  routerEntry: string; // path to bin/router.js
  waitReadyTimeoutMs?: number;
  bunExecutable?: string;
}

/**
 * Either spawns a detached router (if this process wins the lock),
 * or connects to an existing router. Returns a connected IpcClient.
 */
export async function electAndConnect(opts: ElectionOptions): Promise<ElectionResult> {
  ensureDataDir();
  ensureCfgDir();
  const lock = lockFile();
  if (!fs.existsSync(lock)) {
    fs.writeFileSync(lock, JSON.stringify({ placeholder: true }), { mode: 0o600 });
  }

  let release: (() => Promise<void>) | null = null;
  try {
    release = await lockfile.lock(lock, { stale: 10_000, retries: 0 });
  } catch (err) {
    // lock failed → somebody else is router; try to connect
    const client = await waitForRouterAndConnect(opts.waitReadyTimeoutMs ?? 5_000);
    return { role: "joiner", client };
  }

  // We have the lock → spawn router process
  const bun = opts.bunExecutable ?? process.execPath;
  const child = spawn(bun, [opts.routerEntry], {
    detached: true,
    stdio: "ignore",
    env: process.env,
  });
  child.unref();

  // Write lock content with pid
  fs.writeFileSync(
    lock,
    JSON.stringify({ pid: child.pid, pipe: pipePath(), startedAt: Date.now() }),
    { mode: 0o600 }
  );

  // Release the advisory lock immediately; router now owns the pipe.
  await release();
  release = null;

  const client = await waitForRouterAndConnect(opts.waitReadyTimeoutMs ?? 5_000);
  return { role: "creator", client };
}

async function waitForRouterAndConnect(timeoutMs: number): Promise<IpcClient> {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    try {
      const client = new IpcClient();
      await client.connect(pipePath(), 1_000);
      return client;
    } catch {
      await new Promise((r) => setTimeout(r, 200));
    }
  }
  throw new Error("router not reachable after timeout");
}
```

- [ ] **Step 2: Write race startup integration test**

Write to `test/integration/race-startup.test.ts`:
```ts
import { describe, it, expect, beforeEach, afterEach } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";
import { IpcClient } from "../../src/window/ipc-client.js";
import { pipePath, lockFile } from "../../src/router/paths.js";
import { saveConfig } from "../../src/util/config.js";
import { RouterDaemon } from "../../src/router/daemon.js";
import { MockChannelAdapter } from "../../src/channel/mock.js";

describe("race-free startup", () => {
  let dir: string;
  let daemon: RouterDaemon | null = null;
  let channel: MockChannelAdapter;

  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "ccwm-race-"));
    process.env.CCWM_DATA_DIR = dir;
    saveConfig({ allowedSenders: ["owner"] });
    channel = new MockChannelAdapter();
  });

  afterEach(async () => {
    if (daemon) await daemon.stop();
  });

  it("two clients both connect to a single router instance", async () => {
    // Start router in-process (stand-in for spawn)
    daemon = new RouterDaemon({ channel });
    await daemon.start();

    const c1 = new IpcClient();
    const c2 = new IpcClient();
    await Promise.all([c1.connect(pipePath()), c2.connect(pipePath())]);

    c1.send({ type: "register", cwd: "D:\\a", name: "a", pid: 1, version: "1.0.0" });
    c2.send({ type: "register", cwd: "D:\\b", name: "b", pid: 2, version: "1.0.0" });
    await new Promise((r) => setTimeout(r, 100));

    channel.inject({ text: "/list", from: "owner", messageId: "m1" });
    await new Promise((r) => setTimeout(r, 100));
    const listOutput = channel.sent.find((s) => s.includes("a") && s.includes("b"));
    expect(listOutput).toBeDefined();

    c1.close();
    c2.close();
  });
});
```

Note: This test simulates the end state (both connected) without exercising `electAndConnect` directly, because spawning a real router subprocess in Node test context is brittle. A dedicated e2e test (Task 18) will cover actual spawn.

- [ ] **Step 3: Run tests**

Run: `bun run test -- race-startup`
Expected: PASS, 1 test.

- [ ] **Step 4: Commit**

```bash
git add src/window/election.ts test/integration/race-startup.test.ts
git commit -m "feat(window): election via proper-lockfile with spawn-or-connect"
```

---

## Task 12: Window bootstrap + MCP channel server

**Files:**
- Create: `src/window/mcp-channel.ts`
- Create: `src/window/bootstrap.ts`
- Create: `src/bin/mcp.ts`
- Create: `src/bin/router.ts`

- [ ] **Step 1: Implement MCP channel server**

Write to `src/window/mcp-channel.ts`:
```ts
import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import {
  CallToolRequestSchema,
  ListToolsRequestSchema,
} from "@modelcontextprotocol/sdk/types.js";
import type { IpcClient } from "./ipc-client.js";

export interface McpChannelOptions {
  ipc: IpcClient;
  windowName: string;
}

/**
 * Exposes a `reply` tool and emits channel notifications for inbound messages.
 *
 * NOTE: Claude Code's `claude/channel` capability is an experimental extension
 * and requires `--dangerously-load-development-channels`. The exact
 * notification/capability wiring is validated manually against the current
 * SDK version; adjust if the SDK surface changes.
 */
export class McpChannelServer {
  private readonly server: Server;
  private readonly ipc: IpcClient;
  private readonly windowName: string;

  constructor(opts: McpChannelOptions) {
    this.ipc = opts.ipc;
    this.windowName = opts.windowName;
    this.server = new Server(
      { name: "ccwm-window", version: "0.1.0" },
      { capabilities: { tools: {} } }
    );

    this.server.setRequestHandler(ListToolsRequestSchema, async () => ({
      tools: [
        {
          name: "reply",
          description: "Send a reply message back to WeChat",
          inputSchema: {
            type: "object",
            properties: { text: { type: "string" } },
            required: ["text"],
          },
        },
      ],
    }));

    this.server.setRequestHandler(CallToolRequestSchema, async (req) => {
      if (req.params.name === "reply") {
        const text = String(req.params.arguments?.text ?? "");
        this.ipc.send({ type: "outbound-reply", text });
        return { content: [{ type: "text", text: "queued" }] };
      }
      return { content: [{ type: "text", text: `unknown tool: ${req.params.name}` }] };
    });

    this.ipc.on("message", (msg) => {
      if (msg.type === "inbound-message") {
        void this.server.notification({
          method: "notifications/wechat/inbound",
          params: {
            text: msg.text,
            from: msg.from,
            messageId: msg.messageId,
            window: this.windowName,
          },
        });
      } else if (msg.type === "credential-expired") {
        void this.server.notification({
          method: "notifications/wechat/credential-expired",
          params: {},
        });
      }
    });
  }

  async run(): Promise<void> {
    const transport = new StdioServerTransport();
    await this.server.connect(transport);
  }
}
```

- [ ] **Step 2: Implement bootstrap**

Write to `src/window/bootstrap.ts`:
```ts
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
```

- [ ] **Step 3: Create bin entry points**

Write to `src/bin/router.ts`:
```ts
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
```

Write to `src/bin/mcp.ts`:
```ts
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
```

- [ ] **Step 4: Typecheck (IlinkAdapter still missing — will fail)**

Run: `bun run typecheck`
Expected: ERROR "Cannot find module '../channel/ilink.js'". Proceed to Task 13 to resolve.

- [ ] **Step 5: Commit (WIP)**

```bash
git add src/window/mcp-channel.ts src/window/bootstrap.ts src/bin/router.ts src/bin/mcp.ts
git commit -m "feat(window): MCP channel server, bootstrap, bin entry points (wip)"
```

---

## Task 13: IlinkAdapter (port from reference implementation)

**Files:**
- Create: `src/channel/ilink.ts`

**Reference**: fengliu222/claude-wechat-channel and UNLINEARITY/CLI-WeChat-Bridge both implement iLink longpoll against `https://ilink.qq.com` (ClawBot). Both are MIT-licensed; we port the core HTTP flow.

- [ ] **Step 1: Scaffold IlinkAdapter skeleton**

Write to `src/channel/ilink.ts`:
```ts
import fs from "node:fs";
import type {
  ChannelAdapter,
  ChannelError,
  ErrorHandler,
  InboundHandler,
  InboundMsg,
} from "./adapter.js";
import { ilinkAccountFile } from "../router/paths.js";
import { FileLogger } from "../util/logger.js";

interface IlinkAccount {
  token: string;
  baseUrl: string;
  ownerUserId: string;
  syncCursor: string | null;
}

const DEFAULT_BASE = "https://ilink.qq.com";

export class IlinkAdapter implements ChannelAdapter {
  readonly name = "ilink";
  private messageHandlers: InboundHandler[] = [];
  private errorHandlers: ErrorHandler[] = [];
  private account: IlinkAccount | null = null;
  private polling = false;
  private logger = new FileLogger("ilink.log");

  onMessage(h: InboundHandler): void {
    this.messageHandlers.push(h);
  }

  onError(h: ErrorHandler): void {
    this.errorHandlers.push(h);
  }

  async start(): Promise<void> {
    const file = ilinkAccountFile();
    if (!fs.existsSync(file)) {
      this.emitError({
        kind: "credential-expired",
        code: "E_NO_ACCOUNT",
        message: "no iLink account; run `ccwm login`",
      });
      return;
    }
    this.account = JSON.parse(fs.readFileSync(file, "utf8")) as IlinkAccount;
    this.polling = true;
    void this.pollLoop();
  }

  async stop(): Promise<void> {
    this.polling = false;
    this.logger.close();
  }

  async sendMessage(text: string): Promise<void> {
    if (!this.account) throw new Error("not started");
    const chunks = chunkForWeChat(text);
    for (const chunk of chunks) {
      await this.httpPostMessage(chunk);
    }
  }

  private async pollLoop(): Promise<void> {
    while (this.polling) {
      try {
        const messages = await this.httpLongPoll();
        for (const m of messages) {
          for (const h of this.messageHandlers) h(m);
        }
      } catch (err) {
        const e = err as { status?: number; message: string };
        if (e.status === 401 || e.status === 403) {
          this.emitError({
            kind: "credential-expired",
            code: "E_AUTH",
            message: e.message,
          });
          this.polling = false;
          return;
        }
        this.logger.warn("longpoll transient", { err: e.message });
        await new Promise((r) => setTimeout(r, 2_000));
      }
    }
  }

  /**
   * Port note: replace this stub with the actual iLink getupdates call.
   * Headers: Authorization: Bearer <token>. Endpoint: /ilink/bot/getupdates.
   * Response: { updates: [{ id, from_user, text, created_at }], next_cursor }.
   * Persist next_cursor back to account.syncCursor.
   */
  private async httpLongPoll(): Promise<InboundMsg[]> {
    if (!this.account) return [];
    const url = `${this.account.baseUrl}/ilink/bot/getupdates?cursor=${
      this.account.syncCursor ?? ""
    }`;
    const res = await fetch(url, {
      headers: { Authorization: `Bearer ${this.account.token}` },
    });
    if (!res.ok) {
      const err = new Error(`longpoll ${res.status}`) as Error & { status: number };
      err.status = res.status;
      throw err;
    }
    const body = (await res.json()) as {
      updates: Array<{ id: string; from_user: string; text: string }>;
      next_cursor: string;
    };
    this.account.syncCursor = body.next_cursor;
    fs.writeFileSync(ilinkAccountFile(), JSON.stringify(this.account, null, 2), {
      mode: 0o600,
    });
    return body.updates.map((u) => ({
      text: u.text,
      from: u.from_user,
      messageId: u.id,
    }));
  }

  private async httpPostMessage(text: string): Promise<void> {
    if (!this.account) throw new Error("no account");
    const url = `${this.account.baseUrl}/ilink/bot/sendmessage`;
    const res = await fetch(url, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${this.account.token}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ to: this.account.ownerUserId, text }),
    });
    if (!res.ok) {
      throw new Error(`send ${res.status}`);
    }
  }

  private emitError(err: ChannelError): void {
    for (const h of this.errorHandlers) h(err);
  }
}

const WECHAT_MAX = 4000;
function chunkForWeChat(text: string): string[] {
  const plain = stripMarkdown(text);
  if (plain.length <= WECHAT_MAX) return [plain];
  const out: string[] = [];
  for (let i = 0; i < plain.length; i += WECHAT_MAX) {
    out.push(plain.slice(i, i + WECHAT_MAX));
  }
  return out;
}

function stripMarkdown(text: string): string {
  return text
    .replace(/```[\s\S]*?```/g, (m) => m.replace(/```\w*\n?/g, "").replace(/```/g, ""))
    .replace(/\*\*(.+?)\*\*/g, "$1")
    .replace(/\*(.+?)\*/g, "$1")
    .replace(/__(.+?)__/g, "$1")
    .replace(/#+\s/g, "");
}
```

**Port warning**: The `httpLongPoll` and `httpPostMessage` bodies use placeholder endpoint paths (`/ilink/bot/getupdates`, `/ilink/bot/sendmessage`) and response shapes that mirror what fengliu222 and UNLINEARITY describe. Before first real run, open `https://github.com/fengliu222/claude-wechat-channel` source and confirm exact path, header, and cursor field names. If they differ, update this file — the rest of the architecture is independent of those details.

- [ ] **Step 2: Typecheck**

Run: `bun run typecheck`
Expected: no errors.

- [ ] **Step 3: Commit**

```bash
git add src/channel/ilink.ts
git commit -m "feat(channel): IlinkAdapter skeleton with longpoll, send, chunking"
```

---

## Task 14: ccwm login command

**Files:**
- Create: `src/bin/login.ts`

- [ ] **Step 1: Implement login entry**

Write to `src/bin/login.ts`:
```ts
#!/usr/bin/env node
import fs from "node:fs";
import path from "node:path";
import { ilinkAccountFile, ensureDataDir } from "../router/paths.js";
import { addAllowedSender, ensureDataDir as ensureCfg } from "../util/config.js";

/**
 * Interactive login:
 * 1. POST /ilink/bot/requestqrcode  → { qrcode_url, session_token }
 * 2. Save QR image to temp file, open with OS default viewer
 * 3. Poll /ilink/bot/checklogin?session_token=...
 *    until returns { token, ownerUserId, baseUrl }
 * 4. Write account.json (mode 600), add ownerUserId to config whitelist
 *
 * The HTTP details need to be confirmed against reference implementations
 * before first run. This is the control flow only.
 */
async function main(): Promise<void> {
  ensureDataDir();
  ensureCfg();

  console.log("开始微信登录...");
  // TODO: call requestQrcode(), saveQr(), openQr(), pollLogin().
  // Replace the following stub with real HTTP calls mirroring fengliu222's impl.
  const account = await stubLogin();

  const file = ilinkAccountFile();
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(account, null, 2), { mode: 0o600 });
  addAllowedSender(account.ownerUserId);
  console.log(`登录成功，凭证已写入 ${file}`);
}

interface StubAccount {
  token: string;
  baseUrl: string;
  ownerUserId: string;
  syncCursor: null;
}

async function stubLogin(): Promise<StubAccount> {
  throw new Error(
    "ccwm login 未实现 HTTP 部分。请参考 fengliu222/claude-wechat-channel 的 setup 流程补全。"
  );
}

void main().catch((err) => {
  console.error(err instanceof Error ? err.message : String(err));
  process.exit(1);
});
```

**Note to implementer**: This task intentionally leaves the HTTP flow stubbed, because the iLink login endpoint semantics (QR format, poll interval, completion field) must be confirmed against the reference implementation before hardcoding. The surrounding file-write and whitelist-update scaffolding is production-ready.

- [ ] **Step 2: Typecheck**

Run: `bun run typecheck`
Expected: no errors.

- [ ] **Step 3: Commit**

```bash
git add src/bin/login.ts
git commit -m "feat(cli): ccwm login scaffold with credential persist and whitelist"
```

---

## Task 15: Sticky switch integration test

**Files:**
- Create: `test/integration/sticky-switch.test.ts`

- [ ] **Step 1: Write test**

Write to `test/integration/sticky-switch.test.ts`:
```ts
import { describe, it, expect, beforeEach, afterEach } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { RouterDaemon } from "../../src/router/daemon.js";
import { MockChannelAdapter } from "../../src/channel/mock.js";
import { IpcClient } from "../../src/window/ipc-client.js";
import { pipePath } from "../../src/router/paths.js";
import { saveConfig } from "../../src/util/config.js";

describe("sticky switch routing", () => {
  let dir: string;
  let daemon: RouterDaemon | null = null;
  let channel: MockChannelAdapter;

  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "ccwm-ss-"));
    process.env.CCWM_DATA_DIR = dir;
    saveConfig({ allowedSenders: ["owner"] });
    channel = new MockChannelAdapter();
  });

  afterEach(async () => {
    if (daemon) await daemon.stop();
  });

  it("routes messages to the currently sticky window", async () => {
    daemon = new RouterDaemon({ channel });
    await daemon.start();

    const cA = new IpcClient();
    const cB = new IpcClient();
    const seenA: unknown[] = [];
    const seenB: unknown[] = [];
    cA.on("message", (m) => seenA.push(m));
    cB.on("message", (m) => seenB.push(m));
    await cA.connect(pipePath());
    await cB.connect(pipePath());
    cA.send({ type: "register", cwd: "D:\\a", name: "a", pid: 1, version: "1.0.0" });
    cB.send({ type: "register", cwd: "D:\\b", name: "b", pid: 2, version: "1.0.0" });
    await new Promise((r) => setTimeout(r, 100));

    channel.inject({ text: "/switch a", from: "owner", messageId: "m0" });
    await new Promise((r) => setTimeout(r, 100));
    channel.inject({ text: "to a", from: "owner", messageId: "m1" });
    await new Promise((r) => setTimeout(r, 100));

    expect(seenA.some((m) => (m as { type: string }).type === "inbound-message")).toBe(true);
    expect(seenB.some((m) => (m as { type: string }).type === "inbound-message")).toBe(false);

    channel.inject({ text: "/switch b", from: "owner", messageId: "m2" });
    await new Promise((r) => setTimeout(r, 100));
    channel.inject({ text: "to b", from: "owner", messageId: "m3" });
    await new Promise((r) => setTimeout(r, 100));

    expect(seenB.some((m) => (m as { type: string }).type === "inbound-message")).toBe(true);

    cA.close();
    cB.close();
  });
});
```

- [ ] **Step 2: Run test**

Run: `bun run test -- sticky-switch`
Expected: PASS, 1 test.

- [ ] **Step 3: Commit**

```bash
git add test/integration/sticky-switch.test.ts
git commit -m "test(integration): sticky switch routes to the selected window"
```

---

## Task 16: Window death integration test

**Files:**
- Create: `test/integration/window-death.test.ts`

- [ ] **Step 1: Write test**

Write to `test/integration/window-death.test.ts`:
```ts
import { describe, it, expect, beforeEach, afterEach } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { RouterDaemon } from "../../src/router/daemon.js";
import { MockChannelAdapter } from "../../src/channel/mock.js";
import { IpcClient } from "../../src/window/ipc-client.js";
import { pipePath } from "../../src/router/paths.js";
import { saveConfig } from "../../src/util/config.js";

describe("window death clears sticky and notifies", () => {
  let dir: string;
  let daemon: RouterDaemon | null = null;
  let channel: MockChannelAdapter;

  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "ccwm-wd-"));
    process.env.CCWM_DATA_DIR = dir;
    saveConfig({ allowedSenders: ["owner"] });
    channel = new MockChannelAdapter();
  });

  afterEach(async () => {
    if (daemon) await daemon.stop();
  });

  it("sends notice when sticky window disconnects", async () => {
    daemon = new RouterDaemon({ channel, idleShutdownMs: 60_000 });
    await daemon.start();

    const c = new IpcClient();
    await c.connect(pipePath());
    c.send({ type: "register", cwd: "D:\\a", name: "a", pid: 1, version: "1.0.0" });
    await new Promise((r) => setTimeout(r, 100));

    channel.inject({ text: "/switch a", from: "owner", messageId: "m0" });
    await new Promise((r) => setTimeout(r, 100));

    c.close();
    await new Promise((r) => setTimeout(r, 300));

    expect(channel.sent.some((s) => s.includes("已关闭"))).toBe(true);
  });
});
```

- [ ] **Step 2: Run test**

Run: `bun run test -- window-death`
Expected: PASS, 1 test.

- [ ] **Step 3: Commit**

```bash
git add test/integration/window-death.test.ts
git commit -m "test(integration): sticky window close triggers notice"
```

---

## Task 17: Credential expired integration test

**Files:**
- Create: `test/integration/credential-expired.test.ts`

- [ ] **Step 1: Write test**

Write to `test/integration/credential-expired.test.ts`:
```ts
import { describe, it, expect, beforeEach, afterEach } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { RouterDaemon } from "../../src/router/daemon.js";
import { MockChannelAdapter } from "../../src/channel/mock.js";
import { IpcClient } from "../../src/window/ipc-client.js";
import { pipePath } from "../../src/router/paths.js";
import { saveConfig } from "../../src/util/config.js";

describe("credential expired broadcast", () => {
  let dir: string;
  let daemon: RouterDaemon | null = null;
  let channel: MockChannelAdapter;

  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "ccwm-ce-"));
    process.env.CCWM_DATA_DIR = dir;
    saveConfig({ allowedSenders: ["owner"] });
    channel = new MockChannelAdapter();
  });

  afterEach(async () => {
    if (daemon) await daemon.stop();
  });

  it("pushes credential-expired to all connected windows", async () => {
    daemon = new RouterDaemon({ channel });
    await daemon.start();

    const c = new IpcClient();
    const seen: unknown[] = [];
    c.on("message", (m) => seen.push(m));
    await c.connect(pipePath());
    c.send({ type: "register", cwd: "D:\\a", name: "a", pid: 1, version: "1.0.0" });
    await new Promise((r) => setTimeout(r, 100));

    channel.injectError({
      kind: "credential-expired",
      code: "E_AUTH",
      message: "401",
    });
    await new Promise((r) => setTimeout(r, 100));

    expect(
      seen.some((m) => (m as { type: string }).type === "credential-expired")
    ).toBe(true);

    c.close();
  });
});
```

- [ ] **Step 2: Run test**

Run: `bun run test -- credential-expired`
Expected: PASS, 1 test.

- [ ] **Step 3: Commit**

```bash
git add test/integration/credential-expired.test.ts
git commit -m "test(integration): credential-expired broadcasts to windows"
```

---

## Task 18: Build + smoke run

**Files:**
- Create: `.mcp.json.example`
- Create: `README.md` (replace the one from Task 1)

- [ ] **Step 1: Build**

Run: `bun run build`
Expected: `dist/` populated, no type errors.

- [ ] **Step 2: Full test suite**

Run: `bun run test`
Expected: all unit + integration tests PASS.

- [ ] **Step 3: Create example config**

Write to `.mcp.json.example`:
```json
{
  "mcpServers": {
    "ccwm": {
      "command": "node",
      "args": ["C:/path/to/ccwm/dist/bin/mcp.js"]
    }
  }
}
```

- [ ] **Step 4: Write README**

Write to `README.md`:
```markdown
# ccwm — Multi-Window WeChat ↔ Claude Code Bridge

Route one WeChat official Bot to any of several running Claude Code windows
on a single machine, using a sticky-session model. Windows-first; Linux/macOS
supported on a best-effort basis.

## Status

Day 1 implementation covers: Router daemon, window MCP channel server,
sticky routing, `/switch` `/list` `/current` commands, iLink adapter scaffold,
ccwm login scaffold. iLink HTTP details and login flow need to be confirmed
against the reference implementation before first real run — see `src/channel/ilink.ts`.

## Build

```bash
bun install
bun run build
```

## First-time setup

```bash
node dist/bin/login.js   # interactive QR scan, saves credentials
```

## Wire into Claude Code

Copy `.mcp.json.example` to your project as `.mcp.json` and adjust the path.
Then launch Claude Code with the experimental channel flag:

```bash
claude --dangerously-load-development-channels
```

## Commands from WeChat

- Any message → routed to the currently sticky window
- `/switch <name>` → switch sticky target
- `/list` → list all registered windows
- `/current` → show current sticky

## Architecture

See `docs/superpowers/specs/2026-04-11-multi-window-wechat-bridge-design.md`.
```

- [ ] **Step 5: Commit**

```bash
git add .mcp.json.example README.md
git commit -m "docs: README and .mcp.json example"
```

---

## Task 19: Manual E2E smoke test (checklist, not automated)

This task is a manual checklist. Do not write code; run the real system and tick boxes.

- [ ] **Step 1: Complete ccwm login** (requires a real iOS WeChat + ClawBot)
- [ ] **Step 2: Open one Claude Code window** in project A with the `.mcp.json` pointing at `dist/bin/mcp.js`
- [ ] **Step 3: From WeChat send `/list`** — expect "A" in the list
- [ ] **Step 4: Send `/switch A`** — expect "已切换到 A"
- [ ] **Step 5: Send a real question** — expect Claude to respond in the window and push a reply back via `reply` tool
- [ ] **Step 6: Open a second Claude Code window** in project B
- [ ] **Step 7: `/list`** — expect both A and B
- [ ] **Step 8: `/switch B`** then send a question — expect B receives it, not A
- [ ] **Step 9: Close window B** — expect WeChat to receive "⚠️ 当前会话 B 已关闭"
- [ ] **Step 10: Wait 60+ seconds with no windows open** — expect router process to exit (check via task manager)
- [ ] **Step 11: Open a new window** — expect router to auto-respawn and pick up without manual intervention

---

## Open Follow-ups (explicitly deferred)

These are intentionally NOT in Day 1 scope — capture here so they are not lost:

- `WeworkAdapter` (Task for Day 2)
- Real iLink login HTTP flow (Task 14 stub → finalize before first real use)
- iLink endpoint confirmation against reference (`httpLongPoll`, `httpPostMessage` in Task 13)
- Windows Named Pipe ACL verification (open issue from spec §12)
- Log rotation (spec §6.5 describes it; Task 10's FileLogger doesn't yet rotate)
- `notify` tool for unsolicited push from Claude
- Tray icon GUI

---

## Self-Review Notes

- **Spec coverage**: All 6 functional requirements (R1–R6) mapped to tasks: R1 sticky → Task 6; R2 identity → Task 5 duplicate-name test; R3 reply-only → Task 12 McpChannelServer; R4 no approval → never implemented (correct); R5 adapter interface → Task 9; R6 auto-spawn → Task 11.
- **Security**: Task 4 config mode 0o600, Task 13 credential file mode 0o600, Task 10 lock file mode 0o600. IPC is pipe/UDS only; no TCP.
- **Tests**: ~30 unit tests (Tasks 2–6) + 5 integration tests (Tasks 7, 10, 15–17) + 1 manual E2E (Task 19).
- **Placeholders**: Task 13 (iLink HTTP endpoint details) and Task 14 (login HTTP flow) contain explicit port-from-reference stubs. These are **documented limitations**, not hidden TODOs — the implementer must confirm reference behavior before first real run. Every other task has concrete, runnable code.
- **Deferred scope** enumerated at the bottom for traceability.
