/* Katha · කතා — Zero-Card Serverless P2P Edition (GitHub Pages + PeerJS + IndexedDB) */
(() => {
  "use strict";

  const AVATAR_COLORS = [
    "#00a884","#0288d1","#7c4dff","#e91e63","#ff7043",
    "#26a69a","#5c6bc0","#ef5350","#ab47bc","#29b6f6"
  ];
  const QUICK_EMOJIS = ["👍","❤️","😂","😮","😢","🙏"];
  const DRAWER_EMOJIS = [
    "😀","😁","😂","🤣","😊","😍","🥰","😘","😎","🤩","🥳","😭","😢","😡","🤯","😱",
    "🙏","👍","👎","👌","✌️","🤞","👏","🔥","❤️","💚","💔","💯","✨","🎉","⚡","🌟",
    "👋","🤝","🤗","🤔","😴","🤤","🙄","😅","😬","🤭","🥺","😇","💀","👻","🤡","🇱🇰"
  ];

  // ==================== INDEXEDDB LOCAL STORAGE ====================
  const DB_NAME = "katha_p2p_db";
  let idb = null;

  function openIDB() {
    return new Promise((resolve) => {
      const req = indexedDB.open(DB_NAME, 1);
      req.onupgradeneeded = (e) => {
        const db = e.target.result;
        if (!db.objectStoreNames.contains("kv")) db.createObjectStore("kv");
      };
      req.onsuccess = () => { idb = req.result; resolve(idb); };
      req.onerror = () => resolve(null);
    });
  }

  function idbGet(key, fallback) {
    if (!idb) {
      try { const v = localStorage.getItem("katha_idb_" + key); return v ? JSON.parse(v) : fallback; }
      catch { return fallback; }
    }
    return new Promise((resolve) => {
      const tx = idb.transaction("kv", "readonly");
      const req = tx.objectStore("kv").get(key);
      req.onsuccess = () => resolve(req.result !== undefined ? req.result : fallback);
      req.onerror = () => resolve(fallback);
    });
  }

  function idbSet(key, val) {
    if (!idb) {
      try { localStorage.setItem("katha_idb_" + key, JSON.stringify(val)); } catch {}
      return Promise.resolve();
    }
    return new Promise((resolve) => {
      const tx = idb.transaction("kv", "readwrite");
      tx.objectStore("kv").put(val, key);
      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
    });
  }

  // ==================== STATE ====================
  const state = {
    lang: localStorage.getItem("katha_lang") || "si",
    theme: localStorage.getItem("katha_theme") || "dark",
    sound: localStorage.getItem("katha_sound") !== "0",
    user: null,          // { phone, name, about, avatar_url, avatar_color }
    contacts: {},        // phone -> { phone, name, about, avatar_url, avatar_color, online, last_seen, unread }
    messages: {},        // phone -> [ { id, from, to, msg_type, body, media_url, media_meta, reply_to, reactions, status, created_at, edited_at, deleted_for_all } ]
    calls: [],           // [ { id, phone, name, call_type, direction, status, duration_sec, created_at } ]
    activePhone: null,
    sideTab: "chats",
    searchQuery: "",
    inChatQuery: "",
    typingMap: {},       // phone -> timer
    replyTo: null,
    editingMsg: null,
    pendingPhotoFile: null,
    activeAudio: null,
    recorder: null,
    recChunks: [],
    recStream: null,
    recStartedAt: 0,
    recTimerInterval: null,
    recMime: "",
    deferredInstallPrompt: null,
    // PeerJS state
    peer: null,
    peerReady: false,
    conns: {},           // phone -> DataConnection
    retryTimer: null,
    typingSent: false,
    typingStopTimer: null,
    // Call state
    call: null,          // { id, peerPhone, peerObj, type, direction, state, mediaCall, localStream, timerInt, startedAt, facingMode, muted, camOff }
  };

  // ==================== HELPERS ====================
  const $ = (id) => document.getElementById(id);
  const t = (key) => (window.KATHA_I18N[state.lang]?.[key]) || (window.KATHA_I18N.en[key] || key);

  function esc(str) {
    return String(str ?? "").replace(/&/g,"&amp;").replace(/</g,"&lt;").replace(/>/g,"&gt;").replace(/"/g,"&quot;").replace(/'/g,"&#39;");
  }

  function normalizePhone(raw, defaultCountry = "+94") {
    if (!raw) return null;
    const cleaned = String(raw).trim().replace(/[\s\-\(\)\.]+/g, "");
    if (!cleaned) return null;
    const cc = String(defaultCountry || "94").replace(/\D/g, "") || "94";
    let res;
    if (cleaned.startsWith("+")) res = "+" + cleaned.slice(1).replace(/\D/g, "");
    else if (cleaned.startsWith("00")) res = "+" + cleaned.slice(2).replace(/\D/g, "");
    else if (cleaned.startsWith("0")) res = "+" + cc + cleaned.slice(1).replace(/\D/g, "");
    else {
      const digits = cleaned.replace(/\D/g, "");
      if (digits.length >= 11) res = "+" + digits;
      else if (digits.startsWith(cc) && digits.length >= cc.length + 7) res = "+" + digits;
      else res = "+" + cc + digits;
    }
    const d = res.slice(1);
    return /^\d{7,15}$/.test(d) ? res : null;
  }

  function phoneToPeerId(phone) {
    return "katha-" + String(phone || "").replace(/\D/g, "");
  }

  function peerIdToPhone(peerId) {
    const m = String(peerId || "").match(/^katha-(\d{7,15})$/);
    return m ? "+" + m[1] : null;
  }

  function pickColor(seed) {
    let h = 0;
    for (let i = 0; i < seed.length; i++) h = (h * 31 + seed.charCodeAt(i)) >>> 0;
    return AVATAR_COLORS[h % AVATAR_COLORS.length];
  }

  function initials(name) {
    const c = String(name || "?").trim();
    if (!c) return "?";
    if (/^\+?\d/.test(c)) return "#";
    const p = c.split(/\s+/);
    return p.length >= 2 ? (p[0][0] + p[1][0]).toUpperCase() : c.slice(0, 2).toUpperCase();
  }

  function fmtTime(ms) { return ms ? new Date(ms).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" }) : ""; }
  function fmtDur(sec) { const s = Math.max(0, Math.floor(sec || 0)); return `${Math.floor(s/60)}:${String(s%60).padStart(2,"0")}`; }
  function fmtDateLabel(ms) {
    const d = new Date(ms), now = new Date();
    const today = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
    const day = new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
    if (day === today) return t("today");
    if (day === today - 86400000) return t("yesterday");
    return d.toLocaleDateString([], { year: "numeric", month: "short", day: "numeric" });
  }
  function fmtListTime(ms) {
    if (!ms) return "";
    const d = new Date(ms), now = new Date();
    const today = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
    const day = new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
    if (day === today) return fmtTime(ms);
    if (day === today - 86400000) return t("yesterday");
    return d.toLocaleDateString([], { month: "short", day: "numeric" });
  }

  function renderAvatar(el, { name, avatar_url, avatar_color }) {
    el.style.background = avatar_color || "#00a884";
    el.innerHTML = "";
    if (avatar_url) {
      const img = document.createElement("img");
      img.src = avatar_url;
      img.alt = name || "";
      img.onerror = () => { el.textContent = initials(name); };
      el.appendChild(img);
    } else el.textContent = initials(name);
  }

  function avatarNode(obj, size = "lg", showOnline = false) {
    const wrap = document.createElement("div");
    wrap.className = "avatar-wrap";
    const av = document.createElement("div");
    av.className = `avatar ${size}`;
    renderAvatar(av, obj);
    wrap.appendChild(av);
    if (showOnline && obj.online) {
      const dot = document.createElement("span");
      dot.className = "online-dot";
      wrap.appendChild(dot);
    }
    return wrap;
  }

  function tickSVG(status) {
    if (status === "pending") {
      return `<span class="tick" title="Waiting for friend to open Katha"><svg viewBox="0 0 16 16" width="13" height="13" fill="none" stroke="currentColor" stroke-width="1.6"><circle cx="8" cy="8" r="6"/><path d="M8 4.5V8l2.5 1.5"/></svg></span>`;
    }
    if (status === "sent") {
      return `<span class="tick" title="Sent"><svg viewBox="0 0 16 15" width="15" height="14" fill="currentColor"><path d="M10.91 3.316l-.478-.372a.365.365 0 0 0-.51.063L4.566 9.879a.32.32 0 0 1-.484.033L1.891 7.769a.366.366 0 0 0-.515.006l-.423.433a.364.364 0 0 0 .006.514l3.258 3.185c.143.14.361.125.484-.033l6.272-8.048a.365.365 0 0 0-.063-.51z"/></svg></span>`;
    }
    const cls = status === "read" ? "tick read" : "tick";
    return `<span class="${cls}"><svg viewBox="0 0 16 15" width="16" height="14" fill="currentColor"><path d="M15.01 3.316l-.478-.372a.365.365 0 0 0-.51.063L8.666 9.879a.32.32 0 0 1-.484.033l-.358-.325a.319.319 0 0 0-.484.032l-.378.483a.418.418 0 0 0 .036.541l1.32 1.266c.143.14.361.125.484-.033l6.272-8.048a.366.366 0 0 0-.064-.512zm-4.1 0l-.478-.372a.365.365 0 0 0-.51.063L4.566 9.879a.32.32 0 0 1-.484.033L1.891 7.769a.366.366 0 0 0-.515.006l-.423.433a.364.364 0 0 0 .006.514l3.258 3.185c.143.14.361.125.484-.033l6.272-8.048a.365.365 0 0 0-.063-.51z"/></svg></span>`;
  }

  function showToast(text, dur = 2800) {
    const el = document.createElement("div");
    el.className = "toast";
    el.textContent = text;
    $("toast-container").appendChild(el);
    setTimeout(() => el.remove(), dur);
  }

  async function copyText(text) {
    try { await navigator.clipboard.writeText(text); }
    catch {
      const ta = document.createElement("textarea");
      ta.value = text; document.body.appendChild(ta); ta.select();
      document.execCommand("copy"); ta.remove();
    }
    showToast(t("copiedToast"));
  }

  function inviteUrl() { return location.href.split("#")[0].split("?")[0]; }
  function inviteText() { return `Hey! Join me on Katha (කතා) so we can chat & call free: ${inviteUrl()}`; }

  function saveAll() {
    idbSet("user", state.user);
    idbSet("contacts", state.contacts);
    idbSet("messages", state.messages);
    idbSet("calls", state.calls);
  }

  // ==================== SOUND SYNTH ====================
  let audioCtx = null, ringInt = null;
  function getAudioCtx() {
    if (!audioCtx && (window.AudioContext || window.webkitAudioContext))
      audioCtx = new (window.AudioContext || window.webkitAudioContext)();
    if (audioCtx?.state === "suspended") audioCtx.resume().catch(() => {});
    return audioCtx;
  }
  function beep(freq, dur, vol = 0.07, type = "sine", delay = 0) {
    if (!state.sound) return;
    const ctx = getAudioCtx(); if (!ctx) return;
    const o = ctx.createOscillator(), g = ctx.createGain();
    o.type = type; o.frequency.value = freq;
    const st = ctx.currentTime + delay;
    g.gain.setValueAtTime(0.0001, st);
    g.gain.exponentialRampToValueAtTime(vol, st + 0.015);
    g.gain.exponentialRampToValueAtTime(0.0001, st + dur);
    o.connect(g); g.connect(ctx.destination);
    o.start(st); o.stop(st + dur + 0.02);
  }
  const playSent = () => { beep(580, 0.08, 0.05); beep(820, 0.09, 0.04, "sine", 0.05); };
  const playRecv = () => { beep(660, 0.12, 0.07, "triangle"); beep(880, 0.16, 0.06, "triangle", 0.09); };
  function startRing(mode) {
    stopRing();
    const go = () => {
      if (mode === "incoming") {
        beep(698,0.25,0.09,"sine",0); beep(880,0.25,0.09,"sine",0.28);
        beep(698,0.25,0.09,"sine",0.56); beep(1046,0.35,0.09,"sine",0.84);
      } else { beep(440,0.9,0.04,"sine",0); beep(480,0.9,0.03,"sine",0); }
    };
    go();
    ringInt = setInterval(go, mode === "incoming" ? 2400 : 3200);
  }
  function stopRing() { if (ringInt) { clearInterval(ringInt); ringInt = null; } }

  // ==================== THEME & LANG ====================
  function applyTheme(theme) {
    state.theme = theme === "light" ? "light" : "dark";
    localStorage.setItem("katha_theme", state.theme);
    document.documentElement.setAttribute("data-theme", state.theme);
    document.querySelectorAll("[data-set-theme]").forEach((b) =>
      b.classList.toggle("active", b.dataset.setTheme === state.theme)
    );
    const meta = document.querySelector('meta[name="theme-color"]');
    if (meta) meta.content = state.theme === "dark" ? "#0b141a" : "#008069";
    const ic = $("theme-icon");
    if (ic) {
      ic.innerHTML = state.theme === "dark"
        ? `<circle cx="12" cy="12" r="5"/><path d="M12 1v2M12 21v2M4.22 4.22l1.42 1.42M18.36 18.36l1.42 1.42M1 12h2M21 12h2M4.22 19.78l1.42-1.42M18.36 5.64l1.42-1.42"/>`
        : `<path d="M21 12.79A9 9 0 1 1 11.21 3 7 7 0 0 0 21 12.79z"/>`;
    }
  }

  function applyLang(lang) {
    state.lang = lang === "en" ? "en" : "si";
    localStorage.setItem("katha_lang", state.lang);
    document.documentElement.lang = state.lang;
    document.querySelectorAll("[data-i18n]").forEach((el) => el.textContent = t(el.dataset.i18n));
    document.querySelectorAll("[data-i18n-placeholder]").forEach((el) => el.placeholder = t(el.dataset.i18nPlaceholder));
    $("auth-submit").textContent = state.lang === "si" ? "පටන් ගන්න" : "Start Katha";
    $("p2p-auth-note").textContent = state.lang === "si"
      ? "⚡ 100% Free P2P (Card/Server ඕනෙ නැහැ!) — ඔයායි යාළුවයි දෙන්නම මේ ලින්ක් එක ඕපන් කරලා තමන්ගේ අංකයෙන් ආවම කෙලින්ම මැසේජ්, වොයිස් නෝට්, ෆොටෝ & Voice/Video කෝල් කරන්න පුළුවන්."
      : "⚡ 100% Free Direct P2P (No card or server needed!) — Open this link with your friend using your phone numbers to message, send photos/voice notes, and make real voice & video calls.";
    const nextCode = state.lang === "si" ? "EN" : "සිං";
    $("auth-lang-toggle").textContent = nextCode;
    $("header-lang-btn").textContent = nextCode;
    document.querySelectorAll("[data-set-lang]").forEach((b) =>
      b.classList.toggle("active", b.dataset.setLang === state.lang)
    );
    if (state.user) { renderChatList(); renderActiveHeader(); renderMessages(); renderCallsList(); }
  }

  const openModal = (id) => $(id).classList.remove("hidden");
  const closeModal = (id) => $(id).classList.add("hidden");

  // ==================== PEERJS NETWORK ====================
  function setNetStatus(mode) {
    const el = $("net-status");
    const ban = $("conn-banner");
    if (mode === "online") {
      el.textContent = `● ${t("online")}`;
      el.style.color = "var(--accent)";
      ban.classList.add("hidden");
    } else if (mode === "connecting") {
      el.textContent = "● Connecting...";
      el.style.color = "#f59e0b";
    } else {
      el.textContent = "● Offline";
      el.style.color = "var(--danger)";
      ban.classList.remove("hidden");
    }
  }

  function getIceServers() {
    const list = [
      { urls: "stun:stun.l.google.com:19302" },
      { urls: "stun:stun1.l.google.com:19302" },
      { urls: "stun:stun2.l.google.com:19302" },
      { urls: "stun:global.stun.twilio.com:3478" }
    ];
    try {
      const custom = JSON.parse(localStorage.getItem("katha_turn") || "null");
      if (custom && custom.urls) list.push(custom);
    } catch {}
    return list;
  }

  function initPeer() {
    if (!state.user || typeof Peer === "undefined") return;
    if (state.peer) { try { state.peer.destroy(); } catch {} }
    setNetStatus("connecting");
    const myId = phoneToPeerId(state.user.phone);
    const peer = new Peer(myId, {
      debug: 0,
      pingInterval: 5000,
      config: { iceServers: getIceServers(), iceCandidatePoolSize: 4 }
    });
    state.peer = peer;

    peer.on("open", () => {
      state.peerReady = true;
      setNetStatus("online");
      syncAllContacts();
    });

    peer.on("connection", (conn) => attachDataConn(conn));

    peer.on("call", (mediaCall) => handleIncomingCall(mediaCall));

    peer.on("disconnected", () => {
      state.peerReady = false;
      setNetStatus("offline");
      setTimeout(() => { if (state.peer && !state.peer.destroyed) try { state.peer.reconnect(); } catch {} }, 2000);
    });

    peer.on("error", (err) => {
      if (err.type === "unavailable-id") {
        setNetStatus("offline");
        showToast(state.lang === "si"
          ? "මේ අංකය දැනටම වෙන tab/device එකක ඕපන් වෙලා තියෙනවා!"
          : "This phone number is already open in another tab or device.", 4500);
      } else if (err.type === "network" || err.type === "server-error" || err.type === "socket-error" || err.type === "socket-closed") {
        state.peerReady = false;
        setNetStatus("offline");
        setTimeout(() => { if (state.peer && !state.peer.destroyed) try { state.peer.reconnect(); } catch {} }, 3000);
      } else if (err.type === "peer-unavailable") {
        const match = String(err.message || "").match(/katha-(\d{7,15})/);
        if (match) {
          const ph = "+" + match[1];
          // Remove dead connection so future retries actually reconnect!
          const stale = state.conns[ph];
          if (stale && !stale.open) {
            clearTimeout(stale._connectTimer);
            try { stale.close(); } catch {}
            delete state.conns[ph];
          }
          if (state.contacts[ph]) {
            state.contacts[ph].online = false;
            renderChatList();
            if (state.activePhone === ph) renderActiveHeader();
          }
          if (state.call && state.call.peerPhone === ph && state.call.state === "calling") {
            logCall(ph, state.call.type, "outgoing", "missed", 0);
            endCallUIWithStatus(t("callUnavailable"));
          }
        }
      }
    });

    clearInterval(state.retryTimer);
    state.retryTimer = setInterval(syncAllContacts, 4500);
  }

  function ensureContact(phone, partial = {}) {
    if (!state.contacts[phone]) {
      state.contacts[phone] = {
        phone,
        name: partial.name || phone,
        about: partial.about || "Hey there! I am using Katha.",
        avatar_url: partial.avatar_url || "",
        avatar_color: partial.avatar_color || pickColor(phone),
        online: !!partial.online,
        last_seen: partial.last_seen || 0,
        unread: 0,
      };
    } else {
      if (partial.name && (state.contacts[phone].name === phone || partial.forceName))
        state.contacts[phone].name = partial.name;
      if (partial.about !== undefined) state.contacts[phone].about = partial.about;
      if (partial.avatar_url !== undefined) state.contacts[phone].avatar_url = partial.avatar_url;
      if (partial.online !== undefined) state.contacts[phone].online = partial.online;
      if (partial.last_seen) state.contacts[phone].last_seen = partial.last_seen;
    }
    return state.contacts[phone];
  }

  function connectToPeer(phone) {
    if (!state.peerReady || !state.peer || phone === state.user.phone) return null;
    const existing = state.conns[phone];
    if (existing && existing.open) return existing;
    if (existing) {
      // Allow pending connection up to 6s before replacing stale handle
      if (Date.now() - (existing._createdAt || 0) < 6000) return existing;
      clearTimeout(existing._connectTimer);
      try { existing.close(); } catch {}
      delete state.conns[phone];
    }
    try {
      const conn = state.peer.connect(phoneToPeerId(phone), { reliable: true });
      attachDataConn(conn, phone);
      return conn;
    } catch {
      return null;
    }
  }

  function attachDataConn(conn, knownPhone = null) {
    const phone = knownPhone || peerIdToPhone(conn.peer);
    if (!phone) return;
    // Prevent simultaneous open collision: keep the already-open conn
    const prev = state.conns[phone];
    if (prev && prev !== conn && prev.open) {
      try { conn.close(); } catch {}
      return;
    }
    if (prev && prev !== conn && !prev.open) {
      clearTimeout(prev._connectTimer);
      try { prev.close(); } catch {}
    }
    conn._createdAt = Date.now();
    conn._lastSeenAt = Date.now();
    state.conns[phone] = conn;

    // Clear stuck non-open connection after 7s so retries never deadlock
    conn._connectTimer = setTimeout(() => {
      if (!conn.open && state.conns[phone] === conn) {
        try { conn.close(); } catch {}
        delete state.conns[phone];
      }
    }, 7000);

    const markOffline = () => {
      clearTimeout(conn._connectTimer);
      if (state.conns[phone] === conn) delete state.conns[phone];
      if (state.contacts[phone]) {
        state.contacts[phone].online = false;
        state.contacts[phone].last_seen = Date.now();
        saveAll();
        renderChatList();
        if (state.activePhone === phone) renderActiveHeader();
      }
    };

    conn.on("open", () => {
      clearTimeout(conn._connectTimer);
      conn._lastSeenAt = Date.now();
      ensureContact(phone, { online: true, last_seen: Date.now() });
      sendRaw(phone, { type: "hello", user: publicMe() });
      flushPendingMessages(phone);
      if (state.activePhone === phone) sendReadReceipt(phone);
      renderChatList();
      if (state.activePhone === phone) renderActiveHeader();
    });

    conn.on("data", (data) => {
      conn._lastSeenAt = Date.now();
      if (!data || typeof data !== "object") return;
      if (data.type === "ping") { sendRaw(phone, { type: "pong" }); return; }
      if (data.type === "pong") {
        ensureContact(phone, { online: true, last_seen: Date.now() });
        return;
      }
      handlePeerData(phone, data);
    });

    conn.on("error", markOffline);
    conn.on("close", markOffline);
  }

  function publicMe() {
    return {
      phone: state.user.phone,
      name: state.user.name,
      about: state.user.about || "",
      avatar_url: state.user.avatar_url || "",
      avatar_color: state.user.avatar_color,
    };
  }

  function sendRaw(phone, payload) {
    const conn = state.conns[phone];
    if (conn && conn.open) {
      try { conn.send(payload); return true; } catch { return false; }
    }
    return false;
  }

  function syncAllContacts() {
    if (!state.peerReady) return;
    Object.keys(state.contacts).forEach((ph) => {
      if (ph === state.user.phone) return;
      const conn = state.conns[ph];
      const hasPending = (state.messages[ph] || []).some((m) => m.from === state.user.phone && m.status === "pending");
      if (conn && conn.open) {
        if (Date.now() - (conn._lastSeenAt || 0) > 25000) {
          try { conn.close(); } catch {}
          delete state.conns[ph];
          if (state.contacts[ph]) state.contacts[ph].online = false;
          renderChatList();
          if (state.activePhone === ph) renderActiveHeader();
          connectToPeer(ph);
        } else {
          sendRaw(ph, { type: "ping" });
          if (hasPending) flushPendingMessages(ph);
        }
      } else if (hasPending || state.activePhone === ph || state.contacts[ph]?.online) {
        connectToPeer(ph);
      }
    });
  }

  function flushPendingMessages(phone) {
    const msgs = state.messages[phone] || [];
    let changed = false;
    msgs.forEach((m) => {
      if (m.from === state.user.phone && m.status === "pending" && m.msg_type !== "call") {
        if (sendRaw(phone, { type: "msg", message: m })) {
          m.status = "sent";
          changed = true;
        }
      }
    });
    if (changed) { saveAll(); renderChatList(); if (state.activePhone === phone) renderMessages(); }
  }

  function sendReadReceipt(phone) {
    const c = state.contacts[phone];
    if (c) c.unread = 0;
    const msgs = state.messages[phone] || [];
    const unreadIds = msgs.filter((m) => m.from === phone && m.status !== "read").map((m) => m.id);
    if (unreadIds.length) {
      msgs.forEach((m) => { if (m.from === phone) m.status = "read"; });
      sendRaw(phone, { type: "read", ids: unreadIds });
      saveAll();
      renderChatList();
    }
  }

  function handlePeerData(phone, data) {
    switch (data.type) {
      case "hello":
        if (data.user) {
          ensureContact(phone, { ...data.user, online: true, last_seen: Date.now(), forceName: true });
          saveAll();
          renderChatList();
          if (state.activePhone === phone) renderActiveHeader();
        }
        break;

      case "typing":
        clearTimeout(state.typingMap[phone]);
        if (data.is_typing) {
          state.typingMap[phone] = setTimeout(() => {
            delete state.typingMap[phone];
            renderChatList();
            if (state.activePhone === phone) renderActiveHeader();
          }, 3800);
        } else delete state.typingMap[phone];
        renderChatList();
        if (state.activePhone === phone) renderActiveHeader();
        break;

      case "msg": {
        const msg = data.message;
        if (!msg || !msg.id) return;
        ensureContact(phone, { online: true, last_seen: Date.now() });
        if (!state.messages[phone]) state.messages[phone] = [];
        if (!state.messages[phone].some((m) => m.id === msg.id)) {
          msg.status = "delivered";
          state.messages[phone].push(msg);
          const isOpen = state.activePhone === phone && !document.hidden;
          if (isOpen) {
            msg.status = "read";
            sendRaw(phone, { type: "read", ids: [msg.id] });
          } else {
            state.contacts[phone].unread = (state.contacts[phone].unread || 0) + 1;
            sendRaw(phone, { type: "delivered", ids: [msg.id] });
          }
          playRecv();
          if (document.hidden && "Notification" in window && Notification.permission === "granted") {
            const p = msg.msg_type === "image" ? `📷 ${t("photo")}` : msg.msg_type === "voice" ? `🎤 ${t("voiceNote")}` : msg.body;
            new Notification(state.contacts[phone].name, { body: p, icon: "./icons/icon-192.png" });
          }
          saveAll();
          renderChatList();
          if (state.activePhone === phone) { renderMessages(); scrollToBottomIfNear(true); }
        } else {
          sendRaw(phone, { type: "delivered", ids: [msg.id] });
        }
        break;
      }

      case "delivered": {
        const ids = new Set(data.ids || []);
        (state.messages[phone] || []).forEach((m) => {
          if (ids.has(m.id) && m.status !== "read") m.status = "delivered";
        });
        saveAll(); renderChatList(); if (state.activePhone === phone) renderMessages();
        break;
      }

      case "read": {
        const ids = new Set(data.ids || []);
        (state.messages[phone] || []).forEach((m) => {
          if (ids.has(m.id)) m.status = "read";
        });
        saveAll(); renderChatList(); if (state.activePhone === phone) renderMessages();
        break;
      }

      case "msg:edit": {
        const m = (state.messages[phone] || []).find((x) => x.id === data.id && x.from === phone);
        if (m) { m.body = data.body; m.edited_at = data.edited_at; saveAll(); if (state.activePhone === phone) renderMessages(); }
        break;
      }

      case "msg:delete": {
        const m = (state.messages[phone] || []).find((x) => x.id === data.id && x.from === phone);
        if (m) { m.deleted_for_all = true; m.body = ""; m.media_url = ""; saveAll(); renderChatList(); if (state.activePhone === phone) renderMessages(); }
        break;
      }

      case "msg:react": {
        const m = (state.messages[phone] || []).find((x) => x.id === data.id);
        if (m) {
          m.reactions = Array.isArray(m.reactions) ? m.reactions : [];
          const idx = m.reactions.findIndex((r) => r.user === phone);
          if (idx >= 0 && m.reactions[idx].emoji === data.emoji) m.reactions.splice(idx, 1);
          else if (idx >= 0) m.reactions[idx].emoji = data.emoji;
          else m.reactions.push({ user: phone, emoji: data.emoji });
          saveAll(); if (state.activePhone === phone) renderMessages();
        }
        break;
      }

      case "call:decline":
        if (state.call && state.call.id === data.call_id) {
          logCallOnce(state.call, "declined", 0);
          endCallUIWithStatus(t("callDeclined"));
        }
        break;

      case "call:end":
        if (state.call && state.call.id === data.call_id) {
          const dur = state.call.startedAt ? Math.floor((Date.now() - state.call.startedAt) / 1000) : 0;
          const st = state.call.state === "active" ? "completed" : "missed";
          logCallOnce(state.call, st, dur);
          endCallUIWithStatus(t("callEnded"));
        }
        break;
    }
  }

  // ==================== AUTH ====================
  async function onAuthSubmit(e) {
    e.preventDefault();
    const errEl = $("auth-error");
    errEl.classList.add("hidden");
    const phone = normalizePhone($("auth-phone").value, $("auth-country").value);
    const name = $("auth-name").value.trim();
    if (!phone) {
      errEl.textContent = state.lang === "si" ? "හරි දුරකථන අංකයක් දාන්න (උදා: 077 123 4567)" : "Enter a valid phone number";
      errEl.classList.remove("hidden");
      return;
    }
    if (!name) {
      errEl.textContent = state.lang === "si" ? "ඔයාගේ නම දාන්න" : "Enter your name";
      errEl.classList.remove("hidden");
      return;
    }
    state.user = {
      phone,
      name,
      about: "Hey there! I am using Katha.",
      avatar_url: "",
      avatar_color: pickColor(phone),
    };
    await idbSet("user", state.user);
    enterApp();
  }

  function enterApp() {
    $("auth-screen").classList.add("hidden");
    $("app-shell").classList.remove("hidden");
    renderMeHeader();
    $("welcome-my-phone").textContent = state.user.phone;
    renderChatList();
    renderCallsList();
    initPeer();
  }

  function renderMeHeader() {
    if (!state.user) return;
    renderAvatar($("me-avatar"), state.user);
    renderAvatar($("settings-avatar"), state.user);
    $("settings-phone").textContent = state.user.phone;
    $("settings-name").value = state.user.name || "";
    $("settings-about").value = state.user.about || "";
    $("sound-toggle").checked = state.sound;
  }

  function doLogout() {
    if (state.peer) { try { state.peer.destroy(); } catch {} state.peer = null; }
    clearInterval(state.retryTimer);
    cleanupCallUI();
    state.user = null;
    idbSet("user", null);
    $("app-shell").classList.add("hidden");
    $("auth-screen").classList.remove("hidden");
    closeModal("modal-settings");
  }

  // ==================== CHAT LIST & MESSAGES ====================
  function previewForMsg(msg) {
    if (!msg) return "";
    if (msg.deleted_for_all) return `🚫 ${t("deletedMsg")}`;
    if (msg.msg_type === "image") return `📷 ${msg.body || t("photo")}`;
    if (msg.msg_type === "voice") return `🎤 ${t("voiceNote")} (${fmtDur(msg.media_meta?.duration_sec)})`;
    if (msg.msg_type === "call") {
      const icon = msg.media_meta?.call_type === "video" ? "📹" : "📞";
      const st = msg.media_meta?.status;
      if (st === "missed") return `${icon} ${t("callMissed")}`;
      if (st === "declined") return `${icon} ${t("callDeclined")}`;
      return `${icon} ${t("callCompleted")} · ${fmtDur(msg.media_meta?.duration_sec)}`;
    }
    return msg.body || "";
  }

  function renderChatList() {
    const list = $("chat-list");
    list.innerHTML = "";
    const q = state.searchQuery.trim().toLowerCase();
    const phones = Object.keys(state.contacts);

    let totalUnread = 0;
    phones.forEach((p) => { totalUnread += state.contacts[p].unread || 0; });
    const badge = $("total-unread-badge");
    badge.textContent = totalUnread > 99 ? "99+" : String(totalUnread);
    badge.classList.toggle("hidden", totalUnread === 0);

    const sorted = phones
      .map((p) => {
        const msgs = state.messages[p] || [];
        const lm = msgs[msgs.length - 1] || null;
        return { contact: state.contacts[p], lm, ts: lm?.created_at || state.contacts[p].last_seen || 0 };
      })
      .filter(({ contact, lm }) => {
        if (!q) return true;
        return (contact.name || "").toLowerCase().includes(q)
          || contact.phone.includes(q.replace(/\s+/g, ""))
          || (lm?.body || "").toLowerCase().includes(q);
      })
      .sort((a, b) => b.ts - a.ts);

    if (!sorted.length) {
      const empty = document.createElement("div");
      empty.className = "empty-state";
      empty.innerHTML = `<div class="empty-state-icon">💬</div><h3>${esc(t("noChatsTitle"))}</h3><p>${esc(t("noChatsDesc"))}</p>`;
      list.appendChild(empty);
      return;
    }

    sorted.forEach(({ contact, lm, ts }) => {
      const isSelf = contact.phone === state.user.phone;
      const row = document.createElement("div");
      row.className = "chat-row" + (contact.phone === state.activePhone ? " active" : "");
      row.appendChild(avatarNode({ ...contact, online: !isSelf && contact.online }, "lg", true));

      const body = document.createElement("div");
      body.className = "chat-row-body";
      const top = document.createElement("div");
      top.className = "chat-row-top";
      const nm = document.createElement("div");
      nm.className = "chat-row-name";
      nm.textContent = isSelf ? t("savedMessages") : contact.name;
      const tm = document.createElement("div");
      tm.className = "chat-row-time" + (contact.unread > 0 ? " unread" : "");
      tm.textContent = fmtListTime(ts);
      top.append(nm, tm);

      const bot = document.createElement("div");
      bot.className = "chat-row-bottom";
      const prev = document.createElement("div");
      if (state.typingMap[contact.phone]) {
        prev.className = "chat-row-preview typing";
        prev.textContent = t("typing");
      } else {
        prev.className = "chat-row-preview";
        if (lm && lm.from === state.user.phone && lm.msg_type !== "call") {
          const tk = document.createElement("span");
          tk.innerHTML = tickSVG(lm.status);
          prev.appendChild(tk);
        }
        const sp = document.createElement("span");
        sp.style.overflow = "hidden";
        sp.style.textOverflow = "ellipsis";
        sp.textContent = lm ? previewForMsg(lm) : contact.phone;
        prev.appendChild(sp);
      }
      bot.appendChild(prev);
      if (contact.unread > 0) {
        const b = document.createElement("span");
        b.className = "badge"; b.textContent = String(contact.unread);
        bot.appendChild(b);
      }
      body.append(top, bot);
      row.appendChild(body);
      row.addEventListener("click", () => openChat(contact.phone));
      list.appendChild(row);
    });
  }

  function openChat(phone) {
    state.activePhone = phone;
    state.replyTo = null;
    state.editingMsg = null;
    state.inChatQuery = "";
    $("in-chat-search").classList.add("hidden");
    $("in-chat-search-input").value = "";
    updateComposerStrip();

    ensureContact(phone);
    $("welcome-view").classList.add("hidden");
    $("active-chat").classList.remove("hidden");
    $("app-shell").classList.add("chat-open");

    if (phone !== state.user.phone) {
      connectToPeer(phone);
      sendReadReceipt(phone);
    }
    renderChatList();
    renderActiveHeader();
    renderMessages();
    scrollToBottom();
    if (window.innerWidth >= 768) $("message-input").focus();
  }

  function renderActiveHeader() {
    if (!state.activePhone) return;
    const c = state.contacts[state.activePhone];
    if (!c) return;
    const isSelf = c.phone === state.user.phone;
    renderAvatar($("chat-avatar"), c);
    $("chat-title").textContent = isSelf ? t("savedMessages") : c.name;
    const sub = $("chat-subtitle");
    sub.className = "chat-subtitle";
    if (state.typingMap[c.phone]) {
      sub.textContent = t("typing");
      sub.classList.add("typing");
    } else if (isSelf) {
      sub.textContent = c.phone;
    } else if (c.online) {
      sub.textContent = `${t("online")} · P2P`;
      sub.classList.add("online");
    } else {
      sub.textContent = state.lang === "si" ? `${c.phone} · දැන් Offline (ඔන්ලයින් ආවම මැසේජ් යයි)` : `${c.phone} · Offline (queues until online)`;
    }
    $("chat-audio-call-btn").classList.toggle("hidden", isSelf);
    $("chat-video-call-btn").classList.toggle("hidden", isSelf);
  }

  function renderMessages() {
    const list = $("messages-list");
    list.innerHTML = "";
    if (!state.activePhone) return;
    const msgs = state.messages[state.activePhone] || [];
    const q = state.inChatQuery.trim().toLowerCase();
    let matches = 0, lastDate = "";

    msgs.forEach((msg) => {
      const ds = fmtDateLabel(msg.created_at);
      if (ds !== lastDate) {
        const chip = document.createElement("div");
        chip.className = "date-chip"; chip.textContent = ds;
        list.appendChild(chip); lastDate = ds;
      }

      const isMine = msg.from === state.user.phone;
      const row = document.createElement("div");
      row.className = `msg-row ${isMine ? "out" : "in"}` + (msg.reactions?.length ? " has-reactions" : "");
      row.dataset.msgId = msg.id;
      if (q && (msg.body || "").toLowerCase().includes(q)) { row.classList.add("highlight"); matches++; }

      const bubble = document.createElement("div");
      bubble.className = "bubble";

      if (!msg.deleted_for_all && msg.msg_type !== "call") {
        const chev = document.createElement("button");
        chev.type = "button"; chev.className = "bubble-chevron";
        chev.innerHTML = `<svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="2.5"><path d="m6 9 6 6 6-6"/></svg>`;
        chev.addEventListener("click", (e) => { e.stopPropagation(); openMsgMenu(msg, e.currentTarget.getBoundingClientRect()); });
        bubble.appendChild(chev);
        bubble.addEventListener("contextmenu", (e) => { e.preventDefault(); openMsgMenu(msg, { left: e.clientX, bottom: e.clientY }); });
      }

      if (msg.reply_to && !msg.deleted_for_all) {
        const rp = document.createElement("div");
        rp.className = "bubble-reply";
        const rn = document.createElement("div");
        rn.className = "bubble-reply-name";
        rn.textContent = msg.reply_to.from === state.user.phone ? t("you") : (state.contacts[msg.reply_to.from]?.name || msg.reply_to.from);
        const rt = document.createElement("div");
        rt.className = "bubble-reply-text";
        rt.textContent = msg.reply_to.preview;
        rp.append(rn, rt);
        rp.addEventListener("click", () => jumpToMsg(msg.reply_to.id));
        bubble.appendChild(rp);
      }

      if (msg.deleted_for_all) {
        const tx = document.createElement("span");
        tx.className = "bubble-text deleted"; tx.textContent = `🚫 ${t("deletedMsg")}`;
        bubble.appendChild(tx);
      } else if (msg.msg_type === "call") {
        bubble.appendChild(renderCallBubble(msg));
      } else if (msg.msg_type === "image") {
        const iw = document.createElement("div");
        iw.className = "bubble-image-wrap";
        const img = document.createElement("img");
        img.src = msg.media_url; img.loading = "lazy";
        img.addEventListener("click", () => { $("lightbox-img").src = msg.media_url; $("lightbox").classList.remove("hidden"); });
        iw.appendChild(img); bubble.appendChild(iw);
        if (msg.body) { const cap = document.createElement("span"); cap.className = "bubble-text"; cap.textContent = msg.body; bubble.appendChild(cap); }
      } else if (msg.msg_type === "voice") {
        bubble.appendChild(renderVoicePlayer(msg));
      } else {
        const tx = document.createElement("span");
        tx.className = "bubble-text"; tx.textContent = msg.body;
        bubble.appendChild(tx);
      }

      const meta = document.createElement("span");
      meta.className = "bubble-meta";
      if (msg.edited_at && !msg.deleted_for_all) {
        const ed = document.createElement("span"); ed.textContent = t("edited"); meta.appendChild(ed);
      }
      const tm = document.createElement("span"); tm.textContent = fmtTime(msg.created_at); meta.appendChild(tm);
      if (isMine && !msg.deleted_for_all && msg.msg_type !== "call") {
        const tk = document.createElement("span"); tk.innerHTML = tickSVG(msg.status); meta.appendChild(tk);
      }
      bubble.appendChild(meta);
      row.appendChild(bubble);

      if (msg.reactions?.length && !msg.deleted_for_all) {
        const bar = document.createElement("div");
        bar.className = "reactions-bar";
        const grouped = {};
        msg.reactions.forEach((r) => {
          if (!grouped[r.emoji]) grouped[r.emoji] = { cnt: 0, mine: false };
          grouped[r.emoji].cnt++;
          if (r.user === state.user.phone) grouped[r.emoji].mine = true;
        });
        Object.entries(grouped).forEach(([em, info]) => {
          const p = document.createElement("button");
          p.type = "button"; p.className = "reaction-pill" + (info.mine ? " mine" : "");
          p.textContent = info.cnt > 1 ? `${em} ${info.cnt}` : em;
          p.addEventListener("click", () => reactMsg(msg.id, em));
          bar.appendChild(p);
        });
        row.appendChild(bar);
      }

      list.appendChild(row);
    });
    $("in-chat-search-count").textContent = q ? String(matches) : "";
  }

  function renderCallBubble(msg) {
    const meta = msg.media_meta || {};
    const isVideo = meta.call_type === "video";
    const missed = meta.status === "missed" || meta.status === "declined";
    const box = document.createElement("div");
    box.className = "call-bubble";
    const ic = document.createElement("div");
    ic.className = "call-bubble-icon" + (missed ? " missed" : "");
    ic.innerHTML = isVideo
      ? `<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2"><polygon points="23 7 16 12 23 17 23 7"/><rect x="1" y="5" width="15" height="14" rx="2"/></svg>`
      : `<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2"><path d="M22 16.92v3a2 2 0 0 1-2.18 2 19.79 19.79 0 0 1-8.63-3.07 19.5 19.5 0 0 1-6-6 19.79 19.79 0 0 1-3.07-8.67A2 2 0 0 1 4.11 2h3a2 2 0 0 1 2 1.72 12.84 12.84 0 0 0 .7 2.81 2 2 0 0 1-.45 2.11L8.09 9.91a16 16 0 0 0 6 6l1.27-1.27a2 2 0 0 1 2.11-.45 12.84 12.84 0 0 0 2.81.7A2 2 0 0 1 22 16.92z"/></svg>`;
    const tw = document.createElement("div");
    const tt = document.createElement("div"); tt.className = "call-bubble-title"; tt.textContent = isVideo ? t("videoCall") : t("voiceCall");
    const sb = document.createElement("div"); sb.className = "call-bubble-sub";
    sb.textContent = meta.status === "completed" ? fmtDur(meta.duration_sec) : meta.status === "missed" ? t("callMissed") : t("callDeclined");
    tw.append(tt, sb); box.append(ic, tw);
    if (state.activePhone && state.activePhone !== state.user.phone) {
      const rd = document.createElement("button");
      rd.type = "button"; rd.className = "call-bubble-redial"; rd.innerHTML = ic.innerHTML;
      rd.addEventListener("click", () => startCall(state.activePhone, isVideo ? "video" : "audio"));
      box.appendChild(rd);
    }
    return box;
  }

  function renderVoicePlayer(msg) {
    const wrap = document.createElement("div"); wrap.className = "voice-player";
    const playBtn = document.createElement("button"); playBtn.type = "button"; playBtn.className = "vp-play";
    const playSVG = `<svg viewBox="0 0 24 24" width="16" height="16" fill="currentColor"><path d="M8 5v14l11-7z"/></svg>`;
    const pauseSVG = `<svg viewBox="0 0 24 24" width="16" height="16" fill="currentColor"><path d="M6 5h4v14H6zM14 5h4v14h-4z"/></svg>`;
    playBtn.innerHTML = playSVG;
    const body = document.createElement("div"); body.className = "vp-body";
    const barsEl = document.createElement("div"); barsEl.className = "vp-bars";
    const barNodes = [];
    const seedNum = String(msg.id).split("").reduce((a, c) => a + c.charCodeAt(0), 0);
    for (let i = 0; i < 24; i++) {
      const b = document.createElement("div"); b.className = "vp-bar";
      b.style.height = `${28 + (((seedNum * 13 + i * 17) % 68))}%`;
      barsEl.appendChild(b); barNodes.push(b);
    }
    const row = document.createElement("div"); row.className = "vp-row";
    const durEl = document.createElement("span"); durEl.textContent = fmtDur(msg.media_meta?.duration_sec || 0);
    const spBtn = document.createElement("button"); spBtn.type = "button"; spBtn.className = "vp-speed"; spBtn.textContent = "1x";
    row.append(durEl, spBtn); body.append(barsEl, row); wrap.append(playBtn, body);

    const audio = new Audio(msg.media_url);
    const speeds = [1, 1.5, 2]; let sIdx = 0;
    audio.addEventListener("loadedmetadata", () => { if (Number.isFinite(audio.duration) && audio.duration > 0) durEl.textContent = fmtDur(audio.duration); });
    audio.addEventListener("timeupdate", () => {
      const idx = Math.floor((audio.duration ? audio.currentTime / audio.duration : 0) * 24);
      barNodes.forEach((b, i) => b.classList.toggle("active", i <= idx));
      durEl.textContent = fmtDur(audio.currentTime);
    });
    audio.addEventListener("ended", () => { playBtn.innerHTML = playSVG; barNodes.forEach((b) => b.classList.remove("active")); durEl.textContent = fmtDur(msg.media_meta?.duration_sec || 0); });
    audio.addEventListener("pause", () => { playBtn.innerHTML = playSVG; });
    playBtn.addEventListener("click", () => {
      if (audio.paused) { if (state.activeAudio && state.activeAudio !== audio) state.activeAudio.pause(); state.activeAudio = audio; audio.playbackRate = speeds[sIdx]; audio.play().then(() => playBtn.innerHTML = pauseSVG).catch(() => {}); }
      else audio.pause();
    });
    barsEl.addEventListener("click", (e) => { if (!audio.duration) return; const r = barsEl.getBoundingClientRect(); audio.currentTime = Math.max(0, Math.min(1, (e.clientX - r.left) / r.width)) * audio.duration; });
    spBtn.addEventListener("click", () => { sIdx = (sIdx + 1) % speeds.length; audio.playbackRate = speeds[sIdx]; spBtn.textContent = `${speeds[sIdx]}x`; });
    return wrap;
  }

  function scrollToBottom() { const l = $("messages-list"); l.scrollTop = l.scrollHeight; }
  function scrollToBottomIfNear(inc) {
    const l = $("messages-list");
    if (!inc || l.scrollHeight - l.scrollTop - l.clientHeight < 180) scrollToBottom();
    else $("scroll-bottom-btn").classList.remove("hidden");
  }
  function jumpToMsg(id) {
    const el = $("messages-list").querySelector(`[data-msg-id="${id}"]`);
    if (!el) return;
    el.scrollIntoView({ behavior: "smooth", block: "center" });
    el.classList.add("highlight"); setTimeout(() => el.classList.remove("highlight"), 1500);
  }

  // ==================== SEND / EDIT / DELETE / REACT ====================
  function syncMicSend() {
    const has = $("message-input").value.trim().length > 0;
    $("mic-icon").classList.toggle("hidden", has);
    $("send-icon").classList.toggle("hidden", !has);
  }
  function autoResize() {
    const ta = $("message-input"); ta.style.height = "auto"; ta.style.height = Math.min(120, ta.scrollHeight) + "px";
  }
  function updateComposerStrip() {
    const s = $("composer-strip");
    if (state.editingMsg) { s.classList.remove("hidden"); $("strip-title").textContent = t("editingMsg"); $("strip-body").textContent = state.editingMsg.body; }
    else if (state.replyTo) { s.classList.remove("hidden"); $("strip-title").textContent = state.replyTo.from === state.user.phone ? t("you") : (state.contacts[state.replyTo.from]?.name || state.replyTo.from); $("strip-body").textContent = previewForMsg(state.replyTo); }
    else s.classList.add("hidden");
  }

  function dispatchMsg(msgType, body, mediaUrl = "", mediaMeta = {}) {
    const phone = state.activePhone;
    if (!phone) return;
    const isSelf = phone === state.user.phone;
    const msg = {
      id: `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
      from: state.user.phone,
      to: phone,
      msg_type: msgType,
      body,
      media_url: mediaUrl,
      media_meta: mediaMeta,
      reply_to: state.replyTo ? { id: state.replyTo.id, from: state.replyTo.from, preview: previewForMsg(state.replyTo) } : null,
      reactions: [],
      status: isSelf ? "read" : "pending",
      created_at: Date.now(),
      edited_at: null,
      deleted_for_all: false,
    };
    state.replyTo = null;
    updateComposerStrip();
    if (!state.messages[phone]) state.messages[phone] = [];
    state.messages[phone].push(msg);

    if (!isSelf) {
      if (sendRaw(phone, { type: "msg", message: msg })) {
        msg.status = "sent";
      } else {
        connectToPeer(phone);
      }
    }
    playSent();
    saveAll();
    renderChatList();
    renderMessages();
    scrollToBottom();
  }

  function sendText() {
    const ta = $("message-input");
    const body = ta.value.trim();
    if (!body || !state.activePhone) return;
    if (state.editingMsg) {
      const target = state.editingMsg;
      state.editingMsg = null;
      ta.value = ""; autoResize(); syncMicSend(); updateComposerStrip();
      target.body = body; target.edited_at = Date.now();
      sendRaw(state.activePhone, { type: "msg:edit", id: target.id, body, edited_at: target.edited_at });
      saveAll(); renderMessages(); return;
    }
    ta.value = ""; autoResize(); syncMicSend(); stopTyping();
    dispatchMsg("text", body);
  }

  function emitTyping() {
    if (!state.activePhone || state.activePhone === state.user.phone) return;
    if (!state.typingSent) { state.typingSent = true; sendRaw(state.activePhone, { type: "typing", is_typing: true }); }
    clearTimeout(state.typingStopTimer);
    state.typingStopTimer = setTimeout(stopTyping, 2200);
  }
  function stopTyping() {
    if (state.typingSent && state.activePhone) sendRaw(state.activePhone, { type: "typing", is_typing: false });
    state.typingSent = false; clearTimeout(state.typingStopTimer);
  }

  function reactMsg(msgId, emoji) {
    const m = (state.messages[state.activePhone] || []).find((x) => x.id === msgId);
    if (!m) return;
    m.reactions = Array.isArray(m.reactions) ? m.reactions : [];
    const idx = m.reactions.findIndex((r) => r.user === state.user.phone);
    if (idx >= 0 && m.reactions[idx].emoji === emoji) m.reactions.splice(idx, 1);
    else if (idx >= 0) m.reactions[idx].emoji = emoji;
    else m.reactions.push({ user: state.user.phone, emoji });
    if (state.activePhone !== state.user.phone) sendRaw(state.activePhone, { type: "msg:react", id: msgId, emoji });
    saveAll(); renderMessages();
  }

  function openMsgMenu(msg, rect) {
    const menu = $("msg-menu"), reacts = $("msg-menu-reacts"), actions = $("msg-menu-actions");
    reacts.innerHTML = ""; actions.innerHTML = "";
    QUICK_EMOJIS.forEach((em) => {
      const b = document.createElement("button"); b.type = "button"; b.className = "react-pick"; b.textContent = em;
      b.addEventListener("click", () => { reactMsg(msg.id, em); menu.classList.add("hidden"); });
      reacts.appendChild(b);
    });
    const add = (label, cls, fn) => {
      const b = document.createElement("button"); b.type = "button"; b.className = cls; b.textContent = label;
      b.addEventListener("click", () => { menu.classList.add("hidden"); fn(); });
      actions.appendChild(b);
    };
    add(`↩️ ${t("reply")}`, "", () => { state.editingMsg = null; state.replyTo = msg; updateComposerStrip(); $("message-input").focus(); });
    if (msg.body) add(`📋 ${t("copy")}`, "", () => copyText(msg.body));
    if (msg.from === state.user.phone) {
      if (msg.msg_type === "text") add(`✏️ ${t("edit")}`, "", () => {
        state.replyTo = null; state.editingMsg = msg; $("message-input").value = msg.body;
        autoResize(); syncMicSend(); updateComposerStrip(); $("message-input").focus();
      });
      add(`🗑️ ${t("deleteAll")}`, "danger", () => {
        msg.deleted_for_all = true; msg.body = ""; msg.media_url = "";
        if (state.activePhone !== state.user.phone) sendRaw(state.activePhone, { type: "msg:delete", id: msg.id });
        saveAll(); renderChatList(); renderMessages();
      });
    }
    menu.classList.remove("hidden");
    menu.style.left = `${Math.min(window.innerWidth - 232, Math.max(12, (rect.left || 40) - 110))}px`;
    menu.style.top = `${Math.min(window.innerHeight - 220, Math.max(12, (rect.bottom || 80) + 6))}px`;
  }

  // ==================== PHOTOS & VOICE NOTES ====================
  function compressImage(file, maxDim = 960, quality = 0.78) {
    return new Promise((resolve, reject) => {
      const img = new Image();
      const url = URL.createObjectURL(file);
      img.onload = () => {
        URL.revokeObjectURL(url);
        let { width, height } = img;
        if (width > maxDim || height > maxDim) {
          const s = maxDim / Math.max(width, height);
          width = Math.round(width * s); height = Math.round(height * s);
        }
        const c = document.createElement("canvas"); c.width = width; c.height = height;
        c.getContext("2d").drawImage(img, 0, 0, width, height);
        resolve(c.toDataURL("image/jpeg", quality));
      };
      img.onerror = reject;
      img.src = url;
    });
  }

  function openPhotoPreview(file) {
    if (!state.activePhone || !file?.type.startsWith("image/")) return;
    state.pendingPhotoFile = file;
    $("photo-preview-img").src = URL.createObjectURL(file);
    $("photo-caption-input").value = "";
    openModal("modal-photo-preview");
  }

  async function submitPhoto(e) {
    e.preventDefault();
    if (!state.pendingPhotoFile) return;
    try {
      const dataUrl = await compressImage(state.pendingPhotoFile);
      dispatchMsg("image", $("photo-caption-input").value.trim(), dataUrl, {});
      closeModal("modal-photo-preview");
      state.pendingPhotoFile = null;
    } catch { showToast("Could not read image"); }
  }

  function pickRecMime() {
    for (const c of ["audio/webm;codecs=opus", "audio/webm", "audio/ogg;codecs=opus", "audio/mp4"]) {
      if (window.MediaRecorder?.isTypeSupported?.(c)) return c;
    }
    return "";
  }
  async function startRec() {
    if (!state.activePhone || !navigator.mediaDevices?.getUserMedia) { showToast(t("errorMic")); return; }
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      state.recStream = stream; state.recChunks = []; state.recMime = pickRecMime();
      const rec = state.recMime ? new MediaRecorder(stream, { mimeType: state.recMime }) : new MediaRecorder(stream);
      state.recorder = rec;
      rec.ondataavailable = (ev) => { if (ev.data?.size > 0) state.recChunks.push(ev.data); };
      rec.start();
      state.recStartedAt = Date.now();
      $("composer-normal").classList.add("hidden");
      $("composer-recording").classList.remove("hidden");
      $("rec-timer").textContent = "0:00";
      state.recTimerInterval = setInterval(() => $("rec-timer").textContent = fmtDur((Date.now() - state.recStartedAt) / 1000), 250);
    } catch { showToast(t("errorMic")); }
  }
  function cleanupRec() {
    clearInterval(state.recTimerInterval);
    state.recStream?.getTracks().forEach((tr) => tr.stop());
    state.recStream = null; state.recorder = null;
    $("composer-recording").classList.add("hidden"); $("composer-normal").classList.remove("hidden");
  }
  function sendRec() {
    const rec = state.recorder; if (!rec) return;
    const dur = Math.max(1, Math.round((Date.now() - state.recStartedAt) / 1000));
    rec.onstop = () => {
      const blob = new Blob(state.recChunks, { type: rec.mimeType || state.recMime || "audio/webm" });
      cleanupRec();
      if (blob.size < 200) return;
      const fr = new FileReader();
      fr.onload = () => dispatchMsg("voice", "", fr.result, { duration_sec: dur });
      fr.readAsDataURL(blob);
    };
    rec.stop();
  }

  // ==================== NEW CHAT LOOKUP ====================
  function onLookupSubmit(e) {
    e.preventDefault();
    const errEl = $("lookup-error"), resEl = $("lookup-result");
    errEl.classList.add("hidden"); resEl.classList.add("hidden");
    const phone = normalizePhone($("lookup-phone").value, $("lookup-country").value);
    if (!phone) { errEl.textContent = "Enter a valid phone number"; errEl.classList.remove("hidden"); return; }
    const typedName = $("lookup-name").value.trim();
    const contact = ensureContact(phone, typedName ? { name: typedName, forceName: true } : {});
    saveAll();
    if (phone !== state.user.phone) connectToPeer(phone);

    resEl.innerHTML = "";
    const card = document.createElement("div"); card.className = "lookup-user-card";
    card.appendChild(avatarNode(contact, "lg", true));
    const inf = document.createElement("div");
    const nm = document.createElement("div"); nm.style.fontWeight = "700"; nm.textContent = phone === state.user.phone ? t("savedMessages") : contact.name;
    const ph = document.createElement("div"); ph.className = "muted-text"; ph.textContent = phone;
    inf.append(nm, ph); card.appendChild(inf);

    const acts = document.createElement("div"); acts.className = "lookup-actions";
    const msgBtn = document.createElement("button"); msgBtn.className = "primary-btn"; msgBtn.textContent = `💬 ${t("chatNow")}`;
    msgBtn.addEventListener("click", () => { closeModal("modal-new-chat"); openChat(phone); });
    acts.appendChild(msgBtn);

    if (phone !== state.user.phone) {
      const vc = document.createElement("button"); vc.className = "secondary-btn"; vc.textContent = `📞 ${t("voiceCall")}`;
      vc.addEventListener("click", () => { closeModal("modal-new-chat"); startCall(phone, "audio"); });
      const vid = document.createElement("button"); vid.className = "secondary-btn"; vid.textContent = `📹 ${t("videoCall")}`;
      vid.addEventListener("click", () => { closeModal("modal-new-chat"); startCall(phone, "video"); });
      const wa = document.createElement("a"); wa.className = "secondary-btn"; wa.target = "_blank"; wa.rel = "noopener noreferrer";
      wa.href = `https://wa.me/${phone.replace(/\D/g, "")}?text=${encodeURIComponent(inviteText())}`;
      wa.textContent = t("inviteWhatsApp");
      acts.append(vc, vid, wa);
    }
    resEl.append(card, acts);
    resEl.classList.remove("hidden");
  }

  // ==================== WEBRTC VOICE & VIDEO CALLS ====================
  function logCall(phone, callType, direction, status, durationSec) {
    const c = ensureContact(phone);
    state.calls.unshift({ id: `${Date.now()}`, phone, name: c.name, call_type: callType, direction, status, duration_sec: durationSec, created_at: Date.now() });
    state.calls = state.calls.slice(0, 60);
    if (!state.messages[phone]) state.messages[phone] = [];
    state.messages[phone].push({
      id: `call-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
      from: direction === "outgoing" ? state.user.phone : phone,
      to: direction === "outgoing" ? phone : state.user.phone,
      msg_type: "call", body: "", media_url: "",
      media_meta: { call_type: callType, status, duration_sec: durationSec },
      reactions: [], status: "read", created_at: Date.now(), deleted_for_all: false,
    });
    saveAll(); renderCallsList(); renderChatList();
    if (state.activePhone === phone) renderMessages();
  }

  function renderCallsList() {
    const list = $("call-list"); list.innerHTML = "";
    if (!state.calls.length) {
      const e = document.createElement("div"); e.className = "empty-state";
      e.innerHTML = `<div class="empty-state-icon">📞</div><h3>${esc(t("noCallsTitle"))}</h3><p>${esc(t("noCallsDesc"))}</p>`;
      list.appendChild(e); return;
    }
    state.calls.forEach((c) => {
      const contact = state.contacts[c.phone] || { name: c.name || c.phone, phone: c.phone, avatar_color: pickColor(c.phone) };
      const row = document.createElement("div"); row.className = "call-row";
      row.appendChild(avatarNode(contact, "lg", true));
      const meta = document.createElement("div"); meta.className = "call-row-meta";
      const nm = document.createElement("div"); nm.className = "call-row-name" + ((c.status === "missed" || c.status === "declined") ? " missed" : ""); nm.textContent = contact.name;
      const sb = document.createElement("div"); sb.className = "call-row-sub";
      sb.textContent = `${c.direction === "outgoing" ? "↗" : "↙"} ${c.status === "completed" ? fmtDur(c.duration_sec) : c.status === "missed" ? t("callMissed") : t("callDeclined")} · ${fmtListTime(c.created_at)}`;
      meta.append(nm, sb); row.appendChild(meta);
      const cb = document.createElement("button"); cb.className = "icon-btn"; cb.style.color = "var(--accent)";
      cb.innerHTML = c.call_type === "video"
        ? `<svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="2"><polygon points="23 7 16 12 23 17 23 7"/><rect x="1" y="5" width="15" height="14" rx="2"/></svg>`
        : `<svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="2"><path d="M22 16.92v3a2 2 0 0 1-2.18 2 19.79 19.79 0 0 1-8.63-3.07 19.5 19.5 0 0 1-6-6 19.79 19.79 0 0 1-3.07-8.67A2 2 0 0 1 4.11 2h3a2 2 0 0 1 2 1.72 12.84 12.84 0 0 0 .7 2.81 2 2 0 0 1-.45 2.11L8.09 9.91a16 16 0 0 0 6 6l1.27-1.27a2 2 0 0 1 2.11-.45 12.84 12.84 0 0 0 2.81.7A2 2 0 0 1 22 16.92z"/></svg>`;
      cb.addEventListener("click", () => startCall(c.phone, c.call_type));
      row.appendChild(cb); list.appendChild(row);
    });
  }

  function showCallOverlay(peerObj, callType, statusText, mode) {
    const ov = $("call-overlay");
    ov.classList.remove("hidden", "video-active");
    renderAvatar($("call-avatar"), peerObj);
    $("call-peer-name").textContent = peerObj.name;
    $("call-peer-phone").textContent = peerObj.phone;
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

  function unlockRemoteAudio() {
    const a = $("remote-audio");
    const v = $("remote-video");
    if (a) { a.muted = false; a.volume = 1.0; a.play().catch(() => {}); }
    if (v) { v.muted = false; v.volume = 1.0; v.play().catch(() => {}); }
  }

  function getCallMedia(callType) {
    return navigator.mediaDevices.getUserMedia({
      audio: {
        echoCancellation: true,
        noiseSuppression: true,
        autoGainControl: true,
      },
      video: callType === "video" ? { facingMode: "user" } : false,
    });
  }

  function logCallOnce(callObj, status, durationSec) {
    if (!callObj || callObj.logged) return;
    callObj.logged = true;
    logCall(callObj.peerPhone, callObj.type, callObj.direction, status, durationSec);
  }

  function bindMediaCallStream(mediaCall) {
    if (mediaCall.peerConnection) {
      mediaCall.peerConnection.addEventListener("iceconnectionstatechange", () => {
        if (!state.call || state.call.mediaCall !== mediaCall) return;
        const st = mediaCall.peerConnection.iceConnectionState;
        if (st === "connected" || st === "completed") {
          $("call-status-text").textContent = fmtDur((Date.now() - (state.call.startedAt || Date.now())) / 1000);
        } else if (st === "failed" || st === "disconnected") {
          $("call-status-text").textContent = state.lang === "si"
            ? "Network එකෙන් audio block වුණා (TURN relay ඕනේ)"
            : "Network blocked direct audio (needs TURN relay)";
        }
      });
    }
    mediaCall.on("stream", (remoteStream) => {
      if (!state.call || state.call.mediaCall !== mediaCall) return;
      stopRing();
      state.call.state = "active";
      state.call.startedAt = state.call.startedAt || Date.now();
      $("call-avatar-wrap").classList.remove("ringing");
      $("call-incoming-actions").classList.add("hidden");
      $("call-active-actions").classList.remove("hidden");
      const audioEl = $("remote-audio");
      const videoEl = $("remote-video");
      if (state.call.type === "video") {
        videoEl.srcObject = remoteStream;
        videoEl.muted = false;
        videoEl.volume = 1.0;
        videoEl.play().catch(() => {});
        $("call-overlay").classList.add("video-active");
      } else {
        audioEl.srcObject = remoteStream;
        audioEl.muted = false;
        audioEl.volume = 1.0;
        audioEl.play().catch(() => {
          showToast(state.lang === "si" ? "Audio play වෙන්න screen එක tap කරන්න!" : "Tap screen to enable call audio", 4000);
          document.addEventListener("click", () => audioEl.play().catch(() => {}), { once: true });
        });
      }
      clearInterval(state.call.timerInt);
      $("call-status-text").textContent = "0:00";
      state.call.timerInt = setInterval(() => {
        if (state.call) $("call-status-text").textContent = fmtDur((Date.now() - state.call.startedAt) / 1000);
      }, 500);
    });
    mediaCall.on("error", () => {
      if (state.call && state.call.mediaCall === mediaCall) {
        logCallOnce(state.call, "missed", 0);
        endCallUIWithStatus(t("callEnded"));
      }
    });
    mediaCall.on("close", () => {
      if (state.call && state.call.mediaCall === mediaCall) {
        const dur = state.call.startedAt ? Math.floor((Date.now() - state.call.startedAt) / 1000) : 0;
        logCallOnce(state.call, state.call.state === "active" ? "completed" : "missed", dur);
        endCallUIWithStatus(t("callEnded"));
      }
    });
  }

  async function startCall(phone, callType = "audio") {
    if (state.call || !state.peerReady) { if (!state.peerReady) showToast("Connecting..."); return; }
    if (!navigator.mediaDevices?.getUserMedia) { showToast(callType === "video" ? t("errorCam") : t("errorMic")); return; }
    unlockRemoteAudio();
    const peerObj = ensureContact(phone);
    const callId = `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
    state.call = { id: callId, peerPhone: phone, peerObj, type: callType, direction: "outgoing", state: "calling", mediaCall: null, localStream: null, timerInt: null, startedAt: 0, facingMode: "user", muted: false, camOff: false };
    showCallOverlay(peerObj, callType, t("callCalling"), "outgoing");
    try {
      const stream = await getCallMedia(callType);
      if (!state.call || state.call.id !== callId) { stream.getTracks().forEach((tr) => tr.stop()); return; }
      state.call.localStream = stream;
      if (callType === "video") $("local-video").srcObject = stream;
      const mc = state.peer.call(phoneToPeerId(phone), stream, { metadata: { call_id: callId, call_type: callType, from: publicMe() } });
      state.call.mediaCall = mc;
      bindMediaCallStream(mc);
      startRing("ringback");
    } catch {
      showToast(callType === "video" ? t("errorCam") : t("errorMic"));
      cleanupCallUI();
    }
  }

  function handleIncomingCall(mediaCall) {
    const phone = peerIdToPhone(mediaCall.peer);
    if (!phone || state.call) { try { mediaCall.close(); } catch {} return; }
    const md = mediaCall.metadata || {};
    const callType = md.call_type === "video" ? "video" : "audio";
    const peerObj = ensureContact(phone, md.from || {});
    state.call = { id: md.call_id || `${Date.now()}`, peerPhone: phone, peerObj, type: callType, direction: "incoming", state: "ringing", mediaCall, localStream: null, timerInt: null, startedAt: 0, facingMode: "user", muted: false, camOff: false };
    showCallOverlay(peerObj, callType, callType === "video" ? t("callIncomingVideo") : t("callIncomingAudio"), "incoming");
    startRing("incoming");
  }

  async function acceptIncomingCall() {
    const c = state.call; if (!c?.mediaCall) return;
    stopRing();
    unlockRemoteAudio();
    $("call-status-text").textContent = t("callConnecting");
    $("call-incoming-actions").classList.add("hidden");
    $("call-active-actions").classList.remove("hidden");
    try {
      const stream = await getCallMedia(c.type);
      c.localStream = stream;
      if (c.type === "video") $("local-video").srcObject = stream;
      bindMediaCallStream(c.mediaCall);
      c.mediaCall.answer(stream);
    } catch {
      showToast(c.type === "video" ? t("errorCam") : t("errorMic"));
      declineCall();
    }
  }

  function declineCall() {
    if (!state.call) return;
    sendRaw(state.call.peerPhone, { type: "call:decline", call_id: state.call.id });
    logCallOnce(state.call, "declined", 0);
    try { state.call.mediaCall?.close(); } catch {}
    cleanupCallUI();
  }

  function endActiveCall() {
    if (!state.call) return;
    const c = state.call;
    const dur = c.startedAt ? Math.floor((Date.now() - c.startedAt) / 1000) : 0;
    const st = c.state === "active" ? "completed" : "missed";
    sendRaw(c.peerPhone, { type: "call:end", call_id: c.id });
    logCallOnce(c, st, dur);
    try { c.mediaCall?.close(); } catch {}
    cleanupCallUI();
  }

  function endCallUIWithStatus(label) {
    stopRing();
    $("call-status-text").textContent = label;
    $("call-avatar-wrap").classList.remove("ringing");
    setTimeout(cleanupCallUI, 1000);
  }

  function cleanupCallUI() {
    stopRing();
    if (state.call) {
      clearInterval(state.call.timerInt);
      state.call.localStream?.getTracks().forEach((tr) => tr.stop());
      state.call = null;
    }
    $("remote-video").srcObject = null; $("remote-audio").srcObject = null; $("local-video").srcObject = null;
    $("call-overlay").classList.add("hidden"); $("call-overlay").classList.remove("video-active");
  }

  function openInfoModal() {
    if (!state.activePhone) return;
    const c = state.contacts[state.activePhone];
    if (!c) return;
    const isSelf = c.phone === state.user.phone;
    $("info-modal-title").textContent = isSelf ? t("savedMessages") : c.name;
    const body = $("info-modal-body"); body.innerHTML = "";
    const top = document.createElement("div"); top.style.textAlign = "center"; top.style.padding = "10px 0 18px";
    const av = avatarNode(c, "xl", !isSelf); av.style.margin = "0 auto 10px";
    const ph = document.createElement("div"); ph.style.fontWeight = "700"; ph.textContent = c.phone;
    const ab = document.createElement("div"); ab.className = "muted-text mt-4"; ab.textContent = c.about || "";
    top.append(av, ph, ab); body.appendChild(top);
    if (!isSelf) {
      const acts = document.createElement("div"); acts.className = "lookup-actions";
      const vc = document.createElement("button"); vc.className = "primary-btn"; vc.textContent = `📞 ${t("voiceCall")}`;
      vc.addEventListener("click", () => { closeModal("modal-info"); startCall(c.phone, "audio"); });
      const vid = document.createElement("button"); vid.className = "secondary-btn"; vid.textContent = `📹 ${t("videoCall")}`;
      vid.addEventListener("click", () => { closeModal("modal-info"); startCall(c.phone, "video"); });
      const wa = document.createElement("a"); wa.className = "secondary-btn"; wa.target = "_blank"; wa.rel = "noopener noreferrer";
      wa.href = `https://wa.me/${c.phone.replace(/\D/g, "")}?text=${encodeURIComponent(inviteText())}`;
      wa.textContent = t("inviteWhatsApp");
      acts.append(vc, vid, wa); body.appendChild(acts);
    }
    openModal("modal-info");
  }

  // ==================== EVENTS ====================
  function bindEvents() {
    $("auth-lang-toggle").addEventListener("click", () => applyLang(state.lang === "si" ? "en" : "si"));
    $("header-lang-btn").addEventListener("click", () => applyLang(state.lang === "si" ? "en" : "si"));
    $("header-theme-btn").addEventListener("click", () => applyTheme(state.theme === "dark" ? "light" : "dark"));
    document.querySelectorAll("[data-set-lang]").forEach((b) => b.addEventListener("click", () => applyLang(b.dataset.setLang)));
    document.querySelectorAll("[data-set-theme]").forEach((b) => b.addEventListener("click", () => applyTheme(b.dataset.setTheme)));
    $("auth-form").addEventListener("submit", onAuthSubmit);

    document.querySelectorAll(".side-tab").forEach((b) => b.addEventListener("click", () => {
      state.sideTab = b.dataset.sideTab;
      document.querySelectorAll(".side-tab").forEach((x) => x.classList.toggle("active", x === b));
      $("chat-list").classList.toggle("hidden", state.sideTab !== "chats");
      $("call-list").classList.toggle("hidden", state.sideTab !== "calls");
    }));
    $("sidebar-search-input").addEventListener("input", (e) => { state.searchQuery = e.target.value; renderChatList(); });

    const openNC = () => { $("lookup-error").classList.add("hidden"); $("lookup-result").classList.add("hidden"); $("lookup-form").reset(); openModal("modal-new-chat"); setTimeout(() => $("lookup-phone").focus(), 60); };
    $("new-chat-btn").addEventListener("click", openNC);
    $("fab-new-chat").addEventListener("click", openNC);
    $("welcome-start-btn").addEventListener("click", openNC);
    $("open-settings-btn").addEventListener("click", () => { renderMeHeader(); openModal("modal-settings"); });
    document.querySelectorAll(".modal-close").forEach((b) => b.addEventListener("click", () => closeModal(b.dataset.close)));
    document.querySelectorAll(".modal-backdrop").forEach((bd) => bd.addEventListener("click", (e) => { if (e.target === bd) bd.classList.add("hidden"); }));

    $("lookup-form").addEventListener("submit", onLookupSubmit);
    $("chat-header-info").addEventListener("click", openInfoModal);
    $("welcome-invite-btn").addEventListener("click", () => copyText(inviteText()));
    $("settings-invite-btn").addEventListener("click", () => copyText(inviteText()));

    $("settings-form").addEventListener("submit", (e) => {
      e.preventDefault();
      state.user.name = $("settings-name").value.trim() || state.user.name;
      state.user.about = $("settings-about").value.trim();
      saveAll(); renderMeHeader(); showToast(t("savedToast"));
      Object.keys(state.conns).forEach((ph) => sendRaw(ph, { type: "hello", user: publicMe() }));
    });
    $("change-avatar-btn").addEventListener("click", () => $("avatar-file-input").click());
    $("avatar-file-input").addEventListener("change", async (e) => {
      const f = e.target.files?.[0]; if (!f) return;
      try {
        state.user.avatar_url = await compressImage(f, 256, 0.8);
        saveAll(); renderMeHeader(); showToast(t("savedToast"));
        Object.keys(state.conns).forEach((ph) => sendRaw(ph, { type: "hello", user: publicMe() }));
      } catch {}
      e.target.value = "";
    });
    $("sound-toggle").addEventListener("change", (e) => { state.sound = e.target.checked; localStorage.setItem("katha_sound", state.sound ? "1" : "0"); });
    $("logout-btn").addEventListener("click", doLogout);

    $("mobile-back-btn").addEventListener("click", () => { $("app-shell").classList.remove("chat-open"); state.activePhone = null; renderChatList(); });
    $("chat-audio-call-btn").addEventListener("click", () => state.activePhone && startCall(state.activePhone, "audio"));
    $("chat-video-call-btn").addEventListener("click", () => state.activePhone && startCall(state.activePhone, "video"));
    $("chat-search-btn").addEventListener("click", () => {
      $("in-chat-search").classList.toggle("hidden");
      if (!$("in-chat-search").classList.contains("hidden")) $("in-chat-search-input").focus();
      else { state.inChatQuery = ""; renderMessages(); }
    });
    $("in-chat-search-input").addEventListener("input", (e) => { state.inChatQuery = e.target.value; renderMessages(); });
    $("in-chat-search-close").addEventListener("click", () => { $("in-chat-search").classList.add("hidden"); $("in-chat-search-input").value = ""; state.inChatQuery = ""; renderMessages(); });

    $("messages-list").addEventListener("scroll", () => {
      const l = $("messages-list");
      $("scroll-bottom-btn").classList.toggle("hidden", l.scrollHeight - l.scrollTop - l.clientHeight < 220);
    });
    $("scroll-bottom-btn").addEventListener("click", () => { scrollToBottom(); $("scroll-bottom-btn").classList.add("hidden"); });

    const mi = $("message-input");
    mi.addEventListener("input", () => { autoResize(); syncMicSend(); emitTyping(); });
    mi.addEventListener("keydown", (e) => { if (e.key === "Enter" && !e.shiftKey && window.innerWidth >= 768) { e.preventDefault(); sendText(); } });
    mi.addEventListener("paste", (e) => {
      for (const it of (e.clipboardData?.items || [])) {
        if (it.type.startsWith("image/")) { const f = it.getAsFile(); if (f) { e.preventDefault(); openPhotoPreview(f); break; } }
      }
    });
    $("mic-send-btn").addEventListener("click", () => mi.value.trim() ? sendText() : startRec());
    $("rec-cancel-btn").addEventListener("click", () => { if (state.recorder?.state !== "inactive") { state.recorder.onstop = null; state.recorder.stop(); } cleanupRec(); });
    $("rec-send-btn").addEventListener("click", sendRec);
    $("strip-close-btn").addEventListener("click", () => { state.replyTo = null; state.editingMsg = null; updateComposerStrip(); });

    $("attach-btn").addEventListener("click", () => $("photo-input").click());
    $("photo-input").addEventListener("change", (e) => { const f = e.target.files?.[0]; if (f) openPhotoPreview(f); e.target.value = ""; });
    $("photo-send-form").addEventListener("submit", submitPhoto);
    $("messages-wrap").addEventListener("dragover", (e) => e.preventDefault());
    $("messages-wrap").addEventListener("drop", (e) => { e.preventDefault(); const f = e.dataTransfer?.files?.[0]; if (f?.type.startsWith("image/")) openPhotoPreview(f); });

    $("lightbox-close").addEventListener("click", () => $("lightbox").classList.add("hidden"));
    $("lightbox").addEventListener("click", (e) => { if (e.target === $("lightbox")) $("lightbox").classList.add("hidden"); });

    const dr = $("emoji-drawer");
    DRAWER_EMOJIS.forEach((em) => {
      const b = document.createElement("button"); b.type = "button"; b.className = "emoji-btn"; b.textContent = em;
      b.addEventListener("click", () => { mi.value += em; autoResize(); syncMicSend(); mi.focus(); });
      dr.appendChild(b);
    });
    $("emoji-btn").addEventListener("click", () => dr.classList.toggle("hidden"));

    document.addEventListener("click", (e) => { if (!$("msg-menu").contains(e.target) && !e.target.closest(".bubble-chevron")) $("msg-menu").classList.add("hidden"); });
    document.addEventListener("visibilitychange", () => { if (!document.hidden && state.activePhone) sendReadReceipt(state.activePhone); });

    $("call-accept-btn").addEventListener("click", acceptIncomingCall);
    $("call-decline-btn").addEventListener("click", declineCall);
    $("call-end-btn").addEventListener("click", endActiveCall);
    $("call-mute-btn").addEventListener("click", () => {
      if (!state.call?.localStream) return;
      state.call.muted = !state.call.muted;
      state.call.localStream.getAudioTracks().forEach((tr) => tr.enabled = !state.call.muted);
      $("call-mute-btn").classList.toggle("off", state.call.muted);
    });
    $("call-cam-btn").addEventListener("click", () => {
      if (!state.call?.localStream) return;
      state.call.camOff = !state.call.camOff;
      state.call.localStream.getVideoTracks().forEach((tr) => tr.enabled = !state.call.camOff);
      $("call-cam-btn").classList.toggle("off", state.call.camOff);
    });
    $("call-flip-btn").addEventListener("click", async () => {
      if (!state.call?.mediaCall?.peerConnection || state.call.type !== "video") return;
      const next = state.call.facingMode === "user" ? "environment" : "user";
      try {
        const s = await navigator.mediaDevices.getUserMedia({ video: { facingMode: next } });
        const nt = s.getVideoTracks()[0];
        const sender = state.call.mediaCall.peerConnection.getSenders().find((x) => x.track?.kind === "video");
        if (sender) await sender.replaceTrack(nt);
        const ot = state.call.localStream.getVideoTracks()[0];
        if (ot) { ot.stop(); state.call.localStream.removeTrack(ot); }
        state.call.localStream.addTrack(nt); $("local-video").srcObject = state.call.localStream; state.call.facingMode = next;
      } catch {}
    });

    window.addEventListener("beforeinstallprompt", (e) => {
      e.preventDefault(); state.deferredInstallPrompt = e;
      $("pwa-install-btn").classList.remove("hidden");
      $("welcome-install-btn").classList.remove("hidden");
    });
    const doInstall = async () => {
      if (!state.deferredInstallPrompt) return;
      state.deferredInstallPrompt.prompt();
      await state.deferredInstallPrompt.userChoice;
      state.deferredInstallPrompt = null;
      $("pwa-install-btn").classList.add("hidden");
      $("welcome-install-btn").classList.add("hidden");
    };
    $("pwa-install-btn").addEventListener("click", doInstall);
    $("welcome-install-btn").addEventListener("click", doInstall);
  }

  // ==================== INIT ====================
  async function init() {
    applyTheme(state.theme);
    applyLang(state.lang);
    bindEvents();
    if ("serviceWorker" in navigator) navigator.serviceWorker.register("./sw.js").catch(() => {});
    await openIDB();
    state.user = await idbGet("user", null);
    state.contacts = await idbGet("contacts", {});
    state.messages = await idbGet("messages", {});
    state.calls = await idbGet("calls", []);
    if (state.user) enterApp();
  }
  init();
})();
