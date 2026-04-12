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
