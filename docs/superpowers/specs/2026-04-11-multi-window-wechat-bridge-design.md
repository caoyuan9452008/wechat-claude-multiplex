# Multi-Window WeChat ↔ Claude Code Bridge 设计文档

- **日期**: 2026-04-11
- **状态**: Draft (待用户 review)
- **工作名**: `cc-wechat-multiplex` (ccwm)
- **作者**: brainstorm 产物，由 Claude Opus 整理

---

## 1. 背景与动机

用户的日常工作流是在一台 Windows 机器上**同时打开 5-6 个 Claude Code 窗口**，每个窗口对应不同的项目目录。他希望离开电脑时仍能通过微信官方通道（个人微信 iLink / 企业微信自建应用）给这些窗口发送指令并收回复。

现有开源方案各有局限：

- **fengliu222/claude-wechat-channel**：走 Claude Code 官方 `claude/channel` capability，架构最干净，但只支持单窗口——多个窗口共用同一个 ClawBot 会出现消息广播 / 抢消息的问题。
- **UNLINEARITY/CLI-WeChat-Bridge**：双终端 companion 模式，体验接近原生，但**单 owner、单 bridge、单活动工作区**，同一时间只能挂一个窗口。
- **chenhg5/cc-connect**：支持多 project 多 session，但它不挂用户手开的窗口，而是由 bridge 自己 headless 拉起 agent，**心智模型不同**。

本项目的目标是**真正接管用户手开的多个 Claude Code 窗口**，用一个微信官方 Bot 账号按"粘性会话"规则做路由。

## 2. 需求与约束

### 2.1 功能需求

| # | 决策 | 说明 |
|---|---|---|
| R1 | 路由模型 = 粘性会话 | `/switch name` 切换当前接收窗口，后续消息都发给它；`/list` / `/current` 辅助查询。不支持消息前缀寻址。 |
| R2 | 窗口身份 = 目录 basename | 自动取 `basename(cwd)`；同目录开多个窗口时后开者被拒绝（用户日常 95% 不同项目对应不同窗口，同目录多开可主动避免）。 |
| R3 | 输出方向 = 仅 reply 工具触发 | Claude 主动调 `reply` tool 才把内容发往微信，其余 Claude 输出不镜像。默认安静。 |
| R4 | 远程审批 = 不做 | 信任 Claude Code 本地权限模型。Router 自身永不暴露 `/exec` 类命令。 |
| R5 | 通道 = ChannelAdapter 接口 + IlinkAdapter 优先 | Day 1 只实现个人微信 iLink (ClawBot)；企业微信作为 Day N 的第二个 Adapter。 |
| R6 | 生命周期 = 第一个窗口自动拉起 Router | 无需手动启动；最后一个窗口关闭 60s 后 Router 自退。 |

### 2.2 安全约束

- **只走微信官方协议**：个人微信只走 iLink (ClawBot)，不使用 Web 微信逆向 / Wechaty 之类第三方实现
- **Router 仅监听本机 IPC**：不开 TCP 端口，即使 127.0.0.1 也不开
- **白名单发送者**：只有白名单内的微信 userId 发来的消息才被路由，其他静默丢弃
- **凭证文件 600 权限**：避免同机其他用户读取
- **消息正文不进日志**：只记 metadata（id/length/direction/timestamp）

### 2.3 技术约束

- **MCP Channel capability 需 `--dangerously-load-development-channels` 标志**：这是所有基于 channel 方案的共同赌注。Day 1 接受此约束；若 Anthropic 未来改行为，ChannelAdapter 层不受影响，只需重写 window 层。
- **Windows 为主要验证环境**；Linux/macOS 作为次要支持。
- **运行时**：Bun ≥ 1.0（主）/ Node.js ≥ 20（兜底）。
- **语言**：TypeScript strict mode。

## 3. 架构总览

三层架构：

