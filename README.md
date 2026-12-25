# Little-Chat（轻聊）

专为 **Cloudflare Pages + D1** 打造的现代中文端到端加密网页聊天室。  
单仓库部署、免注册登录、手机与电脑浏览器即开即聊，所有消息、在线状态与 WebRTC 信令均运行在你自己的 Cloudflare 域名下。

---

## 核心功能

### 🔐 端到端加密与隐私治理
- **私密加密房间**：基于浏览器原生 Web Crypto API，使用 `PBKDF2-SHA256`（100,000 次迭代，双独立盐值）在本地派生服务端校验哈希与不可导出的 `AES-256-GCM` 密钥（每条消息随机 12 字节 IV）。密码不明文上传，服务端仅存密文。
- **全链路信令加密**：私密房内的 WebRTC SDP 与 ICE 信令同样经房间 `AES-256-GCM` 密钥加密传输。
- **公开房间与升级**：支持免密公开房间；空公开房间（无在线成员且无消息）可升级为私密加密房间；支持自动检测房间状态与在线人数。
- **定时自动焚毁 & 跨端清空**：建房时可选 **1 小时 / 6 小时 / 24 小时** 自动焚毁周期；侧边栏支持一键清空房间记录并通过 `cleared_at` 自动同步清空房间内所有在线成员的本地消息；无人且无消息的过期房间自动清理。
- **防爆破与安全响应头**：房间密码连续输错触发 IP 限流（5 分钟内 5 次返回 HTTP 429）；离开私密房间校验凭证；内置 Cloudflare Pages `_headers`（CSP、`X-Content-Type-Options`、`Referrer-Policy`、`Permissions-Policy`）。

### 💬 现代即时聊天体验
- **消息互动**：支持**引用回复**（气泡内展示引用预览并可点击定位高亮原消息）、**单条消息撤回**（仅限本人，服务端彻底清除原密文载荷并跨端同步）、**快捷表态（Reactions）** 与内置 **Emoji 选择器**。
- **安全 Markdown 与代码高亮**：内置 `marked` + `highlight.js`（按需打包常用语言）+ `DOMPurify` 双层防 XSS 净化，代码块支持语言标识与一键复制，自动链接识别安全排除中文标点与括号。
- **语音消息**：基于 `MediaRecorder` 录制最长 60 秒语音条（自动兼容 WebM/Opus 与 Safari MP4/AAC），走端到端加密通道发送，气泡内直接播放。
- **多附件预览 & 分级传输**：支持多选图片/文件、拖拽发送与 `Ctrl+V` 粘贴截图，先进入输入区待发预览栏确认或附带说明文字后再发送：
  - **图片（≤ 12MB）**：Canvas 自动压缩（最长边 1600px，≤ 1.4MB GIF 保留动图），加密通道发送，支持大图预览与下载原图。
  - **小文件（≤ 1MB）**：经端到端加密通道直发（兼顾 AES-GCM 双重 Base64 编码与 D1 单行 2MB 上限）。
  - **大文件（> 1MB）**：自动通过 WebRTC `RTCDataChannel` 16KB 分片 P2P 点对点直传，支持握手超时清理、进度展示与手动取消。
- **状态与通知**：日期分割线、连续消息紧凑分组、成员进出房提示、正在输入提示、新消息轻提示音、后台标签页未读数提醒、可选桌面通知（私密房通知隐藏正文），以及本地导出已解密记录为 `.md` / `.txt`。

### 🎥 多人音视频通话与屏幕共享
- 支持多人语音通话、视频通话与屏幕共享（Mesh 架构），内置 ICE 候选缓冲队列（防止轮询竞态丢包）、断线 4 秒自动 `restartIce` 重连与双端重协商冲突回滚。
- 支持纯语音通话热切换屏幕共享（自动触发 SDP 重协商）、停止共享后自动清理轨道并切回语音模式。
- 无视频轨时展示彩色头像语音卡片；点击任意视频/投屏画面可**全屏放大查看**（`Esc` 退出）；移动端视频通话支持**前后摄像头一键切换**；房间有他人通话时顶部常驻「语音加入 / 视频加入」提醒条。
- 内置公共 STUN，支持在设置中自定义 JSON 格式 ICE / TURN 服务器以穿透严格内网。

### 📱 分享与移动端适配
- **扫码入房 & 双模式邀请链接**：邀请弹窗本地生成房间二维码，默认采用「链接与密码分离」安全模式，也支持一键切换为浏览器本地锚点直连模式（`#k=...`，锚点绝不发往服务器，对方打开自动填密并立即清除地址栏）。
- **深浅双主题 & PWA**：支持深色/浅色主题切换、移动端单行紧凑顶栏、输入区 `+` 九宫格抽屉、侧滑成员抽屉、底部弹窗、安全区与软键盘视口适配，支持手机「添加到主屏幕」以独立窗口运行。

---

## 技术栈与项目结构

- **前端**：Vue 3（`<script setup lang="ts">`）+ TypeScript + Vite 6 + Tailwind CSS v4 + Pinia + `lucide-vue-next` + `marked` + `highlight.js` + `DOMPurify` + `qrcode`
- **后端**：Cloudflare Pages Functions（TypeScript）+ Cloudflare D1（SQLite）

