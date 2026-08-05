import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import {
  CallToolRequestSchema,
  ListToolsRequestSchema,
} from "@modelcontextprotocol/sdk/types.js";
import type { ServerNotification } from "@modelcontextprotocol/sdk/types.js";
import type { IpcClient } from "./ipc-client.js";
import { FileLogger } from "../util/logger.js";

/** Infer a file extension (with dot) from a URL path. */
function extFromUrl(url: string): string {
  try {
    const p = new URL(url).pathname;
    const m = p.match(/\.[a-zA-Z0-9]{1,10}$/);
    return m ? m[0].toLowerCase() : "";
  } catch {
    return "";
  }
}

export interface McpChannelOptions {
  ipc: IpcClient;
  windowName: string;
}

const WECHAT_MAX_CHARS = 4000;

/**
 * Exposes `claude/channel` capability and a `reply` tool.
 *
 * Requires Claude Code to be launched with --dangerously-load-development-channels.
 * Protocol mirrors fengliu222/claude-wechat-channel.
 */
export class McpChannelServer {
  private readonly server: Server;
  private readonly ipc: IpcClient;
  private readonly windowName: string;
  private readonly logger: FileLogger;
  private connected = false;
  private currentTurn: {
    userId: string;
    startedAt: number;
    textSnippet: string;
    timer: ReturnType<typeof setInterval> | null;
    progressCount: number;
  } | null = null;

