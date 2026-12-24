/* Katha · කතා — Client Application */
(() => {
  "use strict";

  // ==================== STATE ====================
  const state = {
    lang: localStorage.getItem("katha_lang") || "si",
    theme: localStorage.getItem("katha_theme") || "dark",
    sound: localStorage.getItem("katha_sound") !== "0",
    token: localStorage.getItem("katha_token") || "",
    user: null,
    authMode: "login",
    sideTab: "chats",
    conversations: [],
    activeConvId: null,
    messages: [],
    hasMoreMessages: false,
    typingMap: {}, // convId -> { userId: { name, timer } }
    replyTo: null,
    editingMsg: null,
    pendingPhotoFile: null,
    searchQuery: "",
    inChatQuery: "",
    calls: [],
    ws: null,
    wsRetryMs: 1000,
    wsTimer: null,
    typingSent: false,
    typingStopTimer: null,
    activeAudio: null,
    recorder: null,
    recChunks: [],
    recStream: null,
    recStartedAt: 0,
    recTimerInterval: null,
    recMime: "",
    deferredInstallPrompt: null,
    // WebRTC call state
    call: null, // { id, direction, peer, convId, type, state, pc, localStream, remoteStream, pendingOffer, pendingIce, timerInt, startedAt, facingMode, muted, camOff }
  };

  const QUICK_EMOJIS = ["👍", "❤️", "😂", "😮", "😢", "🙏"];
  const DRAWER_EMOJIS = [
    "😀","😁","😂","🤣","😊","😍","🥰","😘","😎","🤩","🥳","😭","😢","😡","🤯","😱",
    "🙏","👍","👎","👌","✌️","🤞","👏","🔥","❤️","💚","💔","💯","✨","🎉","⚡","🌟",
    "👋","🤝","🤗","🤔","😴","🤤","🙄","😅","😬","🤭","🥺","😇","💀","👻","🤡","🇱🇰"
  ];

  // ==================== HELPERS ====================
  const $ = (id) => document.getElementById(id);
  const t = (key) => (window.KATHA_I18N[state.lang] && window.KATHA_I18N[state.lang][key]) || (window.KATHA_I18N.en[key] || key);

  function esc(str) {
    return String(str ?? "")
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;")
      .replace(/'/g, "&#39;");
  }

  function initials(name) {
    const clean = String(name || "?").trim();
    if (!clean) return "?";
    const parts = clean.split(/\s+/);
    if (parts.length >= 2) return (parts[0][0] + parts[1][0]).toUpperCase();
    return clean.slice(0, 2).toUpperCase();
  }

  function formatTime(ms) {
    if (!ms) return "";
    const d = new Date(ms);
    return d.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
  }

  function formatDateLabel(ms) {
    const d = new Date(ms);
    const now = new Date();
    const today = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
    const day = new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
    if (day === today) return t("today");
    if (day === today - 86400000) return t("yesterday");
    return d.toLocaleDateString([], { year: "numeric", month: "short", day: "numeric" });
  }

  function formatListTime(ms) {
    if (!ms) return "";
    const d = new Date(ms);
    const now = new Date();
    const today = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
    const day = new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
    if (day === today) return formatTime(ms);
    if (day === today - 86400000) return t("yesterday");
    return d.toLocaleDateString([], { month: "short", day: "numeric" });
  }

  function formatLastSeen(ms) {
    if (!ms) return "";
    const d = new Date(ms);
    const now = new Date();
    const today = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
    const day = new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
    const tm = formatTime(ms);
    if (day === today) return `${t("lastSeen")} ${t("today").toLowerCase()} ${tm}`;
    if (day === today - 86400000) return `${t("lastSeen")} ${t("yesterday").toLowerCase()} ${tm}`;
    return `${t("lastSeen")} ${d.toLocaleDateString()} ${tm}`;
  }

  function formatDuration(sec) {
    const s = Math.max(0, Math.floor(sec || 0));
    const m = Math.floor(s / 60);
    const r = s % 60;
    return `${m}:${String(r).padStart(2, "0")}`;
  }

  function renderAvatar(el, { name, avatar_url, avatar_color, online }, showOnline = false) {
    el.style.background = avatar_color || "#00a884";
    el.innerHTML = "";
    if (avatar_url) {
      const img = document.createElement("img");
      img.src = avatar_url;
      img.alt = name || "";
      img.onerror = () => { el.textContent = initials(name); };
      el.appendChild(img);
    } else {
      el.textContent = initials(name);
    }
    if (showOnline && el.parentElement && el.parentElement.classList.contains("avatar-wrap")) {
      let dot = el.parentElement.querySelector(".online-dot");
      if (online && !dot) {
        dot = document.createElement("span");
        dot.className = "online-dot";
        el.parentElement.appendChild(dot);
      } else if (!online && dot) {
        dot.remove();
      }
    }
  }

  function avatarNode({ name, avatar_url, avatar_color, online }, size = "lg", showOnline = false) {
    const wrap = document.createElement("div");
    wrap.className = "avatar-wrap";
    const av = document.createElement("div");
    av.className = `avatar ${size}`;
    renderAvatar(av, { name, avatar_url, avatar_color }, false);
    wrap.appendChild(av);
    if (showOnline && online) {
      const dot = document.createElement("span");
      dot.className = "online-dot";
      wrap.appendChild(dot);
    }
    return wrap;
  }

  function tickSVG(status) {
    if (status === "sent") {
      return `<span class="tick" title="Sent"><svg viewBox="0 0 16 15" width="15" height="14" fill="currentColor"><path d="M10.91 3.316l-.478-.372a.365.365 0 0 0-.51.063L4.566 9.879a.32.32 0 0 1-.484.033L1.891 7.769a.366.366 0 0 0-.515.006l-.423.433a.364.364 0 0 0 .006.514l3.258 3.185c.143.14.361.125.484-.033l6.272-8.048a.365.365 0 0 0-.063-.51z"/></svg></span>`;
    }
    const cls = status === "read" ? "tick read" : "tick";
    const label = status === "read" ? "Read" : "Delivered";
    return `<span class="${cls}" title="${label}"><svg viewBox="0 0 16 15" width="16" height="14" fill="currentColor"><path d="M15.01 3.316l-.478-.372a.365.365 0 0 0-.51.063L8.666 9.879a.32.32 0 0 1-.484.033l-.358-.325a.319.319 0 0 0-.484.032l-.378.483a.418.418 0 0 0 .036.541l1.32 1.266c.143.14.361.125.484-.033l6.272-8.048a.366.366 0 0 0-.064-.512zm-4.1 0l-.478-.372a.365.365 0 0 0-.51.063L4.566 9.879a.32.32 0 0 1-.484.033L1.891 7.769a.366.366 0 0 0-.515.006l-.423.433a.364.364 0 0 0 .006.514l3.258 3.185c.143.14.361.125.484-.033l6.272-8.048a.365.365 0 0 0-.063-.51z"/></svg></span>`;
  }

  function showToast(text, duration = 2600) {
    const el = document.createElement("div");
    el.className = "toast";
    el.textContent = text;
    $("toast-container").appendChild(el);
    setTimeout(() => el.remove(), duration);
  }

  async function copyText(text) {
    try {
      await navigator.clipboard.writeText(text);
    } catch {
      const ta = document.createElement("textarea");
      ta.value = text;
      document.body.appendChild(ta);
      ta.select();
      document.execCommand("copy");
      ta.remove();
    }
    showToast(t("copiedToast"));
  }

  // ==================== API CLIENT ====================
  async function api(path, opts = {}) {
    const headers = new Headers(opts.headers || {});
    if (state.token) headers.set("Authorization", `Bearer ${state.token}`);
    if (opts.body && !(opts.body instanceof FormData) && !headers.has("Content-Type")) {
      headers.set("Content-Type", "application/json");
    }
    const res = await fetch(path, {
      ...opts,
      headers,
      credentials: "same-origin",
      body: opts.body && !(opts.body instanceof FormData) && typeof opts.body !== "string"
        ? JSON.stringify(opts.body)
        : opts.body,
    });
    const ct = res.headers.get("Content-Type") || "";
    const data = ct.includes("application/json") ? await res.json() : {};
    if (!res.ok) {
      const err = new Error(data.error || `HTTP ${res.status}`);
      err.status = res.status;
      err.data = data;
      throw err;
    }
    return data;
  }

  // ==================== AUDIO SYNTH (No external mp3 needed!) ====================
  let audioCtx = null;
  let ringInterval = null;

  function getAudioCtx() {
    if (!audioCtx && (window.AudioContext || window.webkitAudioContext)) {
      audioCtx = new (window.AudioContext || window.webkitAudioContext)();
    }
    if (audioCtx && audioCtx.state === "suspended") {
      audioCtx.resume().catch(() => {});
    }
    return audioCtx;
  }

  function playBeep(freq, durSec, vol = 0.08, type = "sine", delaySec = 0) {
    if (!state.sound) return;
    const ctx = getAudioCtx();
    if (!ctx) return;
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = type;
    osc.frequency.value = freq;
    const start = ctx.currentTime + delaySec;
    gain.gain.setValueAtTime(0.0001, start);
    gain.gain.exponentialRampToValueAtTime(vol, start + 0.015);
    gain.gain.exponentialRampToValueAtTime(0.0001, start + durSec);
    osc.connect(gain);
    gain.connect(ctx.destination);
    osc.start(start);
    osc.stop(start + durSec + 0.02);
  }

  function playMsgSentSound() { playBeep(580, 0.08, 0.05, "sine"); playBeep(820, 0.09, 0.04, "sine", 0.05); }
  function playMsgRecvSound() { playBeep(660, 0.12, 0.07, "triangle"); playBeep(880, 0.16, 0.06, "triangle", 0.09); }

  function startRingtone(mode /* 'incoming' | 'ringback' */) {
    stopRingtone();
    const playOnce = () => {
      if (mode === "incoming") {
        playBeep(698, 0.25, 0.09, "sine", 0);
        playBeep(880, 0.25, 0.09, "sine", 0.28);
        playBeep(698, 0.25, 0.09, "sine", 0.56);
        playBeep(1046, 0.35, 0.09, "sine", 0.84);
      } else {
        playBeep(440, 0.9, 0.04, "sine", 0);
        playBeep(480, 0.9, 0.03, "sine", 0);
      }
    };
    playOnce();
    ringInterval = setInterval(playOnce, mode === "incoming" ? 2400 : 3200);
  }

  function stopRingtone() {
    if (ringInterval) { clearInterval(ringInterval); ringInterval = null; }
  }

  // ==================== THEME & I18N ====================
  function applyTheme(theme) {
    state.theme = theme === "light" ? "light" : "dark";
    localStorage.setItem("katha_theme", state.theme);
    document.documentElement.setAttribute("data-theme", state.theme);
    document.querySelectorAll("[data-set-theme]").forEach((b) =>
      b.classList.toggle("active", b.dataset.setTheme === state.theme)
    );
    const meta = document.querySelector('meta[name="theme-color"]');
    if (meta) meta.content = state.theme === "dark" ? "#0b141a" : "#008069";
    const themeIcon = $("theme-icon");
    if (themeIcon) {
      themeIcon.innerHTML = state.theme === "dark"
        ? `<circle cx="12" cy="12" r="5"/><path d="M12 1v2M12 21v2M4.22 4.22l1.42 1.42M18.36 18.36l1.42 1.42M1 12h2M21 12h2M4.22 19.78l1.42-1.42M18.36 5.64l1.42-1.42"/>`
        : `<path d="M21 12.79A9 9 0 1 1 11.21 3 7 7 0 0 0 21 12.79z"/>`;
    }
  }

  function applyLang(lang) {
    state.lang = lang === "en" ? "en" : "si";
    localStorage.setItem("katha_lang", state.lang);
    document.documentElement.lang = state.lang;
    document.querySelectorAll("[data-i18n]").forEach((el) => {
      el.textContent = t(el.dataset.i18n);
    });
    document.querySelectorAll("[data-i18n-placeholder]").forEach((el) => {
      el.placeholder = t(el.dataset.i18nPlaceholder);
    });
    const nextCode = state.lang === "si" ? "EN" : "සිං";
    $("auth-lang-toggle").textContent = nextCode;
    $("header-lang-btn").textContent = nextCode;
    document.querySelectorAll("[data-set-lang]").forEach((b) =>
      b.classList.toggle("active", b.dataset.setLang === state.lang)
    );
    // Update dynamic strings
    setAuthMode(state.authMode);
    if (state.user) {
      renderConversationList();
      renderActiveHeader();
      renderMessages();
      if (state.sideTab === "calls") renderCallsList();
    }
  }

  // ==================== MODALS ====================
  function openModal(id) { $(id).classList.remove("hidden"); }
  function closeModal(id) { $(id).classList.add("hidden"); }

  // ==================== AUTH ====================
  function setAuthMode(mode) {
    state.authMode = mode === "register" ? "register" : "login";
    document.querySelectorAll(".auth-tab").forEach((b) =>
      b.classList.toggle("active", b.dataset.authMode === state.authMode)
    );
    const isReg = state.authMode === "register";
    $("auth-name-group").classList.toggle("hidden", !isReg);
    $("auth-name").required = isReg;
    $("auth-submit").textContent = isReg ? t("submitRegister") : t("submitLogin");
    $("auth-error").classList.add("hidden");
  }

  async function onAuthSubmit(e) {
    e.preventDefault();
    const errEl = $("auth-error");
    errEl.classList.add("hidden");
    const phone = $("auth-phone").value.trim();
    const password = $("auth-password").value;
    const default_country = $("auth-country").value;
    const name = $("auth-name").value.trim();
    const btn = $("auth-submit");
    btn.disabled = true;
    try {
      const endpoint = state.authMode === "register" ? "/api/auth/register" : "/api/auth/login";
      const payload = state.authMode === "register"
        ? { phone, name, password, default_country }
        : { phone, password, default_country };
      const data = await api(endpoint, { method: "POST", body: payload });
      state.token = data.token;
      localStorage.setItem("katha_token", state.token);
      state.user = data.user;
      enterApp();
    } catch (err) {
      errEl.textContent = err.message || "Error";
      errEl.classList.remove("hidden");
    } finally {
      btn.disabled = false;
    }
  }

  async function bootstrapAuth() {
    try {
      const data = await api("/api/auth/me");
      state.user = data.user;
      enterApp();
    } catch {
      state.token = "";
      localStorage.removeItem("katha_token");
      $("auth-screen").classList.remove("hidden");
      $("app-shell").classList.add("hidden");
    }
  }

  async function doLogout() {
    try { await api("/api/auth/logout", { method: "POST" }); } catch {}
    if (state.ws) { state.ws.close(); state.ws = null; }
    clearTimeout(state.wsTimer);
    cleanupCallUI();
    state.token = "";
    state.user = null;
    state.conversations = [];
    state.messages = [];
    state.activeConvId = null;
    localStorage.removeItem("katha_token");
    closeModal("modal-settings");
    $("app-shell").classList.add("hidden");
    $("auth-screen").classList.remove("hidden");
  }

  async function enterApp() {
    $("auth-screen").classList.add("hidden");
    $("app-shell").classList.remove("hidden");
    renderMeHeader();
    $("welcome-my-phone").textContent = state.user.phone;
    connectWS();
    await loadConversations();
    await loadCalls();
  }

  function renderMeHeader() {
    if (!state.user) return;
    renderAvatar($("me-avatar"), state.user, false);
    renderAvatar($("settings-avatar"), state.user, false);
    $("settings-phone").textContent = state.user.phone;
    $("settings-name").value = state.user.name || "";
    $("settings-about").value = state.user.about || "";
    $("sound-toggle").checked = state.sound;
  }

  // ==================== WEBSOCKET ====================
  function connectWS() {
    clearTimeout(state.wsTimer);
    if (state.ws && (state.ws.readyState === WebSocket.OPEN || state.ws.readyState === WebSocket.CONNECTING)) return;
    const proto = location.protocol === "https:" ? "wss:" : "ws:";
    const tok = encodeURIComponent(state.token || "");
    const ws = new WebSocket(`${proto}//${location.host}/ws?token=${tok}`);
    state.ws = ws;

    ws.onopen = () => {
      state.wsRetryMs = 1000;
      $("conn-banner").classList.add("hidden");
    };

    ws.onmessage = (ev) => {
      let data;
      try { data = JSON.parse(ev.data); } catch { return; }
      handleWSEvent(data);
    };

    ws.onclose = () => {
      if (!state.user) return;
      $("conn-banner").classList.remove("hidden");
      state.wsTimer = setTimeout(connectWS, state.wsRetryMs);
      state.wsRetryMs = Math.min(state.wsRetryMs * 1.7, 10000);
    };

    ws.onerror = () => { try { ws.close(); } catch {} };
  }

  function wsSend(payload) {
    if (state.ws && state.ws.readyState === WebSocket.OPEN) {
      state.ws.send(JSON.stringify(payload));
      return true;
    }
    return false;
  }

  function handleWSEvent(data) {
    switch (data.type) {
      case "ready":
        loadConversations();
        break;

      case "presence":
        state.conversations.forEach((c) => {
          if (c.other_user && c.other_user.id === data.user_id) {
            c.other_user.online = data.online;
            c.other_user.last_seen = data.last_seen;
          }
          if (c.members) {
            c.members.forEach((m) => {
              if (m.id === data.user_id) {
                m.online = data.online;
                m.last_seen = data.last_seen;
              }
            });
          }
        });
        renderConversationList();
        renderActiveHeader();
        break;

      case "typing": {
        const cid = data.conversation_id;
        if (!state.typingMap[cid]) state.typingMap[cid] = {};
        if (data.is_typing) {
          clearTimeout(state.typingMap[cid][data.user_id]?.timer);
          state.typingMap[cid][data.user_id] = {
            name: data.name,
            timer: setTimeout(() => {
              if (state.typingMap[cid]) delete state.typingMap[cid][data.user_id];
              renderConversationList();
              if (state.activeConvId === cid) renderActiveHeader();
            }, 4000),
          };
        } else {
          clearTimeout(state.typingMap[cid][data.user_id]?.timer);
          delete state.typingMap[cid][data.user_id];
        }
        renderConversationList();
        if (state.activeConvId === cid) renderActiveHeader();
        break;
      }

      case "conversation:updated":
        upsertConversation(data.conversation);
        renderConversationList();
        if (state.activeConvId === data.conversation.id) renderActiveHeader();
        break;

      case "conversation:removed":
        state.conversations = state.conversations.filter((c) => c.id !== data.conversation_id);
        if (state.activeConvId === data.conversation_id) {
          state.activeConvId = null;
          state.messages = [];
          $("active-chat").classList.add("hidden");
          $("welcome-view").classList.remove("hidden");
          $("app-shell").classList.remove("chat-open");
        }
        renderConversationList();
        break;

      case "msg:new": {
        const msg = data.message;
        const isMine = msg.sender_id === state.user.id;
        const isOpen = msg.conversation_id === state.activeConvId && !document.hidden;

        if (msg.conversation_id === state.activeConvId) {
          const existsIdx = state.messages.findIndex((m) => m.id === msg.id);
          if (existsIdx >= 0) {
            state.messages[existsIdx] = msg;
          } else {
            state.messages.push(msg);
          }
          renderMessages();
          scrollToBottomIfNear(!isMine);
          if (!isMine && msg.msg_type !== "system" && isOpen) {
            wsSend({ type: "msg:read", conversation_id: msg.conversation_id });
          }
        }
        if (!isMine && msg.msg_type !== "system" && msg.msg_type !== "call") {
          playMsgRecvSound();
          if (document.hidden && "Notification" in window && Notification.permission === "granted") {
            const preview = msg.msg_type === "image" ? `📷 ${t("photo")}` : msg.msg_type === "voice" ? `🎤 ${t("voiceNote")}` : msg.body;
            new Notification(msg.sender_name || "Katha", { body: preview, icon: "/icons/icon-192.png" });
          }
        }
        if (msg.msg_type === "call") loadCalls();
        break;
      }

      case "msg:updated": {
        const msg = data.message;
        if (msg.conversation_id === state.activeConvId) {
          const idx = state.messages.findIndex((m) => m.id === msg.id);
          if (idx >= 0) {
            state.messages[idx] = msg;
            renderMessages();
          }
        }
        break;
      }

      case "receipt:update": {
        if (data.conversation_id === state.activeConvId && data.statuses) {
          state.messages.forEach((m) => {
            if (data.statuses[m.id]) m.status = data.statuses[m.id];
          });
          renderMessages();
        }
        const conv = state.conversations.find((c) => c.id === data.conversation_id);
        if (conv && conv.last_message && data.statuses && data.statuses[conv.last_message.id]) {
          conv.last_message.status = data.statuses[conv.last_message.id];
          renderConversationList();
        }
        break;
      }

      case "user:updated":
        if (data.user) {
          state.conversations.forEach((c) => {
            if (c.other_user && c.other_user.id === data.user.id) {
              Object.assign(c.other_user, data.user);
              c.title = data.user.name;
              c.avatar_url = data.user.avatar_url;
              c.avatar_color = data.user.avatar_color;
            }
          });
          renderConversationList();
          renderActiveHeader();
        }
        break;

      // WebRTC Call Signaling Events
      case "call:incoming":
        handleIncomingCall(data);
        break;
      case "call:ringing":
        if (state.call && state.call.id === data.call_id) {
          $("call-status-text").textContent = t("callRinging");
        }
        break;
      case "call:answered":
        handleCallAnswered(data);
        break;
      case "call:ice":
        handleRemoteICE(data);
        break;
      case "call:declined":
        if (state.call && state.call.id === data.call_id) {
          endCallUIWithStatus(t("callDeclined"));
        }
        break;
      case "call:busy":
        if (state.call && state.call.id === data.call_id) {
          endCallUIWithStatus(t("callBusy"));
        }
        break;
      case "call:unavailable":
        if (state.call && state.call.id === data.call_id) {
          endCallUIWithStatus(t("callUnavailable"));
        }
        break;
      case "call:ended":
        if (state.call && state.call.id === data.call_id) {
          endCallUIWithStatus(t("callEnded"));
        }
        break;
      case "call:handled_elsewhere":
        if (state.call && state.call.id === data.call_id && state.call.state === "ringing") {
          cleanupCallUI();
        }
        break;
    }
  }

  // ==================== CONVERSATIONS ====================
  function upsertConversation(conv) {
    const idx = state.conversations.findIndex((c) => c.id === conv.id);
    if (idx >= 0) state.conversations[idx] = conv;
    else state.conversations.unshift(conv);
    state.conversations.sort((a, b) => (b.updated_at || 0) - (a.updated_at || 0));
  }

  async function loadConversations() {
    try {
      const data = await api("/api/conversations");
      state.conversations = data.conversations || [];
      renderConversationList();
      if (state.activeConvId) renderActiveHeader();
    } catch (e) {
      console.error("Failed loading conversations", e);
    }
  }

  function getActiveConv() {
    return state.conversations.find((c) => c.id === state.activeConvId) || null;
  }

  function getTypingText(cid) {
    const map = state.typingMap[cid];
    if (!map) return "";
    const entries = Object.values(map);
    if (!entries.length) return "";
    const conv = state.conversations.find((c) => c.id === cid);
    if (conv && conv.type === "group") {
      return `${entries[0].name}: ${t("typing")}`;
    }
    return t("typing");
  }

  function previewTextForMsg(msg) {
    if (!msg) return "";
    if (msg.deleted_for_all) return `🚫 ${t("deletedMsg")}`;
    if (msg.msg_type === "image") return `📷 ${msg.body || t("photo")}`;
    if (msg.msg_type === "voice") return `🎤 ${t("voiceNote")} (${formatDuration(msg.media_meta?.duration_sec)})`;
    if (msg.msg_type === "call") {
      const icon = msg.media_meta?.call_type === "video" ? "📹" : "📞";
      const st = msg.media_meta?.status;
      if (st === "missed") return `${icon} ${t("callMissed")}`;
      if (st === "declined") return `${icon} ${t("callDeclined")}`;
      if (st === "completed") return `${icon} ${t("callCompleted")} · ${formatDuration(msg.media_meta?.duration_sec)}`;
      return `${icon} ${t("callCompleted")}`;
    }
    return msg.body || "";
  }

  function renderConversationList() {
    const list = $("chat-list");
    list.innerHTML = "";
    const q = state.searchQuery.trim().toLowerCase();

    let totalUnread = 0;
    state.conversations.forEach((c) => { totalUnread += c.unread_count || 0; });
    const badge = $("total-unread-badge");
    badge.textContent = totalUnread > 99 ? "99+" : String(totalUnread);
    badge.classList.toggle("hidden", totalUnread === 0);

    const filtered = state.conversations.filter((c) => {
      if (!q) return true;
      const titleMatch = (c.title || "").toLowerCase().includes(q);
      const phoneMatch = c.other_user && (c.other_user.phone || "").toLowerCase().includes(q.replace(/\s+/g, ""));
      const bodyMatch = (c.last_message?.body || "").toLowerCase().includes(q);
      return titleMatch || phoneMatch || bodyMatch;
    });

    if (!filtered.length) {
      const empty = document.createElement("div");
      empty.className = "empty-state";
      empty.innerHTML = `<div class="empty-state-icon">💬</div><h3>${esc(t("noChatsTitle"))}</h3><p>${esc(t("noChatsDesc"))}</p>`;
      list.appendChild(empty);
      return;
    }

    filtered.forEach((conv) => {
      const row = document.createElement("div");
      row.className = "chat-row" + (conv.id === state.activeConvId ? " active" : "");
      const displayName = conv.is_self ? t("savedMessages") : conv.title;
      const isOnline = conv.type === "direct" && !conv.is_self && conv.other_user?.online;

      row.appendChild(avatarNode({
        name: conv.title,
        avatar_url: conv.avatar_url,
        avatar_color: conv.avatar_color,
        online: isOnline,
      }, "lg", true));

      const body = document.createElement("div");
      body.className = "chat-row-body";

      const top = document.createElement("div");
      top.className = "chat-row-top";
      const nameEl = document.createElement("div");
      nameEl.className = "chat-row-name";
      nameEl.textContent = displayName;
      const timeEl = document.createElement("div");
      timeEl.className = "chat-row-time" + (conv.unread_count > 0 ? " unread" : "");
      timeEl.textContent = formatListTime(conv.last_message?.created_at || conv.updated_at);
      top.append(nameEl, timeEl);

      const bottom = document.createElement("div");
      bottom.className = "chat-row-bottom";
      const prev = document.createElement("div");
      const typingText = getTypingText(conv.id);
      if (typingText) {
        prev.className = "chat-row-preview typing";
        prev.textContent = typingText;
      } else {
        prev.className = "chat-row-preview";
        const lm = conv.last_message;
        if (lm && lm.sender_id === state.user.id && lm.msg_type !== "system" && lm.msg_type !== "call") {
          const tickWrap = document.createElement("span");
          tickWrap.innerHTML = tickSVG(lm.status);
          prev.appendChild(tickWrap);
        }
        const span = document.createElement("span");
        span.style.overflow = "hidden";
        span.style.textOverflow = "ellipsis";
        if (lm && conv.type === "group" && lm.sender_id && lm.sender_id !== state.user.id && lm.msg_type !== "system") {
          span.textContent = `${lm.sender_name}: ${previewTextForMsg(lm)}`;
        } else {
          span.textContent = previewTextForMsg(lm);
        }
        prev.appendChild(span);
      }
      bottom.appendChild(prev);

      if (conv.unread_count > 0) {
        const b = document.createElement("span");
        b.className = "badge";
        b.textContent = String(conv.unread_count);
        bottom.appendChild(b);
      }

      body.append(top, bottom);
      row.appendChild(body);
      row.addEventListener("click", () => openConversation(conv.id));
      list.appendChild(row);
    });
  }

  async function openConversation(convId) {
    state.activeConvId = convId;
    state.replyTo = null;
    state.editingMsg = null;
    state.inChatQuery = "";
    $("in-chat-search").classList.add("hidden");
    $("in-chat-search-input").value = "";
    updateComposerStrip();

    $("welcome-view").classList.add("hidden");
    $("active-chat").classList.remove("hidden");
    $("app-shell").classList.add("chat-open");

    const conv = getActiveConv();
    if (conv) conv.unread_count = 0;
    renderConversationList();
    renderActiveHeader();

    try {
      const data = await api(`/api/conversations/${convId}/messages?limit=60`);
      state.messages = data.messages || [];
      state.hasMoreMessages = !!data.has_more;
      renderMessages();
      scrollToBottom();
      wsSend({ type: "msg:read", conversation_id: convId });
      api(`/api/conversations/${convId}/read`, { method: "POST" }).catch(() => {});
    } catch (e) {
      showToast(e.message);
    }
    if (window.innerWidth >= 768) $("message-input").focus();
  }

  function renderActiveHeader() {
    const conv = getActiveConv();
    if (!conv) return;
    renderAvatar($("chat-avatar"), {
      name: conv.title,
      avatar_url: conv.avatar_url,
      avatar_color: conv.avatar_color,
    }, false);
    $("chat-title").textContent = conv.is_self ? t("savedMessages") : conv.title;

    const sub = $("chat-subtitle");
    const typingText = getTypingText(conv.id);
    sub.className = "chat-subtitle";
    if (typingText) {
      sub.textContent = typingText;
      sub.classList.add("typing");
    } else if (conv.type === "group") {
      const onlineCnt = (conv.members || []).filter((m) => m.online).length;
      sub.textContent = `${conv.member_count} ${t("membersCount")}` + (onlineCnt > 1 ? ` · ${onlineCnt} ${t("online")}` : "");
    } else if (conv.is_self) {
      sub.textContent = state.user.phone;
    } else if (conv.other_user?.online) {
      sub.textContent = t("online");
      sub.classList.add("online");
    } else {
      sub.textContent = formatLastSeen(conv.other_user?.last_seen) || conv.other_user?.phone || "";
    }

    const canCall = conv.type === "direct" && !conv.is_self && conv.other_user;
    $("chat-audio-call-btn").classList.toggle("hidden", !canCall);
    $("chat-video-call-btn").classList.toggle("hidden", !canCall);
  }

  // ==================== MESSAGES RENDERING ====================
  function renderMessages() {
    const list = $("messages-list");
    list.innerHTML = "";
    const conv = getActiveConv();
    if (!conv) return;

    if (state.hasMoreMessages) {
      const btn = document.createElement("button");
      btn.className = "load-more-btn";
      btn.type = "button";
      btn.textContent = t("loadMore");
      btn.addEventListener("click", loadOlderMessages);
      list.appendChild(btn);
    }

    const q = state.inChatQuery.trim().toLowerCase();
    let matches = 0;
    let lastDate = "";

    state.messages.forEach((msg) => {
      const dateStr = formatDateLabel(msg.created_at);
      if (dateStr !== lastDate) {
        const chip = document.createElement("div");
        chip.className = "date-chip";
        chip.textContent = dateStr;
        list.appendChild(chip);
        lastDate = dateStr;
      }

      if (msg.msg_type === "system") {
        const chip = document.createElement("div");
        chip.className = "system-chip";
        chip.textContent = msg.body;
        list.appendChild(chip);
        return;
      }

      const isMine = msg.sender_id === state.user.id;
      const row = document.createElement("div");
      row.className = `msg-row ${isMine ? "out" : "in"}` + (msg.reactions?.length ? " has-reactions" : "");
      row.dataset.msgId = msg.id;

      if (q && (msg.body || "").toLowerCase().includes(q)) {
        row.classList.add("highlight");
        matches++;
      }

      const bubble = document.createElement("div");
      bubble.className = "bubble";

      // Chevron menu button
      if (!msg.deleted_for_all && msg.msg_type !== "call") {
        const chev = document.createElement("button");
        chev.type = "button";
        chev.className = "bubble-chevron";
        chev.innerHTML = `<svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="2.5"><path d="m6 9 6 6 6-6"/></svg>`;
        chev.addEventListener("click", (e) => {
          e.stopPropagation();
          openMsgMenu(msg, e.currentTarget.getBoundingClientRect());
        });
        bubble.appendChild(chev);
      }

      // Long press / context menu
      bubble.addEventListener("contextmenu", (e) => {
        if (msg.deleted_for_all || msg.msg_type === "call") return;
        e.preventDefault();
        openMsgMenu(msg, { left: e.clientX, top: e.clientY, right: e.clientX, bottom: e.clientY });
      });

      // Group sender name
      if (conv.type === "group" && !isMine && msg.sender_name && msg.msg_type !== "call") {
        const sn = document.createElement("div");
        sn.className = "bubble-sender";
        sn.style.color = msg.sender_color || "#00a884";
        sn.textContent = msg.sender_name;
        bubble.appendChild(sn);
      }

      // Reply quote strip
      if (msg.reply_to && !msg.deleted_for_all) {
        const rep = document.createElement("div");
        rep.className = "bubble-reply";
        const rname = document.createElement("div");
        rname.className = "bubble-reply-name";
        rname.textContent = msg.reply_to.sender_id === state.user.id ? t("you") : msg.reply_to.sender_name;
        const rtxt = document.createElement("div");
        rtxt.className = "bubble-reply-text";
        rtxt.textContent = msg.reply_to.deleted_for_all
          ? t("deletedMsg")
          : msg.reply_to.msg_type === "image"
            ? `📷 ${msg.reply_to.body || t("photo")}`
            : msg.reply_to.msg_type === "voice"
              ? `🎤 ${t("voiceNote")}`
              : msg.reply_to.body;
        rep.append(rname, rtxt);
        rep.addEventListener("click", () => jumpToMessage(msg.reply_to.id));
        bubble.appendChild(rep);
      }

      // Content by type
      if (msg.deleted_for_all) {
        const txt = document.createElement("span");
        txt.className = "bubble-text deleted";
        txt.textContent = `🚫 ${t("deletedMsg")}`;
        bubble.appendChild(txt);
      } else if (msg.msg_type === "call") {
        bubble.appendChild(renderCallBubble(msg));
      } else if (msg.msg_type === "image") {
        const iw = document.createElement("div");
        iw.className = "bubble-image-wrap";
        const img = document.createElement("img");
        img.src = msg.media_url;
        img.loading = "lazy";
        img.alt = "Photo";
        img.addEventListener("click", () => openLightbox(msg.media_url));
        iw.appendChild(img);
        bubble.appendChild(iw);
        if (msg.body) {
          const cap = document.createElement("span");
          cap.className = "bubble-text";
          cap.textContent = msg.body;
          bubble.appendChild(cap);
        }
      } else if (msg.msg_type === "voice") {
        bubble.appendChild(renderVoicePlayer(msg));
      } else {
        const txt = document.createElement("span");
        txt.className = "bubble-text";
        txt.textContent = msg.body;
        bubble.appendChild(txt);
      }

      // Timestamp + ticks
      const meta = document.createElement("span");
      meta.className = "bubble-meta";
      if (msg.edited_at && !msg.deleted_for_all) {
        const ed = document.createElement("span");
        ed.textContent = t("edited");
        meta.appendChild(ed);
      }
      const tm = document.createElement("span");
      tm.textContent = formatTime(msg.created_at);
      meta.appendChild(tm);
      if (isMine && !msg.deleted_for_all && msg.msg_type !== "call") {
        const tk = document.createElement("span");
        tk.innerHTML = tickSVG(msg.status);
        meta.appendChild(tk);
      }
      bubble.appendChild(meta);

      row.appendChild(bubble);

      // Reactions
      if (msg.reactions?.length && !msg.deleted_for_all) {
        const bar = document.createElement("div");
        bar.className = "reactions-bar";
        const grouped = {};
        msg.reactions.forEach((r) => {
          if (!grouped[r.emoji]) grouped[r.emoji] = { count: 0, mine: false };
          grouped[r.emoji].count++;
          if (r.user_id === state.user.id) grouped[r.emoji].mine = true;
        });
        Object.entries(grouped).forEach(([emoji, info]) => {
          const pill = document.createElement("button");
          pill.type = "button";
          pill.className = "reaction-pill" + (info.mine ? " mine" : "");
          pill.textContent = info.count > 1 ? `${emoji} ${info.count}` : emoji;
          pill.addEventListener("click", () => reactMessage(msg.id, emoji));
          bar.appendChild(pill);
        });
        row.appendChild(bar);
      }

      list.appendChild(row);
    });

    if (q) {
      $("in-chat-search-count").textContent = String(matches);
    } else {
      $("in-chat-search-count").textContent = "";
    }
  }

  function renderCallBubble(msg) {
    const meta = msg.media_meta || {};
    const isVideo = meta.call_type === "video";
    const status = meta.status || "completed";
    const missed = status === "missed" || status === "declined" || status === "busy";
    const box = document.createElement("div");
    box.className = "call-bubble";

    const icon = document.createElement("div");
    icon.className = "call-bubble-icon" + (missed ? " missed" : "");
    icon.innerHTML = isVideo
      ? `<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2"><polygon points="23 7 16 12 23 17 23 7"/><rect x="1" y="5" width="15" height="14" rx="2"/></svg>`
      : `<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2"><path d="M22 16.92v3a2 2 0 0 1-2.18 2 19.79 19.79 0 0 1-8.63-3.07 19.5 19.5 0 0 1-6-6 19.79 19.79 0 0 1-3.07-8.67A2 2 0 0 1 4.11 2h3a2 2 0 0 1 2 1.72 12.84 12.84 0 0 0 .7 2.81 2 2 0 0 1-.45 2.11L8.09 9.91a16 16 0 0 0 6 6l1.27-1.27a2 2 0 0 1 2.11-.45 12.84 12.84 0 0 0 2.81.7A2 2 0 0 1 22 16.92z"/></svg>`;

    const textWrap = document.createElement("div");
    const title = document.createElement("div");
    title.className = "call-bubble-title";
    title.textContent = isVideo ? t("videoCall") : t("voiceCall");
    const sub = document.createElement("div");
    sub.className = "call-bubble-sub";
    if (status === "completed") sub.textContent = formatDuration(meta.duration_sec);
    else if (status === "missed") sub.textContent = t("callMissed");
    else if (status === "declined") sub.textContent = t("callDeclined");
    else sub.textContent = t("callBusy");
    textWrap.append(title, sub);

    box.append(icon, textWrap);

    const conv = getActiveConv();
    if (conv && conv.other_user && !conv.is_self) {
      const redial = document.createElement("button");
      redial.type = "button";
      redial.className = "call-bubble-redial";
      redial.innerHTML = icon.innerHTML;
      redial.addEventListener("click", () => startCall(conv.other_user, isVideo ? "video" : "audio", conv.id));
      box.appendChild(redial);
    }
    return box;
  }

  function renderVoicePlayer(msg) {
    const wrap = document.createElement("div");
    wrap.className = "voice-player";

    const playBtn = document.createElement("button");
    playBtn.type = "button";
    playBtn.className = "vp-play";
    const playSVG = `<svg viewBox="0 0 24 24" width="16" height="16" fill="currentColor"><path d="M8 5v14l11-7z"/></svg>`;
    const pauseSVG = `<svg viewBox="0 0 24 24" width="16" height="16" fill="currentColor"><path d="M6 5h4v14H6zM14 5h4v14h-4z"/></svg>`;
    playBtn.innerHTML = playSVG;

    const body = document.createElement("div");
    body.className = "vp-body";
    const barsEl = document.createElement("div");
    barsEl.className = "vp-bars";
    const barCount = 24;
    const barNodes = [];
    for (let i = 0; i < barCount; i++) {
      const b = document.createElement("div");
      b.className = "vp-bar";
      const seed = ((msg.id * 31 + i * 17) % 100) / 100;
      b.style.height = `${28 + Math.floor(seed * 68)}%`;
      barsEl.appendChild(b);
      barNodes.push(b);
    }

    const row = document.createElement("div");
    row.className = "vp-row";
    const durEl = document.createElement("span");
    durEl.textContent = formatDuration(msg.media_meta?.duration_sec || 0);
    const speedBtn = document.createElement("button");
    speedBtn.type = "button";
    speedBtn.className = "vp-speed";
    speedBtn.textContent = "1x";
    row.append(durEl, speedBtn);
    body.append(barsEl, row);
    wrap.append(playBtn, body);

    const audio = new Audio(msg.media_url);
    audio.preload = "metadata";
    const speeds = [1, 1.5, 2];
    let speedIdx = 0;

    audio.addEventListener("loadedmetadata", () => {
      if (Number.isFinite(audio.duration) && audio.duration > 0) {
        durEl.textContent = formatDuration(audio.duration);
      }
    });
    audio.addEventListener("timeupdate", () => {
      const pct = audio.duration ? audio.currentTime / audio.duration : 0;
      const activeIdx = Math.floor(pct * barCount);
      barNodes.forEach((b, idx) => b.classList.toggle("active", idx <= activeIdx));
      durEl.textContent = formatDuration(audio.currentTime);
    });
    audio.addEventListener("ended", () => {
      playBtn.innerHTML = playSVG;
      barNodes.forEach((b) => b.classList.remove("active"));
      durEl.textContent = formatDuration(msg.media_meta?.duration_sec || audio.duration || 0);
      if (state.activeAudio === audio) state.activeAudio = null;
    });
    audio.addEventListener("pause", () => {
      playBtn.innerHTML = playSVG;
    });

    playBtn.addEventListener("click", () => {
      if (audio.paused) {
        if (state.activeAudio && state.activeAudio !== audio) {
          state.activeAudio.pause();
        }
        state.activeAudio = audio;
        audio.playbackRate = speeds[speedIdx];
        audio.play().then(() => { playBtn.innerHTML = pauseSVG; }).catch(() => {});
      } else {
        audio.pause();
      }
    });

    barsEl.addEventListener("click", (e) => {
      if (!audio.duration) return;
      const rect = barsEl.getBoundingClientRect();
      const pct = Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width));
      audio.currentTime = pct * audio.duration;
    });

    speedBtn.addEventListener("click", () => {
      speedIdx = (speedIdx + 1) % speeds.length;
      audio.playbackRate = speeds[speedIdx];
      speedBtn.textContent = `${speeds[speedIdx]}x`;
    });

    return wrap;
  }

  async function loadOlderMessages() {
    if (!state.activeConvId || !state.messages.length) return;
    const list = $("messages-list");
    const prevHeight = list.scrollHeight;
    const oldestId = state.messages[0].id;
    try {
      const data = await api(`/api/conversations/${state.activeConvId}/messages?before=${oldestId}&limit=60`);
      state.messages = [...(data.messages || []), ...state.messages];
      state.hasMoreMessages = !!data.has_more;
      renderMessages();
      list.scrollTop = list.scrollHeight - prevHeight;
    } catch (e) {
      showToast(e.message);
    }
  }

  function scrollToBottom() {
    const list = $("messages-list");
    list.scrollTop = list.scrollHeight;
  }

  function scrollToBottomIfNear(incoming = false) {
    const list = $("messages-list");
    const nearBottom = list.scrollHeight - list.scrollTop - list.clientHeight < 180;
    if (nearBottom || !incoming) {
      scrollToBottom();
    } else {
      $("scroll-bottom-btn").classList.remove("hidden");
    }
  }

  function jumpToMessage(msgId) {
    const el = $("messages-list").querySelector(`[data-msg-id="${msgId}"]`);
    if (!el) return;
    el.scrollIntoView({ behavior: "smooth", block: "center" });
    el.classList.add("highlight");
    setTimeout(() => el.classList.remove("highlight"), 1600);
  }

  // ==================== COMPOSER & MESSAGE ACTIONS ====================
  function syncMicSendIcon() {
    const hasText = $("message-input").value.trim().length > 0;
    $("mic-icon").classList.toggle("hidden", hasText);
    $("send-icon").classList.toggle("hidden", !hasText);
  }

  function autoResizeInput() {
    const ta = $("message-input");
    ta.style.height = "auto";
    ta.style.height = Math.min(120, ta.scrollHeight) + "px";
  }

  function updateComposerStrip() {
    const strip = $("composer-strip");
    if (state.editingMsg) {
      strip.classList.remove("hidden");
      $("strip-title").textContent = t("editingMsg");
      $("strip-body").textContent = state.editingMsg.body;
    } else if (state.replyTo) {
      strip.classList.remove("hidden");
      $("strip-title").textContent = state.replyTo.sender_id === state.user.id ? t("you") : state.replyTo.sender_name;
      $("strip-body").textContent = previewTextForMsg(state.replyTo);
    } else {
      strip.classList.add("hidden");
    }
  }

  async function sendTextMessage() {
    const ta = $("message-input");
    const body = ta.value.trim();
    if (!body || !state.activeConvId) return;

    if (state.editingMsg) {
      const targetId = state.editingMsg.id;
      state.editingMsg = null;
      ta.value = "";
      autoResizeInput();
      syncMicSendIcon();
      updateComposerStrip();
      try {
        await api(`/api/messages/${targetId}`, { method: "PATCH", body: { body } });
      } catch (e) {
        showToast(e.message);
      }
      return;
    }

    const replyId = state.replyTo ? state.replyTo.id : null;
    state.replyTo = null;
    updateComposerStrip();
    ta.value = "";
    autoResizeInput();
    syncMicSendIcon();
    stopTypingIndicator();
    playMsgSentSound();

    const payload = {
      type: "msg:send",
      client_id: `${Date.now()}-${Math.random()}`,
      conversation_id: state.activeConvId,
      msg_type: "text",
      body,
      reply_to_id: replyId,
    };
    if (!wsSend(payload)) {
      try {
        const res = await api(`/api/conversations/${state.activeConvId}/messages`, {
          method: "POST",
          body: { msg_type: "text", body, reply_to_id: replyId },
        });
        state.messages.push(res.message);
        renderMessages();
        scrollToBottom();
      } catch (e) {
        showToast(e.message);
      }
    }
  }

  function emitTyping() {
    if (!state.activeConvId) return;
    if (!state.typingSent) {
      state.typingSent = true;
      wsSend({ type: "typing", conversation_id: state.activeConvId, is_typing: true });
    }
    clearTimeout(state.typingStopTimer);
    state.typingStopTimer = setTimeout(stopTypingIndicator, 2200);
  }

  function stopTypingIndicator() {
    if (state.typingSent && state.activeConvId) {
      wsSend({ type: "typing", conversation_id: state.activeConvId, is_typing: false });
    }
    state.typingSent = false;
    clearTimeout(state.typingStopTimer);
  }

  // Context Menu
  function openMsgMenu(msg, rect) {
    const menu = $("msg-menu");
    const reacts = $("msg-menu-reacts");
    const actions = $("msg-menu-actions");
    reacts.innerHTML = "";
    actions.innerHTML = "";

    QUICK_EMOJIS.forEach((em) => {
      const b = document.createElement("button");
      b.type = "button";
      b.className = "react-pick";
      b.textContent = em;
      b.addEventListener("click", () => { reactMessage(msg.id, em); closeMsgMenu(); });
      reacts.appendChild(b);
    });

    const addAction = (label, cls, fn) => {
      const b = document.createElement("button");
      b.type = "button";
      b.className = cls || "";
      b.textContent = label;
      b.addEventListener("click", () => { closeMsgMenu(); fn(); });
      actions.appendChild(b);
    };

    addAction(`↩️ ${t("reply")}`, "", () => {
      state.editingMsg = null;
      state.replyTo = msg;
      updateComposerStrip();
      $("message-input").focus();
    });

    if (msg.body) {
      addAction(`📋 ${t("copy")}`, "", () => copyText(msg.body));
    }

    if (msg.sender_id === state.user.id) {
      if (msg.msg_type === "text") {
        addAction(`✏️ ${t("edit")}`, "", () => {
          state.replyTo = null;
          state.editingMsg = msg;
          $("message-input").value = msg.body;
          autoResizeInput();
          syncMicSendIcon();
          updateComposerStrip();
          $("message-input").focus();
        });
      }
      addAction(`🗑️ ${t("deleteAll")}`, "danger", async () => {
        try { await api(`/api/messages/${msg.id}`, { method: "DELETE" }); } catch (e) { showToast(e.message); }
      });
    }

    menu.classList.remove("hidden");
    const mw = 220;
    const mh = 210;
    const left = Math.min(window.innerWidth - mw - 12, Math.max(12, (rect.left || 40) - mw / 2));
    const top = Math.min(window.innerHeight - mh - 12, Math.max(12, (rect.bottom || 80) + 6));
    menu.style.left = `${left}px`;
    menu.style.top = `${top}px`;
  }

  function closeMsgMenu() { $("msg-menu").classList.add("hidden"); }

  async function reactMessage(msgId, emoji) {
    try { await api(`/api/messages/${msgId}/react`, { method: "POST", body: { emoji } }); }
    catch (e) { showToast(e.message); }
  }

  // ==================== PHOTO UPLOADS ====================
  async function uploadFile(file, overrideName = "") {
    const fd = new FormData();
    fd.append("file", file, overrideName || file.name || "upload");
    return api("/api/upload", { method: "POST", body: fd });
  }

  function openPhotoPreview(file) {
    if (!state.activeConvId) return;
    if (!file || !file.type.startsWith("image/")) return;
    state.pendingPhotoFile = file;
    $("photo-preview-img").src = URL.createObjectURL(file);
    $("photo-caption-input").value = "";
    openModal("modal-photo-preview");
    setTimeout(() => $("photo-caption-input").focus(), 60);
  }

  async function submitPhotoSend(e) {
    e.preventDefault();
    if (!state.pendingPhotoFile || !state.activeConvId) return;
    const btn = $("photo-send-submit");
    btn.disabled = true;
    try {
      const up = await uploadFile(state.pendingPhotoFile);
      const body = $("photo-caption-input").value.trim();
      const replyId = state.replyTo ? state.replyTo.id : null;
      state.replyTo = null;
      updateComposerStrip();
      const sent = wsSend({
        type: "msg:send",
        conversation_id: state.activeConvId,
        msg_type: "image",
        body,
        media_url: up.url,
        media_meta: { mime: up.mime, size: up.size },
        reply_to_id: replyId,
      });
      if (!sent) {
        await api(`/api/conversations/${state.activeConvId}/messages`, {
          method: "POST",
          body: { msg_type: "image", body, media_url: up.url, media_meta: { mime: up.mime, size: up.size }, reply_to_id: replyId },
        });
      }
      playMsgSentSound();
      closeModal("modal-photo-preview");
      state.pendingPhotoFile = null;
    } catch (err) {
      showToast(err.message);
    } finally {
      btn.disabled = false;
    }
  }

  function openLightbox(url) {
    $("lightbox-img").src = url;
    $("lightbox").classList.remove("hidden");
  }

  // ==================== VOICE RECORDING ====================
  function pickRecorderMime() {
    const candidates = [
      "audio/webm;codecs=opus",
      "audio/webm",
      "audio/ogg;codecs=opus",
      "audio/mp4",
    ];
    for (const c of candidates) {
      if (window.MediaRecorder && MediaRecorder.isTypeSupported && MediaRecorder.isTypeSupported(c)) return c;
    }
    return "";
  }

  async function startVoiceRecording() {
    if (!state.activeConvId) return;
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
      showToast(t("errorMic"));
      return;
    }
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      state.recStream = stream;
      state.recChunks = [];
      state.recMime = pickRecorderMime();
      const rec = state.recMime ? new MediaRecorder(stream, { mimeType: state.recMime }) : new MediaRecorder(stream);
      state.recorder = rec;
      rec.ondataavailable = (ev) => { if (ev.data && ev.data.size > 0) state.recChunks.push(ev.data); };
      rec.start();
      state.recStartedAt = Date.now();
      $("composer-normal").classList.add("hidden");
      $("composer-recording").classList.remove("hidden");
      $("rec-timer").textContent = "0:00";
      state.recTimerInterval = setInterval(() => {
        $("rec-timer").textContent = formatDuration((Date.now() - state.recStartedAt) / 1000);
      }, 250);
    } catch {
      showToast(t("errorMic"));
    }
  }

  function cleanupRecordingUI() {
    clearInterval(state.recTimerInterval);
    if (state.recStream) {
      state.recStream.getTracks().forEach((tr) => tr.stop());
      state.recStream = null;
    }
    state.recorder = null;
    $("composer-recording").classList.add("hidden");
    $("composer-normal").classList.remove("hidden");
  }

  function cancelVoiceRecording() {
    if (state.recorder && state.recorder.state !== "inactive") {
      state.recorder.onstop = null;
      state.recorder.stop();
    }
    state.recChunks = [];
    cleanupRecordingUI();
  }

  function sendVoiceRecording() {
    const rec = state.recorder;
    if (!rec || !state.activeConvId) return;
    const convId = state.activeConvId;
    const durationSec = Math.max(1, Math.round((Date.now() - state.recStartedAt) / 1000));
    rec.onstop = async () => {
      const mime = rec.mimeType || state.recMime || "audio/webm";
      const blob = new Blob(state.recChunks, { type: mime });
      cleanupRecordingUI();
      if (blob.size < 200) return;
      const ext = mime.includes("ogg") ? "ogg" : mime.includes("mp4") ? "m4a" : "webm";
      try {
        const up = await uploadFile(blob, `voice.${ext}`);
        const sent = wsSend({
          type: "msg:send",
          conversation_id: convId,
          msg_type: "voice",
          body: "",
          media_url: up.url,
          media_meta: { duration_sec: durationSec, mime: up.mime },
        });
        if (!sent) {
          await api(`/api/conversations/${convId}/messages`, {
            method: "POST",
            body: { msg_type: "voice", body: "", media_url: up.url, media_meta: { duration_sec: durationSec, mime: up.mime } },
          });
        }
        playMsgSentSound();
      } catch (e) {
        showToast(e.message);
      }
    };
    rec.stop();
  }

  // ==================== PHONE LOOKUP & GROUPS ====================
  async function onLookupSubmit(e) {
    e.preventDefault();
    const errEl = $("lookup-error");
    const resEl = $("lookup-result");
    errEl.classList.add("hidden");
    resEl.classList.add("hidden");
    const phone = $("lookup-phone").value.trim();
    const cc = $("lookup-country").value;
    try {
      const data = await api(`/api/users/lookup?phone=${encodeURIComponent(phone)}&default_country=${encodeURIComponent(cc)}`);
      resEl.innerHTML = "";
      if (data.found) {
        const u = data.user;
        const card = document.createElement("div");
        card.className = "lookup-user-card";
        card.appendChild(avatarNode(u, "lg", true));
        const info = document.createElement("div");
        const nm = document.createElement("div");
        nm.style.fontWeight = "700";
        nm.textContent = u.name;
        const ph = document.createElement("div");
        ph.className = "muted-text";
        ph.textContent = `${u.phone} · ${t("userFound")}`;
        info.append(nm, ph);
        card.appendChild(info);

        const acts = document.createElement("div");
        acts.className = "lookup-actions";
        const msgBtn = document.createElement("button");
        msgBtn.className = "primary-btn";
        msgBtn.textContent = `💬 ${t("chatNow")}`;
        msgBtn.addEventListener("click", async () => {
          const r = await api("/api/conversations/direct", { method: "POST", body: { user_id: u.id } });
          upsertConversation(r.conversation);
          renderConversationList();
          closeModal("modal-new-chat");
          openConversation(r.conversation.id);
        });
        acts.appendChild(msgBtn);

        if (u.id !== state.user.id) {
          const vcBtn = document.createElement("button");
          vcBtn.className = "secondary-btn";
          vcBtn.textContent = `📞 ${t("voiceCall")}`;
          vcBtn.addEventListener("click", () => { closeModal("modal-new-chat"); startCall(u, "audio", null); });
          const vidBtn = document.createElement("button");
          vidBtn.className = "secondary-btn";
          vidBtn.textContent = `📹 ${t("videoCall")}`;
          vidBtn.addEventListener("click", () => { closeModal("modal-new-chat"); startCall(u, "video", null); });
          acts.append(vcBtn, vidBtn);
        }
        resEl.append(card, acts);
      } else {
        const title = document.createElement("h4");
        title.textContent = `${data.normalized_phone} — ${t("userNotFound")}`;
        const desc = document.createElement("p");
        desc.className = "muted-text mt-4";
        desc.style.marginBottom = "12px";
        desc.textContent = t("userNotFoundDesc");

        const acts = document.createElement("div");
        acts.className = "lookup-actions";
        const waBtn = document.createElement("a");
        waBtn.className = "primary-btn";
        waBtn.target = "_blank";
        waBtn.rel = "noopener noreferrer";
        waBtn.href = `https://wa.me/${data.normalized_phone.replace(/\D/g, "")}?text=${encodeURIComponent(data.invite_text)}`;
        waBtn.textContent = t("inviteWhatsApp");

        const copyBtn = document.createElement("button");
        copyBtn.type = "button";
        copyBtn.className = "secondary-btn";
        copyBtn.textContent = t("copyInvite");
        copyBtn.addEventListener("click", () => copyText(data.invite_text));

        const simBtn = document.createElement("a");
        simBtn.className = "secondary-btn";
        simBtn.href = data.tel_url;
        simBtn.textContent = `📞 ${t("simCall")}`;

        acts.append(waBtn, copyBtn, simBtn);
        resEl.append(title, desc, acts);
      }
      resEl.classList.remove("hidden");
    } catch (err) {
      errEl.textContent = err.message;
      errEl.classList.remove("hidden");
    }
  }

  async function onCreateGroup(e) {
    e.preventDefault();
    const errEl = $("group-error");
    errEl.classList.add("hidden");
    const title = $("group-title-input").value.trim();
    const description = $("group-desc-input").value.trim();
    const rawMembers = $("group-members-input").value
      .split(/[,\n]+/)
      .map((s) => s.trim())
      .filter(Boolean);
    try {
      const data = await api("/api/conversations/group", {
        method: "POST",
        body: { title, description, member_phones: rawMembers, default_country: $("auth-country").value },
      });
      upsertConversation(data.conversation);
      renderConversationList();
      closeModal("modal-new-group");
      $("new-group-form").reset();
      if (data.missing_phones?.length) {
        showToast(`Created! Not on Katha yet: ${data.missing_phones.join(", ")}`, 4000);
      }
      openConversation(data.conversation.id);
    } catch (err) {
      errEl.textContent = err.message;
      errEl.classList.remove("hidden");
    }
  }

  function openInfoModal() {
    const conv = getActiveConv();
    if (!conv) return;
    const body = $("info-modal-body");
    body.innerHTML = "";
    if (conv.type === "direct") {
      const u = conv.other_user;
      $("info-modal-title").textContent = conv.is_self ? t("savedMessages") : u.name;
      const top = document.createElement("div");
      top.style.textAlign = "center";
      top.style.padding = "10px 0 18px";
      const avWrap = avatarNode(u, "xl", true);
      avWrap.style.margin = "0 auto 10px";
      const ph = document.createElement("div");
      ph.style.fontWeight = "700";
      ph.textContent = u.phone;
      const ab = document.createElement("div");
      ab.className = "muted-text mt-4";
      ab.textContent = u.about || "";
      top.append(avWrap, ph, ab);
      body.appendChild(top);
      if (!conv.is_self) {
        const acts = document.createElement("div");
        acts.className = "lookup-actions";
        const vc = document.createElement("button");
        vc.className = "primary-btn";
        vc.textContent = `📞 ${t("voiceCall")}`;
        vc.addEventListener("click", () => { closeModal("modal-info"); startCall(u, "audio", conv.id); });
        const vid = document.createElement("button");
        vid.className = "secondary-btn";
        vid.textContent = `📹 ${t("videoCall")}`;
        vid.addEventListener("click", () => { closeModal("modal-info"); startCall(u, "video", conv.id); });
        acts.append(vc, vid);
        body.appendChild(acts);
      }
    } else {
      $("info-modal-title").textContent = t("groupInfo");
      const meMember = conv.members.find((m) => m.id === state.user.id);
      const isAdmin = meMember && meMember.role === "admin";

      const head = document.createElement("div");
      head.style.textAlign = "center";
      head.style.marginBottom = "14px";
      const av = avatarNode(conv, "xl", false);
      av.style.margin = "0 auto 8px";
      const titleEl = document.createElement("h4");
      titleEl.textContent = conv.title;
      const descEl = document.createElement("p");
      descEl.className = "muted-text";
      descEl.textContent = conv.description || `${conv.member_count} ${t("membersCount")}`;
      head.append(av, titleEl, descEl);
      body.appendChild(head);

      if (isAdmin) {
        const addForm = document.createElement("form");
        addForm.className = "inline-form";
        addForm.style.gridTemplateColumns = "1fr auto";
        const inp = document.createElement("input");
        inp.type = "tel";
        inp.placeholder = t("addMemberPlaceholder");
        inp.required = true;
        const btn = document.createElement("button");
        btn.type = "submit";
        btn.className = "primary-btn";
        btn.textContent = t("addBtn");
        addForm.append(inp, btn);
        addForm.addEventListener("submit", async (e) => {
          e.preventDefault();
          try {
            const res = await api(`/api/conversations/${conv.id}/members`, {
              method: "POST",
              body: { phone: inp.value.trim(), default_country: $("auth-country").value },
            });
            upsertConversation(res.conversation);
            openInfoModal();
          } catch (err) {
            showToast(err.data?.invite_text ? `${t("userNotFound")}: ${err.data.normalized_phone}` : err.message, 3500);
          }
        });
        body.appendChild(addForm);
      }

      const listWrap = document.createElement("div");
      conv.members.forEach((m) => {
        const row = document.createElement("div");
        row.className = "member-row";
        row.appendChild(avatarNode(m, "sm", true));
        const meta = document.createElement("div");
        meta.className = "member-meta";
        const nm = document.createElement("div");
        nm.className = "member-name";
        nm.textContent = m.id === state.user.id ? `${m.name} (${t("you")})` : m.name;
        if (m.role === "admin") {
          const tag = document.createElement("span");
          tag.className = "admin-tag";
          tag.textContent = t("adminBadge");
          nm.appendChild(tag);
        }
        const ph = document.createElement("div");
        ph.className = "muted-text";
        ph.textContent = m.phone;
        meta.append(nm, ph);
        row.appendChild(meta);
        if (isAdmin && m.id !== state.user.id) {
          const rm = document.createElement("button");
          rm.className = "secondary-btn sm";
          rm.textContent = t("removeBtn");
          rm.addEventListener("click", async () => {
            await api(`/api/conversations/${conv.id}/members/${m.id}`, { method: "DELETE" });
            await loadConversations();
            openInfoModal();
          });
          row.appendChild(rm);
        }
        listWrap.appendChild(row);
      });
      body.appendChild(listWrap);

      const leaveBtn = document.createElement("button");
      leaveBtn.className = "danger-btn full-width mt-8";
      leaveBtn.textContent = t("leaveGroup");
      leaveBtn.addEventListener("click", async () => {
        await api(`/api/conversations/${conv.id}/members/${state.user.id}`, { method: "DELETE" });
        closeModal("modal-info");
      });
      body.appendChild(leaveBtn);
    }
    openModal("modal-info");
  }

  // ==================== CALL HISTORY TAB ====================
  async function loadCalls() {
    try {
      const data = await api("/api/calls");
      state.calls = data.calls || [];
      renderCallsList();
    } catch {}
  }

  function renderCallsList() {
    const list = $("call-list");
    list.innerHTML = "";
    if (!state.calls.length) {
      const empty = document.createElement("div");
      empty.className = "empty-state";
      empty.innerHTML = `<div class="empty-state-icon">📞</div><h3>${esc(t("noCallsTitle"))}</h3><p>${esc(t("noCallsDesc"))}</p>`;
      list.appendChild(empty);
      return;
    }
    state.calls.forEach((c) => {
      const row = document.createElement("div");
      row.className = "call-row";
      row.appendChild(avatarNode(c.peer, "lg", true));
      const meta = document.createElement("div");
      meta.className = "call-row-meta";
      const nm = document.createElement("div");
      const missed = c.status === "missed" || c.status === "declined";
      nm.className = "call-row-name" + (missed ? " missed" : "");
      nm.textContent = c.peer.name;
      const sub = document.createElement("div");
      sub.className = "call-row-sub";
      const arrow = c.direction === "outgoing" ? "↗" : "↙";
      const statusLabel = c.status === "completed" ? formatDuration(c.duration_sec) : c.status === "missed" ? t("callMissed") : t("callDeclined");
      sub.textContent = `${arrow} ${statusLabel} · ${formatListTime(c.created_at)}`;
      meta.append(nm, sub);
      row.appendChild(meta);

      const cbBtn = document.createElement("button");
      cbBtn.className = "icon-btn";
      cbBtn.style.color = "var(--accent)";
      cbBtn.innerHTML = c.call_type === "video"
        ? `<svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="2"><polygon points="23 7 16 12 23 17 23 7"/><rect x="1" y="5" width="15" height="14" rx="2"/></svg>`
        : `<svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="2"><path d="M22 16.92v3a2 2 0 0 1-2.18 2 19.79 19.79 0 0 1-8.63-3.07 19.5 19.5 0 0 1-6-6 19.79 19.79 0 0 1-3.07-8.67A2 2 0 0 1 4.11 2h3a2 2 0 0 1 2 1.72 12.84 12.84 0 0 0 .7 2.81 2 2 0 0 1-.45 2.11L8.09 9.91a16 16 0 0 0 6 6l1.27-1.27a2 2 0 0 1 2.11-.45 12.84 12.84 0 0 0 2.81.7A2 2 0 0 1 22 16.92z"/></svg>`;
      cbBtn.addEventListener("click", () => startCall(c.peer, c.call_type, c.conversation_id));
      row.appendChild(cbBtn);
      list.appendChild(row);
    });
  }

  // ==================== WEBRTC VOICE & VIDEO CALLS ====================
  async function getIceConfig() {
    try {
      return await api("/api/ice");
    } catch {
      return { iceServers: [{ urls: ["stun:stun.l.google.com:19302"] }] };
    }
  }

  function showCallOverlay(peer, callType, statusText, mode /* 'incoming'|'outgoing'|'active' */) {
    const ov = $("call-overlay");
    ov.classList.remove("hidden", "video-active");
    renderAvatar($("call-avatar"), peer, false);
    $("call-peer-name").textContent = peer.name;
    $("call-peer-phone").textContent = peer.phone || "";
    $("call-status-text").textContent = statusText;
    $("call-avatar-wrap").classList.toggle("ringing", mode !== "active");
    $("call-incoming-actions").classList.toggle("hidden", mode !== "incoming");
    $("call-active-actions").classList.toggle("hidden", mode === "incoming");
    $("call-cam-btn").classList.toggle("hidden", callType !== "video");
    $("call-flip-btn").classList.toggle("hidden", callType !== "video");
    $("call-mute-btn").classList.remove("off");
    $("call-cam-btn").classList.remove("off");
    $("remote-video").classList.toggle("hidden", callType !== "video");
    $("local-video").classList.toggle("hidden", callType !== "video");
  }

  function createPeerConnection(callObj, iceConfig) {
    const pc = new RTCPeerConnection(iceConfig);
    callObj.pc = pc;
    callObj.remoteStream = new MediaStream();

    pc.ontrack = (ev) => {
      ev.streams[0].getTracks().forEach((tr) => callObj.remoteStream.addTrack(tr));
      if (callObj.type === "video") {
        $("remote-video").srcObject = callObj.remoteStream;
        $("call-overlay").classList.add("video-active");
      } else {
        $("remote-audio").srcObject = callObj.remoteStream;
      }
    };

    pc.onicecandidate = (ev) => {
      if (ev.candidate && state.call && state.call.id === callObj.id) {
        wsSend({ type: "call:ice", call_id: callObj.id, candidate: ev.candidate });
      }
    };

    pc.onconnectionstatechange = () => {
      if (!state.call || state.call.id !== callObj.id) return;
      if (pc.connectionState === "connected") {
        markCallConnected();
      } else if (pc.connectionState === "failed" || pc.connectionState === "closed") {
        if (state.call.state === "active") endActiveCall();
      }
    };

    return pc;
  }

  function markCallConnected() {
    if (!state.call || state.call.state === "active") return;
    stopRingtone();
    state.call.state = "active";
    state.call.startedAt = Date.now();
    $("call-avatar-wrap").classList.remove("ringing");
    $("call-incoming-actions").classList.add("hidden");
    $("call-active-actions").classList.remove("hidden");
    $("call-status-text").textContent = "0:00";
    if (state.call.type === "video") {
      $("call-overlay").classList.add("video-active");
    }
    state.call.timerInt = setInterval(() => {
      if (!state.call) return;
      $("call-status-text").textContent = formatDuration((Date.now() - state.call.startedAt) / 1000);
    }, 500);
  }

  async function startCall(peer, callType = "audio", convId = null) {
    if (state.call) return;
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
      showToast(callType === "video" ? t("errorCam") : t("errorMic"));
      return;
    }
    const callId = (crypto.randomUUID && crypto.randomUUID()) || `${Date.now()}-${Math.random()}`;
    const callObj = {
      id: callId,
      direction: "outgoing",
      peer,
      convId,
      type: callType,
      state: "calling",
      pc: null,
      localStream: null,
      remoteStream: null,
      pendingIce: [],
      timerInt: null,
      startedAt: 0,
      facingMode: "user",
      muted: false,
      camOff: false,
    };
    state.call = callObj;
    showCallOverlay(peer, callType, t("callCalling"), "outgoing");

    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        audio: true,
        video: callType === "video" ? { facingMode: "user" } : false,
      });
      if (!state.call || state.call.id !== callId) {
        stream.getTracks().forEach((tr) => tr.stop());
        return;
      }
      callObj.localStream = stream;
      if (callType === "video") $("local-video").srcObject = stream;

      const iceConfig = await getIceConfig();
      const pc = createPeerConnection(callObj, iceConfig);
      stream.getTracks().forEach((tr) => pc.addTrack(tr, stream));

      const offer = await pc.createOffer();
      await pc.setLocalDescription(offer);

      wsSend({
        type: "call:offer",
        call_id: callId,
        to_user_id: peer.id,
        conversation_id: convId,
        call_type: callType,
        sdp: offer,
      });
      startRingtone("ringback");
    } catch {
      showToast(callType === "video" ? t("errorCam") : t("errorMic"));
      cleanupCallUI();
    }
  }

  function handleIncomingCall(data) {
    if (state.call) {
      wsSend({ type: "call:decline", call_id: data.call_id });
      return;
    }
    const callObj = {
      id: data.call_id,
      direction: "incoming",
      peer: data.from_user,
      convId: data.conversation_id,
      type: data.call_type === "video" ? "video" : "audio",
      state: "ringing",
      pc: null,
      localStream: null,
      remoteStream: null,
      pendingOffer: data.sdp,
      pendingIce: [],
      timerInt: null,
      startedAt: 0,
      facingMode: "user",
      muted: false,
      camOff: false,
    };
    state.call = callObj;
    showCallOverlay(
      data.from_user,
      callObj.type,
      callObj.type === "video" ? t("callIncomingVideo") : t("callIncomingAudio"),
      "incoming"
    );
    wsSend({ type: "call:ringing", call_id: data.call_id });
    startRingtone("incoming");
  }

  async function acceptIncomingCall() {
    const callObj = state.call;
    if (!callObj || !callObj.pendingOffer) return;
    stopRingtone();
    $("call-status-text").textContent = t("callConnecting");
    $("call-incoming-actions").classList.add("hidden");
    $("call-active-actions").classList.remove("hidden");

    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        audio: true,
        video: callObj.type === "video" ? { facingMode: "user" } : false,
      });
      callObj.localStream = stream;
      if (callObj.type === "video") $("local-video").srcObject = stream;

      const iceConfig = await getIceConfig();
      const pc = createPeerConnection(callObj, iceConfig);
      stream.getTracks().forEach((tr) => pc.addTrack(tr, stream));

      await pc.setRemoteDescription(new RTCSessionDescription(callObj.pendingOffer));
      for (const cand of callObj.pendingIce) {
        try { await pc.addIceCandidate(new RTCIceCandidate(cand)); } catch {}
      }
      callObj.pendingIce = [];

      const answer = await pc.createAnswer();
      await pc.setLocalDescription(answer);
      wsSend({ type: "call:answer", call_id: callObj.id, sdp: answer });
      markCallConnected();
    } catch {
      showToast(callObj.type === "video" ? t("errorCam") : t("errorMic"));
      wsSend({ type: "call:decline", call_id: callObj.id });
      cleanupCallUI();
    }
  }

  async function handleCallAnswered(data) {
    const callObj = state.call;
    if (!callObj || callObj.id !== data.call_id || !callObj.pc) return;
    stopRingtone();
    try {
      await callObj.pc.setRemoteDescription(new RTCSessionDescription(data.sdp));
      for (const cand of callObj.pendingIce) {
        try { await callObj.pc.addIceCandidate(new RTCIceCandidate(cand)); } catch {}
      }
      callObj.pendingIce = [];
      markCallConnected();
    } catch (e) {
      console.error("Failed setting remote answer", e);
    }
  }

  async function handleRemoteICE(data) {
    const callObj = state.call;
    if (!callObj || callObj.id !== data.call_id || !data.candidate) return;
    if (callObj.pc && callObj.pc.remoteDescription) {
      try { await callObj.pc.addIceCandidate(new RTCIceCandidate(data.candidate)); } catch {}
    } else {
      callObj.pendingIce.push(data.candidate);
    }
  }

  function declineIncomingCall() {
    if (!state.call) return;
    wsSend({ type: "call:decline", call_id: state.call.id });
    cleanupCallUI();
  }

  function endActiveCall() {
    if (!state.call) return;
    const dur = state.call.startedAt ? Math.floor((Date.now() - state.call.startedAt) / 1000) : 0;
    if (state.call.state === "active") {
      wsSend({ type: "call:end", call_id: state.call.id, duration_sec: dur });
    } else {
      wsSend({ type: "call:cancel", call_id: state.call.id });
    }
    cleanupCallUI();
  }

  function endCallUIWithStatus(label) {
    stopRingtone();
    $("call-status-text").textContent = label;
    $("call-avatar-wrap").classList.remove("ringing");
    setTimeout(cleanupCallUI, 1100);
  }

  function cleanupCallUI() {
    stopRingtone();
    if (state.call) {
      clearInterval(state.call.timerInt);
      if (state.call.localStream) state.call.localStream.getTracks().forEach((tr) => tr.stop());
      if (state.call.pc) try { state.call.pc.close(); } catch {}
      state.call = null;
    }
    $("remote-video").srcObject = null;
    $("remote-audio").srcObject = null;
    $("local-video").srcObject = null;
    $("call-overlay").classList.add("hidden");
    $("call-overlay").classList.remove("video-active");
    loadCalls();
  }

  function toggleMute() {
    if (!state.call?.localStream) return;
    state.call.muted = !state.call.muted;
    state.call.localStream.getAudioTracks().forEach((tr) => { tr.enabled = !state.call.muted; });
    $("call-mute-btn").classList.toggle("off", state.call.muted);
  }

  function toggleCamera() {
    if (!state.call?.localStream) return;
    state.call.camOff = !state.call.camOff;
    state.call.localStream.getVideoTracks().forEach((tr) => { tr.enabled = !state.call.camOff; });
    $("call-cam-btn").classList.toggle("off", state.call.camOff);
  }

  async function flipCamera() {
    if (!state.call?.pc || state.call.type !== "video") return;
    const nextFacing = state.call.facingMode === "user" ? "environment" : "user";
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: nextFacing } });
      const newTrack = stream.getVideoTracks()[0];
      const sender = state.call.pc.getSenders().find((s) => s.track && s.track.kind === "video");
      if (sender) await sender.replaceTrack(newTrack);
      const oldTrack = state.call.localStream.getVideoTracks()[0];
      if (oldTrack) {
        oldTrack.stop();
        state.call.localStream.removeTrack(oldTrack);
      }
      state.call.localStream.addTrack(newTrack);
      $("local-video").srcObject = state.call.localStream;
      state.call.facingMode = nextFacing;
    } catch {}
  }

  // ==================== EVENT BINDINGS ====================
  function bindEvents() {
    // Theme & Language
    $("auth-lang-toggle").addEventListener("click", () => applyLang(state.lang === "si" ? "en" : "si"));
    $("header-lang-btn").addEventListener("click", () => applyLang(state.lang === "si" ? "en" : "si"));
    $("header-theme-btn").addEventListener("click", () => applyTheme(state.theme === "dark" ? "light" : "dark"));
    document.querySelectorAll("[data-set-lang]").forEach((b) =>
      b.addEventListener("click", () => applyLang(b.dataset.setLang))
    );
    document.querySelectorAll("[data-set-theme]").forEach((b) =>
      b.addEventListener("click", () => applyTheme(b.dataset.setTheme))
    );

    // Auth
    document.querySelectorAll(".auth-tab").forEach((b) =>
      b.addEventListener("click", () => setAuthMode(b.dataset.authMode))
    );
    $("auth-form").addEventListener("submit", onAuthSubmit);
    $("toggle-pw-btn").addEventListener("click", () => {
      const inp = $("auth-password");
      inp.type = inp.type === "password" ? "text" : "password";
    });

    // Sidebar Tabs & Search
    document.querySelectorAll(".side-tab").forEach((b) =>
      b.addEventListener("click", () => {
        state.sideTab = b.dataset.sideTab;
        document.querySelectorAll(".side-tab").forEach((x) => x.classList.toggle("active", x === b));
        $("chat-list").classList.toggle("hidden", state.sideTab !== "chats");
        $("call-list").classList.toggle("hidden", state.sideTab !== "calls");
        if (state.sideTab === "calls") loadCalls();
      })
    );
    $("sidebar-search-input").addEventListener("input", (e) => {
      state.searchQuery = e.target.value;
      renderConversationList();
    });

    // Modals open/close
    const openNewChat = () => {
      $("lookup-error").classList.add("hidden");
      $("lookup-result").classList.add("hidden");
      openModal("modal-new-chat");
      setTimeout(() => $("lookup-phone").focus(), 60);
    };
    $("new-chat-btn").addEventListener("click", openNewChat);
    $("fab-new-chat").addEventListener("click", openNewChat);
    $("welcome-start-btn").addEventListener("click", openNewChat);
    $("new-group-btn").addEventListener("click", () => openModal("modal-new-group"));
    $("open-settings-btn").addEventListener("click", () => { renderMeHeader(); openModal("modal-settings"); });

    document.querySelectorAll(".modal-close").forEach((b) =>
      b.addEventListener("click", () => closeModal(b.dataset.close))
    );
    document.querySelectorAll(".modal-backdrop").forEach((bd) =>
      bd.addEventListener("click", (e) => { if (e.target === bd) bd.classList.add("hidden"); })
    );

    $("lookup-form").addEventListener("submit", onLookupSubmit);
    $("new-group-form").addEventListener("submit", onCreateGroup);
    $("chat-header-info").addEventListener("click", openInfoModal);

    // Invite links
    const shareLink = () => copyText(`Hey! Join me on Katha (කතා) so we can chat & call free: ${location.origin}`);
    $("welcome-invite-btn").addEventListener("click", shareLink);
    $("settings-invite-btn").addEventListener("click", shareLink);

    // Settings
    $("settings-form").addEventListener("submit", async (e) => {
      e.preventDefault();
      try {
        const res = await api("/api/auth/me", {
          method: "PATCH",
          body: { name: $("settings-name").value.trim(), about: $("settings-about").value.trim() },
        });
        state.user = res.user;
        renderMeHeader();
        showToast(t("savedToast"));
      } catch (err) { showToast(err.message); }
    });
    $("change-avatar-btn").addEventListener("click", () => $("avatar-file-input").click());
    $("avatar-file-input").addEventListener("change", async (e) => {
      const f = e.target.files?.[0];
      if (!f) return;
      try {
        const up = await uploadFile(f);
        const res = await api("/api/auth/me", { method: "PATCH", body: { avatar_url: up.url } });
        state.user = res.user;
        renderMeHeader();
        showToast(t("savedToast"));
      } catch (err) { showToast(err.message); }
      e.target.value = "";
    });
    $("sound-toggle").addEventListener("change", (e) => {
      state.sound = e.target.checked;
      localStorage.setItem("katha_sound", state.sound ? "1" : "0");
    });
    $("logout-btn").addEventListener("click", doLogout);

    // Mobile Back
    $("mobile-back-btn").addEventListener("click", () => {
      $("app-shell").classList.remove("chat-open");
      state.activeConvId = null;
      renderConversationList();
    });

    // Chat header actions
    $("chat-audio-call-btn").addEventListener("click", () => {
      const c = getActiveConv();
      if (c?.other_user) startCall(c.other_user, "audio", c.id);
    });
    $("chat-video-call-btn").addEventListener("click", () => {
      const c = getActiveConv();
      if (c?.other_user) startCall(c.other_user, "video", c.id);
    });
    $("chat-search-btn").addEventListener("click", () => {
      $("in-chat-search").classList.toggle("hidden");
      if (!$("in-chat-search").classList.contains("hidden")) $("in-chat-search-input").focus();
      else { state.inChatQuery = ""; renderMessages(); }
    });
    $("in-chat-search-input").addEventListener("input", (e) => {
      state.inChatQuery = e.target.value;
      renderMessages();
    });
    $("in-chat-search-close").addEventListener("click", () => {
      $("in-chat-search").classList.add("hidden");
      $("in-chat-search-input").value = "";
      state.inChatQuery = "";
      renderMessages();
    });

    // Messages scroll
    $("messages-list").addEventListener("scroll", () => {
      const l = $("messages-list");
      const far = l.scrollHeight - l.scrollTop - l.clientHeight > 220;
      $("scroll-bottom-btn").classList.toggle("hidden", !far);
    });
    $("scroll-bottom-btn").addEventListener("click", () => {
      scrollToBottom();
      $("scroll-bottom-btn").classList.add("hidden");
    });

    // Composer
    const msgInput = $("message-input");
    msgInput.addEventListener("input", () => { autoResizeInput(); syncMicSendIcon(); emitTyping(); });
    msgInput.addEventListener("keydown", (e) => {
      if (e.key === "Enter" && !e.shiftKey && window.innerWidth >= 768) {
        e.preventDefault();
        sendTextMessage();
      }
    });
    msgInput.addEventListener("paste", (e) => {
      const items = e.clipboardData?.items || [];
      for (const item of items) {
        if (item.type.startsWith("image/")) {
          const f = item.getAsFile();
          if (f) { e.preventDefault(); openPhotoPreview(f); break; }
        }
      }
    });

    $("mic-send-btn").addEventListener("click", () => {
      if (msgInput.value.trim()) sendTextMessage();
      else startVoiceRecording();
    });
    $("rec-cancel-btn").addEventListener("click", cancelVoiceRecording);
    $("rec-send-btn").addEventListener("click", sendVoiceRecording);
    $("strip-close-btn").addEventListener("click", () => {
      state.replyTo = null;
      state.editingMsg = null;
      updateComposerStrip();
    });

    // Photo Attach & Drag-Drop
    $("attach-btn").addEventListener("click", () => $("photo-input").click());
    $("photo-input").addEventListener("change", (e) => {
      const f = e.target.files?.[0];
      if (f) openPhotoPreview(f);
      e.target.value = "";
    });
    $("photo-send-form").addEventListener("submit", submitPhotoSend);
    $("messages-wrap").addEventListener("dragover", (e) => e.preventDefault());
    $("messages-wrap").addEventListener("drop", (e) => {
      e.preventDefault();
      const f = e.dataTransfer?.files?.[0];
      if (f && f.type.startsWith("image/")) openPhotoPreview(f);
    });

    // Lightbox
    $("lightbox-close").addEventListener("click", () => $("lightbox").classList.add("hidden"));
    $("lightbox").addEventListener("click", (e) => { if (e.target === $("lightbox")) $("lightbox").classList.add("hidden"); });

    // Emoji Drawer
    const drawer = $("emoji-drawer");
    DRAWER_EMOJIS.forEach((em) => {
      const b = document.createElement("button");
      b.type = "button";
      b.className = "emoji-btn";
      b.textContent = em;
      b.addEventListener("click", () => {
        msgInput.value += em;
        autoResizeInput();
        syncMicSendIcon();
        msgInput.focus();
      });
      drawer.appendChild(b);
    });
    $("emoji-btn").addEventListener("click", () => drawer.classList.toggle("hidden"));

    // Close context menu on outside click / Esc
    document.addEventListener("click", (e) => {
      if (!$("msg-menu").contains(e.target) && !e.target.closest(".bubble-chevron")) closeMsgMenu();
    });
    document.addEventListener("keydown", (e) => {
      if (e.key === "Escape") {
        closeMsgMenu();
        $("lightbox").classList.add("hidden");
        drawer.classList.add("hidden");
      }
    });

    // Mark read when tab regains visibility
    document.addEventListener("visibilitychange", () => {
      if (!document.hidden && state.activeConvId) {
        wsSend({ type: "msg:read", conversation_id: state.activeConvId });
      }
    });

    // Call Overlay Buttons
    $("call-accept-btn").addEventListener("click", acceptIncomingCall);
    $("call-decline-btn").addEventListener("click", declineIncomingCall);
    $("call-end-btn").addEventListener("click", endActiveCall);
    $("call-mute-btn").addEventListener("click", toggleMute);
    $("call-cam-btn").addEventListener("click", toggleCamera);
    $("call-flip-btn").addEventListener("click", flipCamera);

    // PWA Install Prompt
    window.addEventListener("beforeinstallprompt", (e) => {
      e.preventDefault();
      state.deferredInstallPrompt = e;
      $("pwa-install-btn").classList.remove("hidden");
    });
    $("pwa-install-btn").addEventListener("click", async () => {
      if (!state.deferredInstallPrompt) return;
      state.deferredInstallPrompt.prompt();
      await state.deferredInstallPrompt.userChoice;
      state.deferredInstallPrompt = null;
      $("pwa-install-btn").classList.add("hidden");
    });
  }

  // ==================== INIT ====================
  function init() {
    applyTheme(state.theme);
    applyLang(state.lang);
    bindEvents();
    if ("serviceWorker" in navigator) {
      navigator.serviceWorker.register("/sw.js").catch(() => {});
    }
    if ("Notification" in window && Notification.permission === "default") {
      document.addEventListener("click", () => {
        if (state.user && Notification.permission === "default") Notification.requestPermission().catch(() => {});
      }, { once: true });
    }
    bootstrapAuth();
  }

  init();
})();
