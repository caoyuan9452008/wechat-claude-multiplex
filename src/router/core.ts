import type { WindowRegistry } from "./registry.js";
import type { InboundMessageMsg } from "../protocol/messages.js";
import { parseCommand, handleCommand } from "./commands.js";

export type RouteResult =
  | { kind: "delivered"; window: string }
  | { kind: "command-handled"; stopTarget?: string }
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
      const result = handleCommand(parsed, {
        registry: this.registry,
        getSticky: () => this.sticky,
        setSticky: (n) => {
          this.sticky = n;
        },
      });
      await this.sendToChannel(result.reply);
      return result.stopTarget !== undefined
        ? { kind: "command-handled", stopTarget: result.stopTarget }
        : { kind: "command-handled" };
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
      const staleName = this.sticky;
      this.sticky = null;
      await this.sendToChannel(
        `⚠️ 当前 sticky ${staleName} 不存在，已重置。请 /switch 重新选择`
      );
      return { kind: "dropped", reason: "sticky-missing" };
    }

    target.send(msg);
    return { kind: "delivered", window: target.name };
  }
}
