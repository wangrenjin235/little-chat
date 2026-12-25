# Little-Chat v2 (Vue 3 + Cloudflare Pages + D1) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Rebuild Little-Chat into a modular Vue 3 + TypeScript + Vite + Tailwind CSS v4 frontend paired with a TypeScript Cloudflare Pages Functions + D1 backend delivering all P0–P3 reliability, UX, media, and security upgrades.

**Architecture:** Shared TypeScript contracts in `shared/protocol.ts` drive a Vue 3 (`<script setup>`) + Pinia SPA (`src/`) and modular Cloudflare Pages Functions (`functions/api/[[path]].ts` + `functions/lib/`). The backend uses real D1 SQLite with automatic v1-to-v2 schema migration, heartbeat write deduplication, throttled cleanup, rate limiting, and event-sourced message control rows (`recall` / `reaction`); the frontend uses adaptive polling, E2EE Web Crypto + encrypted WebRTC signaling, ICE candidate buffering, and safe highlighted Markdown.

**Tech Stack:** Vue 3.5, Pinia 2, TypeScript 5, Vite 6, Tailwind CSS v4 (`@tailwindcss/vite`), `lucide-vue-next`, `marked`, `dompurify`, `highlight.js`, `qrcode`, Cloudflare Pages Functions + D1, Bun 1.3 test runner (`bun:test` + `bun:sqlite`).

**Spec:** `docs/superpowers/specs/2026-12-25-little-chat-redesign-design.md`

## Global Constraints

- Single Cloudflare Pages project deployable via Git push: `npm run build` -> `dist`, `NODE_VERSION=20`, D1 binding `DB`; zero extra Workers or paid bindings.
- End-to-end encryption must keep existing PBKDF2-SHA256 (100,000 iterations) salts `chitchat-auth-v1:${roomId}` and `chitchat-aes-v1:${roomId}` with non-extractable AES-256-GCM key and 12-byte random IV.
- Single API payload limit is `2_600_000` UTF-8 bytes; room ID regex is `/^[a-zA-Z0-9_\u4e00-\u9fa5-]{1,48}$/`; allowed `ttlHours` are `1 | 6 | 24` (default `24`).
- D1 write reduction ≥ 75%: heartbeat write dedup interval `6_000ms` (with `PEER_TTL_MS = 20_000`), room cleanup throttle `45_000ms`, global cleanup throttle `60_000ms`; adaptive frontend polling `1200ms -> 2500ms -> 4000ms`, hidden `5000ms`, error backoff `2s -> 4s -> 8s -> 15s`.
- Existing v1 D1 tables must migrate automatically via `PRAGMA table_info` + idempotent `ALTER TABLE`; legacy root files (`app.js`, `crypto.js`, `webrtc.js`, `styles.css`, `functions/api/[[path]].js`) must be deleted once replaced.
- `README.md` must describe Little-Chat independently with zero mention of Chitchatter or any referenced project.

## Review Focus

- Multi-byte UTF-8 request bodies (Chinese text / emoji) exceeding `2_600_000` bytes while `text.length <= 2_600_000` must be rejected with HTTP 413 (pinned in Task 2).
- `#k=` invite link hash containing URL-reserved or Unicode characters (`+`, `/`, `=`, `%`, `#`,中文) must decode identically and clear `location.hash` via `history.replaceState` immediately (pinned in Task 5).
- `POST /api/recall` submitted by a peer who is NOT the message author must be rejected with HTTP 403 and leave original message content untouched in D1 (pinned in Task 2).
- `MediaRecorder` unavailable or unsupported MIME codecs (e.g. Safari/headless) must return a controlled error without throwing unhandled exceptions in `Composer` (pinned in Task 3).
- Upgrading from a v1 D1 database (missing `rooms.ttl_hours`, `rooms.cleared_at`, `signals.encrypted`, and `rate_limits` table) must auto-migrate cleanly on cold start without throwing duplicate-column errors (pinned in Task 2).

---

### Task 1: Project Scaffold, Static Security Assets, Shared Protocol & Crypto Service

**Files:**
- Create: `package.json`, `tsconfig.json`, `tsconfig.functions.json`, `vite.config.ts`
- Modify: `index.html` (Vite SPA entry pointing to `/src/main.ts`)
- Create: `public/_headers`, `public/manifest.webmanifest`, `public/favicon.svg`
- Create: `shared/protocol.ts`
- Create: `src/services/crypto.ts`
- Test: `tests/crypto.test.ts`

