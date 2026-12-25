/**
 * Little-Chat 轻聊 前端主逻辑（桌面 + 手机浏览器深度适配版）
 * - 浏览器端 AES-256-GCM 端到端加密（私密房间）
 * - 增量同步、在线成员彩色头像、正在输入提示、未读回底浮标
 * - 手机端 "+" 九宫格工具抽屉、安全区 & 软键盘视口适配
 * - Markdown / 代码块 / 截图粘贴 / P2P 大文件 / 音视频与投屏
 */
(() => {
  const $ = (id) => document.getElementById(id);

  const isTouchDevice = () =>
    window.matchMedia("(max-width: 820px)").matches || "ontouchstart" in window;

  // ==================== 状态 ====================
  const state = {
    peerId: getOrCreatePeerId(),
    nickname: localStorage.getItem("chitchat-nick") || generateRandomNick(),
    theme: localStorage.getItem("chitchat-theme") || "dark",
    soundOn: localStorage.getItem("chitchat-sound") !== "0",
    enterToSend:
      localStorage.getItem("chitchat-enter-send") !== null
        ? localStorage.getItem("chitchat-enter-send") === "1"
        : !isTouchDevice(),
    roomMode: "private", // 'private' | 'public'
    roomId: "",
    isPrivate: false,
    password: "",
    passCheck: "",
    aesKey: null,
    lastMsgId: 0,
    clearedAt: 0,
    seenMsgIds: new Set(),
    seenSignalIds: new Set(),
    peers: [],
    unreadWhileScrolledUp: 0,
    typingActive: false,
    typingTimer: null,
    syncTimer: null,
    inRoom: false,
  };

  let rtc = null;

  // ==================== 工具函数 ====================
  function getOrCreatePeerId() {
    let id = sessionStorage.getItem("chitchat-peer-id");
    if (!id) {
      id = "p_" + Math.random().toString(36).slice(2, 10) + Date.now().toString(36).slice(-4);
      sessionStorage.setItem("chitchat-peer-id", id);
    }
    return id;
  }

  function generateRandomNick() {
    const adj = ["星河", "清风", "量子", "极光", "漫游", "云端", "微光", "像素", "深海", "流萤"];
    const noun = ["旅人", "猫头鹰", "极客", "白鲸", "代码手", "冲浪者", "探索者", "海豚", "黑客", "飞行员"];
    return adj[Math.floor(Math.random() * adj.length)] + noun[Math.floor(Math.random() * noun.length)];
  }

  function generateRandomRoom() {
    const words = ["alpha", "nova", "echo", "zen", "pulse", "orbit", "pixel", "spark", "cloud", "wave"];
    const w = words[Math.floor(Math.random() * words.length)];
    const num = Math.floor(1000 + Math.random() * 9000);
    return `${w}-${num}`;
  }

  function generateStrongPassword() {
    const chars = "ABCDEFGHJKLMNPQRSTUVWXYZabcdefghjkmnpqrstuvwxyz23456789";
    let pwd = "";
    const arr = new Uint32Array(10);
    crypto.getRandomValues(arr);
    for (let i = 0; i < arr.length; i++) {
      pwd += chars[arr[i] % chars.length];
    }
    return pwd;
  }

  function getAvatarColor(name) {
    const palette = [
      "#2563eb", "#0891b2", "#059669", "#7c3aed",
      "#db2777", "#d97706", "#dc2626", "#4f46e5",
    ];
    let hash = 0;
    const str = String(name || "?");
    for (let i = 0; i < str.length; i++) {
      hash = (hash * 31 + str.charCodeAt(i)) >>> 0;
    }
    return palette[hash % palette.length];
  }

  function getInitial(name) {
    const cleaned = String(name || "?").trim();
    return cleaned ? cleaned.slice(0, 1).toUpperCase() : "?";
  }

  function escapeHtml(str) {
    return String(str ?? "")
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;");
  }

  function formatTime(ts) {
    const d = new Date(ts);
    return d.toTimeString().slice(0, 5);
  }

  function formatSize(bytes) {
    if (bytes < 1024) return `${bytes} B`;
    if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
    return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
  }

  let toastTimer = null;
  function showToast(msg) {
    const el = $("toast");
    el.textContent = msg;
    el.classList.add("show");
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => el.classList.remove("show"), 2600);
  }

  async function copyText(text, label) {
    try {
      await navigator.clipboard.writeText(text);
      showToast(`✓ 已复制${label || ""}`);
    } catch {
      const ta = document.createElement("textarea");
      ta.value = text;
      document.body.appendChild(ta);
      ta.select();
      document.execCommand("copy");
      ta.remove();
      showToast(`✓ 已复制${label || ""}`);
    }
  }

  function playChime() {
    if (!state.soundOn) return;
    try {
      const ctx = new (window.AudioContext || window.webkitAudioContext)();
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = "sine";
      osc.frequency.setValueAtTime(660, ctx.currentTime);
      osc.frequency.exponentialRampToValueAtTime(880, ctx.currentTime + 0.08);
      gain.gain.setValueAtTime(0.06, ctx.currentTime);
      gain.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + 0.16);
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start();
      osc.stop(ctx.currentTime + 0.17);
    } catch {
      // 忽略自动播放限制
    }
  }

  function applyTheme(theme) {
    state.theme = theme;
    document.documentElement.setAttribute("data-theme", theme);
    localStorage.setItem("chitchat-theme", theme);
    const meta = document.querySelector('meta[name="theme-color"]');
    if (meta) meta.setAttribute("content", theme === "dark" ? "#0b101b" : "#ffffff");
  }

  function updateSettingButtons() {
    $("soundToggleBtn").textContent = state.soundOn ? "🔔" : "🔕";
    $("modalSoundBtn").textContent = state.soundOn ? "已开启" : "已静音";
    $("enterSendToggleBtn").textContent = state.enterToSend ? "已开启" : "已关闭";
  }

  function updateStatusStripVisibility() {
    const hasTyping = $("typingIndicator").textContent.trim().length > 0;
    const hasTransfer = !$("transferStatus").classList.contains("hidden");
    $("statusStrip").classList.toggle("hidden", !hasTyping && !hasTransfer);
  }

  function isNearBottom() {
    const list = $("messageList");
    return list.scrollHeight - list.scrollTop - list.clientHeight < 96;
  }

  function scrollToBottom(smooth = false) {
    const list = $("messageList");
    list.scrollTo({ top: list.scrollHeight, behavior: smooth ? "smooth" : "auto" });
    state.unreadWhileScrolledUp = 0;
    $("scrollBottomBtn").classList.add("hidden");
  }

  function toggleMobileDrawer(forceState) {
    const drawer = $("mobileDrawer");
    const btn = $("mobileToolsBtn");
    const willOpen = typeof forceState === "boolean" ? forceState : drawer.classList.contains("hidden");
    drawer.classList.toggle("hidden", !willOpen);
    btn.classList.toggle("open", willOpen);
    if (willOpen) {
      $("messageInput").blur();
      setTimeout(() => {
        if (isNearBottom()) scrollToBottom(false);
      }, 60);
    }
  }

  function togglePeersDrawer(forceState) {
    const sidebar = $("peersSidebar");
    const backdrop = $("sidebarBackdrop");
    const willOpen = typeof forceState === "boolean" ? forceState : !sidebar.classList.contains("open");
    sidebar.classList.toggle("open", willOpen);
    backdrop.classList.toggle("hidden", !willOpen);
  }

  // 安全轻量 Markdown + 代码块渲染
  function renderMarkdown(rawText) {
    const codeBlocks = [];
    let text = String(rawText || "");

    text = text.replace(/```([a-zA-Z0-9_-]*)\n?([\s\S]*?)```/g, (_, lang, code) => {
      const idx = codeBlocks.length;
      codeBlocks.push({ lang: lang || "code", code: code.replace(/\n$/, "") });
      return `@@CODEBLOCK_${idx}@@`;
    });

    text = escapeHtml(text);
    text = text.replace(/`([^`\n]+)`/g, "<code>$1</code>");
    text = text.replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>");
    text = text.replace(/\*([^*\n]+)\*/g, "<em>$1</em>");
    text = text.replace(
      /(https?:\/\/[^\s<]+)/g,
      '<a href="$1" target="_blank" rel="noopener noreferrer">$1</a>'
    );
    text = text.replace(/\n/g, "<br>");

    text = text.replace(/@@CODEBLOCK_(\d+)@@/g, (_, i) => {
      const blk = codeBlocks[Number(i)];
      const safeCode = escapeHtml(blk.code);
      return `<div class="code-block-wrap"><div class="code-block-head"><span>${escapeHtml(blk.lang)}</span><button type="button" class="code-copy-btn" data-code-copy="1">复制代码</button></div><pre><code>${safeCode}</code></pre></div>`;
    });

    return text;
  }

  // ==================== API 请求 ====================
  async function api(path, body = null) {
    const opts = body
      ? {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(body),
        }
      : { method: "GET" };

    const res = await fetch(`/api/${path}`, opts);
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      const err = new Error(data.error || `请求失败 (${res.status})`);
      err.status = res.status;
      err.data = data;
      throw err;
    }
    return data;
  }

  // ==================== 最近房间 & 大厅逻辑 ====================
  function getRecentRooms() {
    try {
      return JSON.parse(localStorage.getItem("chitchat-recent") || "[]");
    } catch {
      return [];
    }
  }

  function saveRecentRoom(roomId, isPrivate) {
    const list = getRecentRooms().filter((r) => r.roomId !== roomId);
    list.unshift({ roomId, isPrivate, ts: Date.now() });
    localStorage.setItem("chitchat-recent", JSON.stringify(list.slice(0, 6)));
    renderRecentRooms();
  }

  function renderRecentRooms() {
    const list = getRecentRooms();
    const sec = $("recentSection");
    if (!list.length) {
      sec.classList.add("hidden");
      return;
    }
    sec.classList.remove("hidden");
    $("recentList").innerHTML = list
      .map(
        (r) =>
          `<button type="button" class="recent-chip" data-room="${escapeHtml(r.roomId)}" data-priv="${r.isPrivate ? "1" : "0"}">${r.isPrivate ? "🔒" : "🌐"} ${escapeHtml(r.roomId)}</button>`
      )
      .join("");

    $("recentList").querySelectorAll(".recent-chip").forEach((btn) => {
      btn.addEventListener("click", () => {
        $("roomInput").value = btn.dataset.room;
        setLobbyMode(btn.dataset.priv === "1" ? "private" : "public");
        checkRoomInfo(btn.dataset.room);
      });
    });
  }

  function setLobbyMode(mode) {
    state.roomMode = mode;
    const isPriv = mode === "private";
    $("modePrivateBtn").classList.toggle("active", isPriv);
    $("modePublicBtn").classList.toggle("active", !isPriv);
    $("modePrivateBtn").setAttribute("aria-selected", String(isPriv));
    $("modePublicBtn").setAttribute("aria-selected", String(!isPriv));
    $("passwordGroup").classList.toggle("hidden", !isPriv);
    $("modeDesc").textContent = isPriv
      ? "需凭密码进入，消息与图片在本地加密后再传输，服务端仅存密文。"
      : "无需密码，任何人凭房间链接即可加入，适合快速临时交流。";
    $("lobbyError").classList.add("hidden");
  }

  let roomCheckTimer = null;
  function checkRoomInfo(roomId) {
    clearTimeout(roomCheckTimer);
    const cleaned = roomId.trim();
    if (!cleaned) {
      $("roomDetectHint").textContent = "";
      return;
    }
    roomCheckTimer = setTimeout(async () => {
      try {
        const info = await api(`room-info?roomId=${encodeURIComponent(cleaned)}`);
        if (info.exists) {
          const kind = info.isPrivate ? "私密加密房间" : "公开房间";
          $("roomDetectHint").textContent = `✓ 检测到已有${kind}（当前 ${info.onlineCount} 人在线）`;
          setLobbyMode(info.isPrivate ? "private" : "public");
        } else {
          $("roomDetectHint").textContent = "新房间，进入后将自动创建";
        }
      } catch {
        $("roomDetectHint").textContent = "";
      }
    }, 320);
  }

  function openInviteModal() {
    const url = new URL(location.href);
    url.searchParams.set("room", state.roomId);
    if (state.isPrivate) url.searchParams.set("private", "1");
    else url.searchParams.delete("private");
    $("inviteUrlField").value = url.toString();
    $("invitePwdRow").classList.toggle("hidden", !state.isPrivate);
    if (state.isPrivate) {
      $("invitePwdPreview").textContent = state.password;
    }
    $("inviteModal").classList.remove("hidden");
  }

  // ==================== 加入 / 离开房间 ====================
  async function joinRoom(e) {
    e.preventDefault();
    const nickname = $("nicknameInput").value.trim();
    const roomId = $("roomInput").value.trim();
    const isPrivate = state.roomMode === "private";
    const password = $("passwordInput").value;

    const errBox = $("lobbyError");
    errBox.classList.add("hidden");

    if (!nickname || !roomId) {
      errBox.textContent = "请填写昵称和房间名称";
      errBox.classList.remove("hidden");
      return;
    }
    if (isPrivate && !password) {
      errBox.textContent = "私密房间必须填写密码";
      errBox.classList.remove("hidden");
      $("passwordInput").focus();
      return;
    }

    const btn = $("joinSubmitBtn");
    btn.disabled = true;
    btn.textContent = isPrivate ? "正在本地派生密钥..." : "正在进入房间...";

    try {
      let passCheck = "";
      let aesKey = null;
      if (isPrivate) {
        const derived = await window.ChitCrypto.deriveRoomSecrets(roomId, password);
        passCheck = derived.passCheck;
        aesKey = derived.aesKey;
      }

      const res = await api("join", {
        roomId,
        peerId: state.peerId,
        nickname,
        isPrivate,
        passCheck,
      });

      state.nickname = nickname;
      state.roomId = res.roomId;
      state.isPrivate = res.isPrivate;
      state.password = res.isPrivate ? password : "";
      state.passCheck = passCheck;
      state.aesKey = aesKey;
      state.lastMsgId = 0;
      state.clearedAt = Number(res.clearedAt) || 0;
      state.seenMsgIds.clear();
      state.seenSignalIds.clear();
      state.unreadWhileScrolledUp = 0;
      state.inRoom = true;

      localStorage.setItem("chitchat-nick", nickname);
      saveRecentRoom(res.roomId, res.isPrivate);

      const nextUrl = new URL(location.href);
      nextUrl.searchParams.set("room", res.roomId);
      if (res.isPrivate) nextUrl.searchParams.set("private", "1");
      else nextUrl.searchParams.delete("private");
      history.replaceState(null, "", nextUrl.toString());

      enterRoomUI(res);
      startSyncLoop();
    } catch (err) {
      if (err.data?.needPassword) setLobbyMode("private");
      errBox.textContent = err.message || "加入房间失败";
      errBox.classList.remove("hidden");
    } finally {
      btn.disabled = false;
      btn.textContent = "进入房间 →";
    }
  }

  function updateRoomSubtitle(onlineCount) {
    const modeLabel = state.isPrivate ? "端到端加密" : "公开房间";
    $("roomSubtitle").textContent = `${modeLabel} · ${onlineCount} 人在线`;
  }

  function enterRoomUI(joinData) {
    $("lobbyScreen").classList.add("hidden");
    $("roomScreen").classList.remove("hidden");
    $("roomTitle").textContent = state.roomId;
    $("roomLockIcon").textContent = state.isPrivate ? "🔒" : "🌐";
    $("selfNickDisplay").textContent = state.nickname;
    $("incomingCallBar").classList.add("hidden");
    $("scrollBottomBtn").classList.add("hidden");
    toggleMobileDrawer(false);
    setConnState(true);

    $("messageList").innerHTML = "";
    renderPeers(joinData.peers || []);
    initRTC();

    if (joinData.messages && joinData.messages.length > 0) {
      appendServerMessages(joinData.messages, false).then(() => scrollToBottom(false));
    } else {
      renderEmptyHint();
    }

    if (!isTouchDevice()) {
      $("messageInput").focus();
    }
  }

  function renderEmptyHint() {
    if ($("messageList").children.length > 0) return;
    $("messageList").innerHTML = `
      <div class="empty-chat" id="emptyChatHint">
        <div class="empty-icon">${state.isPrivate ? "🔐" : "💬"}</div>
        <strong>已进入房间「${escapeHtml(state.roomId)}」</strong>
        <p>${state.isPrivate ? "本房间所有消息均经本地 AES-256 端到端加密，24 小时自动焚毁。" : "分享链接给好友，手机或电脑打开即聊。"}</p>
        <button type="button" class="btn-primary" id="emptyInviteBtn">🔗 复制邀请链接给好友</button>
      </div>`;
    const btn = $("emptyInviteBtn");
    if (btn) btn.addEventListener("click", openInviteModal);
  }

  function clearLocalMessages(showEmpty = true) {
    $("messageList").innerHTML = "";
    state.seenMsgIds.clear();
    state.unreadWhileScrolledUp = 0;
    $("scrollBottomBtn").classList.add("hidden");
    if (showEmpty) renderEmptyHint();
  }

  async function leaveRoom() {
    state.inRoom = false;
    state.clearedAt = 0;
    clearTimeout(state.syncTimer);
    togglePeersDrawer(false);
    toggleMobileDrawer(false);
    if (rtc) {
      await rtc.hangup();
      rtc = null;
    }
    if (state.roomId) {
      api("leave", { roomId: state.roomId, peerId: state.peerId }).catch(() => {});
    }
    $("roomScreen").classList.add("hidden");
    $("lobbyScreen").classList.remove("hidden");
    $("callDock").classList.add("hidden");
    $("incomingCallBar").classList.add("hidden");
  }

  function setConnState(online) {
    const badge = $("connBadge");
    badge.classList.toggle("offline", !online);
    $("connText").textContent = online ? "已连接" : "重连中";
  }

  // ==================== 消息解码与渲染 ====================
  async function appendServerMessages(rows, notifySound = true) {
    const list = $("messageList");
    const empty = $("emptyChatHint");
    if (empty && rows.length > 0) empty.remove();

    const wasNearBottom = isNearBottom();
    let hasOtherNewMsg = false;
    let addedOtherCount = 0;

    for (const row of rows) {
      if (row.id > state.lastMsgId) state.lastMsgId = row.id;
      if (state.seenMsgIds.has(row.id)) continue;
      state.seenMsgIds.add(row.id);

      let content;
      try {
        if (row.encrypted === 1 && state.aesKey) {
          content = await window.ChitCrypto.decryptJSON(state.aesKey, row.payload);
        } else {
          content = JSON.parse(row.payload);
        }
      } catch {
        content = { text: "⚠️ [无法解密该条消息：密钥不匹配]" };
      }

      const isMe = row.peer_id === state.peerId;
      if (!isMe && row.msg_type !== "system") {
        hasOtherNewMsg = true;
        addedOtherCount++;
      }

      renderMessageItem({
        isMe,
        senderName: row.sender_name,
        msgType: row.msg_type,
        content,
        createdAt: row.created_at,
      });
    }

    if (notifySound && hasOtherNewMsg) playChime();

    if (wasNearBottom || rows.some((r) => r.peer_id === state.peerId)) {
      scrollToBottom(false);
    } else if (addedOtherCount > 0) {
      state.unreadWhileScrolledUp += addedOtherCount;
      $("scrollBottomText").textContent = `${state.unreadWhileScrolledUp} 条新消息`;
      $("scrollBottomBtn").classList.remove("hidden");
    }
  }

  function renderMessageItem({ isMe, senderName, msgType, content, createdAt }) {
    const list = $("messageList");
    const empty = $("emptyChatHint");
    if (empty) empty.remove();

    const row = document.createElement("div");

    if (msgType === "system") {
      row.className = "msg-row is-system";
      row.innerHTML = `<div class="msg-system">${escapeHtml(content.text || "")}</div>`;
      list.appendChild(row);
      return;
    }

    row.className = `msg-row ${isMe ? "is-me" : ""}`.trim();

    let innerHtml = "";
    let copyRaw = "";

    if (msgType === "file" && content.dataUrl) {
      if (content.mime && content.mime.startsWith("image/")) {
        innerHtml = `<img class="msg-image" src="${escapeHtml(content.dataUrl)}" alt="${escapeHtml(content.name || "图片")}" data-preview="${escapeHtml(content.dataUrl)}" data-name="${escapeHtml(content.name || "image.png")}" />`;
      } else {
        innerHtml = `
          <div class="file-card">
            <span class="file-icon">📄</span>
            <div class="file-info">
              <div class="file-name" title="${escapeHtml(content.name)}">${escapeHtml(content.name)}</div>
              <div class="file-size">${formatSize(content.size || 0)}${content.p2p ? " · P2P直传" : ""}</div>
            </div>
            <a class="file-dl" href="${escapeHtml(content.dataUrl)}" download="${escapeHtml(content.name || "file")}">下载</a>
          </div>`;
      }
    } else {
      copyRaw = content.text || "";
      innerHtml = renderMarkdown(copyRaw);
    }

    const avatarBg = getAvatarColor(senderName);
    const initial = escapeHtml(getInitial(senderName));

    row.innerHTML = `
      <div class="msg-avatar" style="background:${avatarBg}" aria-hidden="true">${initial}</div>
      <div class="msg-col">
        <div class="msg-meta">
          <span class="msg-sender">${escapeHtml(senderName)}${isMe ? " (我)" : ""}</span>
          <span>${formatTime(createdAt || Date.now())}</span>
        </div>
        <div class="msg-bubble-wrap">
          <div class="msg-bubble">${innerHtml}</div>
          ${copyRaw ? '<button type="button" class="msg-copy-btn" title="复制文本" aria-label="复制文本">📋</button>' : ""}
        </div>
      </div>
    `;

    if (copyRaw) {
      const cpBtn = row.querySelector(".msg-copy-btn");
      if (cpBtn) cpBtn.addEventListener("click", () => copyText(copyRaw, "消息文本"));
    }

    row.querySelectorAll("[data-code-copy]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const code = btn.closest(".code-block-wrap").querySelector("code").textContent;
        copyText(code, "代码");
      });
    });

    row.querySelectorAll("[data-preview]").forEach((img) => {
      img.addEventListener("click", () => {
        $("lightboxImg").src = img.dataset.preview;
        $("lightboxDownload").href = img.dataset.preview;
        $("lightboxDownload").download = img.dataset.name || "image.png";
        $("lightboxModal").classList.remove("hidden");
      });
    });

    list.appendChild(row);
  }

  // ==================== 发送文字 / 图片 / 文件 ====================
  async function postRoomMessage(msgType, contentObj) {
    let payloadStr;
    let encrypted = 0;
    if (state.isPrivate && state.aesKey) {
      payloadStr = await window.ChitCrypto.encryptJSON(state.aesKey, contentObj);
      encrypted = 1;
    } else {
      payloadStr = JSON.stringify(contentObj);
    }

    const res = await api("messages", {
      roomId: state.roomId,
      peerId: state.peerId,
      senderName: state.nickname,
      passCheck: state.passCheck,
      msgType,
      payload: payloadStr,
      encrypted,
    });

    if (res.message) {
      await appendServerMessages([res.message], false);
    }
  }

  async function sendTextMessage() {
    const input = $("messageInput");
    const text = input.value.trim();
    if (!text) return;

    input.value = "";
    autoResizeTextarea();
    state.typingActive = false;

    try {
      await postRoomMessage("text", { text });
    } catch (err) {
      showToast(`发送失败: ${err.message}`);
      input.value = text;
      autoResizeTextarea();
    }
  }

  function compressImageToDataUrl(file, maxEdge = 1600, quality = 0.84) {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onerror = () => reject(new Error("读取图片失败"));
      reader.onload = () => {
        if (file.type === "image/gif" && file.size <= 1.4 * 1024 * 1024) {
          resolve(reader.result);
          return;
        }
        const img = new Image();
        img.onerror = () => resolve(reader.result);
        img.onload = () => {
          let { width, height } = img;
          if (width > maxEdge || height > maxEdge) {
            const ratio = Math.min(maxEdge / width, maxEdge / height);
            width = Math.round(width * ratio);
            height = Math.round(height * ratio);
          }
          const canvas = document.createElement("canvas");
          canvas.width = width;
          canvas.height = height;
          const ctx = canvas.getContext("2d");
          ctx.drawImage(img, 0, 0, width, height);
          const outMime = file.type === "image/png" && file.size < 600_000 ? "image/png" : "image/jpeg";
          resolve(canvas.toDataURL(outMime, quality));
        };
        img.src = reader.result;
      };
      reader.readAsDataURL(file);
    });
  }

  async function handleFileUpload(file) {
    if (!file) return;
    toggleMobileDrawer(false);

    if (file.type && file.type.startsWith("image/") && file.size <= 12 * 1024 * 1024) {
      try {
        showToast("正在加密发送图片...");
        const dataUrl = await compressImageToDataUrl(file);
        if (dataUrl.length > 2_200_000) {
          throw new Error("图片压缩后仍偏大，请换用更小图片");
        }
        await postRoomMessage("file", {
          name: file.name || "screenshot.png",
          mime: file.type,
          size: file.size,
          dataUrl,
        });
      } catch (err) {
        showToast(err.message);
      }
      return;
    }

    if (file.size <= 1.5 * 1024 * 1024) {
      const reader = new FileReader();
      reader.onload = async () => {
        try {
          showToast(`正在加密发送文件: ${file.name}`);
          await postRoomMessage("file", {
            name: file.name,
            mime: file.type || "application/octet-stream",
            size: file.size,
            dataUrl: reader.result,
          });
        } catch (err) {
          showToast(`文件发送失败: ${err.message}`);
        }
      };
      reader.readAsDataURL(file);
      return;
    }

    const remotePeers = state.peers.filter((p) => p.peer_id !== state.peerId).map((p) => p.peer_id);
    if (!remotePeers.length) {
      showToast("超过 1.5MB 的大文件需走 P2P 直传，请等待对方在线后再发送");
      return;
    }
    try {
      await rtc.sendFileP2P(file, remotePeers);
      renderMessageItem({
        isMe: true,
        senderName: state.nickname,
        msgType: "system",
        content: { text: `已发起 P2P 大文件传输：${file.name} (${formatSize(file.size)})` },
      });
      scrollToBottom(true);
    } catch (err) {
      showToast(err.message);
    }
  }

  // ==================== 在线成员与常驻通话提醒 ====================
  function renderPeers(peers) {
    state.peers = peers;
    const count = peers.length || 1;
    $("onlineCountBadge").textContent = String(count);
    $("sidebarOnlineCount").textContent = String(count);
    updateRoomSubtitle(count);

    $("peersList").innerHTML = peers
      .map((p) => {
        const isMe = p.peer_id === state.peerId;
        const tags = [];
        if (isMe) tags.push('<span class="peer-tag">我</span>');
        if (p.in_call) tags.push('<span class="peer-tag call">通话中</span>');
        return `
          <div class="peer-item">
            <span class="peer-avatar" style="background:${getAvatarColor(p.nickname)}">${escapeHtml(getInitial(p.nickname))}</span>
            <span class="peer-name">${escapeHtml(p.nickname)}</span>
            ${tags.join("")}
          </div>`;
      })
      .join("");

    // 若房间有其他成员正在通话且自己未加入，展示常驻加入条
    const callers = peers.filter((p) => p.peer_id !== state.peerId && p.in_call);
    const bar = $("incomingCallBar");
    if (callers.length > 0 && !(rtc && rtc.inCall)) {
      const names = callers.map((c) => c.nickname).slice(0, 2).join("、");
      $("incomingCallText").textContent = `${names}${callers.length > 2 ? " 等" : ""} 正在通话中`;
      bar.classList.remove("hidden");
    } else {
      bar.classList.add("hidden");
    }

    // 正在输入提示
    const now = Date.now();
    const typers = peers
      .filter((p) => p.peer_id !== state.peerId && p.typing_until > now)
      .map((p) => p.nickname);

    $("typingIndicator").textContent =
      typers.length > 0 ? `${typers.join("、")} 正在输入...` : "";
    updateStatusStripVisibility();
  }

  function startSyncLoop() {
    clearTimeout(state.syncTimer);

    const tick = async () => {
      if (!state.inRoom) return;
      try {
        const res = await api("sync", {
          roomId: state.roomId,
          peerId: state.peerId,
          nickname: state.nickname,
          passCheck: state.passCheck,
          afterId: state.lastMsgId,
          typing: state.typingActive,
          inCall: Boolean(rtc && rtc.inCall),
        });

        setConnState(true);
        renderPeers(res.peers || []);

        const serverClearedAt = Number(res.clearedAt) || 0;
        const hasNewMessages = Boolean(res.messages && res.messages.length > 0);

        if (serverClearedAt > state.clearedAt) {
          state.clearedAt = serverClearedAt;
          clearLocalMessages(!hasNewMessages);
          showToast("🔥 房间聊天记录已被清空");
        }

        if (hasNewMessages && serverClearedAt >= state.clearedAt) {
          await appendServerMessages(res.messages, true);
        }

        if (res.signals && res.signals.length > 0 && rtc) {
          for (const sig of res.signals) {
            if (state.seenSignalIds.has(sig.id)) continue;
            state.seenSignalIds.add(sig.id);
            rtc.handleSignal(sig).catch(() => {});
          }
        }
      } catch (err) {
        setConnState(false);
        if (err.status === 403 || err.status === 404) {
          showToast(err.message);
        }
      } finally {
        if (state.inRoom) {
          const delay = document.hidden ? 3500 : 1200;
          state.syncTimer = setTimeout(tick, delay);
        }
      }
    };

    state.syncTimer = setTimeout(tick, 1000);
  }

  // ==================== WebRTC 初始化 ====================
  function initRTC() {
    rtc = new window.ChitRTC({
      sendSignal: (toPeer, signalType, payload) =>
        api("signal", {
          roomId: state.roomId,
          fromPeer: state.peerId,
          toPeer,
          passCheck: state.passCheck,
          signalType,
          payload,
        }),
      getSelfPeerId: () => state.peerId,
      getPeerName: (pid) => {
        const found = state.peers.find((p) => p.peer_id === pid);
        return found ? found.nickname : "房间成员";
      },
      onLocalStream: (stream, mode) => {
        $("callDock").classList.remove("hidden");
        $("incomingCallBar").classList.add("hidden");
        const modeText = mode === "screen" ? "屏幕共享中" : mode === "video" ? "视频通话中" : "语音通话中";
        $("callStatusText").textContent = `${modeText}（其他成员可直接加入）`;
        upsertVideoTile("local", `${state.nickname} (我)`, stream, true);
      },
      onRemoteStream: (peerId, stream) => {
        upsertVideoTile(peerId, rtc.getPeerName(peerId), stream, false);
      },
      onRemoteLeave: (peerId) => {
        const tile = document.getElementById(`vtile-${peerId}`);
        if (tile) tile.remove();
      },
      onCallStateChange: (active, mode) => {
        const curMode = mode || rtc?.callMode;
        $("callDock").classList.toggle("hidden", !active);
        if (!active) {
          $("videoGrid").innerHTML = "";
          $("muteAudioBtn").textContent = "🎙 静音";
          $("muteAudioBtn").classList.remove("off");
          $("toggleCamBtn").textContent = "📷 摄像头";
          $("toggleCamBtn").classList.remove("off");
        } else if (curMode === "screen") {
          $("toggleCamBtn").textContent = "📷 摄像头";
          $("toggleCamBtn").classList.remove("off");
        }
        $("audioCallBtn").classList.toggle("active", active && curMode === "audio");
        $("videoCallBtn").classList.toggle("active", active && curMode === "video");
        $("screenShareBtn").classList.toggle("active", active && curMode === "screen");
      },
      onFileProgress: (msg) => {
        const el = $("transferStatus");
        if (!msg) {
          el.classList.add("hidden");
          el.textContent = "";
        } else {
          el.classList.remove("hidden");
          el.textContent = msg;
        }
        updateStatusStripVisibility();
      },
      onFileReceived: (f) => {
        playChime();
        renderMessageItem({
          isMe: false,
          senderName: f.senderName,
          msgType: "file",
          content: {
            name: f.name,
            size: f.size,
            mime: f.mime,
            dataUrl: f.url,
            p2p: true,
          },
          createdAt: Date.now(),
        });
        scrollToBottom(true);
        showToast(`✓ 收到来自 ${f.senderName} 的 P2P 文件：${f.name}`);
      },
      onToast: showToast,
    });
  }

  function upsertVideoTile(id, label, stream, muted) {
    let tile = document.getElementById(`vtile-${id}`);
    if (!tile) {
      tile = document.createElement("div");
      tile.className = "video-tile";
      tile.id = `vtile-${id}`;
      tile.innerHTML = `<video autoplay playsinline></video><span class="video-label"></span>`;
      $("videoGrid").appendChild(tile);
    }
    const video = tile.querySelector("video");
    video.muted = muted;
    video.srcObject = stream;
    video.play?.().catch(() => {});
    tile.querySelector(".video-label").textContent = label;
  }

  // ==================== 界面交互绑定 ====================
  function autoResizeTextarea() {
    const el = $("messageInput");
    el.style.height = "auto";
    el.style.height = Math.min(120, el.scrollHeight) + "px";
  }

  function bindEvents() {
    const toggleTheme = () => applyTheme(state.theme === "dark" ? "light" : "dark");
    $("lobbyThemeBtn").addEventListener("click", toggleTheme);
    $("roomThemeBtn").addEventListener("click", toggleTheme);

    // 大厅
    $("randomNickBtn").addEventListener("click", () => {
      $("nicknameInput").value = generateRandomNick();
    });
    $("randomRoomBtn").addEventListener("click", () => {
      const r = generateRandomRoom();
      $("roomInput").value = r;
      checkRoomInfo(r);
    });
    $("roomInput").addEventListener("input", (e) => checkRoomInfo(e.target.value));
    $("modePrivateBtn").addEventListener("click", () => setLobbyMode("private"));
    $("modePublicBtn").addEventListener("click", () => setLobbyMode("public"));

    $("togglePwdBtn").addEventListener("click", () => {
      const inp = $("passwordInput");
      inp.type = inp.type === "password" ? "text" : "password";
    });
    $("genPwdBtn").addEventListener("click", () => {
      const inp = $("passwordInput");
      inp.value = generateStrongPassword();
      inp.type = "text";
      showToast("已生成高强度房间密码");
    });

    $("clearRecentBtn").addEventListener("click", () => {
      localStorage.removeItem("chitchat-recent");
      renderRecentRooms();
    });

    $("joinForm").addEventListener("submit", joinRoom);

    // 房间顶栏
    $("leaveRoomBtn").addEventListener("click", leaveRoom);
    $("copyInviteBtn").addEventListener("click", openInviteModal);
    $("roomTitleClickable").addEventListener("click", openInviteModal);

    $("copyUrlOnlyBtn").addEventListener("click", () => {
      copyText($("inviteUrlField").value, "邀请链接");
    });
    $("copyUrlAndPwdBtn").addEventListener("click", () => {
      const text = `来「Little-Chat 轻聊」房间和我聊天吧：\n链接：${$("inviteUrlField").value}\n房间名：${state.roomId}\n房间密码：${state.password}`;
      copyText(text, "邀请链接与密码");
    });

    // 通话与投屏（桌面按钮 + 手机抽屉按钮 + 常驻加入条）
    const startCallMode = async (mode) => {
      toggleMobileDrawer(false);
      try {
        await rtc.startCall(mode);
      } catch (err) {
        showToast(err.message || "无法启动媒体设备，请检查浏览器权限");
      }
    };
    $("audioCallBtn").addEventListener("click", () => startCallMode("audio"));
    $("videoCallBtn").addEventListener("click", () => startCallMode("video"));
    $("screenShareBtn").addEventListener("click", () => startCallMode("screen"));
    $("mAudioCallBtn").addEventListener("click", () => startCallMode("audio"));
    $("mVideoCallBtn").addEventListener("click", () => startCallMode("video"));
    $("mScreenShareBtn").addEventListener("click", () => startCallMode("screen"));
    $("joinAudioCallBarBtn").addEventListener("click", () => startCallMode("audio"));
    $("joinVideoCallBarBtn").addEventListener("click", () => startCallMode("video"));

    $("muteAudioBtn").addEventListener("click", () => {
      const muted = rtc.toggleMuteAudio();
      $("muteAudioBtn").textContent = muted ? "🔇 已静音" : "🎙 静音";
      $("muteAudioBtn").classList.toggle("off", muted);
    });
    $("toggleCamBtn").addEventListener("click", () => {
      const off = rtc.toggleCamera();
      $("toggleCamBtn").textContent = off ? "📷 开摄像头" : "📷 摄像头";
      $("toggleCamBtn").classList.toggle("off", off);
    });
    $("switchScreenBtn").addEventListener("click", () => startCallMode("screen"));
    $("hangupBtn").addEventListener("click", () => rtc.hangup());

    // 在线成员抽屉 & 遮罩
    $("togglePeersBtn").addEventListener("click", () => togglePeersDrawer());
    $("closePeersBtn").addEventListener("click", () => togglePeersDrawer(false));
    $("sidebarBackdrop").addEventListener("click", () => togglePeersDrawer(false));

    // 声音与回车设置
    const toggleSound = () => {
      state.soundOn = !state.soundOn;
      localStorage.setItem("chitchat-sound", state.soundOn ? "1" : "0");
      updateSettingButtons();
      showToast(state.soundOn ? "已开启消息提示音" : "已关闭消息提示音");
    };
    $("soundToggleBtn").addEventListener("click", toggleSound);
    $("modalSoundBtn").addEventListener("click", toggleSound);

    $("enterSendToggleBtn").addEventListener("click", () => {
      state.enterToSend = !state.enterToSend;
      localStorage.setItem("chitchat-enter-send", state.enterToSend ? "1" : "0");
      updateSettingButtons();
      showToast(state.enterToSend ? "已开启按 Enter 发送" : "已切换为 Enter 换行、点按钮发送");
    });

    $("settingsBtn").addEventListener("click", () => {
      $("customIceInput").value = localStorage.getItem("chitchat-ice-servers") || "";
      $("settingsModal").classList.remove("hidden");
    });

    $("saveIceBtn").addEventListener("click", () => {
      const val = $("customIceInput").value.trim();
      if (!val) {
        localStorage.removeItem("chitchat-ice-servers");
        showToast("已恢复内置 STUN 配置");
        return;
      }
      try {
        const parsed = JSON.parse(val);
        if (!Array.isArray(parsed)) throw new Error();
        localStorage.setItem("chitchat-ice-servers", JSON.stringify(parsed));
        showToast("✓ 自定义 ICE/TURN 配置已保存");
      } catch {
        showToast("格式错误：请填写合法的 JSON 数组");
      }
    });

    $("editNickInRoomBtn").addEventListener("click", () => {
      const next = prompt("输入新的聊天昵称：", state.nickname);
      if (next && next.trim()) {
        state.nickname = next.trim().slice(0, 24);
        localStorage.setItem("chitchat-nick", state.nickname);
        $("selfNickDisplay").textContent = state.nickname;
        showToast(`昵称已改为：${state.nickname}`);
      }
    });

    $("clearRoomBtn").addEventListener("click", async () => {
      if (!confirm("确定要清空当前房间服务器上的所有聊天记录吗？此操作不可撤销。")) return;
      try {
        const res = await api("clear", { roomId: state.roomId, passCheck: state.passCheck });
        state.clearedAt = Number(res.clearedAt) || Math.max(Date.now(), state.clearedAt + 1);
        clearLocalMessages(true);
        togglePeersDrawer(false);
        showToast("🔥 房间历史记录已焚毁");
      } catch (err) {
        showToast(`清空失败: ${err.message}`);
      }
    });

    // 关闭弹窗
    document.querySelectorAll("[data-close]").forEach((btn) => {
      btn.addEventListener("click", () => {
        $(btn.dataset.close).classList.add("hidden");
      });
    });
    document.querySelectorAll(".modal-backdrop").forEach((bd) => {
      bd.addEventListener("click", (e) => {
        if (e.target === bd) bd.classList.add("hidden");
      });
    });

    // 消息列表滚动监控（显示/隐藏“回到最新”）
    $("messageList").addEventListener("scroll", () => {
      if (isNearBottom()) {
        state.unreadWhileScrolledUp = 0;
        $("scrollBottomBtn").classList.add("hidden");
      } else if (state.unreadWhileScrolledUp === 0) {
        $("scrollBottomText").textContent = "回到最新";
        $("scrollBottomBtn").classList.remove("hidden");
      }
    });
    $("scrollBottomBtn").addEventListener("click", () => scrollToBottom(true));

    // 手机 "+" 功能抽屉
    $("mobileToolsBtn").addEventListener("click", () => toggleMobileDrawer());

    const msgInput = $("messageInput");
    msgInput.addEventListener("focus", () => {
      toggleMobileDrawer(false);
    });

    msgInput.addEventListener("input", () => {
      autoResizeTextarea();
      state.typingActive = msgInput.value.trim().length > 0;
      clearTimeout(state.typingTimer);
      state.typingTimer = setTimeout(() => {
        state.typingActive = false;
      }, 2500);
    });

    msgInput.addEventListener("keydown", (e) => {
      if (state.enterToSend && e.key === "Enter" && !e.shiftKey && !e.isComposing) {
        e.preventDefault();
        sendTextMessage();
      }
    });

    msgInput.addEventListener("paste", (e) => {
      const items = e.clipboardData?.items;
      if (!items) return;
      for (const item of items) {
        if (item.kind === "file" && item.type.startsWith("image/")) {
          e.preventDefault();
          const file = item.getAsFile();
          if (file) handleFileUpload(file);
          return;
        }
      }
    });

    const composer = $("composer");
    composer.addEventListener("dragover", (e) => {
      e.preventDefault();
      composer.classList.add("drag-over");
    });
    composer.addEventListener("dragleave", () => composer.classList.remove("drag-over"));
    composer.addEventListener("drop", (e) => {
      e.preventDefault();
      composer.classList.remove("drag-over");
      const file = e.dataTransfer?.files?.[0];
      if (file) handleFileUpload(file);
    });

    const insertCodeSnippet = () => {
      toggleMobileDrawer(false);
      const val = msgInput.value;
      msgInput.value = `${val}${val ? "\n" : ""}\`\`\`\n在这里粘贴代码\n\`\`\``;
      autoResizeTextarea();
      msgInput.focus();
    };

    $("sendBtn").addEventListener("click", sendTextMessage);
    $("pickImageBtn").addEventListener("click", () => $("imageInput").click());
    $("pickFileBtn").addEventListener("click", () => $("fileInput").click());
    $("mPickImageBtn").addEventListener("click", () => $("imageInput").click());
    $("mPickFileBtn").addEventListener("click", () => $("fileInput").click());
    $("insertCodeBtn").addEventListener("click", insertCodeSnippet);
    $("mInsertCodeBtn").addEventListener("click", insertCodeSnippet);

    $("imageInput").addEventListener("change", (e) => {
      handleFileUpload(e.target.files?.[0]);
      e.target.value = "";
    });
    $("fileInput").addEventListener("change", (e) => {
      handleFileUpload(e.target.files?.[0]);
      e.target.value = "";
    });

    // 手机软键盘弹出时同步视口高度，保持最新消息可见
    if (window.visualViewport) {
      window.visualViewport.addEventListener("resize", () => {
        if (state.inRoom && isNearBottom()) {
          setTimeout(() => scrollToBottom(false), 60);
        }
      });
    }

    window.addEventListener("beforeunload", () => {
      if (state.inRoom && navigator.sendBeacon) {
        navigator.sendBeacon(
          "/api/leave",
          new Blob([JSON.stringify({ roomId: state.roomId, peerId: state.peerId })], {
            type: "application/json",
          })
        );
      }
    });
  }

  // ==================== 启动初始化 ====================
  async function init() {
    applyTheme(state.theme);
    updateSettingButtons();
    $("nicknameInput").value = state.nickname;
    renderRecentRooms();
    bindEvents();

    const params = new URLSearchParams(location.search);
    const paramRoom = params.get("room");
    const paramPriv = params.get("private");
    if (paramRoom) {
      $("roomInput").value = paramRoom;
      const isPriv = paramPriv === "1";
      setLobbyMode(isPriv ? "private" : "public");
      $("lobbyHero").classList.add("hidden");
      $("inviteLandingBanner").classList.remove("hidden");
      $("inviteLandingTitle").textContent = `好友邀请你加入房间「${paramRoom}」`;
      $("inviteLandingSub").textContent = isPriv
        ? "这是私密加密房间，确认昵称并输入密码即可进入"
        : "确认昵称后点击下方按钮即可立即开聊";
      $("joinSubmitBtn").textContent = "立即加入聊天 →";
      checkRoomInfo(paramRoom);
    } else {
      $("roomInput").value = generateRandomRoom();
    }

    try {
      const health = await api("health");
      if (!health.dbBound) {
        $("setupBanner").classList.remove("hidden");
      }
    } catch {
      // 本地 file:// 预览时忽略
    }
  }

  init();
})();