```
┌────────────────────────────────────────────────────────┐
│                    Channel 层                          │
│  ChannelAdapter 接口                                   │
│     ├─ IlinkAdapter   (Day 1: 个人微信 ClawBot)        │
│     └─ WeworkAdapter  (Day N: 企业微信)                │
│  职责: 纯收发消息，不懂路由、不懂 Claude              │
└───────────────────────┬────────────────────────────────┘
                        │
┌───────────────────────┴────────────────────────────────┐
│                    Router 层 (单例守护进程)           │
│  ├─ RouterCore      路由决策: sticky + 命令分发        │
│  ├─ WindowRegistry  窗口注册表                         │
│  ├─ CommandHandler  /switch /list /current             │
│  └─ IpcServer       Named Pipe / Unix Socket 服务端    │
└───────────────────────┬────────────────────────────────┘
                        │
┌───────────────────────┴────────────────────────────────┐
│        Window 层 (每个 Claude Code 窗口一个 MCP)       │
│  ├─ MCP Server (claude/channel capability)             │
│  ├─ bootstrap  启动时自拉 Router 或连接现有的          │
│  ├─ ipc-client 注册到 Router，收发消息                 │
│  └─ reply tool Claude 调用 → IPC 发回 Router          │
└────────────────────────────────────────────────────────┘
```

**关键设计决策**：Router 是**独立 detached 进程**，不是某个窗口的子进程。第一个窗口 fork 它出来就立即 `unref()`，父子关系解除——任何窗口的生死都不影响 Router。

### 3.1 文件布局

```
cc-wechat-multiplex/
├── src/
│   ├── channel/
│   │   ├── adapter.ts         # ChannelAdapter 接口
│   │   └── ilink.ts           # IlinkAdapter (Day 1)
│   ├── router/
│   │   ├── core.ts            # RouterCore
│   │   ├── registry.ts        # WindowRegistry
│   │   ├── commands.ts        # CommandHandler
│   │   ├── ipc-server.ts      # IpcServer
│   │   ├── election.ts        # 自拉起/宿主选举
│   │   └── daemon.ts          # 主进程入口
│   ├── window/
│   │   ├── mcp-channel.ts     # claude/channel 实现
│   │   ├── ipc-client.ts      # 连 Router
│   │   └── bootstrap.ts       # 启动时自拉起逻辑
│   ├── protocol/
│   │   └── messages.ts        # zod schemas (契约层)
│   └── bin/
│       ├── router.ts          # 可选独立入口
│       ├── mcp.ts             # .mcp.json 指向这里
│       └── login.ts           # ccwm login 独立命令
├── test/
├── docs/
├── package.json
└── tsconfig.json
```

**单 package + 目录分层**，不搞 monorepo——单人项目没必要。

### 3.2 模块职责表

| 模块 | 职责 | 依赖 | 测试方式 |
|---|---|---|---|
| `ChannelAdapter` | 纯收发：`start/stop/sendMessage/onMessage/onError` | 各通道 HTTP 客户端 | Mock HTTP 单测 + 真通道 E2E |
| `RouterCore` | 路由决策 `route(msg) → RouteResult` | `WindowRegistry` + sticky state | 纯内存单测 |
| `WindowRegistry` | 注册表 CRUD + 心跳清理 | 无 | 纯内存单测 |
| `CommandHandler` | 斜杠命令解析 + 执行 | `RouterCore` | 纯内存单测 |
| `IpcServer` | Named Pipe / UDS 服务端 | Node `net` | Loopback 集成测 |
| `IpcClient` | 连接 Router 的客户端（window 层） | Node `net` | Mock server 集成测 |
| `bootstrap` | 窗口启动时的自拉起 / 连接流程 | `proper-lockfile` | Integration test 覆盖 race |
| `mcp-channel` | `claude/channel` capability 实现 | `@modelcontextprotocol/sdk` | 官方 test harness |

每个模块都能被单独读懂、单独改、单独测；Router daemon 只做组装，无业务逻辑。

## 4. 数据流

### 4.1 路径 1：微信 → Claude → 微信 (正常对话)

```
1. 用户微信发 "帮我看下 UserService 的 NPE"
2. iLink 长轮询拿到消息
3. IlinkAdapter.onMessage({ text, from, messageId })
4. RouterCore.route:
   a. from 在白名单？不在则 drop
   b. text 以 / 开头？不是 → 普通消息分支
   c. sticky window 为 null？→ 走"无活动会话"分支 (见 4.1.1)
   d. sticky = "qianchazhijia"，registry 中存在 → 得到 ipcClient
5. Router 通过 IPC 向 window 发 InboundMessageMsg
6. window MCP server 把消息作为 channel notification 推给 Claude session
7. Claude 思考 / 跑工具 / 生成回复
8. Claude 调用 reply tool: reply("line 42 的 userRepo 可能为 null ...")
9. window 的 reply tool handler: IPC 发 OutboundReplyMsg 给 Router
10. Router → IlinkAdapter.sendMessage → HTTP → ClawBot → 用户微信收到
```

