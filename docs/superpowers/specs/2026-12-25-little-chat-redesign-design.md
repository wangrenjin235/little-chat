# Little-Chat v2 架构重构与体验升级设计方案

- **日期**：2026-12-25
- **技术路线**：Vue 3 + TypeScript + Vite + Tailwind CSS v4 + Pinia + Cloudflare Pages Functions (TS) + Cloudflare D1
- **部署目标**：单一 Cloudflare Pages 项目（Git 推送自动构建），仅绑定现有 D1 数据库（变量名 `DB`），无需额外 Worker 或付费服务

---

## 1. 背景与目标

### 1.1 设计意图
将 `Little-Chat（轻聊）` 从早期的单文件原生 HTML/JS 聊天室，全面升级为架构清晰、可靠性高、功能完备、桌面端与手机浏览器体验俱佳的现代端到端加密网页聊天室，同时坚守单仓库部署到 Cloudflare Pages + 免费 D1 的简洁运维边界。

### 1.2 核心目标
1. **底层可靠性与成本控制（P0）**：
   - 将日常聊天的 D1 写入次数降低 **75% 以上**，防止免费额度（10 万行写入/天）在多人活跃时耗尽。
   - 修复 WebRTC 轮询场景下的 ICE Candidate 竞态丢包、P2P 传输超时泄露、`Blob URL` 未回收、过期空房间永久占位、Markdown 行内代码与标点解析异常。
2. **现代聊天室完整体验（P1）**：
   - 支持引用回复（点击跳转高亮原消息）、单条消息撤回（服务端清除原载荷并跨端同步）、语音消息录制与播放、图片/多文件发送前预览确认与配文、Emoji 选择器与快捷表态（Reactions）、日期分割线与连续消息分组、成员进出房提示、后台标签页未读数 + 可选桌面通知、本地聊天记录导出（`.md` / `.txt`）。
3. **音视频与移动端体验进阶（P2）**：
   - 支持点击视频/投屏画面全屏放大、纯语音通话彩色头像卡片、移动端切换前后摄像头、邀请弹窗内置二维码 + 可选 `#k=` 零知识免密直连链接、PWA（`manifest.webmanifest` + SVG 图标）添加到主屏幕。
4. **安全与隐私加固（P3）**：
   - 私密房间 WebRTC 信令同样经 `AES-256-GCM` 端到端加密。
   - 房间密码连续输错限流（HTTP 429）、`POST /api/leave` 补全私密房鉴权、建房支持自定义自动焚毁时长（1h / 6h / 24h）、Cloudflare Pages 安全响应头（`_headers`）。
5. **平滑兼容与独立文档**：
   - 保持端到端密钥派生盐值与协议兼容，自动迁移已部署的旧版 D1 数据表。
   - `README.md` 仅客观介绍本项目自身架构、功能与部署方式，不提及任何参考项目。

### 1.3 非目标与反目标
- **非目标**：账号注册登录体系、云端永久文件对象存储（R2）、10 人以上大规模视频会议（Mesh 架构面向 2~6 人轻量实时通话）。
- **反目标**：引入独立 Durable Objects Worker 破坏单项目 Pages 部署；向服务端明文传输房间密码、私密消息内容或私密房 WebRTC SDP/ICE；出现未清理的静态遗留文件污染构建产物。

---

## 2. 技术方案对比与选型

| 维度 | 方案 A（已选）：Vue 3 + TS + Vite + Tailwind + Pages Functions (TS) + D1 | 方案 B（弃选）：原生 ES Modules 零构建 | 方案 C（弃选）：Vue + 独立 Durable Objects Worker |
| --- | --- | --- | --- |
| 部署复杂度 | 单仓库 Pages 自动构建，仅绑定现有 `DB`（首次改一次构建命令） | 零构建，无需改配置 | 需额外维护第二个 Worker 及跨服务绑定 |
| 复杂状态可维护性 | 高（Vue 3 `<script setup>` + Pinia + TS 前后端共享契约） | 低（手动同步 DOM 易状态撕裂与 XSS） | 高 |
| UI 质感与生态 | 矢量图标（`lucide-vue-next`）、安全代码高亮、二维码、过渡动画一步到位 | 依赖手写或外部 CDN | 同方案 A |
| 免费额度适配 | 通过自适应轮询 + 心跳/清理节流将 D1 写入降低 75%+ | 同左 | 真 WebSocket，但部署运维负担重 |

