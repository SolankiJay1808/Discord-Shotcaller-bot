# Discord Shotcaller Voice Relay (Windows Localhost)

A production-oriented Windows localhost application for capturing voice audio from an authorized Shotcaller in one Discord voice channel and relaying it in real time across up to 12 independent Speaker Bots in destination voice channels—with **zero audio recording or disk retention**.

> **Important Security & Architecture Model**
> - **Localhost Only by Default:** Backend binds strictly to `127.0.0.1:3001` and Frontend serves at `http://localhost:5173` (proxying `/api`, `/ws`, `/socket.io` to `127.0.0.1:3001`). Non-loopback binding is blocked unless `ALLOW_NON_LOCALHOST_BIND=true` is explicitly configured behind a secure TLS reverse proxy.
> - **Official Discord Bot Accounts Only:** Uses 13 independent official bot applications (1 Shotcaller Listener + 12 Speaker Bots) due to Discord's 1-voice-connection-per-guild-per-bot limit. User tokens and self-bots are strictly prohibited.
> - **Backend-Only Secrets:** Bot tokens, OAuth2 client secrets, OAuth user access tokens, HMAC session secrets, and AES-256-GCM encryption keys never leave the backend and are never exposed in REST responses, logs, or browser code.

---

## 1. Prerequisites & Installation (Windows 10/11 x64)

- **Node.js `v22.5+` or `v26.x`** (tested on `v26.14.0` with built-in `node:sqlite`, no C++ SQLite build or FFmpeg required)
- **npm `v10+`** (tested on `11.21.3`)

### Quick Setup

```powershell
cd "d:\Discord Shotcaller bot"
Copy-Item .env.example .env
# Edit .env to set ADMIN_PASSWORD and optional OAuth/master keys

npm --prefix backend install
npm --prefix frontend install
npm run build
npm --prefix backend run db:init
```

### Starting & Stopping

```bat
:: Start Backend (127.0.0.1:3001) + Frontend (http://localhost:5173)
start.bat

:: Opt-in to open browser automatically:
start.bat --open

:: Stop both services cleanly:
stop.bat
```

Initial seeded local login (Demo Mode before live bots are registered):
- `admin` / `admin1234` (or your `ADMIN_PASSWORD` from `.env`) — `SUPER_ADMIN`

---

## 2. Discord Developer Portal Setup (13 Bot Applications + OAuth2)