**Interfaces:**
- Produces `shared/protocol.ts`: constants (`ROOM_ID_RE`, `MAX_PAYLOAD_BYTES`, `ALLOWED_TTL_HOURS`, `PEER_TTL_MS`, `HEARTBEAT_WRITE_INTERVAL_MS`, `SIGNAL_TTL_MS`, `MAX_MESSAGES_PER_ROOM`, `QUICK_REACTIONS`) and shared types (`TtlHours`, `MsgType`, `ReplyRef`, `MessagePayload`, `PeerRow`, `MessageRow`, `SignalRow`, `JoinRequest`, `JoinResponse`, `SyncRequest`, `SyncResponse`, `RecallRequest`, `RecallResponse`, `ClearResponse`, `RoomInfoResponse`, `HealthResponse`).
- Produces `src/services/crypto.ts`: `deriveRoomSecrets(roomId: string, password: string): Promise<{ passCheck: string; aesKey: CryptoKey }>`, `encryptJSON(aesKey: CryptoKey, data: unknown): Promise<string>`, `decryptJSON<T>(aesKey: CryptoKey, payloadStr: string): Promise<T>`, `generateStrongPassword(length?: number): string`.

- [ ] **Step 1: Create project scaffold configs and static public assets**
  Create `package.json` (with `vue`, `pinia`, `lucide-vue-next`, `marked`, `dompurify`, `highlight.js`, `qrcode`, plus devDeps `vite`, `@vitejs/plugin-vue`, `tailwindcss`, `@tailwindcss/vite`, `typescript`, `vue-tsc`, `@cloudflare/workers-types`, `@types/qrcode`, `@types/dompurify`, and scripts `dev`, `build`, `typecheck`, `test`), `tsconfig.json`, `tsconfig.functions.json`, `vite.config.ts`, `public/_headers` (exact CSP & security headers from spec §6), `public/manifest.webmanifest`, `public/favicon.svg`, and `shared/protocol.ts`. Install dependencies with `bun install`.

- [ ] **Step 2: Write failing crypto unit tests in `tests/crypto.test.ts`**
  ```ts
  test("deriveRoomSecrets matches v1 salt compatibility and produces deterministic passCheck", async () => { ... });
  test("encryptJSON and decryptJSON round-trip Unicode payloads with unique random IVs", async () => { ... });
  test("decryptJSON rejects wrong room key or tampered ciphertext", async () => { ... });
  ```

- [ ] **Step 3: Run test to verify RED**
  Run: `bun test tests/crypto.test.ts`
  Expected: FAIL (cannot resolve `../src/services/crypto`).

- [ ] **Step 4: Implement `src/services/crypto.ts`**
  Implement `deriveRoomSecrets`, `encryptJSON`, `decryptJSON`, `bytesToBase64`, `base64ToBytes`, `generateStrongPassword` using Web Crypto API (`crypto.subtle`) with exact v1 salts `chitchat-auth-v1:${roomId}` and `chitchat-aes-v1:${roomId}`.

- [ ] **Step 5: Run test to verify GREEN**
  Run: `bun test tests/crypto.test.ts`
  Expected: PASS (all crypto tests pass).

- [ ] **Step 6: Commit**
  `git add package.json bun.lock tsconfig.json tsconfig.functions.json vite.config.ts public shared src/services/crypto.ts tests/crypto.test.ts && git commit -m "chore: scaffold Vue 3 + Vite + TS stack, shared protocol, and crypto service"`

---

### Task 2: Modular Cloudflare Pages Functions Backend & D1 Optimization

**Files:**
- Create: `functions/lib/http.ts`
- Create: `functions/lib/db.ts`
- Create: `functions/api/[[path]].ts`
- Test: `tests/helpers/sqlite-d1.ts`, `tests/api.test.ts`

**Interfaces:**
- Consumes: `shared/protocol.ts` types and constants.
- Produces `functions/lib/http.ts`: `json(data, status?)`, `validateRoomId(roomId)`, `readJsonBody<T>(request)`, `getClientIp(request)`, `verifyRoomAccess(db, roomId, passCheck)`.
- Produces `functions/lib/db.ts`: `ensureSchema(db)` (with `resetDbCachesForTest()`), `maybeCleanupRoom(db, roomId, ttlHours, now, force?)`, `maybeCleanupGlobal(db, now, force?)`, `shouldWriteHeartbeat(existing, next, now)`, `checkAndRecordJoinFailure(db, key, now)`, `clearJoinFailures(db, key)`.
- Produces `functions/api/[[path]].ts`: `onRequest(context)` handling `/api/health`, `/api/room-info`, `/api/join`, `/api/sync`, `/api/messages`, `/api/recall`, `/api/signal`, `/api/leave`, `/api/clear`.