**最终决策**：采用 **方案 A（Vue 3 技术栈）**。本地环境已具备 **Bun 1.3.14** 用于极速依赖安装、构建与测试；Cloudflare Pages 云端使用标准 Node 20（`npm run build` -> `dist`）自动构建部署。

---

## 3. 系统架构与目录结构

```text
little-chat/
├── index.html                        # Vite 入口 HTML（PWA/主题色 meta）
├── package.json                      # 依赖与 scripts（dev / build / typecheck / test）
├── tsconfig.json                     # 前端 TS 配置
├── tsconfig.functions.json           # Pages Functions TS 类型检查配置
├── vite.config.ts                    # Vite + @vitejs/plugin-vue + @tailwindcss/vite
├── public/
│   ├── _headers                      # Cloudflare Pages 安全响应头（CSP/Referrer 等）
│   ├── manifest.webmanifest          # PWA 清单
│   └── favicon.svg                   # 品牌矢量图标（同时作 PWA 图标）
├── shared/
│   └── protocol.ts                   # 前后端共享类型定义、校验正则与常量限制
├── functions/
│   ├── lib/
│   │   ├── db.ts                     # D1 建表、旧库自动迁移、节流清理、限流工具
│   │   └── http.ts                   # JSON 响应、UTF-8 字节大小校验、鉴权辅助
│   └── api/
│       └── [[path]].ts               # Pages Functions 统一路由入口（/api/*）
├── src/
│   ├── main.ts                       # 应用启动入口（Vue + Pinia）
│   ├── App.vue                       # 根视图切换（大厅 / 房间 + 全局 Toast）
│   ├── styles/
│   │   └── main.css                  # Tailwind v4 入口 + 深浅主题 CSS 变量与安全区
│   ├── services/
│   │   ├── crypto.ts                 # Web Crypto PBKDF2-SHA256 + AES-256-GCM
│   │   ├── api.ts                    # 强类型 API 客户端（含超时与错误封装）
│   │   ├── webrtc.ts                 # ChitRTC：Mesh 通话、ICE 队列、重协商、前后摄、P2P 文件
│   │   ├── markdown.ts               # marked + highlight.js（按需语言）+ DOMPurify
│   │   ├── recorder.ts               # MediaRecorder 语音条录制（WebM/Opus 与 Safari MP4 回退）
│   │   └── notify.ts                 # 提示音、标签页未读标题、浏览器桌面通知
│   ├── stores/
│   │   ├── settings.ts               # 主题、提示音、桌面通知、Enter 发送、ICE/TURN、最近房间
│   │   ├── room.ts                   # 房间状态、自适应轮询、消息聚合（回复/撤回/表态）、导出
│   │   └── call.ts                   # 音视频通话状态、流管理、全屏画格、来电横幅
│   └── components/
│       ├── LobbyView.vue             # 首页大厅（邀请横幅、建房/进房、TTL 选择、最近房间）
│       ├── RoomView.vue              # 房间主框架（顶栏、来电条、通话区、消息流、输入区、侧栏）
│       ├── RoomHeader.vue            # 紧凑响应式顶栏
│       ├── CallDock.vue              # 多人音视频/投屏网格、语音头像卡、全屏放大查看
│       ├── MessageList.vue           # 消息流、日期分割线、未读回底浮标、引用跳转高亮
│       ├── MessageItem.vue           # 单条消息气泡、代码高亮块、语音播放器、图片/文件卡、表态栏
│       ├── Composer.vue              # 输入区、多附件待发预览栏、语音录制条、Emoji 面板、手机 + 抽屉
│       ├── PeersSidebar.vue          # 在线成员列表、房内改名、导出记录、一键焚毁
│       ├── InviteModal.vue           # 邀请链接、二维码、安全模式 / #k= 锚点直连切换
│       ├── SettingsModal.vue         # 主题/通知/快捷键/自定义 ICE/TURN 设置
│       ├── LightboxModal.vue         # 图片大图预览（Esc 关闭 + 原图下载）
│       └── ToastHost.vue             # 全局轻提示
├── tests/
│   ├── api.test.ts                   # 后端 API + 真实 SQLite（含旧表迁移/限流/撤回/D1 节流）
│   ├── crypto.test.ts                # 端到端加解密与盐值兼容测试
│   ├── markdown.test.ts              # 行内代码保护、URL 标点、XSS 净化测试
│   ├── webrtc.test.ts                # ICE 竞态队列、语音切投屏重协商、冲突回滚、P2P 超时取消
│   └── room-store.test.ts            # 自适应轮询、跨端清空、撤回/表态聚合、在途竞态测试
└── README.md                         # 重写后的独立项目说明文档
```