Because Discord allows **at most 1 voice connection per guild per bot account**, you must create **13 separate Discord applications** in the [Discord Developer Portal](https://discord.com/developers/applications):

1. **Create 13 Applications & Bot Users**
   - 1 × **Shotcaller Listener Bot** (Slot 0)
   - 12 × **Speaker Bots** (Slots 1–12)
   - On each application's **Bot** page:
     - Generate & copy the **Bot Token** (register it inside Dashboard → **Bot Management** → **Token**, or **Details** → **Register Bot Token**).
     - Privileged Gateway Intents: `Guilds` and `GuildVoiceStates` are **standard non-privileged intents**; no privileged intents are required for basic voice relay. (Only enable **Server Members Intent** on the Guild Lookup Bot if you want member lookup without `guilds.members.read`.)

2. **Invite All 13 Bots to Your Discord Server(s)**
   - Under **OAuth2 → URL Generator**:
     - Scopes: `bot`
     - Bot Permissions:
       - Shotcaller Listener Bot: `View Channels`, `Connect`
       - Speaker Bots (1–12): `View Channels`, `Connect`, `Speak`, `Use Voice Activity`
   - Open the generated invite URL for each of the 13 bots and add them to your Discord server.

3. **Configure Discord OAuth2 Login (Use Application #1 or a Dedicated Dashboard App)**
   - Under **OAuth2 → General → Redirects**, add:
     - `http://localhost:5173/api/auth/discord/callback` (when accessing `http://localhost:5173`)
     - `http://127.0.0.1:3001/api/auth/discord/callback` (if accessing backend port directly)
   - Copy **Client ID** and **Client Secret**, then sign into the dashboard as `SUPER_ADMIN` → **Settings** → **Discord OAuth2 & Guild Lookup**:
     - Enter `Client ID`, `Client Secret`, `Redirect URI`, your `Discord Server (Guild) ID`, and a `Guild Lookup Bot Token` (any of your official bot tokens in that server).
     - Click **Save OAuth & Bot Config**, then click **Retrieve Server Roles**.

---

## 3. Role Configuration & Security Policies

Under **Settings → Discord Role Assignment**:
1. Click **Retrieve Server Roles** to pull live role names, IDs, colors, and positions from Discord API v10.
2. Map one or more Discord roles to:
   - **Shotcaller**: transmit authorized voice, pause/resume own transmission, approve handover (when policy allows).
   - **Assistant Shotcaller**: request handover; transmit only when authorized.
   - **Bot Operator**: start/stop/restart bots, assign channels, control mixer volume/mute, manage profiles; cannot view/edit tokens or secrets.
3. Users holding multiple assigned Discord roles receive the **union** of those capabilities, gated by **Settings** policies:
   - **Require Discord role/guild verification** (Default: `ON`)
   - **Allow multiple concurrent Shotcallers** (Default: `OFF`)
   - **Allow Bot Operator voice transmission** (Default: `OFF`)
   - **Duplicate Dashboard Display Name Policy** (`Warn` / `Block` / `Allow`)

---

## 4. Measured Performance & Realistic Minimum PC Requirements

### Measured Local Benchmarks (Windows x64, Node.js `v26.14.0`)

| Test / Benchmark | Observed Measurement | Scope / Condition |
| :--- | :--- | :--- |
| `opusscript` 48 kHz Stereo DSP (Phase 0) | `79.39 ms` for `500` encode+decode cycles (`0.1588 ms/frame`) | Local CPU benchmark (`opusscript@0.0.8`) |
| 1→12 Concurrent Output Fan-Out (Phase 4) | `avgProcessingUs = 6.73–7.98 µs`, `maxProcessingUs = 369.9–706.9 µs`, `rssMb = 143.1–143.7 MB` | In-process `MockVoiceRig` transport stub with real Opus frames (`150` frames → `1,799` output packets) |
| 1→12 Endurance Stress Run (Phase 6) | `2,500` frames (`30,000` packets forwarded, `0` dropped), `eventLoopP99Ms` & RSS delta verified | In-process `MockVoiceRig` transport stub (excludes live Discord UDP + DAVE encryption CPU) |

> **Honest Test Gap:** Live Discord 13-bot Gateway + 12-output UDP/DAVE audio streaming has **not yet been benchmarked against live Discord voice servers** (pending 13 live bot tokens). Run `npm --prefix backend run soak:live13` once all 13 bots are registered to capture live Discord CPU/RAM/latency telemetry.

### Realistic Minimum PC Requirements (Windows 10/11 64-bit)
- **CPU:** Quad-core x64 processor (`>= 2.4 GHz` base clock, e.g., Intel Core i5 / AMD Ryzen 5) — provides ample headroom for 13 TLS WebSockets + 13 DAVE/AEAD UDP encryption streams and optional `opusscript` DSP scaling.
- **RAM:** `4 GB` minimum (`8 GB` recommended when running alongside Discord desktop client + browser + game).
- **Network:** Broadband upload `>= 5 Mbps` stable, low jitter (12 outbound 48 kHz Opus voice streams consume roughly `~600–960 kbps` outbound UDP bandwidth plus Gateway heartbeats).
- **Storage:** `500 MB` free SSD space for Node dependencies and SQLite WAL logs.

---

## 5. Backup & Restore

All persistent state lives in `backend/data/`:
- `backend/data/shotcaller.sqlite` (bots, editable Display Names, profiles, role mappings, users, logs, encrypted token ciphertexts)
- `backend/data/.master.key` (AES-256-GCM master encryption key — **required to decrypt saved bot/OAuth tokens**)
- `backend/data/.session.secret` (HMAC session signing key)

### Backup
1. Run `stop.bat` so SQLite WAL journals flush cleanly.
2. Copy `backend\data\shotcaller.sqlite`, `backend\data\.master.key`, `backend\data\.session.secret`, and `.env` to a secure encrypted backup location.

### Restore
1. Stop running services (`stop.bat`).
2. Restore `shotcaller.sqlite`, `.master.key`, `.session.secret`, and `.env` into `backend\data\` and the project root.
3. Run `npm --prefix backend run db:init` and `start.bat`.

---

## 6. Troubleshooting

| Symptom | Likely Cause & Fix |
| :--- | :--- |
| **Bots fail with `4004 Authentication failed`** | Invalid or regenerated Bot Token. Re-enter the official Bot Token in **Bot Management → Token**; the Bot Manager halts retries automatically on `4004` to avoid IP bans. |
| **Bots fail with `4014 Disallowed intents`** | Privileged intent enabled in code without Developer Portal toggle. Standard `Guilds` + `GuildVoiceStates` require no privileged intents. |
| **Voice connection stuck in `Connecting` / timeout** | Windows Defender Firewall or a VPN/proxy is blocking outbound UDP voice ports. Allow `node.exe` through Windows Firewall for Private networks. |
| **Garbled / missing received audio** | Ensure `selfDeaf: false` on Shotcaller Bot (handled automatically), `@snazzah/davey` is installed, and the speaker's Discord User ID matches an authorized Shotcaller in **Users / Settings**. |
| **`429 Too Many Requests` on Discord Username change** | Discord restricts `PATCH /users/@me` username changes to ~2/hour. Use dashboard **Edit Name** (unlimited, persisted in SQLite) or update in the Discord Developer Portal. |
| **Frontend port `5173` or Backend port `3001` already in use** | Run `stop.bat` or change `PORT` / `FRONTEND_PORT` in `.env`. |
