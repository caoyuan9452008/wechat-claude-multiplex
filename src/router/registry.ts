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