  constructor(opts: McpChannelOptions) {
    this.ipc = opts.ipc;
    this.windowName = opts.windowName;
    this.logger = new FileLogger(`window-${opts.windowName}.log`);
    this.logger.info("mcp channel server constructed", { window: opts.windowName });

    this.server = new Server(
      { name: "ccwm-window", version: "0.1.0" },
      {
        capabilities: {
          experimental: { "claude/channel": {} },
          tools: {},
        },
        instructions: `当前窗口通过 ccwm 桥接到微信。当你收到来自 wechat channel 的消息时：

**你必须 (MUST) 调用 reply 工具把回复发送回微信**。仅在当前窗口内产生文本回复是无效的——用户看不到，用户在微信等待。

调用 reply 时：
- user_id 参数：从 channel meta 的 user_id 字段取得（每条消息带）
- text 参数：你的回复内容，纯文本，不要 markdown（微信不渲染）
- 超过 ${WECHAT_MAX_CHARS} 字会自动分段

流程：收到 wechat channel 消息 → 完成任务 → 调用 reply 工具 → 任务结束。

绝不要只在当前窗口输出文本而不调 reply。不调 reply = 用户收不到 = 任务失败。

当前窗口标识: ${opts.windowName}
如果任务超过1分钟，请每完成一步调用 progress 工具报告当前进展（如 "正在分析 config.js"），用户在微信等待。
收到 🛑 停止通知时，立即停止当前工作，用 reply 简短回复"已停止"，然后等待新指令。`,
      }
    );

    this.server.setRequestHandler(ListToolsRequestSchema, async () => {
      this.logger.info("tools/list requested");
      return {
        tools: [
          {
            name: "reply",
            description:
              "回复微信消息。text 会自动去 markdown 格式，超长消息会自动分段。",
            inputSchema: {
              type: "object",
              properties: {
                user_id: {
                  type: "string",
                  description: "接收消息的微信用户 ID（从 channel meta 获取）",
                },
                text: { type: "string", description: "回复内容" },
              },
              required: ["user_id", "text"],
            },
          },
          {
            name: "progress",
            description: "报告长任务的当前进展。调用后会立即推送到微信。在执行超过1分钟的任务时每完成一步应调用一次。",
            inputSchema: {
              type: "object",
              properties: {
                note: { type: "string", description: "当前正在做什么，简短描述" },
              },
              required: ["note"],
            },
          },
          {
            name: "send_media",
            description:
              "发送本地文件到微信（图片/视频/普通文件）。自动按扩展名判断类型；也支持传入URL（会自动下载后发送）。图片≤10MB，视频/文件≤20MB。",
            inputSchema: {
              type: "object",
              properties: {
                user_id: {
                  type: "string",
                  description: "接收消息的微信用户 ID（从 channel meta 获取）",
                },
                file_path: {
                  type: "string",
                  description:
                    "本地文件绝对路径，如 C:/tmp/xxx.xlsx（图片/视频/文件均支持）",
                },
                url: {
                  type: "string",
                  description: "或传入远程文件 URL，自动下载后发送（二选一）",
                },
                caption: {
                  type: "string",
                  description: "可选说明文字，会作为独立文本消息先发送",
                },
                kind: {
                  type: "string",
                  enum: ["image", "video", "file"],
                  description: "可选，强制指定媒体类型；默认按扩展名判断",
                },
              },
              required: ["user_id"],
            },
          },
        ],
      };
    });

    this.server.setRequestHandler(CallToolRequestSchema, async (req) => {
      this.logger.info("tool called", { name: req.params.name });
      if (req.params.name === "reply") {
        const args = (req.params.arguments ?? {}) as {
          user_id?: string;
          text?: string;
        };
        const user_id = String(args.user_id ?? "");
        const text = String(args.text ?? "");
        if (!user_id || !text) {
          return {
            content: [
              {
                type: "text" as const,
                text: "错误: reply 需要 user_id 和 text 两个参数",
              },
            ],
            isError: true,
          };
        }
        this.clearProgressTimer();
        this.currentTurn = null;
        this.ipc.send({ type: "outbound-reply", text, to: user_id });
        this.logger.info("reply queued", { user_id, len: text.length });
        return {
          content: [{ type: "text" as const, text: "queued" }],
        };
      }
      if (req.params.name === "progress") {
        const args = (req.params.arguments ?? {}) as { note?: string };
        const note = String(args.note ?? "");
        if (this.currentTurn && note) {
          this.ipc.send({
            type: "outbound-reply",
            text: `⏳ [${this.windowName}] ${note}`,
            to: this.currentTurn.userId,
          });
          this.startProgressTimer(); // reset the 2-min timer
          this.logger.info("progress reported", { note: note.slice(0, 50) });
        }
        return { content: [{ type: "text" as const, text: "progress sent" }] };
      }
      if (req.params.name === "send_media") {
        return this.handleSendMedia(req.params.arguments ?? {});
      }
      return {
        content: [
          { type: "text" as const, text: `未知工具: ${req.params.name}` },
        ],
        isError: true,
      };
    });

    this.ipc.on("message", (msg) => {
      this.logger.info("ipc message received", { type: msg.type });
      if (msg.type === "inbound-message") {
        if (!this.connected) {
          this.logger.warn("inbound dropped: mcp server not yet connected to stdio transport");
          return;
        }
        // Track the current turn for progress pings
        this.clearProgressTimer();
        this.currentTurn = {
          userId: msg.from,
          startedAt: Date.now(),
          textSnippet: msg.text.slice(0, 30),
          timer: null,
          progressCount: 0,
        };
        this.startProgressTimer();
        // Wrap raw content with an imperative reminder. Even if Claude ignores the
        // server-level instructions, this per-message directive is inside the content
        // it actually processes.
        const wrappedContent = `[微信消息 · 来自 user_id=${msg.from}]
${msg.text}

---
⚠️ 回复要求: 完成任务后，你必须调用 reply 工具将结果发回微信，参数 user_id="${msg.from}"。仅在当前窗口输出文本无效，用户看不到，用户在微信等待。`;

        const notification = {
          method: "notifications/claude/channel",
          params: {
            content: wrappedContent,
            meta: {
              sender: msg.from,
              user_id: msg.from,
            },
          },
        } as unknown as ServerNotification;

        this.logger.info("sending channel notification", {
          from: msg.from,
          len: msg.text.length,
        });

        this.server
          .notification(notification)
          .then(() => {
            this.logger.info("notification sent ok");
          })
          .catch((err: unknown) => {
            const m = err instanceof Error ? err.message : String(err);
            const stack = err instanceof Error ? err.stack : undefined;
            this.logger.error("notification send failed", {
              error: m,
              stack,
            });
          });
      } else if (msg.type === "credential-expired") {
        if (!this.connected) return;
        const notification = {
          method: "notifications/claude/channel",
          params: {
            content:
              "⚠️ 微信凭证已失效，请在终端运行 node dist/bin/login.js 重新登录",
            meta: { source: "wechat", kind: "system" },
          },
        } as unknown as ServerNotification;
        this.server
          .notification(notification)
          .catch((err: unknown) => {
            this.logger.error("credential-expired notification failed", {
              error: err instanceof Error ? err.message : String(err),
            });
          });
      } else if (msg.type === "cancel-request") {
        this.logger.info("cancel-request received from router");
        this.clearProgressTimer();
        this.currentTurn = null;
        if (this.connected) {
          const cancelNotification = {
            method: "notifications/claude/channel",
            params: {
              content: `🛑 用户在微信端请求停止当前任务。
请立即停止一切进行中的操作。
用 reply 工具简短告知已停止（user_id 保持不变），然后等待新指令。
不要继续之前的任务。`,
              meta: { sender: "system", user_id: "system" },
            },
          } as unknown as ServerNotification;
          this.server.notification(cancelNotification).catch((err: unknown) => {
            this.logger.error("cancel notification failed", {
              error: err instanceof Error ? err.message : String(err),
            });
          });
        }
      }
    });
  }