#### 4.1.1 无活动会话分支

当 `sticky === null` 时（刚启动未 switch、上个 sticky 窗口关了、Router 崩溃重启），收到普通消息的处理是：

```
RouterCore.route:
  if sticky === null:
    if registry.isEmpty():
      reply = "⚠️ 当前没有任何窗口在线，请先打开 Claude Code"
    else:
      reply = "⚠️ 未选定活动会话。当前可用: " + registry.list().map(w => w.name).join(", ")
             + "\n请用 /switch <name> 选一个"
    IlinkAdapter.sendMessage(reply)
    return { kind: "dropped", reason: "no-sticky" }
```

**重要**：无论哪种情况都**一定回一条微信反馈**，绝不静默丢弃普通消息——否则用户会以为 bridge 坏了。

### 4.2 路径 2：斜杠命令 (Claude 不介入)

```
1. 用户发 "/switch otherproject"
2. IlinkAdapter.onMessage
3. RouterCore.route 检测 / 开头 → CommandHandler
4. CommandHandler.handle("switch", "otherproject"):
   a. 查 registry["otherproject"]
   b. 存在 → sticky = "otherproject"; ack "已切换到 otherproject"
   c. 不存在 → ack "找不到窗口 otherproject，当前可用: ..."
5. Router → IlinkAdapter.sendMessage(ack)
```

**命令消息完全不进 Claude session**——避免 Claude 误解斜杠指令，也让响应最快。

### 4.3 IPC 消息协议

传输：**NDJSON over Named Pipe / Unix Socket**。每行一个 JSON 对象，天然 framing，可人肉 debug。

所有消息类型定义在 `src/protocol/messages.ts`（zod schemas）。关键类型：

**Window → Router**：
- `RegisterMsg { type, cwd, name, pid, version }`
- `OutboundReplyMsg { type, text, replyTo? }`
- `HeartbeatMsg { type }` — 每 30s

**Router → Window**：
- `InboundMessageMsg { type, text, from, messageId }`
- `CommandAckMsg { type, command, result }` — 仅在需要向 window 通知时
- `CredentialExpiredMsg { type }` — 凭证失效广播

**双向**：
- `ErrorMsg { type, code, message }`

**连接模式**：每个 window 与 Router 保持**一条长连接**。断了就是"窗口死了"的主信号。

## 5. Router 生命周期与选举

### 5.1 正常启动（Happy Path, 单窗口）

```
Claude Code 启动 → 加载 .mcp.json → 拉起 wechat-mcp.ts
  ↓
bootstrap:
  1. 计算 cwd, name = basename(cwd)
  2. 尝试 proper-lockfile.lock("~/.ccwm/router.lock.json")
  3. 获得锁 → 进入"创世者"流程
     a. spawn("bun", ["src/bin/router.ts"], { detached: true, stdio: "ignore" })
        .unref()
     b. 轮询 lock 文件等 router 写入 pipe 路径 (500ms interval, 5s timeout)
     c. 连接 IPC pipe
     d. 发 RegisterMsg
  4. ✅ 正常运行
```

### 5.2 多窗口竞争启动

```
T=0  窗口 1 和 窗口 2 同时进 bootstrap
T=1  两者同时 proper-lockfile.lock(...) — 文件系统原子保证只有一方赢
T=2  窗口 1 (赢): spawn router → 等 ready → 连接 → 注册
     窗口 2 (输): 收到 LOCKED → 进入"等待 router"流程
T=3  窗口 2 轮询 lock 文件，等窗口 1 写入 pipe 路径
T=4  窗口 2 拿到 pipe 路径 → 连接 → 注册
T=5  ✅ 两个窗口都连上同一个 router
```

窗口 2 最大等待 ~5 秒。若 router 真的起不来，窗口 2 报错 "无法连接 bridge router" 并退出 MCP server；Claude Code 主进程继续跑，只是失去微信桥接能力。

