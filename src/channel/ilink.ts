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
  InboundMedia,
  InboundMsg,
} from "./adapter.js";
import { dataDir, ilinkAccountFile } from "../router/paths.js";
import { FileLogger } from "../util/logger.js";
import {
  DEFAULT_BASE_URL,
  MessageItemType,
  MessageState,
  MessageType,
  UploadMediaType,
  type IlinkAccount,
  type MessageItem,
  type WeixinMessage,
} from "./ilink-types.js";
import {
  getUpdates,
  getUploadUrl,
  sendMessage as apiSendMessage,
  type HttpError,
} from "./ilink-api.js";
import {
  CDN_BASE_URL,
  MAX_UPLOAD_SIZE_BYTES,
  aesEcbPaddedSize,
  downloadAndDecryptBuffer,
  downloadPlainCdnBuffer,
  encryptAesEcb,
  uploadBufferToCdn,
} from "./cdn.js";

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

  async sendMedia(
    filePath: string,
    to?: string,
    opts?: { kind?: "image" | "video" | "file"; caption?: string },
  ): Promise<void> {
    if (!this.account) throw new Error("iLink adapter not started");
    const recipient = to ?? this.account.userId;
    const ctx = this.account.contextTokens[recipient];
    if (!ctx) {
      throw new Error(
        `no context token for user ${recipient}, cannot send (user must message the bot first)`,
      );
    }
    if (!fs.existsSync(filePath)) {
      throw new Error(`sendMedia: file not found: ${filePath}`);
    }
    const stat = fs.statSync(filePath);
    if (stat.size > MAX_UPLOAD_SIZE_BYTES) {
      throw new Error(
        `sendMedia: file too large (${(stat.size / 1024 / 1024).toFixed(1)}MB, max 20MB)`,
      );
    }

    const kind = opts?.kind ?? kindFromFilename(filePath);
    const plaintext = fs.readFileSync(filePath);
    const rawsize = plaintext.length;
    const rawfilemd5 = crypto.createHash("md5").update(plaintext).digest("hex");
    const filesize = aesEcbPaddedSize(rawsize);
    const filekey = crypto.randomBytes(16).toString("hex");
    const aeskey = crypto.randomBytes(16);

    const uploadResp = await getUploadUrl({
      baseUrl: this.account.baseUrl,
      token: this.account.token,
      filekey,
      mediaType: uploadMediaTypeFor(kind),
      toUserId: recipient,
      rawsize,
      rawfilemd5,
      filesize,
      aeskey: aeskey.toString("hex"),
    });
    const uploadParam = uploadResp.upload_param;
    if (!uploadParam) {
      throw new Error(
        `sendMedia: getUploadUrl returned no upload_param (ret=${uploadResp.ret})`,
      );
    }

    const { downloadParam } = await uploadBufferToCdn({
      buf: plaintext,
      uploadParam,
      filekey,
      cdnBaseUrl: CDN_BASE_URL,
      aeskey,
      label: `sendMedia:${kind}`,
    });

    const mediaItem = buildMediaItem(kind, {
      downloadParam,
      aeskeyHex: aeskey.toString("hex"),
      filesize,
      fileName: path.basename(filePath),
      plaintextSize: rawsize,
    });

    const items: MessageItem[] = [];
    if (opts?.caption) {
      items.push({ type: MessageItemType.TEXT, text_item: { text: opts.caption } });
    }
    items.push(mediaItem);

    this.logger?.info("send media", {
      to: hashId(recipient),
      kind,
      bytes: rawsize,
      name: path.basename(filePath),
    });
    await apiSendMessage({
      baseUrl: this.account.baseUrl,
      token: this.account.token,
      toUserId: recipient,
      contextToken: ctx,
      items,
    });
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
          await this.handleInbound(m);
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

  private async handleInbound(m: WeixinMessage): Promise<void> {
    if (m.message_type !== MessageType.USER) return;
    if (m.message_state !== MessageState.FINISH) return;

    let body = bodyFromItemList(m.item_list);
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

    // Download + decrypt inbound media (image/video/file) to local disk and
    // inject the local path so the downstream agent can read it.
    let inboundMedia: InboundMedia[] | undefined;
    if (hasMediaItem(m.item_list)) {
      try {
        inboundMedia = await this.downloadMedia(m.item_list ?? []);
      } catch (e) {
        this.logger?.warn("media download failed", {
          err: (e as Error).message,
        });
      }
    }
    if (inboundMedia && inboundMedia.length > 0) {
      const markerLines = inboundMedia.map(
        (md) => `[${mediaKindLabel(md.kind)}: ${md.path}]`,
      );
      body = `${markerLines.join("\n")}${body && !markerOnly(body) ? `\n${body}` : ""}`.trim();
    }

    const inbound: InboundMsg = {
      text: body,
      from: fromUserId,
      messageId: msgIdStr,
      ...(inboundMedia && inboundMedia.length > 0
        ? { media: inboundMedia }
        : {}),
    };
    for (const h of this.messageHandlers) {
      try {
        h(inbound);
      } catch (e) {
        this.logger?.error("handler threw", { err: (e as Error).message });
      }
    }
  }

  /**
   * Download and decrypt inbound media items to {dataDir}/media/.
   * Voice is skipped — WeChat usually provides a transcription (voice_item.text)
   * which bodyFromItemList already returns.
   */
  private async downloadMedia(items: MessageItem[]): Promise<InboundMedia[]> {
    const out: InboundMedia[] = [];
    const mediaDir = path.join(dataDir(), "media");
    fs.mkdirSync(mediaDir, { recursive: true });

    for (const item of items) {
      const type = item.type ?? MessageItemType.NONE;
      try {
        if (type === MessageItemType.IMAGE) {
          const img = item.image_item;
          if (!img?.media?.encrypt_query_param) continue;
          const aesKeyBase64 = img.aeskey
            ? Buffer.from(img.aeskey, "hex").toString("base64")
            : img.media.aes_key;
          const buf = aesKeyBase64
            ? await downloadAndDecryptBuffer(
                img.media.encrypt_query_param,
                aesKeyBase64,
                CDN_BASE_URL,
                "inbound image",
              )
            : await downloadPlainCdnBuffer(
                img.media.encrypt_query_param,
                CDN_BASE_URL,
                "inbound image",
              );
          const { mime, ext } = detectImageMime(buf);
          const filePath = path.join(
            mediaDir,
            `${Date.now()}-${out.length}${ext}`,
          );
          fs.writeFileSync(filePath, buf);
          out.push({ kind: "image", path: filePath, mimeType: mime });
        } else if (type === MessageItemType.FILE) {
          const fi = item.file_item;
          if (!fi?.media?.encrypt_query_param || !fi.media.aes_key) continue;
          const buf = await downloadAndDecryptBuffer(
            fi.media.encrypt_query_param,
            fi.media.aes_key,
            CDN_BASE_URL,
            "inbound file",
          );
          const fileName = fi.file_name || `file-${Date.now()}`;
          const filePath = path.join(mediaDir, sanitizeFileName(fileName));
          fs.writeFileSync(filePath, buf);
          out.push({
            kind: "file",
            path: filePath,
            mimeType: mimeFromFilename(fileName),
            fileName,
          });
        } else if (type === MessageItemType.VIDEO) {
          const vi = item.video_item;
          if (!vi?.media?.encrypt_query_param || !vi.media.aes_key) continue;
          const buf = await downloadAndDecryptBuffer(
            vi.media.encrypt_query_param,
            vi.media.aes_key,
            CDN_BASE_URL,
            "inbound video",
          );
          const filePath = path.join(
            mediaDir,
            `${Date.now()}-${out.length}.mp4`,
          );
          fs.writeFileSync(filePath, buf);
          out.push({ kind: "video", path: filePath, mimeType: "video/mp4" });
        }
      } catch (e) {
        this.logger?.warn("media item download failed", {
          type,
          err: (e as Error).message,
        });
      }
    }
    return out;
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
 * - Media (image/file/video) with no accompanying text: emit a marker
 *   ("[图片]"/"[视频]"/"[文件]") instead of dropping the message, so the
 *   downstream agent at least knows a media message arrived (and can locate
 *   the image in the WeChat local cache).
 *
 * Returns an empty string if no renderable content could be extracted.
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
  // No usable text — surface media as a marker instead of dropping the message.
  // (VOICE with transcription is already returned above; this only catches
  //  voice messages WeChat failed to transcribe.)
  for (const item of items) {
    const type = item.type ?? MessageItemType.NONE;
    if (type === MessageItemType.IMAGE) return "[图片]";
    if (type === MessageItemType.VOICE) return "[语音]";
    if (type === MessageItemType.VIDEO) return "[视频]";
    if (type === MessageItemType.FILE) return "[文件]";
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

// ==================== media helpers ====================

const EXTENSION_TO_MIME: Record<string, string> = {
  ".pdf": "application/pdf",
  ".doc": "application/msword",
  ".docx": "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  ".xls": "application/vnd.ms-excel",
  ".xlsx": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  ".ppt": "application/vnd.ms-powerpoint",
  ".pptx": "application/vnd.openxmlformats-officedocument.presentationml.presentation",
  ".txt": "text/plain",
  ".csv": "text/csv",
  ".zip": "application/zip",
  ".mp3": "audio/mpeg",
  ".mp4": "video/mp4",
  ".mov": "video/quicktime",
  ".webm": "video/webm",
  ".mkv": "video/x-matroska",
  ".avi": "video/x-msvideo",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".gif": "image/gif",
  ".webp": "image/webp",
  ".bmp": "image/bmp",
};

/** Get MIME type from filename extension. Defaults to application/octet-stream. */
export function mimeFromFilename(filename: string): string {
  return (
    EXTENSION_TO_MIME[path.extname(filename).toLowerCase()] ??
    "application/octet-stream"
  );
}

/** Infer media kind (image/video/file) from a local filename. */
export function kindFromFilename(filename: string): "image" | "video" | "file" {
  const mime = mimeFromFilename(filename);
  if (mime.startsWith("image/")) return "image";
  if (mime.startsWith("video/")) return "video";
  return "file";
}

function uploadMediaTypeFor(kind: string): number {
  switch (kind) {
    case "image":
      return UploadMediaType.IMAGE;
    case "video":
      return UploadMediaType.VIDEO;
    default:
      return UploadMediaType.FILE;
  }
}

/**
 * Build the sendmessage media item for a kind. aes_key is base64(hex string)
 * — matches what the iLink CDN decrypt path (parseAesKey) accepts.
 */
function buildMediaItem(
  kind: "image" | "video" | "file",
  info: {
    downloadParam: string;
    aeskeyHex: string;
    filesize: number;
    fileName: string;
    plaintextSize: number;
  },
): MessageItem {
  const media = {
    encrypt_query_param: info.downloadParam,
    aes_key: Buffer.from(info.aeskeyHex, "utf8").toString("base64"),
    encrypt_type: 1,
  };
  if (kind === "image") {
    return {
      type: MessageItemType.IMAGE,
      image_item: { media, mid_size: info.filesize },
    };
  }
  if (kind === "video") {
    return {
      type: MessageItemType.VIDEO,
      video_item: { media, video_size: info.filesize },
    };
  }
  return {
    type: MessageItemType.FILE,
    file_item: {
      media,
      file_name: info.fileName,
      len: String(info.plaintextSize),
    },
  };
}

function hasMediaItem(items: MessageItem[] | undefined): boolean {
  if (!items) return false;
  return items.some(
    (it) =>
      it.type === MessageItemType.IMAGE ||
      it.type === MessageItemType.VIDEO ||
      it.type === MessageItemType.FILE,
  );
}

/** True when body is exactly a media marker like "[图片]" (no real text). */
function markerOnly(body: string): boolean {
  return (
    body === "[图片]" ||
    body === "[语音]" ||
    body === "[视频]" ||
    body === "[文件]"
  );
}

function mediaKindLabel(kind: string): string {
  switch (kind) {
    case "image":
      return "图片";
    case "video":
      return "视频";
    case "file":
      return "文件";
    case "voice":
      return "语音";
    default:
      return "媒体";
  }
}

/** Detect image MIME from magic bytes (JPEG, PNG, GIF, WebP). */
function detectImageMime(
  buf: Buffer,
): { mime: string; ext: string } {
  if (buf.length >= 4) {
    if (
      buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47
    ) {
      return { mime: "image/png", ext: ".png" };
    }
    if (buf[0] === 0x47 && buf[1] === 0x49 && buf[2] === 0x46) {
      return { mime: "image/gif", ext: ".gif" };
    }
    if (
      buf.length >= 12 &&
      buf[0] === 0x52 && buf[1] === 0x49 && buf[2] === 0x46 && buf[3] === 0x46 &&
      buf[8] === 0x57 && buf[9] === 0x45 && buf[10] === 0x42 && buf[11] === 0x50
    ) {
      return { mime: "image/webp", ext: ".webp" };
    }
  }
  return { mime: "image/jpeg", ext: ".jpg" };
}

/** Strip path separators / illegal chars from an inbound file name. */
function sanitizeFileName(name: string): string {
  const base = path.basename(name);
  const safe = base.replace(/[\\/:*?"<>| -]/g, "_");
  return safe || `file-${Date.now()}`;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function hashId(id: string): string {
  return crypto.createHash("sha256").update(id).digest("hex").slice(0, 12);
}