> 迁移完成后将清理旧根目录遗留文件（`app.js`、`crypto.js`、`webrtc.js`、`styles.css`、`functions/api/[[path]].js`）。

---

## 4. 数据库设计与 D1 写入优化

### 4.1 数据表结构与自动迁移（`functions/lib/db.ts`）

首次请求自动建表；针对已部署的旧库通过 `PRAGMA table_info(...)` 自动安全执行 `ALTER TABLE ... ADD COLUMN`：

1. **`rooms`**：
   - `room_id TEXT PRIMARY KEY`
   - `is_private INTEGER NOT NULL DEFAULT 0`
   - `pass_check TEXT`
   - `ttl_hours INTEGER NOT NULL DEFAULT 24`（可选 `1` / `6` / `24`，默认 `24`；旧库迁移默认值 `24`）
   - `cleared_at INTEGER NOT NULL DEFAULT 0`（旧库迁移默认值 `0`）
   - `updated_at INTEGER NOT NULL`
2. **`peers`**：
   - `room_id TEXT NOT NULL`, `peer_id TEXT NOT NULL`, `nickname TEXT NOT NULL`
   - `typing_until INTEGER NOT NULL DEFAULT 0`, `in_call INTEGER NOT NULL DEFAULT 0`, `last_seen INTEGER NOT NULL`
   - `PRIMARY KEY (room_id, peer_id)`
3. **`messages`**：
   - `id INTEGER PRIMARY KEY AUTOINCREMENT`
   - `room_id TEXT NOT NULL`, `peer_id TEXT NOT NULL`, `sender_name TEXT NOT NULL`
   - `msg_type TEXT NOT NULL`（`'text' | 'file' | 'audio' | 'system' | 'recall' | 'recalled' | 'reaction'`）
   - `payload TEXT NOT NULL`
   - `encrypted INTEGER NOT NULL DEFAULT 0`
   - `created_at INTEGER NOT NULL`
   - 索引：`idx_messages_room_id (room_id, id)`、`idx_messages_room_created (room_id, created_at)`
4. **`signals`**：
   - `id INTEGER PRIMARY KEY AUTOINCREMENT`
   - `room_id TEXT NOT NULL`, `from_peer TEXT NOT NULL`, `to_peer TEXT NOT NULL`
   - `signal_type TEXT NOT NULL`, `payload TEXT NOT NULL`
   - `encrypted INTEGER NOT NULL DEFAULT 0`（旧库迁移默认值 `0`）
   - `created_at INTEGER NOT NULL`
   - 索引：`idx_signals_target (room_id, to_peer, id)`、`idx_signals_created (created_at)`
5. **`rate_limits`**：
   - `key TEXT PRIMARY KEY`（格式 `join-fail:{roomId}:{clientIp}`）
   - `count INTEGER NOT NULL DEFAULT 0`
   - `window_until INTEGER NOT NULL`