- [ ] **Step 1: Create real-SQLite D1 adapter `tests/helpers/sqlite-d1.ts` using `bun:sqlite`**
  Implements Cloudflare `D1Database` (`prepare().bind().first()/all()/run()`, `batch()`) directly over in-memory `bun:sqlite`, plus `writeCount` counter to measure actual D1 write statements.

- [ ] **Step 2: Write failing backend tests in `tests/api.test.ts`**
  Include assertions for:
  - v1 legacy schema auto-migration (`rooms` missing `ttl_hours`/`cleared_at`, `signals` missing `encrypted`, no `rate_limits` table) — Review Focus #5.
  - UTF-8 byte-size limit rejects multi-byte payload > `2_600_000` bytes with HTTP 413 even when `text.length < 2_600_000` — Review Focus #1.
  - Empty public room upgrade to private requires `passCheck` (400 if empty), updates `ttlHours`, returns `isPrivate: true`.
  - Password brute-force rate limit: 5 wrong passwords within 5 min -> 6th returns 429 with `retryAfterSec`; successful join clears failure counter.
  - D1 write throttling: 5 consecutive `/api/sync` calls within 4 seconds with unchanged state perform only 1 `peers` write (0 writes on subsequent calls) and skip repeated `cleanupStale` writes.
  - Expired empty room cleanup removes abandoned rooms older than `ttl_hours` with 0 peers & 0 messages.
  - `POST /api/recall`: author recall scrubs original message payload to `'{}'` + `msg_type = 'recalled'` AND emits `msg_type = 'recall'` event; non-author recall returns HTTP 403 and preserves original payload — Review Focus #3.
  - `POST /api/signal`: persists `encrypted: 1` flag and returns it in `/api/sync`.
  - `POST /api/leave`: private room requires valid `passCheck` (403 on wrong/missing); valid leave deletes peer.
  - `POST /api/clear`: atomically deletes messages, increments `cleared_at`, propagates `clearedAt` on `/api/sync`.

- [ ] **Step 3: Run test to verify RED**
  Run: `bun test tests/api.test.ts`
  Expected: FAIL (module not found).

- [ ] **Step 4: Implement `functions/lib/http.ts`, `functions/lib/db.ts`, `functions/api/[[path]].ts`**
  Implement exact routes, UTF-8 `TextEncoder` size check, `PRAGMA table_info` migrations with duplicate-column guard, 6s heartbeat dedup, 45s room / 60s global cleanup throttle, rate limiting, recall scrub+event, private leave auth, and `signals.encrypted`.

- [ ] **Step 5: Run tests & backend typecheck to verify GREEN**
  Run: `bun test tests/api.test.ts && bunx tsc -p tsconfig.functions.json --noEmit`
  Expected: PASS and 0 TS errors.

- [ ] **Step 6: Commit**
  `git add functions/lib functions/api/[[path]].ts tests/helpers/sqlite-d1.ts tests/api.test.ts && git commit -m "feat(api): add modular TS Pages Functions with D1 write throttling, recall, rate limit, and E2EE signals"`

---

### Task 3: Frontend Utility Services (API Client, Safe Markdown, Voice Recorder, Notifications)

**Files:**
- Create: `src/services/api.ts`
- Create: `src/services/markdown.ts`
- Create: `src/services/recorder.ts`
- Create: `src/services/notify.ts`
- Test: `tests/markdown.test.ts`

**Interfaces:**
- Produces `src/services/api.ts`: `apiRequest<T>(path: string, body?: unknown, signal?: AbortSignal): Promise<T>`, `ApiError` class with `status` and `data`.
- Produces `src/services/markdown.ts`: `renderMarkdownSafe(raw: string): string` (returns sanitized HTML with syntax-highlighted code blocks and copy button markup).
- Produces `src/services/recorder.ts`: `VoiceRecorder` class (`isSupported()`, `start()`, `stop(): Promise<{ blob, mime, durationSec, dataUrl }>`, `cancel()`), `pickSupportedAudioMime()`.
- Produces `src/services/notify.ts`: `playChime(enabled: boolean)`, `updateDocumentTitle(roomId: string, unreadCount: number)`, `notifyDesktop(title: string, body: string, enabled: boolean)`, `requestNotificationPermission(): Promise<NotificationPermission>`.

