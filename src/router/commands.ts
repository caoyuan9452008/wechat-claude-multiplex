import type { WindowRegistry } from "./registry.js";

export interface ParsedCommand {
  cmd: string;
  arg: string;
}

export function parseCommand(text: string): ParsedCommand | null {
  if (!text.startsWith("/")) return null;
  const space = text.indexOf(" ");
  if (space < 0) return { cmd: text.slice(1).trim(), arg: "" };
  return {
    cmd: text.slice(1, space).trim(),
    arg: text.slice(space + 1).trim(),
  };
}

export interface CommandContext {
  registry: WindowRegistry;
  getSticky: () => string | null;
  setSticky: (name: string | null) => void;
}

export interface CommandResult {
  reply: string;
  stopTarget?: string;
}

export function handleCommand(cmd: ParsedCommand, ctx: CommandContext): CommandResult {
  switch (cmd.cmd) {
    case "switch":
      return { reply: handleSwitch(cmd.arg, ctx) };
    case "list":
      return { reply: handleList(ctx) };
    case "current":
      return { reply: handleCurrent(ctx) };
    case "stop":
      return handleStop(ctx);
    default:
      return { reply: `未知命令 /${cmd.cmd}. 可用: /switch <name>, /list, /current, /stop` };
  }
}

function handleSwitch(arg: string, ctx: CommandContext): string {
  if (!arg) return "用法: /switch <window-name>";
  const target = ctx.registry.get(arg);
  if (!target) {
    const names = ctx.registry.list().map((w) => w.name);
    const avail = names.length ? names.join(", ") : "(无)";
    return `找不到窗口 ${arg}. 当前可用: ${avail}`;
  }
  ctx.setSticky(arg);
  return `已切换到 ${arg}`;
}

function handleList(ctx: CommandContext): string {
  const windows = ctx.registry.list();
  if (windows.length === 0) return "当前没有窗口在线";
  const sticky = ctx.getSticky();
  return windows
    .map((w) => `${w.name === sticky ? "* " : "  "}${w.name} (pid ${w.pid})`)
    .join("\n");
}

function handleCurrent(ctx: CommandContext): string {
  const s = ctx.getSticky();
  if (!s) return "未选定活动会话";
  return `当前: ${s}`;
}

function handleStop(ctx: CommandContext): CommandResult {
  const s = ctx.getSticky();
  if (!s) return { reply: "未选定活动会话，没有可停止的任务" };
  const target = ctx.registry.get(s);
  if (!target) return { reply: `窗口 ${s} 不在线` };
  return { reply: `已向 ${s} 发送停止请求`, stopTarget: s };
}
