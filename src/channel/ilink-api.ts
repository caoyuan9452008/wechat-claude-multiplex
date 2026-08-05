/**
 * Low-level HTTP client for the iLink (ClawBot) protocol.
 * Ported from fengliu222/claude-wechat-channel src/weixin/api.ts.
 */
import crypto from "node:crypto";
import {
  CHANNEL_VERSION,
  type GetUpdatesReq,
  type GetUpdatesResp,
  type MessageItem,
  type SendMessageReq,
  type SendMessageResp,
  type WeixinMessage,
} from "./ilink-types.js";

export const LONGPOLL_TIMEOUT_MS = 35_000;
export const STANDARD_TIMEOUT_MS = 15_000;

export interface HttpError extends Error {
  status?: number;
  code: "E_AUTH" | "E_HTTP" | "E_PARSE" | "E_NETWORK" | "E_TIMEOUT";
}

function makeError(
  code: HttpError["code"],
  message: string,
  status?: number,
): HttpError {
  const err = new Error(message) as HttpError;
  err.code = code;
  if (status !== undefined) err.status = status;
  return err;
}

/**
 * Generate the X-WECHAT-UIN header value.
 * Matches fengliu222 behavior: random uint32 → decimal string → utf-8 bytes → base64.
 */
export function generateWechatUin(): string {
  const uint32 = crypto.randomBytes(4).readUInt32BE(0);
  return Buffer.from(String(uint32), "utf-8").toString("base64");
}

export function buildHeaders(opts: {
  token?: string;
  body: string;
}): Record<string, string> {
  const headers: Record<string, string> = {
    "Content-Type": "application/json",
    "Content-Length": String(Buffer.byteLength(opts.body, "utf-8")),
    AuthorizationType: "ilink_bot_token",
    "X-WECHAT-UIN": generateWechatUin(),
  };
  if (opts.token) {
    headers["Authorization"] = `Bearer ${opts.token}`;
  }
  return headers;
}

/**
 * Join a relative endpoint to a base URL. Ensures the base ends with "/"
 * so `new URL(endpoint, base)` resolves correctly.
 */
export function joinUrl(baseUrl: string, endpoint: string): string {
  const base = baseUrl.endsWith("/") ? baseUrl : baseUrl + "/";
  return new URL(endpoint, base).toString();
}

export interface ApiFetchParams {
  baseUrl: string;
  endpoint: string;
  token?: string;
  body: unknown;
  timeoutMs: number;
  signal?: AbortSignal;
}

/**
 * Low-level POST helper with client-side abort timeout.
 * Returns the response body as text.
 */
export async function apiFetch(params: ApiFetchParams): Promise<string> {
  const url = joinUrl(params.baseUrl, params.endpoint);
  const bodyStr = JSON.stringify(params.body);
  const headerOpts: { token?: string; body: string } =
    params.token !== undefined ? { token: params.token, body: bodyStr } : { body: bodyStr };
  const headers = buildHeaders(headerOpts);

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), params.timeoutMs);
  // Chain external abort signal (e.g. stop() during in-flight request)
  const onExternalAbort = (): void => controller.abort();
  if (params.signal) {
    if (params.signal.aborted) controller.abort();
    else params.signal.addEventListener("abort", onExternalAbort, { once: true });
  }

  try {
    const res = await fetch(url, {
      method: "POST",
      headers,
      body: bodyStr,
      signal: controller.signal,
    });
    if (res.status === 401 || res.status === 403) {
      throw makeError("E_AUTH", `HTTP ${res.status}`, res.status);
    }
    if (!res.ok) {
      throw makeError("E_HTTP", `HTTP ${res.status}`, res.status);
    }
    return await res.text();
  } catch (err) {
    if ((err as HttpError).code) throw err;
    const e = err as Error & { name?: string };
    if (e.name === "AbortError") {
      throw makeError("E_TIMEOUT", "request aborted");
    }
    throw makeError("E_NETWORK", e.message || "network error");
  } finally {
    clearTimeout(timer);
    if (params.signal) {
      params.signal.removeEventListener("abort", onExternalAbort);
    }
  }
}

function parseJson<T>(text: string): T {
  try {
    return JSON.parse(text) as T;
  } catch (e) {
    throw makeError("E_PARSE", (e as Error).message);
  }
}

export interface GetUpdatesParams {
  baseUrl: string;
  token: string;
  get_updates_buf: string;
  sync_buf: string;
  signal?: AbortSignal;
}

/**
 * Long-poll for new messages. On client-abort timeout, returns an empty
 * result that preserves the input cursors so the caller can retry.
 */
