/**
 * iLink (ClawBot) ChannelAdapter.
 *
 * Ported from fengliu222/claude-wechat-channel (src/weixin/{api,inbound,send}.ts
 * and src/weixin/types.ts). Implements the getupdates long-poll loop, inbound
 * text extraction (including ref_msg and voice transcription), and sendmessage
 * with context tokens.
 */
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import type {
  ChannelAdapter,
  ChannelError,
  ErrorHandler,
  InboundHandler,
  InboundMsg,
} from "./adapter.js";
import { ilinkAccountFile } from "../router/paths.js";
import { FileLogger } from "../util/logger.js";
import {
  DEFAULT_BASE_URL,
  MessageItemType,
  MessageState,
  MessageType,
  type IlinkAccount,
  type MessageItem,
  type WeixinMessage,
} from "./ilink-types.js";
import {
  getUpdates,
  sendMessage as apiSendMessage,
  type HttpError,
} from "./ilink-api.js";

const WECHAT_MAX = 4000;
const RETRY_BACKOFF_MS = 2_000;

export class IlinkAdapter implements ChannelAdapter {
  readonly name = "ilink";
  private messageHandlers: InboundHandler[] = [];
  private errorHandlers: ErrorHandler[] = [];
  private account: IlinkAccount | null = null;
  private polling = false;
  private logger: FileLogger | null = null;
  private abortController: AbortController | null = null;

  onMessage(h: InboundHandler): void {
    this.messageHandlers.push(h);
  }

  onError(h: ErrorHandler): void {
    this.errorHandlers.push(h);
  }

  async start(): Promise<void> {
    this.logger = new FileLogger("ilink.log");
    const file = ilinkAccountFile();
    if (!fs.existsSync(file)) {
      this.logger.warn("no account file", { file });
      this.emitError({
        kind: "credential-expired",
        code: "E_NO_ACCOUNT",
        message: "no iLink account; run `ccwm login`",
      });
      return;
    }
    try {
      const raw = fs.readFileSync(file, "utf8");
      const parsed = JSON.parse(raw) as Partial<IlinkAccount>;
      this.account = {
        token: parsed.token ?? "",
        baseUrl: parsed.baseUrl && parsed.baseUrl.length > 0 ? parsed.baseUrl : DEFAULT_BASE_URL,
        accountId: parsed.accountId ?? "",
        userId: parsed.userId ?? "",
        syncBuf: parsed.syncBuf ?? "",
        getUpdatesBuf: parsed.getUpdatesBuf ?? "",
        contextTokens: parsed.contextTokens ?? {},
        savedAt: parsed.savedAt ?? new Date().toISOString(),
      };
    } catch (e) {
      this.logger.error("account file parse error", { err: (e as Error).message });
      this.emitError({
        kind: "credential-expired",
        code: "E_NO_ACCOUNT",
        message: "iLink account file is corrupt; run `ccwm login`",
      });
      return;
    }
    this.polling = true;
    this.logger.info("ilink adapter started", { accountId: this.account.accountId });
    void this.pollLoop();
  }

  async stop(): Promise<void> {
    this.polling = false;
    if (this.abortController) {
      this.abortController.abort();
      this.abortController = null;
    }
    this.logger?.info("ilink adapter stopped");
    this.logger?.close();
    this.logger = null;
  }

  async sendMessage(text: string, to?: string): Promise<void> {
    if (!this.account) throw new Error("iLink adapter not started");
    const recipient = to ?? this.account.userId;
    const ctx = this.account.contextTokens[recipient];
    if (!ctx) {
      throw new Error(
        `no context token for user ${recipient}, cannot send (user must message the bot first)`,
      );
    }
    const chunks = chunkForWeChat(text);
    for (const chunk of chunks) {
      this.logger?.info("send chunk", {
        to: hashId(recipient),
        len: chunk.length,
      });
      await apiSendMessage({
        baseUrl: this.account.baseUrl,
        token: this.account.token,
        toUserId: recipient,
        contextToken: ctx,
        text: chunk,
      });
    }
  }

  private async pollLoop(): Promise<void> {
    while (this.polling && this.account) {
      this.abortController = new AbortController();
      try {
        const resp = await getUpdates({
          baseUrl: this.account.baseUrl,
          token: this.account.token,
          get_updates_buf: this.account.getUpdatesBuf,
          sync_buf: this.account.syncBuf,
          signal: this.abortController.signal,
        });

        const msgs = resp.msgs ?? [];
        for (const m of msgs) {
          this.handleInbound(m);
        }

        // Update cursors and persist
        if (resp.get_updates_buf !== undefined) {
          this.account.getUpdatesBuf = resp.get_updates_buf;
        }
        if (resp.sync_buf !== undefined) {
          this.account.syncBuf = resp.sync_buf;
        }
        this.account.savedAt = new Date().toISOString();
        try {
          saveAccountAtomic(this.account);
        } catch (e) {
          this.logger?.warn("account persist failed", {
            err: (e as Error).message,
          });
        }

        // Surface API-level errors but keep polling for recoverable ones
        if (resp.ret !== undefined && resp.ret !== 0) {
          this.logger?.warn("getupdates non-zero ret", {
            ret: resp.ret,
            errmsg: resp.errmsg,
          });
        }
      } catch (err) {
        const e = err as HttpError;
        if (e.code === "E_AUTH" || e.status === 401 || e.status === 403) {
          this.logger?.error("auth error", { err: e.message });
          this.emitError({
            kind: "credential-expired",
            code: "E_AUTH",
            message: e.message,
          });
          this.polling = false;
          this.abortController = null;
          return;
        }
        this.logger?.warn("poll transient", {
          code: e.code,
          err: e.message,
        });
        this.emitError({
          kind: "recoverable",
          code: e.code ?? "E_HTTP",
          message: e.message,
        });
        if (this.polling) {
          await sleep(RETRY_BACKOFF_MS);
        }
      } finally {
        this.abortController = null;
      }
    }
  }

