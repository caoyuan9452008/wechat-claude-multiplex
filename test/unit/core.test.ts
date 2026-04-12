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

  it("/stop sends cancel-request via route result", async () => {
    const a = mkWindow("a");
    registry.register(a);
    core.setSticky("a");
    const result = await core.route({
      type: "inbound-message",
      from: "owner",
      text: "/stop",
      messageId: "m1",
    });
    expect(result.kind).toBe("command-handled");
    if (result.kind === "command-handled") {
      expect(result.stopTarget).toBe("a");
    }
    expect(sends[0]).toContain("已向 a 发送停止请求");
  });

  it("onStickyWindowGone clears sticky and sends notice", () => {
    registry.register(mkWindow("a"));
    core.setSticky("a");
    core.onWindowRemoved("a");
    expect(core.getSticky()).toBeNull();
    expect(sends[0]).toContain("已关闭");
  });
});
