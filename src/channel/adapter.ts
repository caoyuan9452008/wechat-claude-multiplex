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
  sendMessage(text: string, to?: string): Promise<void>;
  onMessage(h: InboundHandler): void;
  onError(h: ErrorHandler): void;
}