### 5.3 僵尸 lock 处理

Lock 文件存在但 pid 已死（taskkill、意外断电）：

```
尝试 lock → LOCKED
  ↓
读 lock 文件 pid → process.kill(pid, 0)
  ↓
- 不抛异常: router 活着 → 正常连接
- 抛 ESRCH: router 已死 → proper-lockfile.unlock(..., { force: true }) → 重入创世者流程
```

**实现简化**：`proper-lockfile` 自带 stale lock 检测（mtime 超过阈值判定为死锁并自动清理），所以 pid 检查**是兜底而非主路径**——大部分情况直接 `lock()` 调用就会透明处理 stale。两个窗口同时判死 lock 的 race 由 `proper-lockfile` 的内部原子性保证。

### 5.4 心跳与窗口死亡检测

- 每个 window 30s 发 `HeartbeatMsg`
- Router 为每个 window 记 `lastSeen`
- Router 60s 定时扫描：`now - lastSeen > 90s` → 判定死亡 → 从 registry 踢出
- **主信号是 IPC 连接的 `end`/`close` 事件**——TCP 级断开触发立即清理；心跳是兜底

### 5.5 Sticky 窗口死亡

```
当前 sticky = "qianchazhijia"
  ↓
"qianchazhijia" 窗口关闭 → registry 踢出
  ↓
Router 检测到被踢窗口 == sticky
  ↓
1. sticky = null
2. IlinkAdapter.sendMessage("⚠️ 当前会话 qianchazhijia 已关闭，请用 /switch 选新的窗口")
```

Router 主动推提示——这是除 Claude reply 之外 Router 唯一主动产生消息的场合。

### 5.6 最后一个窗口关闭

```
Router.onWindowUnregister(name):
  registry.remove(name)
  if registry.isEmpty():
    startShutdownTimer(60_000)

Router.onWindowRegister(name):
  cancelShutdownTimer()
  registry.add(name)

ShutdownTimer 触发:
  - IlinkAdapter.stop()
  - IpcServer.close()
  - unlock lock 文件
  - process.exit(0)
```

**60 秒宽限**：避免"关一个立刻开另一个"场景下的 router 重复 spawn。

### 5.7 Router 异常崩溃

Router 因 bug 或 iLink 异常崩了。lock 文件由 `proper-lockfile` 的 mtime 机制变为 stale。

```
window 感知: IPC 连接断开
  ↓
进入 re-elect 循环:
  1. 等待 2 秒 (避免多窗口同时冲锁)
  2. 重新执行 bootstrap (包含僵尸 lock 处理)
  3. 成功连上新 router 继续
  4. 5 次重试全失败 → 向 Claude session 推系统提示 "bridge router 不可用，请检查日志"
```

每个 window 独立 re-elect，竞争靠 lock 文件，无需窗口间协调。

## 6. 安全边界

### 6.1 本机 only 原则

- **Windows**: Named Pipe `\\.\pipe\ccwm-router`，默认 ACL 限本用户
- **Linux/macOS**: Unix Socket `~/.ccwm/router.sock`，创建时 `chmod 600`
- **绝不监听 TCP**，即使 127.0.0.1 也不开——本机任何进程都能访问 127.0.0.1

### 6.2 iLink 凭证保护

- 位置：`~/.ccwm/ilink/account.json`（或 `$CCWM_DATA_DIR/ilink/account.json`）
- 权限：600 (Windows 用 ACL 主动 set)
- **不写入任何日志**：日志前必经 `redact()` 过滤
- **不随 crash dump 泄露**：unhandled exception handler 从错误对象里剥除可能含凭证的 property
- **登录流程独立**：`ccwm login` 单独命令，不耦合在 daemon 启动里（避免 daemon 弹二维码）

### 6.3 发送者白名单

- 配置：`~/.ccwm/config.json` 中 `allowedSenders: string[]`
- 首次 `ccwm login` 成功后自动把 owner userId 写入白名单
- 非白名单消息**静默丢弃**（不回复，避免探测）
- 不做黑名单模式

### 6.4 命令权限

- 斜杠命令只走 Router，不进 Claude → 天然不能触发代码执行
- **明确不加 `/exec` / `/run` 类命令**。远程执行必须通过 Claude 的正常 reply 流（用户微信发意图 → Claude 用 Bash tool 跑 → 走本地权限检查）

