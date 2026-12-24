/* Katha · කතා — Cloud Edition (Supabase Auth + Postgres + Realtime + Storage + WebRTC Calls) */
(() => {
  "use strict";

  const SUPABASE_URL = "https://adotrrevgzyqbhslrqph.supabase.co";
  const SUPABASE_KEY = "sb_publishable_hOqGf4RG8Tu0DTHiNmTVcQ_B3J-je4K";
  const STORAGE_BUCKET = "katha-media";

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

  const sb = window.supabase.createClient(SUPABASE_URL, SUPABASE_KEY, {
    auth: { persistSession: true, autoRefreshToken: true, detectSessionInUrl: false },
    realtime: { params: { eventsPerSecond: 20 } }
  });

  // ==================== STATE ====================
  const state = {
    lang: localStorage.getItem("katha_lang") || "si",
    theme: localStorage.getItem("katha_theme") || "dark",
    sound: localStorage.getItem("katha_sound") !== "0",
    authMode: "login",
    me: null,            // profiles row
    profiles: {},        // userId -> profile
    onlineIds: new Set(),
    messagesByPeer: {},  // peerId -> [message rows]
    activePeerId: null,
    sideTab: "chats",
    searchQuery: "",
    inChatQuery: "",
    typingMap: {},       // peerId -> timer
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
    typingSent: false,
    typingStopTimer: null,
    liveChannel: null,
    msgChannel: null,
    sigChannel: null,
    lastSeenInt: null,
    // WebRTC call state
    call: null,          // { id, peerId, peerObj, type, direction, state, pc, localStream, remoteStream, pendingIce, timerInt, startedAt, facingMode, muted, camOff, logged }
  };

  // ==================== HELPERS ====================
  const $ = (id) => document.getElementById(id);
  const t = (key) => (window.KATHA_I18N[state.lang]?.[key]) || (window.KATHA_I18N.en[key] || key);
  const esc = (s) => String(s ?? "").replace(/&/g,"&amp;").replace(/</g,"&lt;").replace(/>/g,"&gt;").replace(/"/g,"&quot;").replace(/'/g,"&#39;");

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
      const d = cleaned.replace(/\D/g, "");
      if (d.length >= 11) res = "+" + d;
      else if (d.startsWith(cc) && d.length >= cc.length + 7) res = "+" + d;
      else res = "+" + cc + d;
    }
    return /^\d{7,15}$/.test(res.slice(1)) ? res : null;
  }

  const phoneToEmail = (phone) => `${String(phone).replace(/\D/g, "")}@katha.local`;
  const pickColor = (seed) => {
    let h = 0; for (let i = 0; i < seed.length; i++) h = (h * 31 + seed.charCodeAt(i)) >>> 0;
    return AVATAR_COLORS[h % AVATAR_COLORS.length];
  };
  function initials(name) {
    const c = String(name || "?").trim();
    if (!c) return "?";
    if (/^\+?\d/.test(c)) return "#";
    const p = c.split(/\s+/);
    return p.length >= 2 ? (p[0][0] + p[1][0]).toUpperCase() : c.slice(0, 2).toUpperCase();
  }

  const fmtTime = (iso) => iso ? new Date(iso).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" }) : "";
  const fmtDur = (sec) => { const s = Math.max(0, Math.floor(sec || 0)); return `${Math.floor(s/60)}:${String(s%60).padStart(2,"0")}`; };
  function fmtDateLabel(iso) {
    const d = new Date(iso), now = new Date();
    const today = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
    const day = new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
    if (day === today) return t("today");
    if (day === today - 86400000) return t("yesterday");
    return d.toLocaleDateString([], { year: "numeric", month: "short", day: "numeric" });
  }
  function fmtListTime(iso) {
    if (!iso) return "";
    const d = new Date(iso), now = new Date();
    const today = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
    const day = new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
    if (day === today) return fmtTime(iso);
    if (day === today - 86400000) return t("yesterday");
    return d.toLocaleDateString([], { month: "short", day: "numeric" });
  }
  function fmtLastSeen(iso) {
    if (!iso) return "";
    return `${t("lastSeen")} ${fmtListTime(iso)} ${fmtTime(iso)}`;
  }

  function renderAvatar(el, p) {
    el.style.background = p?.avatar_color || "#00a884";
    el.innerHTML = "";
    if (p?.avatar_url) {
      const img = document.createElement("img");
      img.src = p.avatar_url; img.alt = p.name || "";
      img.onerror = () => { el.textContent = initials(p.name); };
      el.appendChild(img);
    } else el.textContent = initials(p?.name || "?");
  }

  function avatarNode(p, size = "lg", showOnline = false) {
    const wrap = document.createElement("div"); wrap.className = "avatar-wrap";
    const av = document.createElement("div"); av.className = `avatar ${size}`;
    renderAvatar(av, p); wrap.appendChild(av);
    if (showOnline && p && state.onlineIds.has(p.id) && p.id !== state.me?.id) {
      const dot = document.createElement("span"); dot.className = "online-dot"; wrap.appendChild(dot);
    }
    return wrap;
  }

  function msgStatus(m) {
    if (m.to_id === m.from_id) return "read";
    if (m.read_at) return "read";
    if (m.delivered_at) return "delivered";
    return "sent";
  }

  function tickSVG(status) {
    if (status === "sent") {
      return `<span class="tick" title="Sent"><svg viewBox="0 0 16 15" width="15" height="14" fill="currentColor"><path d="M10.91 3.316l-.478-.372a.365.365 0 0 0-.51.063L4.566 9.879a.32.32 0 0 1-.484.033L1.891 7.769a.366.366 0 0 0-.515.006l-.423.433a.364.364 0 0 0 .006.514l3.258 3.185c.143.14.361.125.484-.033l6.272-8.048a.365.365 0 0 0-.063-.51z"/></svg></span>`;
    }
    const cls = status === "read" ? "tick read" : "tick";
    return `<span class="${cls}"><svg viewBox="0 0 16 15" width="16" height="14" fill="currentColor"><path d="M15.01 3.316l-.478-.372a.365.365 0 0 0-.51.063L8.666 9.879a.32.32 0 0 1-.484.033l-.358-.325a.319.319 0 0 0-.484.032l-.378.483a.418.418 0 0 0 .036.541l1.32 1.266c.143.14.361.125.484-.033l6.272-8.048a.366.366 0 0 0-.064-.512zm-4.1 0l-.478-.372a.365.365 0 0 0-.51.063L4.566 9.879a.32.32 0 0 1-.484.033L1.891 7.769a.366.366 0 0 0-.515.006l-.423.433a.364.364 0 0 0 .006.514l3.258 3.185c.143.14.361.125.484-.033l6.272-8.048a.365.365 0 0 0-.063-.51z"/></svg></span>`;
  }

  function showToast(text, dur = 3000) {
    const el = document.createElement("div"); el.className = "toast"; el.textContent = text;
    $("toast-container").appendChild(el); setTimeout(() => el.remove(), dur);
  }
  async function copyText(text) {
    try { await navigator.clipboard.writeText(text); }
    catch { const ta = document.createElement("textarea"); ta.value = text; document.body.appendChild(ta); ta.select(); document.execCommand("copy"); ta.remove(); }
    showToast(t("copiedToast"));
  }
  const inviteUrl = () => location.href.split("#")[0].split("?")[0];
  const inviteText = () => `Hey! Join me on Katha (කතා) so we can chat & call free: ${inviteUrl()}`;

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
    o.connect(g); g.connect(ctx.destination); o.start(st); o.stop(st + dur + 0.02);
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
    go(); ringInt = setInterval(go, mode === "incoming" ? 2400 : 3200);
  }
  function stopRing() { if (ringInt) { clearInterval(ringInt); ringInt = null; } }

  // ==================== THEME & LANG ====================
  function applyTheme(theme) {
    state.theme = theme === "light" ? "light" : "dark";
    localStorage.setItem("katha_theme", state.theme);
    document.documentElement.setAttribute("data-theme", state.theme);
    document.querySelectorAll("[data-set-theme]").forEach((b) => b.classList.toggle("active", b.dataset.setTheme === state.theme));
    const meta = document.querySelector('meta[name="theme-color"]');
    if (meta) meta.content = state.theme === "dark" ? "#0b141a" : "#008069";
    const ic = $("theme-icon");
    if (ic) ic.innerHTML = state.theme === "dark"
      ? `<circle cx="12" cy="12" r="5"/><path d="M12 1v2M12 21v2M4.22 4.22l1.42 1.42M18.36 18.36l1.42 1.42M1 12h2M21 12h2M4.22 19.78l1.42-1.42M18.36 5.64l1.42-1.42"/>`
      : `<path d="M21 12.79A9 9 0 1 1 11.21 3 7 7 0 0 0 21 12.79z"/>`;
  }
  function applyLang(lang) {
    state.lang = lang === "en" ? "en" : "si";
    localStorage.setItem("katha_lang", state.lang);
    document.documentElement.lang = state.lang;
    document.querySelectorAll("[data-i18n]").forEach((el) => el.textContent = t(el.dataset.i18n));
    document.querySelectorAll("[data-i18n-placeholder]").forEach((el) => el.placeholder = t(el.dataset.i18nPlaceholder));
    $("auth-password").placeholder = state.lang === "si" ? "අවම වශයෙන් අකුරු 6ක්" : "At least 6 characters";
    $("cloud-auth-note").textContent = state.lang === "si"
      ? "☁️ Cloud Realtime — යාළුවා Offline හිටියත් මැසේජ් save වෙලා එයා ආපු ගමන් යනවා!"
      : "☁️ Cloud Realtime — Messages deliver even when your friend is offline!";
    const nextCode = state.lang === "si" ? "EN" : "සිං";
    $("auth-lang-toggle").textContent = nextCode; $("header-lang-btn").textContent = nextCode;
    document.querySelectorAll("[data-set-lang]").forEach((b) => b.classList.toggle("active", b.dataset.setLang === state.lang));
    setAuthMode(state.authMode);
    if (state.me) { renderChatList(); renderActiveHeader(); renderMessages(); renderCallsList(); }
  }
  const openModal = (id) => $(id).classList.remove("hidden");
  const closeModal = (id) => $(id).classList.add("hidden");

  // ==================== AUTH ====================
  function setAuthMode(mode) {
    state.authMode = mode === "register" ? "register" : "login";
    document.querySelectorAll(".auth-tab").forEach((b) => b.classList.toggle("active", b.dataset.authMode === state.authMode));
    const isReg = state.authMode === "register";
    $("auth-name-group").classList.toggle("hidden", !isReg);
    $("auth-name").required = isReg;
    $("auth-submit").textContent = isReg ? t("submitRegister") : t("submitLogin");
    $("auth-error").classList.add("hidden");
  }

  async function onAuthSubmit(e) {
    e.preventDefault();
    const errEl = $("auth-error"); errEl.classList.add("hidden");
    const phone = normalizePhone($("auth-phone").value, $("auth-country").value);
    const password = $("auth-password").value;
    const name = $("auth-name").value.trim();
    if (!phone) { errEl.textContent = "Invalid phone number"; errEl.classList.remove("hidden"); return; }
    if (password.length < 6) { errEl.textContent = state.lang === "si" ? "මුරපදය අවම වශයෙන් අකුරු 6ක් වෙන්න ඕනේ" : "Password must be at least 6 characters"; errEl.classList.remove("hidden"); return; }
    const btn = $("auth-submit"); btn.disabled = true;
    const email = phoneToEmail(phone);
    try {
      if (state.authMode === "register") {
        if (!name) throw new Error(state.lang === "si" ? "ඔයාගේ නම දාන්න" : "Enter your name");
        const { data, error } = await sb.auth.signUp({ email, password, options: { data: { phone, name } } });
        if (error) throw error;
        if (!data.session) {
          throw new Error(state.lang === "si"
            ? "Supabase Authentication → Email → 'Confirm email' OFF කරලා Save කරන්න!"
            : "Please disable 'Confirm email' in Supabase Authentication → Email providers.");
        }
        await ensureMyProfile(data.user.id, phone, name);
      } else {
        const { data, error } = await sb.auth.signInWithPassword({ email, password });
        if (error) throw new Error(state.lang === "si" ? "දුරකථන අංකය හෝ මුරපදය වැරදියි" : "Wrong phone number or password");
        await ensureMyProfile(data.user.id, phone, data.user.user_metadata?.name || phone);
      }
      await enterApp();
    } catch (err) {
      errEl.textContent = err.message || "Error"; errEl.classList.remove("hidden");
    } finally { btn.disabled = false; }
  }

  async function ensureMyProfile(uid, phone, name) {
    const { data: ex } = await sb.from("profiles").select("*").eq("id", uid).maybeSingle();
    if (ex) { state.me = ex; state.profiles[uid] = ex; return ex; }
    const row = { id: uid, phone, name: name || phone, about: "Hey there! I am using Katha.", avatar_url: "", avatar_color: pickColor(phone) };
    const { data, error } = await sb.from("profiles").upsert(row).select().single();
    if (error) throw error;
    state.me = data; state.profiles[uid] = data; return data;
  }

  async function bootstrap() {
    applyTheme(state.theme); applyLang(state.lang); bindEvents();
    if ("serviceWorker" in navigator) navigator.serviceWorker.register("./sw.js").catch(() => {});
    const { data: { session } } = await sb.auth.getSession();
    if (session?.user) {
      try {
        const meta = session.user.user_metadata || {};
        await ensureMyProfile(session.user.id, meta.phone || "+" + session.user.email.split("@")[0], meta.name || "");
        await enterApp();
      } catch {
        $("auth-screen").classList.remove("hidden");
      }
    }
  }

  async function doLogout() {
    cleanupCallUI();
    clearInterval(state.lastSeenInt);
    if (state.liveChannel) { sb.removeChannel(state.liveChannel); state.liveChannel = null; }
    if (state.msgChannel) { sb.removeChannel(state.msgChannel); state.msgChannel = null; }
    if (state.sigChannel) { sb.removeChannel(state.sigChannel); state.sigChannel = null; }
    await sb.auth.signOut();
    state.me = null; state.messagesByPeer = {}; state.profiles = {}; state.activePeerId = null;
    closeModal("modal-settings");
    $("app-shell").classList.add("hidden"); $("auth-screen").classList.remove("hidden");
  }

  // ==================== CLOUD SYNC & REALTIME ====================
  async function enterApp() {
    $("auth-screen").classList.add("hidden");
    $("app-shell").classList.remove("hidden");
    renderMeHeader();
    $("welcome-my-phone").textContent = state.me.phone;
    await loadAllData();
    subscribeRealtime();
    clearInterval(state.lastSeenInt);
    state.lastSeenInt = setInterval(() => {
      if (state.me && !document.hidden) sb.from("profiles").update({ last_seen: new Date().toISOString() }).eq("id", state.me.id).then(() => {});
    }, 45000);
  }

  function renderMeHeader() {
    if (!state.me) return;
    renderAvatar($("me-avatar"), state.me);
    renderAvatar($("settings-avatar"), state.me);
    $("settings-phone").textContent = state.me.phone;
    $("settings-name").value = state.me.name || "";
    $("settings-about").value = state.me.about || "";
    $("sound-toggle").checked = state.sound;
  }

  function peerIdForMsg(m) {
    return m.from_id === state.me.id ? m.to_id : m.from_id;
  }

  async function fetchProfiles(ids) {
    const missing = [...new Set(ids)].filter((id) => id && !state.profiles[id]);
    if (!missing.length) return;
    const { data } = await sb.from("profiles").select("*").in("id", missing);
    (data || []).forEach((p) => { state.profiles[p.id] = p; });
  }

  function upsertMsgLocal(m) {
    const pid = peerIdForMsg(m);
    if (!state.messagesByPeer[pid]) state.messagesByPeer[pid] = [];
    const arr = state.messagesByPeer[pid];
    const idx = arr.findIndex((x) => x.id === m.id);
    if (idx >= 0) arr[idx] = m;
    else { arr.push(m); arr.sort((a, b) => a.id - b.id); }
  }

  async function loadAllData() {
    const { data: msgs, error } = await sb
      .from("messages")
      .select("*")
      .or(`from_id.eq.${state.me.id},to_id.eq.${state.me.id}`)
      .order("id", { ascending: true })
      .limit(600);
    if (error) { showToast(error.message); return; }

    state.messagesByPeer = {};
    const ids = [];
    const toDeliver = [];
    (msgs || []).forEach((m) => {
      upsertMsgLocal(m);
      ids.push(m.from_id, m.to_id);
      if (m.to_id === state.me.id && m.from_id !== state.me.id && !m.delivered_at) toDeliver.push(m.id);
    });
    await fetchProfiles(ids);

    if (toDeliver.length) {
      const ts = new Date().toISOString();
      sb.from("messages").update({ delivered_at: ts }).in("id", toDeliver).then(() => {});
      toDeliver.forEach((id) => {
        Object.values(state.messagesByPeer).forEach((arr) => {
          const found = arr.find((x) => x.id === id);
          if (found) found.delivered_at = ts;
        });
      });
    }
    renderChatList(); renderCallsList();
    if (state.activePeerId) { renderActiveHeader(); renderMessages(); }
  }

  function setNetStatus(mode) {
    const el = $("net-status"), ban = $("conn-banner");
    if (mode === "online") { el.textContent = `● ${t("online")}`; el.style.color = "var(--accent)"; ban.classList.add("hidden"); }
    else if (mode === "connecting") { el.textContent = "● Connecting..."; el.style.color = "#f59e0b"; }
    else { el.textContent = "● Offline"; el.style.color = "var(--danger)"; ban.classList.remove("hidden"); }
  }

  function subscribeRealtime() {
    if (state.liveChannel) sb.removeChannel(state.liveChannel);
    if (state.msgChannel) sb.removeChannel(state.msgChannel);
    if (state.sigChannel) sb.removeChannel(state.sigChannel);
    setNetStatus("connecting");

    // 1. Presence + Typing Broadcast
    const live = sb.channel("katha-live", { config: { presence: { key: state.me.id } } });
    live
      .on("presence", { event: "sync" }, () => {
        const st = live.presenceState();
        state.onlineIds = new Set(Object.keys(st));
        renderChatList(); renderActiveHeader();
      })
      .on("broadcast", { event: "typing" }, ({ payload }) => {
        if (!payload || payload.to !== state.me.id) return;
        const fromId = payload.from;
        clearTimeout(state.typingMap[fromId]);
        if (payload.is_typing) {
          state.typingMap[fromId] = setTimeout(() => { delete state.typingMap[fromId]; renderChatList(); renderActiveHeader(); }, 3800);
        } else delete state.typingMap[fromId];
        renderChatList(); if (state.activePeerId === fromId) renderActiveHeader();
      })
      .subscribe(async (status) => {
        if (status === "SUBSCRIBED") {
          setNetStatus("online");
          await live.track({ online_at: Date.now() });
        } else if (status === "CHANNEL_ERROR" || status === "CLOSED") {
          setNetStatus("offline");
        }
      });
    state.liveChannel = live;

    // 2. Messages INSERT & UPDATE
    const handleMsgEvent = async (payload) => {
      const m = payload.new;
      if (!m || (m.from_id !== state.me.id && m.to_id !== state.me.id)) return;
      const isNew = payload.eventType === "INSERT";
      await fetchProfiles([m.from_id, m.to_id]);
      upsertMsgLocal(m);
      const pid = peerIdForMsg(m);

      if (isNew && m.to_id === state.me.id && m.from_id !== state.me.id && m.msg_type !== "call") {
        const isOpen = state.activePeerId === pid && !document.hidden;
        const ts = new Date().toISOString();
        const patch = isOpen ? { delivered_at: ts, read_at: ts } : { delivered_at: ts };
        Object.assign(m, patch);
        sb.from("messages").update(patch).eq("id", m.id).then(() => {});
        playRecv();
        if (document.hidden && "Notification" in window && Notification.permission === "granted") {
          const p = state.profiles[pid]?.name || "Katha";
          const b = m.msg_type === "image" ? `📷 ${t("photo")}` : m.msg_type === "voice" ? `🎤 ${t("voiceNote")}` : m.body;
          new Notification(p, { body: b, icon: "./icons/icon-192.png" });
        }
      }
      renderChatList();
      if (m.msg_type === "call") renderCallsList();
      if (state.activePeerId === pid) { renderMessages(); if (isNew) scrollToBottomIfNear(m.from_id !== state.me.id); }
    };

    const msgCh = sb.channel(`katha-msgs-${state.me.id}`)
      .on("postgres_changes", { event: "*", schema: "public", table: "messages", filter: `to_id=eq.${state.me.id}` }, handleMsgEvent)
      .on("postgres_changes", { event: "*", schema: "public", table: "messages", filter: `from_id=eq.${state.me.id}` }, handleMsgEvent)
      .subscribe();
    state.msgChannel = msgCh;

    // 3. Call Signaling (reliable WSS!)
    const sigCh = sb.channel(`katha-sig-${state.me.id}`)
      .on("postgres_changes", { event: "INSERT", schema: "public", table: "call_signals", filter: `to_id=eq.${state.me.id}` }, ({ new: sig }) => {
        if (sig) handleIncomingSignal(sig);
      })
      .subscribe();
    state.sigChannel = sigCh;
  }

  async function markChatRead(peerId) {
    if (!peerId || peerId === state.me.id) return;
    const arr = state.messagesByPeer[peerId] || [];
    const unread = arr.filter((m) => m.from_id === peerId && !m.read_at && m.msg_type !== "call").map((m) => m.id);
    if (!unread.length) return;
    const ts = new Date().toISOString();
    arr.forEach((m) => { if (unread.includes(m.id)) { m.delivered_at = m.delivered_at || ts; m.read_at = ts; } });
    renderChatList();
    await sb.from("messages").update({ delivered_at: ts, read_at: ts }).in("id", unread);
  }

  // ==================== UI RENDERING ====================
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
    const list = $("chat-list"); list.innerHTML = "";
    const q = state.searchQuery.trim().toLowerCase();
    const peerIds = Object.keys(state.messagesByPeer);
    if (state.activePeerId && !peerIds.includes(state.activePeerId)) peerIds.push(state.activePeerId);

    let totalUnread = 0;
    const items = peerIds.map((pid) => {
      const p = state.profiles[pid] || { id: pid, name: "...", phone: "", avatar_color: "#00a884" };
      const arr = state.messagesByPeer[pid] || [];
      const lm = arr[arr.length - 1] || null;
      const unread = pid === state.me.id ? 0 : arr.filter((m) => m.from_id === pid && !m.read_at && m.msg_type !== "call").length;
      totalUnread += unread;
      return { pid, p, lm, unread, ts: lm ? new Date(lm.created_at).getTime() : 0 };
    }).filter(({ p, lm }) => {
      if (!q) return true;
      return (p.name || "").toLowerCase().includes(q) || (p.phone || "").includes(q.replace(/\s+/g, "")) || (lm?.body || "").toLowerCase().includes(q);
    }).sort((a, b) => b.ts - a.ts);

    const badge = $("total-unread-badge");
    badge.textContent = totalUnread > 99 ? "99+" : String(totalUnread);
    badge.classList.toggle("hidden", totalUnread === 0);

    if (!items.length) {
      const e = document.createElement("div"); e.className = "empty-state";
      e.innerHTML = `<div class="empty-state-icon">💬</div><h3>${esc(t("noChatsTitle"))}</h3><p>${esc(t("noChatsDesc"))}</p>`;
      list.appendChild(e); return;
    }

    items.forEach(({ pid, p, lm, unread }) => {
      const isSelf = pid === state.me.id;
      const row = document.createElement("div");
      row.className = "chat-row" + (pid === state.activePeerId ? " active" : "");
      row.appendChild(avatarNode(p, "lg", !isSelf));
      const body = document.createElement("div"); body.className = "chat-row-body";
      const top = document.createElement("div"); top.className = "chat-row-top";
      const nm = document.createElement("div"); nm.className = "chat-row-name"; nm.textContent = isSelf ? t("savedMessages") : p.name;
      const tm = document.createElement("div"); tm.className = "chat-row-time" + (unread > 0 ? " unread" : ""); tm.textContent = fmtListTime(lm?.created_at);
      top.append(nm, tm);
      const bot = document.createElement("div"); bot.className = "chat-row-bottom";
      const prev = document.createElement("div");
      if (state.typingMap[pid]) { prev.className = "chat-row-preview typing"; prev.textContent = t("typing"); }
      else {
        prev.className = "chat-row-preview";
        if (lm && lm.from_id === state.me.id && lm.msg_type !== "call") {
          const tk = document.createElement("span"); tk.innerHTML = tickSVG(msgStatus(lm)); prev.appendChild(tk);
        }
        const sp = document.createElement("span"); sp.style.overflow = "hidden"; sp.style.textOverflow = "ellipsis";
        sp.textContent = lm ? previewForMsg(lm) : p.phone; prev.appendChild(sp);
      }
      bot.appendChild(prev);
      if (unread > 0) { const b = document.createElement("span"); b.className = "badge"; b.textContent = String(unread); bot.appendChild(b); }
      body.append(top, bot); row.appendChild(body);
      row.addEventListener("click", () => openChat(pid));
      list.appendChild(row);
    });
  }

  function openChat(peerId) {
    state.activePeerId = peerId; state.replyTo = null; state.editingMsg = null; state.inChatQuery = "";
    $("in-chat-search").classList.add("hidden"); $("in-chat-search-input").value = ""; updateComposerStrip();
    $("welcome-view").classList.add("hidden"); $("active-chat").classList.remove("hidden"); $("app-shell").classList.add("chat-open");
    renderActiveHeader(); renderMessages(); renderChatList(); scrollToBottom();
    markChatRead(peerId);
    if (window.innerWidth >= 768) $("message-input").focus();
  }

  function renderActiveHeader() {
    if (!state.activePeerId) return;
    const p = state.profiles[state.activePeerId]; if (!p) return;
    const isSelf = p.id === state.me.id;
    renderAvatar($("chat-avatar"), p);
    $("chat-title").textContent = isSelf ? t("savedMessages") : p.name;
    const sub = $("chat-subtitle"); sub.className = "chat-subtitle";
    if (state.typingMap[p.id]) { sub.textContent = t("typing"); sub.classList.add("typing"); }
    else if (isSelf) sub.textContent = p.phone;
    else if (state.onlineIds.has(p.id)) { sub.textContent = t("online"); sub.classList.add("online"); }
    else sub.textContent = fmtLastSeen(p.last_seen) || p.phone;
    $("chat-audio-call-btn").classList.toggle("hidden", isSelf);
    $("chat-video-call-btn").classList.toggle("hidden", isSelf);
  }

  function renderMessages() {
    const list = $("messages-list"); list.innerHTML = "";
    if (!state.activePeerId) return;
    const arr = state.messagesByPeer[state.activePeerId] || [];
    const q = state.inChatQuery.trim().toLowerCase();
    let matches = 0, lastDate = "";

    arr.forEach((msg) => {
      const ds = fmtDateLabel(msg.created_at);
      if (ds !== lastDate) { const chip = document.createElement("div"); chip.className = "date-chip"; chip.textContent = ds; list.appendChild(chip); lastDate = ds; }
      const isMine = msg.from_id === state.me.id;
      const row = document.createElement("div");
      row.className = `msg-row ${isMine ? "out" : "in"}` + (msg.reactions?.length ? " has-reactions" : "");
      row.dataset.msgId = msg.id;
      if (q && (msg.body || "").toLowerCase().includes(q)) { row.classList.add("highlight"); matches++; }
      const bubble = document.createElement("div"); bubble.className = "bubble";

      if (!msg.deleted_for_all && msg.msg_type !== "call") {
        const chev = document.createElement("button"); chev.type = "button"; chev.className = "bubble-chevron";
        chev.innerHTML = `<svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="2.5"><path d="m6 9 6 6 6-6"/></svg>`;
        chev.addEventListener("click", (e) => { e.stopPropagation(); openMsgMenu(msg, e.currentTarget.getBoundingClientRect()); });
        bubble.appendChild(chev);
        bubble.addEventListener("contextmenu", (e) => { e.preventDefault(); openMsgMenu(msg, { left: e.clientX, bottom: e.clientY }); });
      }
      if (msg.reply_to && !msg.deleted_for_all) {
        const rp = document.createElement("div"); rp.className = "bubble-reply";
        const rn = document.createElement("div"); rn.className = "bubble-reply-name";
        rn.textContent = msg.reply_to.from_id === state.me.id ? t("you") : (state.profiles[msg.reply_to.from_id]?.name || "");
        const rt = document.createElement("div"); rt.className = "bubble-reply-text"; rt.textContent = msg.reply_to.preview;
        rp.append(rn, rt); rp.addEventListener("click", () => jumpToMsg(msg.reply_to.id)); bubble.appendChild(rp);
      }
      if (msg.deleted_for_all) { const tx = document.createElement("span"); tx.className = "bubble-text deleted"; tx.textContent = `🚫 ${t("deletedMsg")}`; bubble.appendChild(tx); }
      else if (msg.msg_type === "call") bubble.appendChild(renderCallBubble(msg));
      else if (msg.msg_type === "image") {
        const iw = document.createElement("div"); iw.className = "bubble-image-wrap";
        const img = document.createElement("img"); img.src = msg.media_url; img.loading = "lazy";
        img.addEventListener("click", () => { $("lightbox-img").src = msg.media_url; $("lightbox").classList.remove("hidden"); });
        iw.appendChild(img); bubble.appendChild(iw);
        if (msg.body) { const cap = document.createElement("span"); cap.className = "bubble-text"; cap.textContent = msg.body; bubble.appendChild(cap); }
      } else if (msg.msg_type === "voice") bubble.appendChild(renderVoicePlayer(msg));
      else { const tx = document.createElement("span"); tx.className = "bubble-text"; tx.textContent = msg.body; bubble.appendChild(tx); }

      const meta = document.createElement("span"); meta.className = "bubble-meta";
      if (msg.edited_at && !msg.deleted_for_all) { const ed = document.createElement("span"); ed.textContent = t("edited"); meta.appendChild(ed); }
      const tm = document.createElement("span"); tm.textContent = fmtTime(msg.created_at); meta.appendChild(tm);
      if (isMine && !msg.deleted_for_all && msg.msg_type !== "call") { const tk = document.createElement("span"); tk.innerHTML = tickSVG(msgStatus(msg)); meta.appendChild(tk); }
      bubble.appendChild(meta); row.appendChild(bubble);

      if (msg.reactions?.length && !msg.deleted_for_all) {
        const bar = document.createElement("div"); bar.className = "reactions-bar";
        const grouped = {};
        msg.reactions.forEach((r) => { if (!grouped[r.emoji]) grouped[r.emoji] = { cnt: 0, mine: false }; grouped[r.emoji].cnt++; if (r.user_id === state.me.id) grouped[r.emoji].mine = true; });
        Object.entries(grouped).forEach(([em, info]) => {
          const p = document.createElement("button"); p.type = "button"; p.className = "reaction-pill" + (info.mine ? " mine" : "");
          p.textContent = info.cnt > 1 ? `${em} ${info.cnt}` : em; p.addEventListener("click", () => reactMsg(msg, em)); bar.appendChild(p);
        });
        row.appendChild(bar);
      }
      list.appendChild(row);
    });
    $("in-chat-search-count").textContent = q ? String(matches) : "";
  }

  function renderCallBubble(msg) {
    const meta = msg.media_meta || {}, isVideo = meta.call_type === "video", missed = meta.status === "missed" || meta.status === "declined";
    const box = document.createElement("div"); box.className = "call-bubble";
    const ic = document.createElement("div"); ic.className = "call-bubble-icon" + (missed ? " missed" : "");
    ic.innerHTML = isVideo
      ? `<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2"><polygon points="23 7 16 12 23 17 23 7"/><rect x="1" y="5" width="15" height="14" rx="2"/></svg>`
      : `<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2"><path d="M22 16.92v3a2 2 0 0 1-2.18 2 19.79 19.79 0 0 1-8.63-3.07 19.5 19.5 0 0 1-6-6 19.79 19.79 0 0 1-3.07-8.67A2 2 0 0 1 4.11 2h3a2 2 0 0 1 2 1.72 12.84 12.84 0 0 0 .7 2.81 2 2 0 0 1-.45 2.11L8.09 9.91a16 16 0 0 0 6 6l1.27-1.27a2 2 0 0 1 2.11-.45 12.84 12.84 0 0 0 2.81.7A2 2 0 0 1 22 16.92z"/></svg>`;
    const tw = document.createElement("div");
    const tt = document.createElement("div"); tt.className = "call-bubble-title"; tt.textContent = isVideo ? t("videoCall") : t("voiceCall");
    const sb = document.createElement("div"); sb.className = "call-bubble-sub";
    sb.textContent = meta.status === "completed" ? fmtDur(meta.duration_sec) : meta.status === "missed" ? t("callMissed") : t("callDeclined");
    tw.append(tt, sb); box.append(ic, tw);
    if (state.activePeerId && state.activePeerId !== state.me.id) {
      const rd = document.createElement("button"); rd.type = "button"; rd.className = "call-bubble-redial"; rd.innerHTML = ic.innerHTML;
      rd.addEventListener("click", () => startCall(state.activePeerId, isVideo ? "video" : "audio")); box.appendChild(rd);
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
    for (let i = 0; i < 24; i++) {
      const b = document.createElement("div"); b.className = "vp-bar";
      b.style.height = `${28 + ((Number(msg.id) * 31 + i * 17) % 68)}%`;
      barsEl.appendChild(b); barNodes.push(b);
    }
    const row = document.createElement("div"); row.className = "vp-row";
    const durEl = document.createElement("span"); durEl.textContent = fmtDur(msg.media_meta?.duration_sec || 0);
    const spBtn = document.createElement("button"); spBtn.type = "button"; spBtn.className = "vp-speed"; spBtn.textContent = "1x";
    row.append(durEl, spBtn); body.append(barsEl, row); wrap.append(playBtn, body);

    const audio = new Audio(msg.media_url); const speeds = [1, 1.5, 2]; let sIdx = 0;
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

  function renderCallsList() {
    const list = $("call-list"); list.innerHTML = "";
    const allCalls = [];
    Object.values(state.messagesByPeer).forEach((arr) => arr.forEach((m) => { if (m.msg_type === "call") allCalls.push(m); }));
    allCalls.sort((a, b) => b.id - a.id);
    if (!allCalls.length) {
      const e = document.createElement("div"); e.className = "empty-state";
      e.innerHTML = `<div class="empty-state-icon">📞</div><h3>${esc(t("noCallsTitle"))}</h3><p>${esc(t("noCallsDesc"))}</p>`;
      list.appendChild(e); return;
    }
    allCalls.slice(0, 50).forEach((m) => {
      const pid = peerIdForMsg(m), p = state.profiles[pid] || { id: pid, name: "...", avatar_color: "#00a884" };
      const meta = m.media_meta || {}, missed = meta.status === "missed" || meta.status === "declined";
      const row = document.createElement("div"); row.className = "call-row";
      row.appendChild(avatarNode(p, "lg", true));
      const md = document.createElement("div"); md.className = "call-row-meta";
      const nm = document.createElement("div"); nm.className = "call-row-name" + (missed ? " missed" : ""); nm.textContent = p.name;
      const sb = document.createElement("div"); sb.className = "call-row-sub";
      sb.textContent = `${m.from_id === state.me.id ? "↗" : "↙"} ${meta.status === "completed" ? fmtDur(meta.duration_sec) : meta.status === "missed" ? t("callMissed") : t("callDeclined")} · ${fmtListTime(m.created_at)}`;
      md.append(nm, sb); row.appendChild(md);
      const cb = document.createElement("button"); cb.className = "icon-btn"; cb.style.color = "var(--accent)";
      cb.innerHTML = meta.call_type === "video"
        ? `<svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="2"><polygon points="23 7 16 12 23 17 23 7"/><rect x="1" y="5" width="15" height="14" rx="2"/></svg>`
        : `<svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="2"><path d="M22 16.92v3a2 2 0 0 1-2.18 2 19.79 19.79 0 0 1-8.63-3.07 19.5 19.5 0 0 1-6-6 19.79 19.79 0 0 1-3.07-8.67A2 2 0 0 1 4.11 2h3a2 2 0 0 1 2 1.72 12.84 12.84 0 0 0 .7 2.81 2 2 0 0 1-.45 2.11L8.09 9.91a16 16 0 0 0 6 6l1.27-1.27a2 2 0 0 1 2.11-.45 12.84 12.84 0 0 0 2.81.7A2 2 0 0 1 22 16.92z"/></svg>`;
      cb.addEventListener("click", () => startCall(pid, meta.call_type === "video" ? "video" : "audio"));
      row.appendChild(cb); list.appendChild(row);
    });
  }

  function scrollToBottom() { const l = $("messages-list"); l.scrollTop = l.scrollHeight; }
  function scrollToBottomIfNear(inc) {
    const l = $("messages-list");
    if (!inc || l.scrollHeight - l.scrollTop - l.clientHeight < 180) scrollToBottom();
    else $("scroll-bottom-btn").classList.remove("hidden");
  }
  function jumpToMsg(id) {
    const el = $("messages-list").querySelector(`[data-msg-id="${id}"]`); if (!el) return;
    el.scrollIntoView({ behavior: "smooth", block: "center" });
    el.classList.add("highlight"); setTimeout(() => el.classList.remove("highlight"), 1500);
  }

  // ==================== ACTIONS ====================
  function syncMicSend() {
    const has = $("message-input").value.trim().length > 0;
    $("mic-icon").classList.toggle("hidden", has); $("send-icon").classList.toggle("hidden", !has);
  }
  function autoResize() { const ta = $("message-input"); ta.style.height = "auto"; ta.style.height = Math.min(120, ta.scrollHeight) + "px"; }
  function updateComposerStrip() {
    const s = $("composer-strip");
    if (state.editingMsg) { s.classList.remove("hidden"); $("strip-title").textContent = t("editingMsg"); $("strip-body").textContent = state.editingMsg.body; }
    else if (state.replyTo) { s.classList.remove("hidden"); $("strip-title").textContent = state.replyTo.from_id === state.me.id ? t("you") : (state.profiles[state.replyTo.from_id]?.name || ""); $("strip-body").textContent = previewForMsg(state.replyTo); }
    else s.classList.add("hidden");
  }

  async function sendMessageRow(msgType, body, mediaUrl = "", mediaMeta = {}) {
    if (!state.activePeerId) return;
    const reply = state.replyTo ? { id: state.replyTo.id, from_id: state.replyTo.from_id, preview: previewForMsg(state.replyTo) } : null;
    state.replyTo = null; updateComposerStrip();
    const row = {
      from_id: state.me.id, to_id: state.activePeerId, msg_type: msgType,
      body, media_url: mediaUrl, media_meta: mediaMeta, reply_to: reply, reactions: [],
      delivered_at: state.activePeerId === state.me.id ? new Date().toISOString() : null,
      read_at: state.activePeerId === state.me.id ? new Date().toISOString() : null,
    };
    playSent();
    const { data, error } = await sb.from("messages").insert(row).select().single();
    if (error) { showToast(error.message); return; }
    upsertMsgLocal(data); renderChatList(); renderMessages(); scrollToBottom();
  }

  async function sendText() {
    const ta = $("message-input"), body = ta.value.trim();
    if (!body || !state.activePeerId) return;
    if (state.editingMsg) {
      const target = state.editingMsg; state.editingMsg = null;
      ta.value = ""; autoResize(); syncMicSend(); updateComposerStrip();
      const { data, error } = await sb.from("messages").update({ body, edited_at: new Date().toISOString() }).eq("id", target.id).select().single();
      if (error) showToast(error.message); else { upsertMsgLocal(data); renderMessages(); }
      return;
    }
    ta.value = ""; autoResize(); syncMicSend(); stopTyping();
    await sendMessageRow("text", body);
  }

  function emitTyping() {
    if (!state.activePeerId || state.activePeerId === state.me.id || !state.liveChannel) return;
    if (!state.typingSent) {
      state.typingSent = true;
      state.liveChannel.send({ type: "broadcast", event: "typing", payload: { from: state.me.id, to: state.activePeerId, is_typing: true } });
    }
    clearTimeout(state.typingStopTimer);
    state.typingStopTimer = setTimeout(stopTyping, 2200);
  }
  function stopTyping() {
    if (state.typingSent && state.activePeerId && state.liveChannel) {
      state.liveChannel.send({ type: "broadcast", event: "typing", payload: { from: state.me.id, to: state.activePeerId, is_typing: false } });
    }
    state.typingSent = false; clearTimeout(state.typingStopTimer);
  }

  async function reactMsg(msg, emoji) {
    const reactions = Array.isArray(msg.reactions) ? [...msg.reactions] : [];
    const idx = reactions.findIndex((r) => r.user_id === state.me.id);
    if (idx >= 0 && reactions[idx].emoji === emoji) reactions.splice(idx, 1);
    else if (idx >= 0) reactions[idx] = { user_id: state.me.id, emoji };
    else reactions.push({ user_id: state.me.id, emoji });
    msg.reactions = reactions; renderMessages();
    await sb.from("messages").update({ reactions }).eq("id", msg.id);
  }

  function openMsgMenu(msg, rect) {
    const menu = $("msg-menu"), reacts = $("msg-menu-reacts"), actions = $("msg-menu-actions");
    reacts.innerHTML = ""; actions.innerHTML = "";
    QUICK_EMOJIS.forEach((em) => {
      const b = document.createElement("button"); b.type = "button"; b.className = "react-pick"; b.textContent = em;
      b.addEventListener("click", () => { reactMsg(msg, em); menu.classList.add("hidden"); }); reacts.appendChild(b);
    });
    const add = (label, cls, fn) => {
      const b = document.createElement("button"); b.type = "button"; b.className = cls; b.textContent = label;
      b.addEventListener("click", () => { menu.classList.add("hidden"); fn(); }); actions.appendChild(b);
    };
    add(`↩️ ${t("reply")}`, "", () => { state.editingMsg = null; state.replyTo = msg; updateComposerStrip(); $("message-input").focus(); });
    if (msg.body) add(`📋 ${t("copy")}`, "", () => copyText(msg.body));
    if (msg.from_id === state.me.id) {
      if (msg.msg_type === "text") add(`✏️ ${t("edit")}`, "", () => {
        state.replyTo = null; state.editingMsg = msg; $("message-input").value = msg.body;
        autoResize(); syncMicSend(); updateComposerStrip(); $("message-input").focus();
      });
      add(`🗑️ ${t("deleteAll")}`, "danger", async () => {
        const { data } = await sb.from("messages").update({ deleted_for_all: true, body: "", media_url: "" }).eq("id", msg.id).select().single();
        if (data) { upsertMsgLocal(data); renderChatList(); renderMessages(); }
      });
    }
    menu.classList.remove("hidden");
    menu.style.left = `${Math.min(window.innerWidth - 232, Math.max(12, (rect.left || 40) - 110))}px`;
    menu.style.top = `${Math.min(window.innerHeight - 220, Math.max(12, (rect.bottom || 80) + 6))}px`;
  }

  // ==================== MEDIA UPLOADS (SUPABASE STORAGE) ====================
  async function uploadMedia(blob, ext, contentType) {
    const path = `${state.me.id}/${Date.now()}-${Math.random().toString(36).slice(2, 8)}.${ext}`;
    const { error } = await sb.storage.from(STORAGE_BUCKET).upload(path, blob, { contentType, upsert: false });
    if (error) throw error;
    return sb.storage.from(STORAGE_BUCKET).getPublicUrl(path).data.publicUrl;
  }

  function compressImage(file, maxDim = 1280, quality = 0.82) {
    return new Promise((resolve, reject) => {
      const img = new Image(), url = URL.createObjectURL(file);
      img.onload = () => {
        URL.revokeObjectURL(url);
        let { width, height } = img;
        if (width > maxDim || height > maxDim) { const s = maxDim / Math.max(width, height); width = Math.round(width * s); height = Math.round(height * s); }
        const c = document.createElement("canvas"); c.width = width; c.height = height;
        c.getContext("2d").drawImage(img, 0, 0, width, height);
        c.toBlob((b) => b ? resolve(b) : reject(new Error("Compress failed")), "image/jpeg", quality);
      };
      img.onerror = reject; img.src = url;
    });
  }

  function openPhotoPreview(file) {
    if (!state.activePeerId || !file?.type.startsWith("image/")) return;
    state.pendingPhotoFile = file;
    $("photo-preview-img").src = URL.createObjectURL(file);
    $("photo-caption-input").value = ""; openModal("modal-photo-preview");
  }
  async function submitPhoto(e) {
    e.preventDefault(); if (!state.pendingPhotoFile) return;
    const btn = $("photo-send-submit"); btn.disabled = true;
    try {
      const blob = await compressImage(state.pendingPhotoFile);
      const url = await uploadMedia(blob, "jpg", "image/jpeg");
      await sendMessageRow("image", $("photo-caption-input").value.trim(), url, {});
      closeModal("modal-photo-preview"); state.pendingPhotoFile = null;
    } catch (err) { showToast(err.message); }
    finally { btn.disabled = false; }
  }

  function pickRecMime() {
    for (const c of ["audio/webm;codecs=opus", "audio/webm", "audio/ogg;codecs=opus", "audio/mp4"]) {
      if (window.MediaRecorder?.isTypeSupported?.(c)) return c;
    }
    return "";
  }
  async function startRec() {
    if (!state.activePeerId || !navigator.mediaDevices?.getUserMedia) { showToast(t("errorMic")); return; }
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      state.recStream = stream; state.recChunks = []; state.recMime = pickRecMime();
      const rec = state.recMime ? new MediaRecorder(stream, { mimeType: state.recMime }) : new MediaRecorder(stream);
      state.recorder = rec;
      rec.ondataavailable = (ev) => { if (ev.data?.size > 0) state.recChunks.push(ev.data); };
      rec.start(); state.recStartedAt = Date.now();
      $("composer-normal").classList.add("hidden"); $("composer-recording").classList.remove("hidden"); $("rec-timer").textContent = "0:00";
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
    rec.onstop = async () => {
      const mime = (rec.mimeType || state.recMime || "audio/webm").split(";")[0];
      const ext = mime.includes("ogg") ? "ogg" : mime.includes("mp4") ? "m4a" : "webm";
      const blob = new Blob(state.recChunks, { type: mime }); cleanupRec();
      if (blob.size < 200) return;
      try {
        const url = await uploadMedia(blob, ext, mime);
        await sendMessageRow("voice", "", url, { duration_sec: dur });
      } catch (err) { showToast(err.message); }
    };
    rec.stop();
  }

  // ==================== PHONE LOOKUP ====================
  async function onLookupSubmit(e) {
    e.preventDefault();
    const errEl = $("lookup-error"), resEl = $("lookup-result");
    errEl.classList.add("hidden"); resEl.classList.add("hidden");
    const phone = normalizePhone($("lookup-phone").value, $("lookup-country").value);
    if (!phone) { errEl.textContent = "Invalid phone number"; errEl.classList.remove("hidden"); return; }

    const { data: user, error } = await sb.from("profiles").select("*").eq("phone", phone).maybeSingle();
    if (error) { errEl.textContent = error.message; errEl.classList.remove("hidden"); return; }
    resEl.innerHTML = "";
    if (user) {
      state.profiles[user.id] = user;
      const card = document.createElement("div"); card.className = "lookup-user-card";
      card.appendChild(avatarNode(user, "lg", true));
      const inf = document.createElement("div");
      const nm = document.createElement("div"); nm.style.fontWeight = "700"; nm.textContent = user.id === state.me.id ? t("savedMessages") : user.name;
      const ph = document.createElement("div"); ph.className = "muted-text"; ph.textContent = `${user.phone} · ${t("userFound")}`;
      inf.append(nm, ph); card.appendChild(inf);
      const acts = document.createElement("div"); acts.className = "lookup-actions";
      const msgBtn = document.createElement("button"); msgBtn.className = "primary-btn"; msgBtn.textContent = `💬 ${t("chatNow")}`;
      msgBtn.addEventListener("click", () => { closeModal("modal-new-chat"); openChat(user.id); });
      acts.appendChild(msgBtn);
      if (user.id !== state.me.id) {
        const vc = document.createElement("button"); vc.className = "secondary-btn"; vc.textContent = `📞 ${t("voiceCall")}`;
        vc.addEventListener("click", () => { closeModal("modal-new-chat"); startCall(user.id, "audio"); });
        const vid = document.createElement("button"); vid.className = "secondary-btn"; vid.textContent = `📹 ${t("videoCall")}`;
        vid.addEventListener("click", () => { closeModal("modal-new-chat"); startCall(user.id, "video"); });
        acts.append(vc, vid);
      }
      resEl.append(card, acts);
    } else {
      const title = document.createElement("h4"); title.textContent = `${phone} — ${t("userNotFound")}`;
      const desc = document.createElement("p"); desc.className = "muted-text mt-4"; desc.style.marginBottom = "12px"; desc.textContent = t("userNotFoundDesc");
      const acts = document.createElement("div"); acts.className = "lookup-actions";
      const wa = document.createElement("a"); wa.className = "primary-btn"; wa.target = "_blank"; wa.rel = "noopener noreferrer";
      wa.href = `https://wa.me/${phone.replace(/\D/g, "")}?text=${encodeURIComponent(inviteText())}`; wa.textContent = t("inviteWhatsApp");
      const cp = document.createElement("button"); cp.type = "button"; cp.className = "secondary-btn"; cp.textContent = t("copyInvite"); cp.addEventListener("click", () => copyText(inviteText()));
      const tel = document.createElement("a"); tel.className = "secondary-btn"; tel.href = `tel:${phone}`; tel.textContent = `📞 ${t("simCall")}`;
      acts.append(wa, cp, tel); resEl.append(title, desc, acts);
    }
    resEl.classList.remove("hidden");
  }

  // ==================== WEBRTC VOICE & VIDEO CALLS (SUPABASE SIGNALING!) ====================
  const TURN_USER = "e089ef857f338cfcb7ef3bef";
  const TURN_PASS = "zJFXdu90jBubipE8";

  function getIceServers() {
    const servers = [
      { urls: ["stun:stun.l.google.com:19302", "stun:stun1.l.google.com:19302"] },
      { urls: "stun:global.relay.metered.ca:80" },
      { urls: "turn:global.relay.metered.ca:80", username: TURN_USER, credential: TURN_PASS },
      { urls: "turn:global.relay.metered.ca:443", username: TURN_USER, credential: TURN_PASS },
      { urls: "turn:global.relay.metered.ca:80?transport=tcp", username: TURN_USER, credential: TURN_PASS },
      { urls: "turn:global.relay.metered.ca:443?transport=tcp", username: TURN_USER, credential: TURN_PASS },
      { urls: "turns:global.relay.metered.ca:443?transport=tcp", username: TURN_USER, credential: TURN_PASS }
    ];
    try {
      const custom = JSON.parse(localStorage.getItem("katha_turn") || "null");
      if (custom && custom.urls) servers.push(custom);
    } catch {}
    return { iceServers: servers, iceCandidatePoolSize: 6 };
  }

  function unlockAudio() {
    try {
      const ctx = getAudioCtx();
      if (ctx) {
        const buf = ctx.createBuffer(1, 1, 22050);
        const src = ctx.createBufferSource();
        src.buffer = buf;
        src.connect(ctx.destination);
        src.start(0);
      }
    } catch {}
  }

  function getCallMedia(callType) {
    return navigator.mediaDevices.getUserMedia({
      audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true },
      video: callType === "video" ? { facingMode: "user" } : false,
    });
  }

  async function sendSignal(toId, callId, kind, callType, payload = {}) {
    await sb.from("call_signals").insert({ call_id: callId, from_id: state.me.id, to_id: toId, kind, call_type: callType, payload });
  }

  async function logCallMsg(callObj, status, durationSec) {
    if (!callObj || callObj.logged || callObj.direction !== "outgoing") return;
    callObj.logged = true;
    const { data } = await sb.from("messages").insert({
      from_id: state.me.id, to_id: callObj.peerId, msg_type: "call", body: "", media_url: "",
      media_meta: { call_type: callObj.type, status, duration_sec: Math.max(0, Math.floor(durationSec || 0)) },
    }).select().single();
    if (data) { upsertMsgLocal(data); renderChatList(); renderCallsList(); if (state.activePeerId === callObj.peerId) renderMessages(); }
  }

  function showCallOverlay(peerObj, callType, statusText, mode) {
    const ov = $("call-overlay"); ov.classList.remove("hidden", "video-active");
    renderAvatar($("call-avatar"), peerObj);
    $("call-peer-name").textContent = peerObj.name; $("call-peer-phone").textContent = peerObj.phone || "";
    $("call-status-text").textContent = statusText;
    $("call-avatar-wrap").classList.toggle("ringing", mode !== "active");
    $("call-incoming-actions").classList.toggle("hidden", mode !== "incoming");
    $("call-active-actions").classList.toggle("hidden", mode === "incoming");
    $("call-cam-btn").classList.toggle("hidden", callType !== "video");
    $("call-flip-btn").classList.toggle("hidden", callType !== "video");
    $("call-mute-btn").classList.remove("off"); $("call-cam-btn").classList.remove("off");
    $("remote-video").classList.toggle("hidden", callType !== "video");
    $("local-video").classList.toggle("hidden", callType !== "video");
  }

  function createPC(callObj) {
    const pc = new RTCPeerConnection(getIceServers());
    callObj.pc = pc;
    callObj.remoteStream = new MediaStream();

    pc.ontrack = (ev) => {
      const tracks = ev.streams && ev.streams[0] ? ev.streams[0].getTracks() : [ev.track];
      tracks.forEach((tr) => {
        if (!callObj.remoteStream.getTracks().some((t) => t.id === tr.id)) {
          callObj.remoteStream.addTrack(tr);
        }
      });
      const a = $("remote-audio"), v = $("remote-video");
      if (callObj.type === "video") {
        v.srcObject = callObj.remoteStream;
        v.muted = false;
        v.volume = 1.0;
        v.play().catch(() => document.addEventListener("click", () => v.play().catch(() => {}), { once: true }));
        $("call-overlay").classList.add("video-active");
      } else {
        a.srcObject = callObj.remoteStream;
        a.muted = false;
        a.volume = 1.0;
        a.play().catch(() => {
          showToast(state.lang === "si" ? "සද්දේ ඇහෙන්න screen එක tap කරන්න!" : "Tap screen to enable call audio", 4000);
          document.addEventListener("click", () => a.play().catch(() => {}), { once: true });
        });
      }
    };
    pc.onicecandidate = (ev) => {
      if (ev.candidate && state.call?.id === callObj.id)
        sendSignal(callObj.peerId, callObj.id, "ice", callObj.type, { candidate: ev.candidate.toJSON() });
    };
    const onConnChange = () => {
      if (!state.call || state.call.id !== callObj.id) return;
      const iceSt = pc.iceConnectionState;
      const st = pc.connectionState;
      if (iceSt === "connected" || iceSt === "completed" || st === "connected") {
        markCallConnected();
      } else if (iceSt === "failed" || st === "failed") {
        $("call-status-text").textContent = state.lang === "si"
          ? "කෝල් සම්බන්ධය බිඳවැටුණා — නැවත try කරන්න"
          : "Call connection failed — please retry";
      }
    };
    pc.oniceconnectionstatechange = onConnChange;
    pc.onconnectionstatechange = onConnChange;
    return pc;
  }

  function markCallConnected() {
    if (!state.call || state.call.state === "active") return;
    stopRing(); state.call.state = "active"; state.call.startedAt = Date.now();
    $("call-avatar-wrap").classList.remove("ringing");
    $("call-incoming-actions").classList.add("hidden");
    $("call-active-actions").classList.remove("hidden");
    $("call-status-text").textContent = "0:00";
    clearInterval(state.call.timerInt);
    state.call.timerInt = setInterval(() => {
      if (state.call) $("call-status-text").textContent = fmtDur((Date.now() - state.call.startedAt) / 1000);
    }, 500);
  }

  async function startCall(peerId, callType = "audio") {
    if (state.call) return;
    if (!navigator.mediaDevices?.getUserMedia) { showToast(callType === "video" ? t("errorCam") : t("errorMic")); return; }
    unlockAudio();
    const peerObj = state.profiles[peerId] || { id: peerId, name: "User", phone: "", avatar_color: "#00a884" };
    const callId = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    const callObj = { id: callId, peerId, peerObj, type: callType, direction: "outgoing", state: "calling", pc: null, localStream: null, remoteStream: null, pendingIce: [], timerInt: null, startedAt: 0, facingMode: "user", muted: false, camOff: false, logged: false };
    state.call = callObj;
    showCallOverlay(peerObj, callType, t("callCalling"), "outgoing");
    try {
      const stream = await getCallMedia(callType);
      if (!state.call || state.call.id !== callId) { stream.getTracks().forEach((tr) => tr.stop()); return; }
      callObj.localStream = stream;
      if (callType === "video") $("local-video").srcObject = stream;
      const pc = createPC(callObj);
      stream.getTracks().forEach((tr) => pc.addTrack(tr, stream));
      const offer = await pc.createOffer();
      await pc.setLocalDescription(offer);
      await sendSignal(peerId, callId, "offer", callType, { sdp: { type: offer.type, sdp: offer.sdp } });
      startRing("ringback");
    } catch {
      showToast(callType === "video" ? t("errorCam") : t("errorMic"));
      cleanupCallUI();
    }
  }

  async function handleIncomingSignal(sig) {
    // Only skip very old offers; never drop live answer/ice/end even with phone clock skew
    if (sig.kind === "offer" && Date.now() - new Date(sig.created_at).getTime() > 90000) return;

    if (sig.kind === "offer") {
      if (state.call) { sendSignal(sig.from_id, sig.call_id, "busy", sig.call_type); return; }
      await fetchProfiles([sig.from_id]);
      const peerObj = state.profiles[sig.from_id] || { id: sig.from_id, name: "Caller", phone: "", avatar_color: "#00a884" };
      state.call = { id: sig.call_id, peerId: sig.from_id, peerObj, type: sig.call_type === "video" ? "video" : "audio", direction: "incoming", state: "ringing", pc: null, localStream: null, remoteStream: null, pendingOffer: sig.payload?.sdp, pendingIce: [], timerInt: null, startedAt: 0, facingMode: "user", muted: false, camOff: false, logged: false };
      showCallOverlay(peerObj, state.call.type, state.call.type === "video" ? t("callIncomingVideo") : t("callIncomingAudio"), "incoming");
      sendSignal(sig.from_id, sig.call_id, "ringing", state.call.type);
      startRing("incoming");
    } else if (sig.kind === "ringing" && state.call?.id === sig.call_id) {
      $("call-status-text").textContent = t("callRinging");
    } else if (sig.kind === "answer" && state.call?.id === sig.call_id && state.call.pc) {
      stopRing();
      await state.call.pc.setRemoteDescription(new RTCSessionDescription(sig.payload.sdp));
      for (const c of state.call.pendingIce) { try { await state.call.pc.addIceCandidate(new RTCIceCandidate(c)); } catch {} }
      state.call.pendingIce = [];
      $("call-status-text").textContent = t("callConnecting");
    } else if (sig.kind === "ice" && state.call?.id === sig.call_id && sig.payload?.candidate) {
      if (state.call.pc && state.call.pc.remoteDescription) {
        try { await state.call.pc.addIceCandidate(new RTCIceCandidate(sig.payload.candidate)); } catch {}
      } else state.call.pendingIce.push(sig.payload.candidate);
    } else if (sig.kind === "decline" && state.call?.id === sig.call_id) {
      await logCallMsg(state.call, "declined", 0); endCallUIWithStatus(t("callDeclined"));
    } else if (sig.kind === "busy" && state.call?.id === sig.call_id) {
      await logCallMsg(state.call, "missed", 0); endCallUIWithStatus(t("callBusy"));
    } else if ((sig.kind === "cancel" || sig.kind === "end") && state.call?.id === sig.call_id) {
      const dur = state.call.startedAt ? Math.floor((Date.now() - state.call.startedAt) / 1000) : 0;
      await logCallMsg(state.call, state.call.state === "active" ? "completed" : "missed", dur);
      endCallUIWithStatus(t("callEnded"));
    }
  }

  async function acceptIncomingCall() {
    const c = state.call; if (!c?.pendingOffer) return;
    stopRing(); unlockAudio();
    $("call-status-text").textContent = t("callConnecting");
    $("call-incoming-actions").classList.add("hidden");
    $("call-active-actions").classList.remove("hidden");
    try {
      const stream = await getCallMedia(c.type);
      c.localStream = stream;
      if (c.type === "video") $("local-video").srcObject = stream;
      const pc = createPC(c);
      stream.getTracks().forEach((tr) => pc.addTrack(tr, stream));
      await pc.setRemoteDescription(new RTCSessionDescription(c.pendingOffer));
      for (const cand of c.pendingIce) { try { await pc.addIceCandidate(new RTCIceCandidate(cand)); } catch {} }
      c.pendingIce = [];
      const answer = await pc.createAnswer();
      await pc.setLocalDescription(answer);
      await sendSignal(c.peerId, c.id, "answer", c.type, { sdp: { type: answer.type, sdp: answer.sdp } });
    } catch {
      showToast(c.type === "video" ? t("errorCam") : t("errorMic"));
      declineCall();
    }
  }

  function declineCall() {
    if (!state.call) return;
    sendSignal(state.call.peerId, state.call.id, "decline", state.call.type);
    cleanupCallUI();
  }
  async function endActiveCall() {
    if (!state.call) return;
    const c = state.call;
    const dur = c.startedAt ? Math.floor((Date.now() - c.startedAt) / 1000) : 0;
    const kind = c.state === "active" ? "end" : "cancel";
    sendSignal(c.peerId, c.id, kind, c.type);
    await logCallMsg(c, c.state === "active" ? "completed" : "missed", dur);
    cleanupCallUI();
  }
  function endCallUIWithStatus(label) {
    stopRing(); $("call-status-text").textContent = label; $("call-avatar-wrap").classList.remove("ringing");
    setTimeout(cleanupCallUI, 1000);
  }
  function cleanupCallUI() {
    stopRing();
    if (state.call) {
      clearInterval(state.call.timerInt);
      state.call.localStream?.getTracks().forEach((tr) => tr.stop());
      try { state.call.pc?.close(); } catch {}
      state.call = null;
    }
    $("remote-video").srcObject = null; $("remote-audio").srcObject = null; $("local-video").srcObject = null;
    $("call-overlay").classList.add("hidden"); $("call-overlay").classList.remove("video-active");
  }

  function openInfoModal() {
    if (!state.activePeerId) return;
    const p = state.profiles[state.activePeerId]; if (!p) return;
    const isSelf = p.id === state.me.id;
    $("info-modal-title").textContent = isSelf ? t("savedMessages") : p.name;
    const body = $("info-modal-body"); body.innerHTML = "";
    const top = document.createElement("div"); top.style.textAlign = "center"; top.style.padding = "10px 0 18px";
    const av = avatarNode(p, "xl", !isSelf); av.style.margin = "0 auto 10px";
    const ph = document.createElement("div"); ph.style.fontWeight = "700"; ph.textContent = p.phone;
    const ab = document.createElement("div"); ab.className = "muted-text mt-4"; ab.textContent = p.about || "";
    top.append(av, ph, ab); body.appendChild(top);
    if (!isSelf) {
      const acts = document.createElement("div"); acts.className = "lookup-actions";
      const vc = document.createElement("button"); vc.className = "primary-btn"; vc.textContent = `📞 ${t("voiceCall")}`;
      vc.addEventListener("click", () => { closeModal("modal-info"); startCall(p.id, "audio"); });
      const vid = document.createElement("button"); vid.className = "secondary-btn"; vid.textContent = `📹 ${t("videoCall")}`;
      vid.addEventListener("click", () => { closeModal("modal-info"); startCall(p.id, "video"); });
      acts.append(vc, vid); body.appendChild(acts);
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
    document.querySelectorAll(".auth-tab").forEach((b) => b.addEventListener("click", () => setAuthMode(b.dataset.authMode)));
    $("auth-form").addEventListener("submit", onAuthSubmit);
    $("toggle-pw-btn").addEventListener("click", () => { const i = $("auth-password"); i.type = i.type === "password" ? "text" : "password"; });

    document.querySelectorAll(".side-tab").forEach((b) => b.addEventListener("click", () => {
      state.sideTab = b.dataset.sideTab;
      document.querySelectorAll(".side-tab").forEach((x) => x.classList.toggle("active", x === b));
      $("chat-list").classList.toggle("hidden", state.sideTab !== "chats");
      $("call-list").classList.toggle("hidden", state.sideTab !== "calls");
      if (state.sideTab === "calls") renderCallsList();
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

    $("settings-form").addEventListener("submit", async (e) => {
      e.preventDefault();
      const name = $("settings-name").value.trim() || state.me.name;
      const about = $("settings-about").value.trim();
      const { data, error } = await sb.from("profiles").update({ name, about }).eq("id", state.me.id).select().single();
      if (error) showToast(error.message);
      else { state.me = data; state.profiles[data.id] = data; renderMeHeader(); showToast(t("savedToast")); }
    });
    $("change-avatar-btn").addEventListener("click", () => $("avatar-file-input").click());
    $("avatar-file-input").addEventListener("change", async (e) => {
      const f = e.target.files?.[0]; if (!f) return;
      try {
        const blob = await compressImage(f, 320, 0.85);
        const url = await uploadMedia(blob, "jpg", "image/jpeg");
        const { data } = await sb.from("profiles").update({ avatar_url: url }).eq("id", state.me.id).select().single();
        if (data) { state.me = data; state.profiles[data.id] = data; renderMeHeader(); showToast(t("savedToast")); }
      } catch (err) { showToast(err.message); }
      e.target.value = "";
    });
    $("sound-toggle").addEventListener("change", (e) => { state.sound = e.target.checked; localStorage.setItem("katha_sound", state.sound ? "1" : "0"); });
    $("logout-btn").addEventListener("click", doLogout);

    $("mobile-back-btn").addEventListener("click", () => { $("app-shell").classList.remove("chat-open"); state.activePeerId = null; renderChatList(); });
    $("chat-audio-call-btn").addEventListener("click", () => state.activePeerId && startCall(state.activePeerId, "audio"));
    $("chat-video-call-btn").addEventListener("click", () => state.activePeerId && startCall(state.activePeerId, "video"));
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
    mi.addEventListener("paste", (e) => { for (const it of (e.clipboardData?.items || [])) { if (it.type.startsWith("image/")) { const f = it.getAsFile(); if (f) { e.preventDefault(); openPhotoPreview(f); break; } } } });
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
      b.addEventListener("click", () => { mi.value += em; autoResize(); syncMicSend(); mi.focus(); }); dr.appendChild(b);
    });
    $("emoji-btn").addEventListener("click", () => dr.classList.toggle("hidden"));
    document.addEventListener("click", (e) => { if (!$("msg-menu").contains(e.target) && !e.target.closest(".bubble-chevron")) $("msg-menu").classList.add("hidden"); });
    document.addEventListener("visibilitychange", () => { if (!document.hidden && state.activePeerId) markChatRead(state.activePeerId); });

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
      if (!state.call?.pc || state.call.type !== "video") return;
      const next = state.call.facingMode === "user" ? "environment" : "user";
      try {
        const s = await navigator.mediaDevices.getUserMedia({ video: { facingMode: next } });
        const nt = s.getVideoTracks()[0];
        const sender = state.call.pc.getSenders().find((x) => x.track?.kind === "video");
        if (sender) await sender.replaceTrack(nt);
        const ot = state.call.localStream.getVideoTracks()[0];
        if (ot) { ot.stop(); state.call.localStream.removeTrack(ot); }
        state.call.localStream.addTrack(nt); $("local-video").srcObject = state.call.localStream; state.call.facingMode = next;
      } catch {}
    });

    window.addEventListener("beforeinstallprompt", (e) => {
      e.preventDefault(); state.deferredInstallPrompt = e;
      $("pwa-install-btn").classList.remove("hidden"); $("welcome-install-btn").classList.remove("hidden");
    });
    const doInstall = async () => {
      if (!state.deferredInstallPrompt) return;
      state.deferredInstallPrompt.prompt(); await state.deferredInstallPrompt.userChoice;
      state.deferredInstallPrompt = null; $("pwa-install-btn").classList.add("hidden"); $("welcome-install-btn").classList.add("hidden");
    };
    $("pwa-install-btn").addEventListener("click", doInstall); $("welcome-install-btn").addEventListener("click", doInstall);
  }

  bootstrap();
})();
