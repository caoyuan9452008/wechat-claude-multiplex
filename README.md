# ccwm -- 多窗口微信 <-> Claude Code 桥接

[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](LICENSE)

> 一个微信 Bot，控制你电脑上同时运行的多个 Claude Code 窗口。
> 通过粘性会话（sticky session）路由，在微信中切换、对话、查看进度、远程停止。

## 解决什么问题

你在电脑上开了 5-6 个 Claude Code 窗口，每个窗口在不同的项目目录工作。离开电脑后，你想通过微信继续控制它们 -- 发送指令、查看进度、切换窗口、远程停止。

现有方案的局限：

- **UNLINEARITY/CLI-WeChat-Bridge** -- 只支持单窗口，且用 headless agent 而非你已经打开的窗口
- **fengliu222/claude-wechat-channel** -- 单窗口，iLink 协议实现优秀但不支持多窗口路由
- **cc-connect** -- 需要另起 headless Claude Code 进程

**ccwm 是第一个真正接管你手动打开的多个 Claude Code 窗口的方案。** 不需要 headless agent，不需要另起进程 -- 你打开的窗口就是工作窗口，微信消息直接路由到目标窗口。

## 特性

- 一个微信 Bot 控制多个 Claude Code 窗口
- 粘性会话路由（`/switch` `/list` `/current`）
- Claude 通过 `reply` 工具回复微信
- 长任务自动进度推送（每 2 分钟）
- Claude 可主动调用 `progress` 报告进展
- `/stop` 远程停止当前任务
- **图片/文件/视频传输** -- Claude 可通过 `send_media` 工具发送本地文件/URL 到微信（AES-128-ECB 加密上传官方 CDN，单文件上限 20MB）；微信发来的图片/文件/视频自动下载解密到本地目录，路径注入消息供 Claude 读取
- 走微信官方 iLink (ClawBot) 协议，不用逆向
- 第一个窗口自动拉起 Router，最后一个关闭后 60s 自动退出
- Windows 优先，Linux/macOS 支持
- 53 单元/集成测试

## 架构

```
                   ┌──────────────────────────────────┐
                   │           微信 (iLink)            │
                   │        官方 ClawBot 协议          │
                   └──────────┬───────────────────────┘
                              │ HTTPS
                   ┌──────────▼───────────────────────┐
                   │        Channel Layer              │
                   │   ILinkAdapter (长轮询收/发)       │
                   └──────────┬───────────────────────┘
                              │
                   ┌──────────▼───────────────────────┐
                   │        Router (独立进程)           │
                   │   - 命令解析 (/switch /list ...)  │
                   │   - 粘性会话 (sticky session)     │
                   │   - 窗口注册表 (WindowRegistry)   │
                   │   - IPC Server (Named Pipe)       │
                   └──┬───────────┬──────────┬────────┘
                     │           │          │  Named Pipe IPC
               ┌─────▼──┐  ┌────▼───┐  ┌───▼────┐
               │Window A │  │Window B│  │Window C│
               │(项目 1) │  │(项目 2)│  │(项目 3)│
               │MCP Srv  │  │MCP Srv │  │MCP Srv │
               └─────────┘  └────────┘  └────────┘
```

- **Channel Layer**: 负责微信收发消息，使用 iLink (ClawBot) 官方协议
- **Router**: 独立的 detached 后台进程，由第一个窗口自动启动。管理所有窗口注册、命令路由、粘性会话
- **Window**: 每个 Claude Code 窗口内运行的 MCP Server，通过 Named Pipe 与 Router 通信

## 快速开始

### 环境要求

- Node.js >= 22
- Windows / Linux / macOS
- 微信账号（用于 iLink 登录）

### 安装

```bash
git clone https://github.com/your-org/ccwm.git
cd ccwm
npm install
npm run build
```

### 登录微信

```bash
node dist/bin/login.js
```

终端会显示二维码，用微信扫码完成登录。凭证保存在 `~/.ccwm/ilink/account.json`。

### 配置 Claude Code

在你的项目目录下创建 `.mcp.json`：

```json
{
  "mcpServers": {
    "ccwm": {
      "command": "node",
      "args": ["C:/path/to/ccwm/dist/bin/mcp.js"]
    }
  }
}
```

将路径替换为你实际的 ccwm 安装路径。

