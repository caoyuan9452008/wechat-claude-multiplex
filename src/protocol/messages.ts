import { z } from "zod";

export const PROTOCOL_VERSION = "1.0.0";

export const RegisterMsg = z.object({
  type: z.literal("register"),
  cwd: z.string().min(1),
  name: z.string().min(1),
  pid: z.number().int().nonnegative(),
  version: z.string(),
});
export type RegisterMsg = z.infer<typeof RegisterMsg>;

export const OutboundReplyMsg = z.object({
  type: z.literal("outbound-reply"),
  text: z.string(),
  to: z.string().optional(),
  replyTo: z.string().optional(),
});
export type OutboundReplyMsg = z.infer<typeof OutboundReplyMsg>;

export const OutboundMediaMsg = z.object({
  type: z.literal("outbound-media"),
  /** Local file path to send. */
  filePath: z.string().min(1),
  to: z.string().optional(),
  /** Explicit kind override: image | video | file. Inferred from extension when omitted. */
  kind: z.enum(["image", "video", "file"]).optional(),
  /** Optional text caption sent before the media. */
  caption: z.string().optional(),
});
export type OutboundMediaMsg = z.infer<typeof OutboundMediaMsg>;

export const HeartbeatMsg = z.object({
  type: z.literal("heartbeat"),
});
export type HeartbeatMsg = z.infer<typeof HeartbeatMsg>;

export const InboundMessageMsg = z.object({
  type: z.literal("inbound-message"),
  text: z.string(),
  from: z.string(),
  messageId: z.string(),
});
export type InboundMessageMsg = z.infer<typeof InboundMessageMsg>;

export const CommandAckMsg = z.object({
  type: z.literal("command-ack"),
  command: z.string(),
  result: z.string(),
});
export type CommandAckMsg = z.infer<typeof CommandAckMsg>;

export const CredentialExpiredMsg = z.object({
  type: z.literal("credential-expired"),
});
export type CredentialExpiredMsg = z.infer<typeof CredentialExpiredMsg>;

export const ErrorMsg = z.object({
  type: z.literal("error"),
  code: z.string(),
  message: z.string(),
});
export type ErrorMsg = z.infer<typeof ErrorMsg>;

export const CancelRequestMsg = z.object({
  type: z.literal("cancel-request"),
});
export type CancelRequestMsg = z.infer<typeof CancelRequestMsg>;

export const IpcMessage = z.discriminatedUnion("type", [
  RegisterMsg,
  OutboundReplyMsg,
  OutboundMediaMsg,
  HeartbeatMsg,
  InboundMessageMsg,
  CommandAckMsg,
  CredentialExpiredMsg,
  ErrorMsg,
  CancelRequestMsg,
]);
export type IpcMessage = z.infer<typeof IpcMessage>;

export function parseIpcMessage(data: unknown): IpcMessage {
  return IpcMessage.parse(data);
}