  private handleInbound(m: WeixinMessage): void {
    if (m.message_type !== MessageType.USER) return;
    if (m.message_state !== MessageState.FINISH) return;

    const body = bodyFromItemList(m.item_list);
    if (!body) return;

    const fromUserId = m.from_user_id ?? "";
    if (!fromUserId) return;

    // Capture context token for future replies
    if (m.context_token && this.account) {
      this.account.contextTokens[fromUserId] = m.context_token;
    }

    const msgIdStr =
      m.message_id !== undefined ? String(m.message_id) : String(m.seq ?? "");

    this.logger?.info("inbound", {
      from: hashId(fromUserId),
      messageId: msgIdStr,
      len: body.length,
    });

    const inbound: InboundMsg = {
      text: body,
      from: fromUserId,
      messageId: msgIdStr,
    };
    for (const h of this.messageHandlers) {
      try {
        h(inbound);
      } catch (e) {
        this.logger?.error("handler threw", { err: (e as Error).message });
      }
    }
  }

  private emitError(err: ChannelError): void {
    for (const h of this.errorHandlers) {
      try {
        h(err);
      } catch (e) {
        this.logger?.error("error handler threw", { err: (e as Error).message });
      }
    }
  }
}

/**
 * Extract a plain-text body from a WeixinMessage item_list, following the
 * rules in fengliu222/claude-wechat-channel src/weixin/inbound.ts.
 *
 * - TEXT item: use text_item.text. If ref_msg is present and its inner item
 *   is non-media, prepend a reference note "[引用: <title or body>]\n<text>".
 * - VOICE item: use voice_item.text (transcription).
 * - Other media (image/file/video): skip.
 *
 * Returns an empty string if no renderable text could be extracted.
 */
export function bodyFromItemList(items: MessageItem[] | undefined): string {
  if (!items || items.length === 0) return "";
  for (const item of items) {
    const type = item.type ?? MessageItemType.NONE;
    if (type === MessageItemType.TEXT) {
      const text = item.text_item?.text;
      if (!text) continue;
      const ref = item.ref_msg;
      if (ref && ref.message_item) {
        const innerType = ref.message_item.type ?? MessageItemType.NONE;
        const isMedia =
          innerType === MessageItemType.IMAGE ||
          innerType === MessageItemType.VIDEO ||
          innerType === MessageItemType.FILE ||
          innerType === MessageItemType.VOICE;
        if (!isMedia) {
          const innerBody =
            ref.title ?? ref.message_item.text_item?.text ?? "";
          if (innerBody) {
            return `[引用: ${innerBody}]\n${text}`;
          }
        }
      }
      return text;
    }
    if (type === MessageItemType.VOICE) {
      const text = item.voice_item?.text;
      if (text) return text;
    }
  }
  return "";
}

/**
 * Split text for WeChat — runs markdownToPlainText first and splits into
 * 4000-char chunks on word boundaries where possible.
 */
export function chunkForWeChat(text: string): string[] {
  const plain = markdownToPlainText(text);
  if (plain.length === 0) return [];
  if (plain.length <= WECHAT_MAX) return [plain];
  const out: string[] = [];
  for (let i = 0; i < plain.length; i += WECHAT_MAX) {
    out.push(plain.slice(i, i + WECHAT_MAX));
  }
  return out;
}

/**
 * Port of fengliu222/claude-wechat-channel markdownToPlainText.
 */
export function markdownToPlainText(text: string): string {
  let result = text;
  // Code blocks: strip fences, keep code content
  result = result.replace(/```[^\n]*\n?([\s\S]*?)```/g, (_, code: string) =>
    code.trim(),
  );
  // Images: remove entirely
  result = result.replace(/!\[[^\]]*\]\([^)]*\)/g, "");
  // Links: keep display text only
  result = result.replace(/\[([^\]]+)\]\([^)]*\)/g, "$1");
  // Tables
  result = result.replace(/^\|[\s:|-]+\|$/gm, "");
  result = result.replace(/^\|(.+)\|$/gm, (_, inner: string) =>
    inner
      .split("|")
      .map((cell) => cell.trim())
      .join("  "),
  );
  // Bold
  result = result.replace(/\*\*(.+?)\*\*/g, "$1");
  result = result.replace(/__(.+?)__/g, "$1");
  // Italic
  result = result.replace(/\*(.+?)\*/g, "$1");
  result = result.replace(/_(.+?)_/g, "$1");
  // Strikethrough
  result = result.replace(/~~(.+?)~~/g, "$1");
  // Inline code
  result = result.replace(/`([^`]+)`/g, "$1");
  // Headers
  result = result.replace(/^#{1,6}\s+/gm, "");
  // Blockquotes
  result = result.replace(/^>\s?/gm, "");
  // Horizontal rules
  result = result.replace(/^[-*_]{3,}$/gm, "");
  // Unordered lists
  result = result.replace(/^[\s]*[-*+]\s+/gm, "• ");
  // Ordered lists
  result = result.replace(/^[\s]*\d+\.\s+/gm, "");
  return result.trim();
}

export function saveAccountAtomic(account: IlinkAccount): void {
  const file = ilinkAccountFile();
  const tmp = file + ".tmp";
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(tmp, JSON.stringify(account, null, 2), { mode: 0o600 });
  fs.renameSync(tmp, file);
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function hashId(id: string): string {
  return crypto.createHash("sha256").update(id).digest("hex").slice(0, 12);
}
