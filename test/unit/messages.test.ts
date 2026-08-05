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

describe("protocol/messages outbound-media", () => {
  it("parses minimal outbound-media", () => {
    const m = parseIpcMessage({
      type: "outbound-media",
      filePath: "C:/tmp/x.jpg",
      to: "u1",
    });
    expect(m.type).toBe("outbound-media");
    if (m.type === "outbound-media") {
      expect(m.filePath).toBe("C:/tmp/x.jpg");
      expect(m.to).toBe("u1");
      expect(m.kind).toBeUndefined();
      expect(m.caption).toBeUndefined();
    }
  });

  it("parses full outbound-media with kind and caption", () => {
    const m = parseIpcMessage({
      type: "outbound-media",
      filePath: "D:/a/b.pdf",
      to: "u2",
      kind: "file",
      caption: "报表来了",
    });
    if (m.type === "outbound-media") {
      expect(m.kind).toBe("file");
      expect(m.caption).toBe("报表来了");
    }
  });

  it("rejects missing filePath", () => {
    expect(() =>
      parseIpcMessage({ type: "outbound-media", to: "u1" })
    ).toThrow();
  });

  it("rejects invalid kind", () => {
    expect(() =>
      parseIpcMessage({
        type: "outbound-media",
        filePath: "x.png",
        kind: "audio",
      })
    ).toThrow();
  });
});