- [ ] **Step 1: Write failing tests in `tests/markdown.test.ts`**
  Include assertions for:
  - Inline code `` `a*b*c https://example.com` `` does not italicize or turn into `<a>`.
  - Auto-linked URLs exclude trailing Chinese punctuation (`，`, `。`, `）`) and closing English `)`.
  - Fenced code blocks apply `hljs` syntax highlighting and include copy button attribute `data-code-copy`.
  - XSS payloads (`<script>`, `<img onerror=...>`, `javascript:` href) are stripped by DOMPurify.
  - `VoiceRecorder.start()` when `MediaRecorder` is unavailable throws a clear Chinese error without crashing — Review Focus #4.

- [ ] **Step 2: Run test to verify RED**
  Run: `bun test tests/markdown.test.ts`
  Expected: FAIL.

- [ ] **Step 3: Implement `src/services/api.ts`, `src/services/markdown.ts`, `src/services/recorder.ts`, `src/services/notify.ts`**
  Register selective common `highlight.js` languages (js/ts/python/java/go/rust/sql/bash/json/xml/css/markdown/yaml) for small bundle size; configure `marked` renderer + `DOMPurify` hooks (`target="_blank" rel="noopener noreferrer"`).

- [ ] **Step 4: Run tests to verify GREEN**
  Run: `bun test tests/markdown.test.ts`
  Expected: PASS.

- [ ] **Step 5: Commit**
  `git add src/services/api.ts src/services/markdown.ts src/services/recorder.ts src/services/notify.ts tests/markdown.test.ts && git commit -m "feat(services): add typed API client, safe highlighted Markdown, voice recorder, and notifications"`

---

### Task 4: WebRTC Engine Upgrade (`src/services/webrtc.ts`)

**Files:**
- Create: `src/services/webrtc.ts`
- Test: `tests/webrtc.test.ts`

**Interfaces:**
- Consumes: `SignalRow` from `shared/protocol.ts`.
- Produces `src/services/webrtc.ts`: `ChitRTC` class with options `{ sendSignal, getSelfPeerId, getPeerName, getIceServers, onLocalStream, onRemoteStream, onRemoteLeave, onCallStateChange, onFileProgress, onFileReceived, onToast }` and methods `startCall(mode)`, `switchToScreen()`, `switchCameraFacingMode()`, `toggleMuteAudio()`, `toggleCamera()`, `hangup()`, `sendFileP2P(file, targetPeerIds)`, `cancelFileTransfer(transferId)`, `handleSignal(sig, decryptedPayload?)`, `revokeAllObjectUrls()`.

- [ ] **Step 1: Write failing WebRTC tests in `tests/webrtc.test.ts`**
  Include assertions for:
  - ICE candidate arriving before `setRemoteDescription` is queued in `pendingIceCandidates` and flushed immediately once `call-offer` / `call-answer` sets remote description (for both `call-ice` and `file-ice`).
  - Audio-only call -> `switchToScreen()` calls `addTrack` and sends renegotiation `call-offer`; stopping share cleans up track and re-sharing reuses video sender.
  - Simultaneous renegotiation glare resolves via polite/impolite rollback.
  - `switchCameraFacingMode()` switches `user` <-> `environment` and calls `replaceTrack` on video senders.
  - ICE `disconnected` triggers `restartIce()` + renegotiation offer after reconnect timer.
  - P2P file transfer handshake timeout cleans up `filePeers` and notifies failure; `cancelFileTransfer(transferId)` aborts active send cleanly; `revokeAllObjectUrls()` revokes all created Blob URLs.

- [ ] **Step 2: Run test to verify RED**
  Run: `bun test tests/webrtc.test.ts`
  Expected: FAIL.

- [ ] **Step 3: Implement `src/services/webrtc.ts`**
  Implement `ChitRTC` with full TypeScript types, per-peer and per-transfer ICE queues, glare rollback, disconnect restart timer, camera flip, P2P timeout & cancellation, and Blob URL tracking.

- [ ] **Step 4: Run tests to verify GREEN**
  Run: `bun test tests/webrtc.test.ts`
  Expected: PASS.