### 6.5 日志规范

| 文件 | 内容 | 轮转 |
|---|---|---|
| `router.log` | Router 主进程日志（metadata only） | 每天一个，保留 7 天 |
| `ilink.log` | iLink 通信 metadata | 同上 |
| `router.err.log` | Router 崩溃栈 | 不轮转，保留最近 10 个 |
| `window-<name>.log` | 每个窗口 MCP server 日志 | 同 router.log |

**消息正文不进日志**，只记 `{messageId, from, direction, length, timestamp}`。
`CCWM_DEBUG=1` 开详细日志，正文也 hash 掉（前 20 字符 + SHA 前 8 位）。

## 7. 错误处理

### 7.1 四种错误类别

| 类别 | 示例 | 处理 | 用户感知 |
|---|---|---|---|
| **Transient** | iLink HTTP 超时、IPC write 抖动 | 指数退避重试 3 次 | 无感 |
| **Recoverable** | iLink 长轮询断开、window 心跳超时 | 清理状态 + 重连/重注册 | 可能短暂延迟 |
| **Fatal** | 凭证失效、lock 写不进去、端口占用 | 停止 router，写 err.log，退出 | 消息无响应，查日志 |
| **Degraded** | 某 adapter 挂了但其他仍在 | 那个 adapter 停用，其他继续 | 某通道不通，其他 ok |

**Router 永不吞异常**——任何 `catch` 必须至少 `logger.error()`，禁止空 catch。

### 7.2 凭证失效特殊处理

ClawBot token 过期是最常见的 Fatal 路径，单独走降级流程：

```
iLink 401/403
  ↓
IlinkAdapter 停止长轮询
  ↓
IPC 广播 CredentialExpiredMsg 给所有 window
  ↓
window MCP server 通过 channel 推系统消息到 Claude session:
  "⚠️ 微信凭证已失效，请在终端运行: ccwm login"
  ↓
Router 进入 idle 模式，不退出
  ↓
用户跑 ccwm login → 写新凭证 → Router 自动探测到新凭证 → 恢复
```

比 "Router 直接退出用户完全不知道" 友好得多。

## 8. 测试策略

```
          ┌───────────────┐
          │  E2E (2-3 个) │   真 iLink + 真 Claude Code
          └───────────────┘
         ┌─────────────────┐
         │  Integration    │   真 IPC + mock channel
         │    (10-15 个)   │
         └─────────────────┘
        ┌───────────────────┐
        │     Unit tests    │   纯内存、全 mock
        │     (50+ 个)      │
        └───────────────────┘
```

### 8.1 Unit (目标 ≥80% 覆盖)

纯内存、零 I/O，全 suite < 2s：

- `RouterCore.route()`: sticky 存在/不存在、命令 vs 普通消息、白名单过滤、空 registry
- `WindowRegistry`: 注册、重名拒绝、死亡清理、查找
- `CommandHandler`: `/switch` 成功/失败/空参、`/list` 空/非空、未知命令
- `IlinkAdapter` (mock HTTP): 解析、分段发送、重试、401 触发 fatal
- `protocol/messages` schemas: 合法/非法、版本不匹配

### 8.2 Integration

真起 router 和 MCP server，channel 层用 `MockChannelAdapter`（消息进内存队列）：

- 单窗口 happy path
- 两窗口 race 启动 → 只 spawn 一个 router
- Sticky 切换
- 窗口崩溃清理
- 僵尸 lock 恢复（预写 pid=0 的 lock 文件）
- 凭证失效降级 → mock 返回 401 → idle → 恢复

### 8.3 E2E (手动半自动)

少量、不入 CI：

- 单窗口端到端：微信发 → Claude 看到 → reply 回微信
- 双窗口 + 切换
- Router 崩溃恢复：手动 kill daemon，窗口 re-elect

## 9. 模块接口契约

