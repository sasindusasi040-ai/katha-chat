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

## Run Locally (Windows PowerShell)

```powershell
cd C:\Users\sasindu\.gemini\antigravity\scratch\katha-chat
pip install -r requirements.txt
python server.py
```

Open **`http://localhost:8080`** in two browser tabs (or normal + incognito window), register two different phone numbers (e.g. `0771111111` and `0772222222`), look up the other number, and test messaging, voice notes, photos, and calls!

---

## Deploy Online (Free) So Friends Anywhere in the World Can Use It

1. Push this folder to a **GitHub** repository.
2. Go to [Render.com](https://render.com) (free account) → **New +** → **Web Service** (or Blueprint — `render.yaml` is already included!).
3. Select your GitHub repo. Render automatically detects `pip install -r requirements.txt` and `python server.py`.
4. Render gives you a free **HTTPS** URL (e.g. `https://katha-chat.onrender.com`). **HTTPS is required on phones for camera/mic WebRTC calls and PWA installation.**
5. Share that link with friends anywhere in the world!

### Optional: Better Voice/Video Calls Across Strict Mobile Networks (TURN)
For reliable WebRTC calls across mobile data (4G/5G symmetric NAT), add a free TURN credential (e.g. from Metered.ca or Cloudflare Calls) as environment variables on Render:
- `TURN_URL` (e.g. `turn:global.relay.metered.ca:80,turns:global.relay.metered.ca:443`)
- `TURN_USERNAME`
- `TURN_CREDENTIAL`

### Optional: Real SMS OTP Verification
The app currently uses phone number + password/PIN (scrypt hashed) so it works immediately with zero paid SMS keys. If you later publish it publicly, you can integrate **Firebase Phone Auth** or **Twilio Verify** into `/api/auth/register`.