- [ ] **Step 5: Commit**
  `git add src/services/webrtc.ts tests/webrtc.test.ts && git commit -m "feat(webrtc): add ICE buffering, reconnect, camera flip, and P2P timeout/cancel support"`

---

### Task 5: Pinia Stores (`settings`, `room`, `call`)

**Files:**
- Create: `src/stores/settings.ts`
- Create: `src/stores/room.ts`
- Create: `src/stores/call.ts`
- Test: `tests/room-store.test.ts`

**Interfaces:**
- Consumes: `shared/protocol.ts`, `src/services/crypto.ts`, `src/services/api.ts`, `src/services/webrtc.ts`, `src/services/notify.ts`.
- Produces:
  - `useSettingsStore()`: `theme`, `soundOn`, `desktopNotify`, `enterToSend`, `customIceServers`, `recentRooms`, `nickname`, `setTheme()`, `toggleSound()`, `toggleDesktopNotify()`, `toggleEnterToSend()`, `saveCustomIceServers()`, `saveRecentRoom()`, `clearRecentRooms()`, `getIceServers()`.
  - `useCallStore()`: `inCall`, `callMode`, `audioMuted`, `videoMuted`, `facingMode`, `localStream`, `remoteStreams`, `fullscreenTileId`, `incomingCallers`, `initForRoom()`, `startCall()`, `switchToScreen()`, `switchCamera()`, `toggleMute()`, `toggleCamera()`, `hangup()`, `setFullscreenTile()`, `handleIncomingSignal()`, `teardown()`.
  - `useRoomStore()`: `inRoom`, `roomId`, `isPrivate`, `password`, `ttlHours`, `peers`, `messages` (aggregated `ChatMessage[]` with `recalled`, `reactions`, `replyTo`), `connected`, `replyTarget`, `pendingFiles`, `transferProgress`, `activeTransferId`, `toasts`, `parseInviteHash()`, `joinRoom()`, `leaveRoom()`, `sendText()`, `sendPendingAttachments()`, `sendAudioMessage()`, `toggleReaction()`, `recallMessage()`, `clearRoom()`, `exportHistory(format)`, `updateNickname()`, `notifyToast()`.

- [ ] **Step 1: Write failing store tests in `tests/room-store.test.ts`**
  Include assertions for:
  - `parseInviteHash("#k=...")` accurately decodes `+`, `/`, `=`, `%`, `#`, Chinese passwords and clears `location.hash` via `history.replaceState` — Review Focus #2.
  - Message aggregation: `reaction` events toggle add/remove per `(targetId, emoji, peerId)`; `recall` event marks target message `recalled = true` and strips payload/reactions.
  - Remote clear sync (`clearedAt` increases) wipes local messages & revokes Blob URLs while preserving post-clear messages; stale in-flight sync (`serverClearedAt < state.clearedAt`) does not resurrect deleted messages.
  - Adaptive polling delay progresses `1200ms -> 2500ms -> 4000ms` during quiet period, `5000ms` when hidden, resets to `1200ms` on activity, and backs off on errors.
  - Private room outgoing/incoming WebRTC signals encrypt/decrypt with `aesKey`.
  - `exportHistory("md")` and `exportHistory("txt")` format decrypted messages cleanly and skip recalled payloads.

- [ ] **Step 2: Run test to verify RED**
  Run: `bun test tests/room-store.test.ts`
  Expected: FAIL.

- [ ] **Step 3: Implement `src/stores/settings.ts`, `src/stores/call.ts`, `src/stores/room.ts`**

- [ ] **Step 4: Run tests to verify GREEN**
  Run: `bun test tests/room-store.test.ts`
  Expected: PASS.

- [ ] **Step 5: Commit**
  `git add src/stores tests/room-store.test.ts && git commit -m "feat(stores): implement settings, call, and room Pinia stores with adaptive sync and event aggregation"`

---

### Task 6: Vue 3 UI Components, Responsive Styling & Legacy File Cleanup

**Files:**
- Create: `src/styles/main.css`, `src/main.ts`, `src/App.vue`
- Modify: `index.html`
- Create: `src/components/LobbyView.vue`, `RoomView.vue`, `RoomHeader.vue`, `CallDock.vue`, `MessageList.vue`, `MessageItem.vue`, `Composer.vue`, `PeersSidebar.vue`, `InviteModal.vue`, `SettingsModal.vue`, `LightboxModal.vue`, `ToastHost.vue`
- Delete: `app.js`, `crypto.js`, `webrtc.js`, `styles.css`, `functions/api/[[path]].js`

