---
title: Katha Chat
emoji: 💬
colorFrom: green
colorTo: teal
sdk: docker
app_port: 7860
pinned: false
---

# Katha · කතා (Real-Time WhatsApp-Style Chat & Calling App)

A sleek, mobile-first, installable (PWA) WhatsApp-inspired messaging & WebRTC voice/video calling web app built with **Python (`aiohttp`) + SQLite + WebSockets + WebRTC**.

## Features Included
- **Phone Number Accounts & Lookup**: Register/sign in with any local (`077...`) or international (`+44...`, `+1...`) phone number. Search any number to start a chat/call immediately — or get one-tap **Invite via WhatsApp**, **Copy Invite Link**, and **SIM Call (`tel:`)** if they haven't joined Katha yet.
- **Real-Time Messaging**: Instant WebSocket delivery, **Single tick / Double grey tick / Double blue tick (✓✓)**, **Online / Last Seen**, **Typing indicator**, Reply-to, Edit message, Delete for everyone, Emoji reactions, and In-chat search.
- **Photos & Voice Notes**: Drag-and-drop / paste / attach photo preview with captions, fullscreen lightbox zoom, live `MediaRecorder` voice notes with interactive waveform seek & `1x / 1.5x / 2x` playback speed.
- **Real Voice & Video Calls (WebRTC)**: Built-in caller/callee ringtone synthesizer, accept/decline/cancel/end flow, mute mic, toggle camera, switch front/back camera, and full call log history.
- **Group Chats**: Create groups by phone numbers, admin add/remove members, leave group, system messages.
- **Sinhala (සිංහල) & English + Dark/Light Mode + PWA**: Switch languages and themes live, install on Android/iOS/Desktop home screen!

---

## Run Locally (Windows)
Double-click **`start.bat`** or run:
```powershell
pip install -r requirements.txt
python server.py
```
Open **`http://localhost:8080`**.

## Free Hosting (No Credit Card!) — Hugging Face Spaces
1. Create a free account at [huggingface.co](https://huggingface.co) (no card required).
2. Click **Spaces → + New Space**.
3. Name: `katha-chat`, SDK: **Docker** (Blank), Hardware: **CPU basic (Free)**, Visibility: **Public** → **Create Space**.
4. In the Space's **Files** tab → **Add file → Upload files**, drag-and-drop all files from `C:\Users\sasindu\Desktop\w` (exclude `katha.db`).
5. Once it shows **Running**, your live HTTPS link is **`https://<your-username>-katha-chat.hf.space`**!
   (Use the direct `.hf.space` URL for installing the PWA and making phone mic/camera WebRTC calls!)
