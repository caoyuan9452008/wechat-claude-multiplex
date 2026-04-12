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