### 4.2 D1 写入降耗策略（目标降耗 ≥ 75%）
1. **心跳写库去重**：`POST /api/sync` 先读取当前房间内该 `peer_id` 的已有记录；仅当以下条件之一满足时才执行 `UPSERT peers`：
   - 记录不存在；
   - `nickname` 或 `in_call` 发生变化；
   - `typing === true` 或原先 `typing_until > now`（刚停止输入）；
   - `now - existing.last_seen >= 6_000`（心跳写库周期 6s，对应离线判定 `PEER_TTL_MS = 20_000`）。
2. **过期清理节流**：
   - 房间级清理（过期 `peers` + 超过房间 `ttl_hours` 的 `messages`）在 Worker 实例内按 `roomId` 节流 **45 秒**执行一次（`join` / `room-info` 仍立即清理以保证展示准确）。
   - 全局清理（过期 `signals`、过期 `rate_limits`、超过 `ttl_hours` 且无在线成员且无消息的废弃 `rooms`）每 **60 秒**最多执行一次。
3. **前端自适应轮询**：
   - 活跃期（20 秒内有消息/输入/信令或通话中）：`1200ms`。
   - 静默期（20~60 秒无新活动）：`2500ms`；超过 60 秒无活动：`4000ms`。
   - 后台标签页（`document.hidden`）：`5000ms`。
   - 立即唤醒：切回前台（`visibilitychange`）、网络恢复（`online`）、本地刚发送消息/信令后立刻触发同步。
   - 断网保护：`navigator.onLine === false` 时暂停轮询；请求异常时指数退避（`2s -> 4s -> 8s -> 15s`）。

---

## 5. API 契约与事件模型

所有接口位于 `/api/*`，请求体按 **UTF-8 实际字节数** 限制单条上限 `2_600_000` 字节（约 2.5MB）。

| 路由 | 方法 | 职责与核心变化 |
| --- | --- | --- |
| `/api/health` | `GET` | 检测 `env.DB` 绑定并触发建表/迁移 |
| `/api/room-info` | `GET` | 返回 `{ exists, isPrivate, onlineCount, ttlHours }` |
| `/api/join` | `POST` | 建房/进房；支持 `ttlHours`（新建或空公开房升级时生效）；密码错误触发 `rate_limits`（5 分钟内连续 5 次失败返回 `429` + `retryAfterSec`，成功后清空计数）；返回最近 200 条消息、`peers`、`clearedAt`、`ttlHours` |
| `/api/sync` | `POST` | 节流更新心跳/状态，返回 `{ peers, messages, signals, clearedAt, ttlHours, serverTime }` |
| `/api/messages` | `POST` | 写入 `text` / `file` / `audio` / `system` / `reaction` 消息，单房间裁剪保留最近 300 条 |
| `/api/recall` | `POST` | 校验房间权限与发送者身份（`peer_id` 匹配），将原消息行置为 `msg_type = 'recalled', payload = '{}', encrypted = 0`（彻底清除密文/媒体载荷），并追加一条 `msg_type = 'recall'` 事件（载荷为 `{ targetId }`，私密房加密）通知在线成员实时撤回 |
| `/api/signal` | `POST` | 投递 WebRTC 信令，支持 `encrypted: 0 \| 1` 字段（私密房由前端加密 SDP/ICE） |
| `/api/leave` | `POST` | 校验房间访问权限（私密房需带 `passCheck`）后删除 `peers` 记录 |
| `/api/clear` | `POST` | 原子清空房间消息并单调递增 `rooms.cleared_at`，返回 `{ ok: true, clearedAt }` |

### 5.1 客户端消息载荷契约（私密房整体经 AES-256-GCM 加密）
- `text`：`{ text: string, replyTo?: { id: number, senderName: string, preview: string } }`
- `file`：`{ name: string, mime: string, size: number, dataUrl: string, caption?: string, replyTo?: ReplyRef }`
- `audio`：`{ mime: string, durationSec: number, size: number, dataUrl: string, replyTo?: ReplyRef }`
- `reaction`：`{ targetId: number, emoji: string, action: 'add' | 'remove' }`
- `recall`：`{ targetId: number }`
- `system`：`{ text: string }`

