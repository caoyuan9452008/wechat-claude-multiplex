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

  it("decoder handles multi-byte UTF-8 split across chunks", () => {
    const d = new NdjsonDecoder();
    // "你好" is 6 UTF-8 bytes: 0xE4 0xBD 0xA0 | 0xE5 0xA5 0xBD
    const bytes = Buffer.from('{"text":"你好"}\n', "utf8");
    // Split in the middle of the first character (after byte 10: ...text":")
    // Specifically split at byte index 11, which falls between bytes of 你
    const firstHalf = bytes.subarray(0, 11);
    const secondHalf = bytes.subarray(11);
    const out1 = d.push(firstHalf);
    const out2 = d.push(secondHalf);
    expect(out1).toEqual([]);
    expect(out2).toEqual([{ text: "你好" }]);
  });
});