**Interfaces:**
- Consumes: `useSettingsStore`, `useRoomStore`, `useCallStore`, `renderMarkdownSafe`, `VoiceRecorder`, `qrcode`, `lucide-vue-next`.
- Produces: Complete responsive desktop & mobile Vue 3 application compiled to `dist/`.

- [ ] **Step 1: Create `src/styles/main.css`, `index.html`, `src/main.ts`, `src/App.vue`, and `ToastHost.vue`**
  Configure Tailwind v4 + CSS theme variables (`dark` / `light`), safe-area insets, iOS 16px input zoom prevention, custom highlight.js dark/light code styles, smooth transitions.

- [ ] **Step 2: Implement Lobby & Modal components (`LobbyView.vue`, `InviteModal.vue`, `SettingsModal.vue`, `LightboxModal.vue`)**
  Include: `?room=` + `#k=` invite landing banner, TTL selector (`1h / 6h / 24h`), private/public tabs, password generator, recent rooms; InviteModal with `qrcode` SVG/DataURL and toggle between separate-password mode & `#k=` direct link mode; SettingsModal with theme/sound/desktop-notify/Enter-send/ICE-TURN; LightboxModal with `Esc` close and download.

- [ ] **Step 3: Implement Room, Call, Message, Composer & Sidebar components (`RoomView.vue`, `RoomHeader.vue`, `CallDock.vue`, `MessageList.vue`, `MessageItem.vue`, `Composer.vue`, `PeersSidebar.vue`)**
  Include:
  - `CallDock.vue`: video/audio tiles (avatar card when no video track), click-to-fullscreen modal, mute/camera/mobile-flip-camera/screen-share/hangup controls.
  - `MessageList.vue` & `MessageItem.vue`: date dividers, consecutive same-sender grouping, reply quote block with scroll+highlight jump, highlighted Markdown code copy, inline audio message player, image lightbox trigger, file cards, action bar (reply, quick reactions, copy, recall for own messages), reaction pills, scroll-to-bottom unread badge.
  - `Composer.vue`: pending multi-attachment preview bar with remove & caption, voice recorder bar (timer, cancel, send), built-in Emoji picker, desktop toolbar + mobile `+` drawer, drag-drop & paste screenshot, send-in-progress guard, `Esc` to cancel reply.
  - `PeersSidebar.vue`: member list + call badges, inline rename, export `.md`/`.txt`, burn/clear room.

- [ ] **Step 4: Remove legacy root static files**
  Delete `app.js`, `crypto.js`, `webrtc.js`, `styles.css`, `functions/api/[[path]].js`.

- [ ] **Step 5: Run typecheck, build, and full test suite**
  Run: `bun run typecheck && bun run build && bun test`
  Expected: 0 TS errors (both `vue-tsc` and `tsconfig.functions.json`), `dist/` generated with `_headers`, `manifest.webmanifest`, `favicon.svg`, and all unit/integration tests pass.

- [ ] **Step 6: Commit**
  `git add -A && git commit -m "feat(ui): build Vue 3 + Tailwind UI components and remove legacy vanilla files"`

---

### Task 7: Independent `README.md` Rewrite & Final End-to-End Verification

**Files:**
- Modify: `README.md`

**Interfaces:**
- Produces: Standalone project documentation with zero reference to Chitchatter or other projects, accurate Vue 3 + Vite + Cloudflare Pages + D1 deployment guide (`npm run build`, `dist`, `NODE_VERSION=20`, `DB` binding).

- [ ] **Step 1: Rewrite `README.md` based on actual v2 implementation**
  Cover: project overview, full feature list, tech stack & directory structure, architecture/API/D1 optimization overview, 3-step Cloudflare Pages + D1 deployment (`npm run build`, `dist`, `NODE_VERSION=20`, `DB` binding), local dev (`bun install` / `bun run dev` / `wrangler pages dev dist --d1=DB`), and HTTPS/TURN notes. Verify zero mention of Chitchatter or referenced projects.

- [ ] **Step 2: Run full fresh verification across entire repository**
  Run: `bun run typecheck && bun run build && bun test` and inspect `dist/` contents + `git status` + grep `README.md` to confirm no external project references remain.
  Expected: All checks exit 0 with clean output.

- [ ] **Step 3: Commit**
  `git add README.md && git commit -m "docs: rewrite README for Little-Chat v2 standalone architecture and Pages deployment"`
