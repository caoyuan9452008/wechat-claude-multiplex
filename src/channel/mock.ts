import type { ChannelAdapter, ChannelError, InboundHandler, ErrorHandler, InboundMsg } from "./adapter.js";

export class MockChannelAdapter implements ChannelAdapter {
  readonly name = "mock";
  private messageHandlers: InboundHandler[] = [];
  private errorHandlers: ErrorHandler[] = [];
  public readonly sent: string[] = [];
  public readonly sentTo: Array<{ text: string; to?: string }> = [];
  private started = false;

  async start(): Promise<void> {
    this.started = true;
  }

  async stop(): Promise<void> {
    this.started = false;
  }

  async sendMessage(text: string, to?: string): Promise<void> {
    if (!this.started) throw new Error("not started");
    this.sent.push(text);
    this.sentTo.push(to === undefined ? { text } : { text, to });
  }

  async sendMedia(
    filePath: string,
    to?: string,
    opts?: { kind?: "image" | "video" | "file"; caption?: string },
  ): Promise<void> {
    if (!this.started) throw new Error("not started");
    this.sent.push(`[media:${opts?.kind ?? "?"}] ${filePath}`);
    this.sentTo.push(to === undefined ? { text: filePath } : { text: filePath, to });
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