  private async handleSendMedia(args: Record<string, unknown>): Promise<{
    content: { type: "text"; text: string }[];
    isError?: boolean;
  }> {
    const user_id = String(args.user_id ?? "");
    const filePath = String(args.file_path ?? "");
    const url = String(args.url ?? "");
    const caption = args.caption !== undefined ? String(args.caption) : undefined;
    const kind = (args.kind as "image" | "video" | "file" | undefined) ?? undefined;

    if (!user_id) {
      return {
        content: [{ type: "text" as const, text: "错误: send_media 需要 user_id" }],
        isError: true,
      };
    }
    if (!filePath && !url) {
      return {
        content: [
          { type: "text" as const, text: "错误: 需要提供 file_path 或 url" },
        ],
        isError: true,
      };
    }

    try {
      let resolvedPath = filePath;
      if (!resolvedPath && url) {
        const tmpName = `media-${Date.now()}`;
        const tmpDir = path.join(os.tmpdir(), "ccwm-media");
        fs.mkdirSync(tmpDir, { recursive: true });
        const res = await fetch(url);
        if (!res.ok) {
          throw new Error(`URL 下载失败: HTTP ${res.status}`);
        }
        const buf = Buffer.from(await res.arrayBuffer());
        const ext = extFromUrl(url) || ".bin";
        resolvedPath = path.join(tmpDir, `${tmpName}${ext}`);
        fs.writeFileSync(resolvedPath, buf);
        this.logger.info("media url downloaded", { url, bytes: buf.length });
      }

      this.ipc.send({
        type: "outbound-media",
        filePath: resolvedPath,
        to: user_id,
        ...(kind ? { kind } : {}),
        ...(caption !== undefined ? { caption } : {}),
      });
      this.logger.info("send_media queued", {
        user_id,
        filePath: resolvedPath,
        kind,
        caption: caption ? caption.slice(0, 30) : undefined,
      });
      return {
        content: [
          { type: "text" as const, text: `已排队发送: ${resolvedPath}` },
        ],
      };
    } catch (e) {
      const errMsg = e instanceof Error ? e.message : String(e);
      this.logger.error("send_media failed", { err: errMsg });
      return {
        content: [{ type: "text" as const, text: `发送失败: ${errMsg}` }],
        isError: true,
      };
    }
  }

  private startProgressTimer(): void {
    this.clearProgressTimer();
    if (!this.currentTurn) return;
    const turn = this.currentTurn;
    turn.timer = setInterval(() => {
      turn.progressCount++;
      const minutes = turn.progressCount * 2;
      const msg = `⏳ [${this.windowName}] 还在处理中，已 ${minutes} 分钟... (原始消息: ${turn.textSnippet})`;
      this.ipc.send({ type: "outbound-reply", text: msg, to: turn.userId });
      this.logger.info("progress ping sent", { minutes, to: turn.userId });
    }, 120_000);
  }

  private clearProgressTimer(): void {
    if (this.currentTurn?.timer) {
      clearInterval(this.currentTurn.timer);
      this.currentTurn.timer = null;
    }
  }

  async run(): Promise<void> {
    this.logger.info("connecting stdio transport");
    const transport = new StdioServerTransport();
    await this.server.connect(transport);
    this.connected = true;
    this.logger.info("stdio transport connected");
  }
}