前端 `useRoomStore` 按 `id` 顺序消费消息流：
- 普通消息渲染进时间线，支持按天插入日期分割线与 2 分钟内同人连续消息紧凑分组。
- `recall` / `recalled` 将对应 `targetId` 原地替换为「已撤回消息」占位状态，同时清除其媒体载荷与表态。
- `reaction` 聚合到对应 `targetId` 的 `reactions: Record<emoji, string[]>`（记录 `peerId` 列表），点击同一表情可自动切换 `add` / `remove`。

---

## 6. 安全与隐私设计

1. **端到端加密协议兼容**（`src/services/crypto.ts`）：
   - 保留既有派生规范：`PBKDF2-SHA256`（100,000 次迭代），盐值 `chitchat-auth-v1:${roomId}` 派生 `passCheck`，`chitchat-aes-v1:${roomId}` 派生不可导出 `AES-256-GCM` `aesKey`，每条密文 12 字节随机 IV。
   - **私密房 WebRTC 信令加密**：`call-*` 与 `file-*` 信令载荷在私密房同样使用 `aesKey` 加密，服务端无法窥探通话 SDP 或内外网 ICE IP。
2. **邀请链接双模式**（`InviteModal.vue`）：
   - **安全模式（默认）**：URL 仅含 `?room=...&private=1`，链接与密码分离复制。
   - **免密直连模式（可选开关）**：通过浏览器本地 URL 锚点 `#k=<urlEncodedPassword>` 携带密码。HTTP 规范保证 URL `#` 锚点绝不发往服务器；收件人打开后前端读取 `location.hash` 自动填入密码并立即 `history.replaceState` 抹去地址栏锚点，避免泄露在浏览记录中。
   - 同步提供纯本地生成的 **二维码**（SVG/DataURL），支持手机直接扫码入房。
3. **XSS 与响应头防护**：
   - `marked` 渲染结果一律经过 `DOMPurify.sanitize(...)` 净化（强制外部链接 `target="_blank" rel="noopener noreferrer"`，修复行内代码被误解析及 URL 末尾误吞中文标点/括号问题）。
   - `public/_headers` 配置：
     - `X-Content-Type-Options: nosniff`
     - `Referrer-Policy: no-referrer`
     - `X-Frame-Options: DENY`
     - `Permissions-Policy: camera=(self), microphone=(self), display-capture=(self)`
     - `Content-Security-Policy: default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; media-src 'self' data: blob:; connect-src 'self'; font-src 'self'; object-src 'none'; base-uri 'self'; frame-ancestors 'none'`

---

## 7. 多媒体、WebRTC 与 UI/UX 体验设计

### 7.1 输入与多媒体增强
- **多附件待发预览栏（`Composer.vue`）**：选图、选文件、拖拽或 `Ctrl+V` 粘贴截图不再立即裸发，而是先加入输入区上方的待发预览队列（图片显示缩略图，文件显示文件名与大小及传输通道标签「加密直发 / P2P直传」），支持删除单个附件、附带文字说明后统一点击发送。
- **语音消息录制（`recorder.ts`）**：点击麦克风图标进入录音条（实时计时、最长 60 秒、取消/发送）；自动协商 `audio/webm;codecs=opus` 或 `audio/mp4`（兼容 iOS Safari），编码为 DataURL（≤ 1.5MB）走端到端加密消息通道，气泡内提供原生进度与时长播放控件。
- **Emoji 与表态**：内置精选常用 Emoji 面板（零外部 CDN 依赖），支持插入文本或一键对单条消息表态。
- **防重复发送 & 快捷键**：发送按钮带发送中状态防连点；`Esc` 关闭任意弹窗、大图预览、全屏视频或取消当前引用回复。

