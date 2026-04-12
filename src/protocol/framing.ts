import { StringDecoder } from "node:string_decoder";

export function encodeNdjson(obj: unknown): string {
  return JSON.stringify(obj) + "\n";
}

export class NdjsonDecoder {
  private readonly decoder = new StringDecoder("utf8");
  private pending = "";

  push(chunk: Buffer): unknown[] {
    this.pending += this.decoder.write(chunk);
    const results: unknown[] = [];
    let idx: number;
    while ((idx = this.pending.indexOf("\n")) >= 0) {
      const line = this.pending.slice(0, idx);
      this.pending = this.pending.slice(idx + 1);
      if (line.trim().length === 0) continue;
      results.push(JSON.parse(line));
    }
    return results;
  }
}