```text
little-chat/
├── index.html                  # Vite 应用入口
├── package.json                # 依赖与构建/检查/测试脚本
├── vite.config.ts              # Vite + Vue + Tailwind v4 构建配置
├── public/
│   ├── _headers                # Cloudflare Pages 安全响应头
│   ├── manifest.webmanifest    # PWA 清单
│   └── favicon.svg             # 矢量品牌图标
├── shared/
│   └── protocol.ts             # 前后端共享类型契约、校验规则与常量
├── functions/
│   ├── lib/
│   │   ├── db.ts               # D1 自动建表、旧库迁移、节流清理与限流
│   │   └── http.ts             # JSON 响应、UTF-8 字节限制与房间鉴权
│   └── api/
│       └── [[path]].ts         # Pages Functions 统一接口路由 (/api/*)
├── src/
│   ├── services/               # crypto / api / webrtc / markdown / recorder / notify
│   ├── stores/                 # Pinia 状态库 (settings / room / call)
│   ├── components/             # 12 个响应式 Vue 组件
│   └── styles/main.css         # Tailwind v4 与深浅主题变量
└── tests/                      # 覆盖真实 SQLite、加密、Markdown、WebRTC 与状态库的自动化测试
```

---

## 后端接口与 D1 额度优化

- **D1 五张表**（首次访问自动建表，已有旧库自动通过 `PRAGMA table_info` 补齐新字段）：`rooms`、`peers`、`messages`、`signals`、`rate_limits`。
- **低写入设计**：
  - 前端自适应轮询：活跃期 `1.2s` → 静默 `2.5s` / `4s` → 后台 `5s`，切回标签页、网络恢复或发消息时立即唤醒，断网暂停、异常指数退避。
  - 后端心跳去重写库（状态无变化时每 `6s` 最多写一次 `peers`）与过期清理节流（房间级 `45s` / 全局 `60s`），显著降低 Cloudflare D1 免费额度写入消耗。
- **API 列表**：`GET /api/health`、`GET /api/room-info`、`POST /api/join`、`POST /api/sync`、`POST /api/messages`、`POST /api/recall`、`POST /api/signal`、`POST /api/leave`、`POST /api/clear`。

---

## 部署到 Cloudflare Pages（3 步上线）

> 无需手动执行建表 SQL，首次访问会自动初始化表结构并平滑迁移旧版 D1 数据库。

### 1. 推送代码到 GitHub
将本仓库推送到你的 GitHub 仓库（例如 `little-chat`）。

### 2. 创建 Cloudflare D1 数据库
进入 Cloudflare 控制台 → **存储和数据库** → **D1 SQL 数据库** → **创建**，取名如 `little-chat-db`。

### 3. 创建 Pages 项目并绑定 D1
1. 进入 **Workers 和 Pages** → **创建应用程序** → 切换到 **Pages** → **导入现有 Git 存储库**，选择 `little-chat`。
2. **构建配置**：
   - 构建命令：`npm run build`（若希望 Cloudflare Pages 使用 Bun 锁文件 `bun.lock`，可改为 `bun install --frozen-lockfile && bun --bun run build` 并设置 `SKIP_DEPENDENCY_INSTALL=true`、`BUN_VERSION=1.3`）
   - 构建输出目录：`dist`
   - 环境变量：添加 `NODE_VERSION` = `20`
   - 点击 **保存并部署**。
3. **绑定 D1 数据库（关键）**：
   - 进入 Pages 项目 → **设置** → **绑定** → **添加**：
     - 类型选择：**D1 数据库**
     - 变量名称填：**`DB`**（必须为大写 `DB`）
     - D1 数据库选择刚才创建的 `little-chat-db`
   - 保存后到 **部署** 页面对最新部署点击 `...` → **重试部署** 使绑定生效。
4. （可选）前往 **自定义域** 绑定你的域名即可使用。

---

## 本地开发与测试

推荐使用 Bun（或 Node.js ≥ 20）：

```bash
# 安装依赖
bun install

# 启动前端开发服务器
bun --bun run dev

# 类型检查（前端 vue-tsc + 后端 tsc）
bun --bun run typecheck

# 生产构建（输出到 dist/）
bun --bun run build

# 运行全量单元测试与真实 SQLite 接口测试
bun test

# 使用 Wrangler 在本地联调 Pages Functions + 本地 D1（构建后）
npx wrangler pages dev dist --d1=DB
```

---

## 使用说明

- **HTTPS 要求**：浏览器仅在 HTTPS（或 `localhost`）环境下开放 `crypto.subtle`（端到端加密）与 `navigator.mediaDevices`（语音条、音视频与屏幕共享）；部署到 Cloudflare Pages 后会自动启用 HTTPS。
- **复杂内网通话**：若双方位于严格对称型 NAT 或企业防火墙后导致音视频 / P2P 无法连通，可在房间右上角 **设置** 中填入自定义 TURN 服务器 JSON 数组，例如：
  ```json
  [{"urls":"turn:your-turn.example.com:3478","username":"user","credential":"password"}]
  ```
- **WebRTC 规模建议**：实时音视频采用 Mesh 点对点架构，最适合 2~6 人的轻量私密沟通。