### 启动 Claude Code

```bash
claude --dangerously-load-development-channels server:ccwm --dangerously-skip-permissions
```

第一个窗口启动时会自动拉起 Router 后台进程。后续窗口直接连接到已有 Router。

### 验证

在微信中发送 `/list`，应该看到当前在线的窗口列表。

## 微信命令

| 命令 | 说明 | 示例 |
|------|------|------|
| `/list` | 列出所有在线窗口 | `/list` |
| `/switch <name>` | 切换到指定窗口 | `/switch my-project` |
| `/current` | 查看当前选中的窗口 | `/current` |
| `/stop` | 停止当前窗口的任务 | `/stop` |
| *(普通文字)* | 发送到当前粘性会话窗口 | `帮我看下 config.ts` |
| *(图片/文件/视频)* | 自动下载解密到 `~/.ccwm/media/`，路径注入消息 | 消息形如 `[图片: C:\...\a.jpg]` |

## 数据目录

所有运行时数据存放在 `~/.ccwm/`：

```
~/.ccwm/
  ilink/
    account.json        # 微信 iLink 登录凭证
  logs/
    router.log          # Router 进程日志
    window-*.log        # 各窗口日志
  config.json           # 全局配置（白名单等）
  router.lock.json      # Router 进程锁
```

可通过环境变量 `CCWM_DATA_DIR` 自定义数据目录。

## 安全模型

- **只走官方协议** -- 使用微信 iLink (ClawBot) 官方接口，不逆向微信客户端
- **本机 IPC** -- Router 与 Window 之间通过 Named Pipe（Windows）或 Unix Socket 通信，不暴露网络端口
- **白名单** -- 可配置只接受特定微信用户的消息
- **不记录消息正文** -- 日志中只记录元数据（消息长度、用户 ID），不记录具体内容
- **无 /exec** -- 不提供任意命令执行能力，所有操作通过 Claude Code 的安全沙箱完成
- **凭证本地存储** -- iLink 凭证仅保存在本机 `~/.ccwm/ilink/`，不上传

## 配置多个项目

每个项目目录放一份 `.mcp.json`（内容相同，指向 ccwm 的 `dist/bin/mcp.js`），然后在每个项目目录分别启动 Claude Code：

```bash
# 终端 1
cd ~/projects/frontend
claude --dangerously-load-development-channels server:ccwm --dangerously-skip-permissions

# 终端 2
cd ~/projects/backend
claude --dangerously-load-development-channels server:ccwm --dangerously-skip-permissions

# 终端 3
cd ~/projects/infra
claude --dangerously-load-development-channels server:ccwm --dangerously-skip-permissions
```

微信发 `/list`，你会看到三个窗口。用 `/switch frontend` 切换到前端项目，发送的消息就会路由到那个窗口中的 Claude。

## 开发

```bash
npm install          # 安装依赖
npm test             # 运行测试（53 个）
npm run typecheck    # 类型检查
npm run build        # 编译
```

### 项目结构

```
src/
  bin/               # 入口：login.ts, mcp.ts, router.ts
  channel/           # 微信通道：iLink 适配器、类型定义、cdn.ts（CDN 上传/下载/AES 加解密）
  protocol/          # IPC 协议：消息帧、消息类型
  router/            # Router 核心：命令、注册表、IPC Server、守护进程
  util/              # 工具：配置、日志
  window/            # 窗口：选举、IPC Client、MCP Channel Server
test/
  unit/              # 单元测试
  integration/       # 集成测试
scripts/
  smoke-e2e.mjs      # E2E 冒烟测试
```

## 致谢

- [fengliu222/claude-wechat-channel](https://github.com/nicepkg/claude-wechat-channel) -- iLink 协议参考实现
- [UNLINEARITY/CLI-WeChat-Bridge](https://github.com/nicepkg/CLI-WeChat-Bridge) -- 灵感来源
- [@modelcontextprotocol/sdk](https://github.com/modelcontextprotocol/typescript-sdk) -- MCP SDK

## License

[MIT](LICENSE)

---

## English

ccwm (Claude Code WeChat Multiplex) bridges one WeChat official bot to multiple
locally-running Claude Code windows via sticky-session routing. First window
auto-spawns a detached Router daemon; subsequent windows join via Named Pipe IPC.
See the Chinese README above for full documentation.