export async function getUpdates(
  params: GetUpdatesParams,
): Promise<GetUpdatesResp> {
  const req: GetUpdatesReq = {
    get_updates_buf: params.get_updates_buf,
    base_info: { channel_version: CHANNEL_VERSION },
  };
  try {
    const fetchOpts: ApiFetchParams = {
      baseUrl: params.baseUrl,
      endpoint: "ilink/bot/getupdates",
      token: params.token,
      body: req,
      timeoutMs: LONGPOLL_TIMEOUT_MS,
    };
    if (params.signal) fetchOpts.signal = params.signal;
    const text = await apiFetch(fetchOpts);
    return parseJson<GetUpdatesResp>(text);
  } catch (err) {
    if ((err as HttpError).code === "E_TIMEOUT") {
      // Client-side timeout on a long-poll — return empty result, preserve cursors
      return {
        ret: 0,
        msgs: [],
        get_updates_buf: params.get_updates_buf,
        sync_buf: params.sync_buf,
      };
    }
    throw err;
  }
}

export interface SendMessageParams {
  baseUrl: string;
  token: string;
  toUserId: string;
  contextToken: string;
  /** Text convenience: builds a TEXT item. Omit when passing explicit items. */
  text?: string;
  /** Explicit message items (media etc.). Mutually exclusive with text. */
  items?: MessageItem[];
  signal?: AbortSignal;
}

export async function sendMessage(params: SendMessageParams): Promise<void> {
  const clientId = crypto.randomUUID();
  const itemList = params.items && params.items.length > 0
    ? params.items
    : [{ type: 1, text_item: { text: params.text ?? "" } }];
  const msg: WeixinMessage = {
    from_user_id: "",
    to_user_id: params.toUserId,
    client_id: clientId,
    message_type: 2, // BOT
    message_state: 2, // FINISH
    item_list: itemList,
    context_token: params.contextToken,
  };
  const req: SendMessageReq = {
    msg,
    base_info: { channel_version: CHANNEL_VERSION },
  };
  const fetchOpts: ApiFetchParams = {
    baseUrl: params.baseUrl,
    endpoint: "ilink/bot/sendmessage",
    token: params.token,
    body: req,
    timeoutMs: STANDARD_TIMEOUT_MS,
  };
  if (params.signal) fetchOpts.signal = params.signal;
  const text = await apiFetch(fetchOpts);
  const resp = parseJson<SendMessageResp>(text);
  if (resp.ret !== undefined && resp.ret !== 0) {
    throw makeError(
      "E_HTTP",
      `sendmessage failed ret=${resp.ret} errmsg=${resp.errmsg ?? ""}`,
    );
  }
  if (resp.errcode !== undefined && resp.errcode !== 0) {
    throw makeError(
      "E_HTTP",
      `sendmessage failed errcode=${resp.errcode} errmsg=${resp.errmsg ?? ""}`,
    );
  }
}

export interface GetUploadUrlParams {
  baseUrl: string;
  token: string;
  filekey: string;
  mediaType: number;
  toUserId: string;
  rawsize: number;
  rawfilemd5: string;
  filesize: number;
  /** AES-128 key as hex string (16 bytes). */
  aeskey: string;
  signal?: AbortSignal;
}

export interface GetUploadUrlResp {
  ret?: number;
  errmsg?: string;
  /** 原图上传加密参数 */
  upload_param?: string;
  /** 缩略图上传加密参数，无缩略图时为空 */
  thumb_upload_param?: string;
}

/**
 * Request a pre-signed CDN upload URL from the iLink CGI.
 * https://github.com/.../@weixin-claw/core — ilink/bot/getuploadurl
 */
export async function getUploadUrl(
  params: GetUploadUrlParams,
): Promise<GetUploadUrlResp> {
  const body: Record<string, unknown> = {
    filekey: params.filekey,
    media_type: params.mediaType,
    to_user_id: params.toUserId,
    rawsize: params.rawsize,
    rawfilemd5: params.rawfilemd5,
    filesize: params.filesize,
    no_need_thumb: true,
    aeskey: params.aeskey,
  };
  const req = {
    ...body,
    base_info: { channel_version: CHANNEL_VERSION },
  };
  const fetchOpts: ApiFetchParams = {
    baseUrl: params.baseUrl,
    endpoint: "ilink/bot/getuploadurl",
    token: params.token,
    body: req,
    timeoutMs: STANDARD_TIMEOUT_MS,
  };
  if (params.signal) fetchOpts.signal = params.signal;
  const text = await apiFetch(fetchOpts);
  const resp = parseJson<GetUploadUrlResp>(text);
  if (resp.ret !== undefined && resp.ret !== 0) {
    throw makeError(
      "E_HTTP",
      `getuploadurl failed ret=${resp.ret} errmsg=${resp.errmsg ?? ""}`,
    );
  }
  return resp;
}