### 7.2 WebRTC 稳定性与通话体验（`src/services/webrtc.ts` & `CallDock.vue`）
- **ICE 候选缓冲队列**：为每个通话 peer 与文件 `transferId` 维护 `pendingIceCandidates`，若 ICE 先于 `remoteDescription` 到达则入队，待 `setRemoteDescription` 成功后立即全部冲刷，消除轮询导致的候选丢包。
- **断线重连**：监听 `iceconnectionstatechange` / `connectionstatechange`，`disconnected` 持续 4 秒自动调用 `pc.restartIce()` 发起重协商。
- **语音切投屏 & 停止投屏清理**：保持已验证的重协商、polite/impolite 冲突回滚与 `replaceTrack(null)` 清理机制。
- **通话视觉与控制**：
  - 无视频轨（纯语音或对方关闭摄像头）时显示彩色头像卡片 + 「语音通话中」标识，取代黑框。
  - 点击任意视频/投屏画格支持 **全屏/放大查看**（可按 `Esc` 或点关闭退出）。
  - 移动端视频通话显示 **切换前后摄像头** 按钮（`facingMode: 'user' | 'environment'` + `replaceTrack`）。
- **P2P 大文件传输增强**：
  - 20 秒握手超时自动判定失败并清理 `RTCPeerConnection`；提供「取消传输」按钮；发送端与接收端均有清晰进度条与错误提示；离房或清空消息时自动 `URL.revokeObjectURL` 释放内存。

### 7.3 通知、导出与 PWA
- **后台提醒**：页面隐藏时收到他人新消息，动态更新 `document.title` 为 `({未读数}) {房间名} · Little-Chat`，并在用户开启设置且授权后推送浏览器桌面通知（私密房通知正文仅显示「收到一条加密消息」或可选预览，防止锁屏泄密）。
- **成员进出房提示**：`room.ts` 对比前后 `peers` 列表，在本地插入轻量系统提示（`xxx 加入了房间` / `xxx 离开了房间`，不占用 D1 写入额度）。
- **本地记录导出**：侧边栏提供一键导出当前房间的已解密聊天记录为 `.md` 或 `.txt` 文件。
- **PWA**：提供 `public/manifest.webmanifest` 与 `public/favicon.svg`，消除 `/favicon.ico` 404，支持手机添加到主屏幕以独立窗口运行。

---

## 8. 留给实施阶段决定的细节（Builder Discretion）
- 具体 Tailwind 组件圆角、间距、色阶微调（保持深色默认护眼风格与浅色高对比度风格）。
- `highlight.js` 内置注册的常用语言子集（建议覆盖 JS/TS/Python/Java/Go/Rust/SQL/Bash/JSON/HTML/CSS/Markdown，避免全量打包膨胀体积）。
- 精选 Emoji 面板的分组与默认表情列表（约 60~80 个高频表情，快捷表态默认 6 个：`👍 ❤️ 😂 😮 🎉 🔥`）。
- 测试文件与真实 SQLite D1 仿真辅助的组织方式（沿用 Python SQLite 桥或 Bun 内置 `bun:sqlite`，确保测试跑在真实 SQLite 上）。

---

## 9. 验证与上线标准
1. `vue-tsc --noEmit`（前端）与 `tsc -p tsconfig.functions.json --noEmit`（后端）零类型错误。
2. `vite build` 成功产出 `dist/`，且 `dist/` 包含 `_headers`、`manifest.webmanifest`、`favicon.svg`，产物结构干净。
3. 自动化测试全量通过：后端真实 SQLite（建表/旧库迁移/升级私密房/限流 429/清空同步/撤回清载荷/D1 心跳与清理节流）、加密兼容、Markdown 安全净化、WebRTC（ICE 队列/重协商/冲突回滚/P2P 超时取消）、前端 store（自适应轮询/表态撤回聚合/跨端清空竞态）。
4. `README.md` 全面更新且不包含任何参考其他项目的描述，明确给出 Cloudflare Pages 构建命令（`npm run build`）、输出目录（`dist`）、`NODE_VERSION=20` 与 D1 `DB` 绑定步骤。