```typescript
// channel/adapter.ts
interface ChannelAdapter {
  start(): Promise<void>;
  stop(): Promise<void>;
  sendMessage(text: string): Promise<void>;
  onMessage(handler: (msg: InboundMsg) => void): void;
  onError(handler: (err: ChannelError) => void): void;
}

// router/core.ts
interface RouterCore {
  route(msg: InboundMsg): Promise<RouteResult>;
}
type RouteResult =
  | { kind: "delivered"; window: string }
  | { kind: "command-handled"; reply: string }
  | { kind: "dropped"; reason: string };

// router/registry.ts
interface WindowRegistry {
  register(info: WindowInfo): RegisterResult;
  unregister(name: string): void;
  get(name: string): WindowInfo | null;
  list(): WindowInfo[];
  markHeartbeat(name: string): void;
  sweepDead(maxAgeMs: number): string[];  // 返回被清理的 name 列表
}

type RegisterResult =
  | { kind: "ok"; name: string }
  | { kind: "duplicate-name"; existing: WindowInfo }  // R2: 同目录 basename 冲突
  | { kind: "version-mismatch"; required: string; got: string };

interface WindowInfo {
  name: string;
  cwd: string;
  pid: number;
  ipcClient: IpcClient;
  registeredAt: number;
  lastSeen: number;
}
```

**`duplicate-name` 的处理**：window 层 bootstrap 收到后，向 Claude session 推一条系统消息 "⚠️ 目录名 {name} 已被另一个窗口占用（PID {existing.pid}），此窗口不会参与微信路由"，然后关闭 IPC 客户端但不退出 MCP server——这样 Claude Code 本身继续可用，只是这个窗口收不到微信消息。

所有接口使用**显式返回类型表达业务结果**，只抛系统错误（I/O、lock 失败等）。

## 10. Day 1 范围

### 10.1 MUST HAVE

- [x] `ChannelAdapter` 接口 + `IlinkAdapter` 实现
- [x] 完整 Router 层（core / registry / commands / ipc / election / daemon）
- [x] Window 层 MCP server + bootstrap + ipc-client
- [x] 三个斜杠命令：`/switch`, `/list`, `/current`
- [x] Sticky 路由
- [x] 心跳 + 死亡检测
- [x] 凭证失效降级
- [x] 日志系统（不含消息正文）
- [x] `ccwm login` 独立命令
- [x] Unit + Integration 测试

### 10.2 Day N (已设计位置，不做实现)

- `WeworkAdapter` 企业微信
- `/new [name]` 在微信侧创建 Claude session
- `notify` tool 让 Claude 主动推消息
- 托盘图标 GUI

### 10.3 明确不做 (YAGNI)

- 远程审批
- 多 Router 联邦
- 消息持久化 / 历史回放
- `/exec` 类直接执行命令
- 消息加密（已有 TLS + 本机 IPC，不加第二层）
- 非本机 IPC / 网络 Router

## 11. 开发顺序建议

1. `protocol/messages.ts` zod schemas（纯类型，零依赖）
2. `WindowRegistry` + `CommandHandler` + `RouterCore` 单测（纯内存）
3. `MockChannelAdapter` + `IpcServer` + `IpcClient` 集成测
4. `router/daemon.ts` 组装 + `election.ts` 自拉起
5. `window/bootstrap.ts` + `mcp-channel.ts`
6. `IlinkAdapter`（参考 fengliu222 的 iLink 客户端）
7. `ccwm login` 命令
8. E2E 端到端跑通
9. 打包成 npm 包 `ccwm`

每一步可独立验证，不等到最后"全部接上才知道哪错"。

## 12. 开放问题 / 风险

- **`--dangerously-load-development-channels` 被 Anthropic 改动**：Channel capability 仍是实验性特性，未来可能重命名或改语义。缓解：Window 层和 Channel 层分离，真要改只需重写 `window/mcp-channel.ts`。
- **ClawBot 并发连接限制未知**：单 router 单连接理论上不触发，但若腾讯改策略可能整个方案失效。缓解：预留 polling 间隔参数方便调整。
- **Windows Named Pipe ACL 细节**：Node `net` 默认是否限制为本用户访问需要实测确认，必要时用 `net.createServer` 的回调里手动加 ACL 调整。
- **fengliu222 代码许可**：计划参考其 iLink 客户端实现，需要确认 MIT License 兼容性（已确认 MIT，允许派生）。

---

**文档到此结束。下一步**：用户 review，无异议后由 `writing-plans` skill 生成分步实现计划。
