/**
 * iLink (ClawBot) protocol types — ported from fengliu222/claude-wechat-channel.
 * See src/channel/ilink.ts for usage.
 */

export const MessageType = {
  NONE: 0,
  USER: 1,
  BOT: 2,
} as const;

export const MessageState = {
  NEW: 0,
  GENERATING: 1,
  FINISH: 2,
} as const;

export const MessageItemType = {
  NONE: 0,
  TEXT: 1,
  IMAGE: 2,
  VOICE: 3,
  FILE: 4,
  VIDEO: 5,
} as const;

export interface BaseInfo {
  channel_version: string;
}

export interface TextItem {
  text?: string;
}

export interface VoiceItem {
  text?: string;
}

export interface RefMessage {
  message_item?: MessageItem;
  title?: string;
}

export interface MessageItem {
  type?: number;
  text_item?: TextItem;
  voice_item?: VoiceItem;
  ref_msg?: RefMessage;
}

export interface WeixinMessage {
  seq?: number;
  message_id?: number;
  from_user_id?: string;
  to_user_id?: string;
  client_id?: string;
  create_time_ms?: number;
  update_time_ms?: number;
  session_id?: string;
  message_type?: number;
  message_state?: number;
  item_list?: MessageItem[];
  context_token?: string;
}

export interface GetUpdatesReq {
  get_updates_buf: string;
  base_info: BaseInfo;
}

export interface GetUpdatesResp {
  ret?: number;
  errcode?: number;
  errmsg?: string;
  msgs?: WeixinMessage[];
  sync_buf?: string;
  get_updates_buf?: string;
  longpolling_timeout_ms?: number;
}

export interface SendMessageReq {
  msg: WeixinMessage;
  base_info: BaseInfo;
}

export interface SendMessageResp {
  ret?: number;
  errcode?: number;
  errmsg?: string;
}

export interface IlinkAccount {
  token: string;
  baseUrl: string;
  accountId: string;
  userId: string;
  syncBuf: string;
  getUpdatesBuf: string;
  contextTokens: Record<string, string>;
  savedAt: string;
}

export const CHANNEL_VERSION = "0.1.0";
export const DEFAULT_BASE_URL = "https://ilinkai.weixin.qq.com";
