export interface InboundMedia {
  kind: "image" | "video" | "file" | "voice";
  /** Local path of the downloaded+decrypted media file. */
  path: string;
  mimeType: string;
  /** Original file name (files only). */
  fileName?: string;
}

export interface InboundMsg {
  text: string;
  from: string;
  messageId: string;
  /** Media attachments downloaded to local disk (image/video/file/voice). */
  media?: InboundMedia[];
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
  /**
   * Send a local media file (image/video/file). kind is optional — when
   * omitted, the adapter infers it from the file extension. A text caption
   * is sent as a separate TEXT item before the media.
   */
  sendMedia(
    filePath: string,
    to?: string,
    opts?: { kind?: "image" | "video" | "file"; caption?: string },
  ): Promise<void>;
  onMessage(h: InboundHandler): void;
  onError(h: ErrorHandler): void;
}
