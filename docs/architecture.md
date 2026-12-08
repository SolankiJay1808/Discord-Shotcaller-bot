# Discord Shotcaller Voice Relay — Technical Architecture (Phase 0)

> **Target Platform:** Windows 10/11 (`x64`) Localhost Application  
> **Runtime:** Node.js `v26.14.0` (TypeScript end-to-end across backend and frontend)  
> **Bot Topology:** 1 Official Shotcaller Listener Bot + 12 Official Speaker Bots (13 independent Discord bot applications & tokens)  
> **Audio Policy:** Real-time in-memory relay only — **zero audio recording or disk persistence**

---

## 1. Why 13 Independent Bot Accounts Are Required

Discord enforces a strict platform rule: **a single bot account can maintain at most one active Voice Connection per guild (server) at any time.** Sending a Voice State Update (`Opcode 4`) for a second channel in the same guild moves the bot out of the first channel.

Therefore, simultaneously capturing audio from a Shotcaller source channel and broadcasting to up to 12 independent destination voice channels in the same guild (or across guilds) requires:
- **1 Shotcaller Listener Bot (`slot 0`)**: Joins the source voice channel with `selfDeaf: false`, `selfMute: true`.
- **12 Speaker Bots (`slots 1..12`)**: Each joins its assigned destination voice channel with `selfDeaf: true`, `selfMute: false`.

All 13 bots MUST be official Discord bot applications created in the Discord Developer Portal. User tokens, self-bots, and user-account automation are strictly prohibited.

---

## 2. Audio-Flow & System Architecture Diagram

```mermaid
flowchart LR
    SC["Authorized Shotcaller<br/>(Discord User)"] -->|"Opus + DAVE E2EE + AEAD"| DVC["Source Voice Channel<br/>(Discord Guild)"]
    DVC -->|"UDP Voice Packets"| LB["Shotcaller Listener Bot<br/>(Official Bot #0, selfDeaf: false)"]

    subgraph Localhost["Windows Localhost Backend (Node.js + TypeScript)"]
        direction TB
        LB -->|"1. AEAD Decrypt (sodium/crypto)<br/>2. DAVE MLS Decrypt (@snazzah/davey)"| VR["VoiceReceiver<br/>(Allowlist: AUTHORIZED_USER_ID only)"]
        VR -->|"Raw Decrypted Opus Frames<br/>(20ms, 48kHz Stereo)"| RE["Central Audio Relay Engine<br/>(In-Memory Fan-Out, No Disk Write)"]

        RE -->|"Primary: Zero-Decode Opus Passthrough"| S1["Speaker Bot #1"]
        RE -->|"Primary: Zero-Decode Opus Passthrough"| S2["Speaker Bot #2"]
        RE -->|"..."| SN["Speaker Bots #3..#11"]
        RE -->|"Optional DSP Path if vol != 100%"| S12["Speaker Bot #12"]

        BM["Bot Manager<br/>(Staggered Startup, Reconnects, Health)"] <--> LB
        BM <--> S1
        BM <--> S12

        SQL[("SQLite (node:sqlite)<br/>Display Names, Settings,<br/>Encrypted Tokens, RBAC, Logs")] <--> API["REST API + WebSocket Gateway<br/>(Auth + RBAC Enforced)"]
        API <--> BM
        API <--> RE
    end

    S1 -->|"DAVE Encrypt + AEAD"| VC1["Dest Voice Channel #1"]
    S2 -->|"DAVE Encrypt + AEAD"| VC2["Dest Voice Channel #2"]
    SN -->|"DAVE Encrypt + AEAD"| VCN["Dest Voice Channels #3..#11"]
    S12 -->|"DAVE Encrypt + AEAD"| VC12["Dest Voice Channel #12"]

    UI["Localhost Browser Dashboard<br/>(React + TypeScript + Vite)"] <-->|"HTTPS/HTTP + WSS/WS<br/>(Session Cookie, No Secrets)"| API
```

---

## 3. Core Component Responsibilities

### 3.1 Bot Manager
- **Registry & Lifecycle**: Owns the 13 bot worker slots (`1 Shotcaller` + `12 Speaker`). Reads encrypted bot tokens and assignments from SQLite on demand; decrypts tokens strictly inside backend memory.
- **Staggered Gateway Login**: Starts Discord Gateway clients sequentially with a jittered delay (e.g., 500–800 ms between `IDENTIFY` calls) to avoid concurrent WebSocket handshake bursts from a single localhost IP.
- **Voice State Machine**: Tracks each bot's `VoiceConnectionStatus` (`Signalling`, `Connecting`, `Ready`, `Disconnected`, `Destroyed`) and surfaces live transitions to the UI via WebSocket.
- **Fault Isolation & Recovery**: Each bot connection is isolated behind try/catch boundaries and an exponential-backoff reconnect loop (`5s` transition grace window -> `connection.rejoin()` -> clean recreate). One Speaker Bot failing (missing permissions, channel deleted, invalid token) must never interrupt the Listener Bot or the other 11 Speaker Bots.
- **Identity Separation**: Maintains the editable local dashboard `displayName` in SQLite completely separate from Discord's account `username` and `userId`.

### 3.2 Central Audio Relay Engine
- **Strict Speaker Authorization**: Subscribes only to the active authorized Shotcaller Discord User ID (`speaking.on('start', userId)`). Any other user speaking in the source channel is ignored and never subscribed.
- **Primary Forwarding Path — Opus Passthrough**:
  - Captures raw Opus packets (`Buffer`) emitted by `@discordjs/voice`'s `AudioReceiveStream` after AEAD + DAVE decryption.
  - Fans out the raw Opus packet directly to all active, unmuted Speaker Bot `VoiceConnection`s via `playOpusPacket(opusPacket)`, managing `setSpeaking(true/false)` and dispatching 5 standard Opus silence frames (`0xF8 0xFF 0xFE`) when the utterance ends (`AfterSilence`).
  - Avoids FFmpeg and avoids PCM decode/re-encode overhead, minimizing latency and CPU usage.
- **Fallback / DSP Path — Decode & Re-encode**:
  - Engaged only if a Speaker Bot requires independent software volume scaling (`volume !== 100%`) or if a raw Opus passthrough stream experiences codec/frame incompatibility in live testing.
  - Decodes incoming Opus once to 48 kHz stereo PCM (`opusscript` or native Opus), applies per-tier gain scaling in memory, and re-encodes to Opus before per-connection DAVE/AEAD encryption.
- **Zero Persistence**: Audio frames exist solely as transient `Buffer`s in RAM and are never written to disk, SQLite, or log files.

### 3.3 Authentication & Secret Management
- **Localhost Session Auth**: Backend issues `HttpOnly`, `SameSite=Lax` session cookies signed with an HMAC-SHA256 session secret stored only on the backend (`.env` / OS environment).
- **Discord OAuth2 (When Enabled)**: Authorization Code grant handled exclusively by the backend. `DISCORD_CLIENT_SECRET`, `SESSION_SECRET`, `MASTER_ENCRYPTION_KEY`, and all 13 `BOT_TOKEN`s never leave the backend process and are never serialized into REST JSON or WebSocket frames.
- **At-Rest Token Protection**: Bot tokens stored in SQLite are encrypted with AES-256-GCM using the backend master key; REST endpoints expose only `hasToken: boolean` and a non-reversible masked suffix/fingerprint if needed.

### 3.4 Role Authorization (RBAC)
Every protected REST endpoint and WebSocket action enforces backend authorization middleware before executing any logic:

| Role | Scope & Permissions |
| :--- | :--- |
| `SUPER_ADMIN` | Full control: bot tokens/credentials, user & role management, Shotcaller allowlist, Display Name edits, bot lifecycle, relay control, channel assignments, settings, activity logs. |
| `OPERATOR` | Operational control (when explicitly granted): start/stop/restart bots, start/stop relay, global/per-bot mute, channel assignments, Display Name edits (if granted `canEditBotNames`), view logs. Cannot view/rotate secrets or manage Super Admin accounts. |
| `VIEWER` | Read-only dashboard telemetry: view Overview, bot status, channel mapping, and activity logs. Cannot trigger mutations over REST or WebSocket. |

### 3.5 SQLite Persistence Layer
Backed by Node.js v26 built-in `node:sqlite` (`Database`, synchronous WAL mode, avoiding C++ `node-gyp` build failures on bleeding-edge Node versions):
- `bots`: `id`, `slot_index` (`0` = Shotcaller, `1..12` = Speaker), `role`, `display_name`, `discord_username`, `discord_user_id`, `token_ciphertext`, `assigned_guild_id`, `assigned_guild_name`, `assigned_channel_id`, `assigned_channel_name`, `volume`, `is_muted`, `last_connected_at`, `updated_at`.
- `users`: `id`, `username`, `password_hash`, `discord_user_id`, `role`, `can_edit_bot_names`, `is_shotcaller_authorized`, `created_at`.
- `channels`: cached/configured source and destination guild/channel metadata.
- `settings`: persistent key-value JSON (`relay_mode`, `auto_reconnect`, `global_mute`, `active_source_channel_id`, `active_shotcaller_user_id`, `demo_mode`).
- `activity_logs`: structured audit trail (`id`, `timestamp`, `actor_user_id`, `actor_name`, `action`, `target`, `status`, `message`, `is_demo`).
- `sessions`: server-side session revocation & expiration tracking.

### 3.6 REST API & Realtime WebSocket Responsibilities
- **REST API (`/api/*`)**:
  - `GET /api/health` — Public health, runtime version, DB status, demo/live mode indicator.
  - `POST /api/auth/login`, `POST /api/auth/logout`, `GET /api/auth/me` — Session lifecycle and current user permissions.
  - `GET /api/bots`, `GET /api/bots/:id`, `PATCH /api/bots/:id/display-name`, `PATCH /api/bots/:id/config`, `POST /api/bots/:id/action` (`start|stop|restart|mute|unmute`), `POST /api/bots/bulk` (`start-all|stop-all|restart-all|reconnect-failed`).
  - `GET /api/relay/status`, `POST /api/relay/start`, `POST /api/relay/stop`, `POST /api/relay/global-mute`.
  - `GET /api/channels`, `PUT /api/channels/assignments`.
  - `GET /api/users`, `POST /api/users`, `PATCH /api/users/:id`, `DELETE /api/users/:id`.
  - `GET /api/logs` — Paginated/filtered activity logs.
  - `GET /api/settings`, `PATCH /api/settings`.
- **WebSocket Gateway (`/ws`)**:
  - Authenticates session cookie on HTTP upgrade and validates role permissions on every inbound action frame.
  - Pushes real-time events: `bot:state`, `bot:renamed`, `relay:state`, `telemetry:frame_stats`, `log:created`, `settings:updated`.

---

## 4. Scalable Model for 12 Independent Output Connections

1. **Packet Math**: Discord voice runs at 20 ms per Opus frame = **50 packets/sec** per speaking stream.
   - Inbound: 1 stream × 50 pps = **50 pps** (1 AEAD decrypt + 1 DAVE decrypt per frame).
   - Outbound (12 Speaker Bots): 12 streams × 50 pps = **600 pps** (12 DAVE encrypts + 12 AEAD encrypts + 12 UDP `socket.send()` calls per 20 ms window).
2. **Single-Process Event Loop Viability**:
   - With Opus passthrough (zero PCM decode/encode), 600 small UDP packets/sec (~60–180 bytes each) represents low bandwidth (~500–900 kbps total outbound) and low CPU if DAVE + AEAD native bindings execute efficiently.
   - Each Speaker Bot owns its own `VoiceConnection` (own Voice WebSocket, UDP socket, AEAD secret key, and `DAVESession`), while sharing a single immutable Opus payload `Buffer` reference from the Relay Engine.
3. **Scaling Escape Hatch (If CPU Contention Appears in Live 12-Bot Testing)**:
   - Because each `DAVESession` and UDP socket is independent per bot, the 12 Speaker Bots can be partitioned across `N` Node.js `worker_threads` (e.g., 3–4 Speaker Bots per worker) fed via `SharedArrayBuffer` or zero-copy `MessagePort` `ArrayBuffer` transfers if single-thread event loop latency ever exceeds ~5 ms p99.
4. **Honesty Constraint**: Per Phase 0 rules, 12-way live relay performance and audio quality remain **hypothesized/modeled** until tested against 13 real bot connections in a live Discord environment.

---

## 5. Discord Voice, Encryption, Permission & Rate-Limit Constraints

| Area | Constraint / Requirement | Impact on Architecture |
| :--- | :--- | :--- |
| **DAVE E2EE Protocol** | Mandatory on standard Discord voice channels (Stage channels currently exempt). Uses MLS group key ratcheting (Voice Gateway Opcodes 23, 25, 29, 30). | Must include `@snazzah/davey` (`libdave` bindings) and `daveEncryption: true`. Epoch changes when users join/leave can cause brief 1–2 packet decryption hiccups. |
| **Transport Encryption** | Legacy `xsalsa20_poly1305*` modes deprecated; Discord uses AEAD (`aead_aes256_gcm_rtpsize`, `aead_xchacha20_poly1305_rtpsize`). | Requires Node `crypto` (AES-256-GCM) and `sodium-native` (XChaCha20-Poly1305) with `@discordjs/voice` v0.19+. |
| **Voice Receive Rules** | Bot must set `selfDeaf: false` and enable `GatewayIntentBits.GuildVoiceStates`. | Listener Bot joins un-deafened and server/self-muted (`selfMute: true`). |
| **Bot Permissions** | Listener needs `ViewChannel`, `Connect`. Speakers need `ViewChannel`, `Connect`, `Speak`, `UseVAD` (`Priority Speaker` optional). | Bot Manager validates guild/channel permissions before `joinVoiceChannel()` and surfaces clear missing-permission errors. |
| **Rate Limits & IP Bans** | 10,000 invalid requests (`401`/`403`/`429`) in 10 min from one IP triggers ~1h Cloudflare IP block across **all 13 bots**. Gateway `IDENTIFY` limited to 1,000/24h per token; REST 50 req/s per token. | Staggered login queue, strict `Retry-After` backoff, no blind retry loops on `401`/`403` invalid tokens. |
| **Discord Username Changes** | Changing a Discord bot's actual `username` via `PATCH /users/@me` (`client.user.setUsername()`) is heavily rate-limited (typically 2 requests/hour) and affects the global bot identity across all servers. | Local dashboard `Display Name` is stored in SQLite for instant, unlimited renaming. Any actual Discord username change is isolated as an explicit optional action or deferred to the Discord Developer Portal. |

---

## 6. Package Versions & Compatibility Matrix (Windows x64, Node v26.14.0)

*Exact verified package versions will be recorded in `docs/feasibility-report.md` upon completion of the prototype installation and verification script.*

Key compatibility considerations on **Node.js `v26.14.0` (Windows x64)**:
- **`better-sqlite3` vs `node:sqlite`**: Bleeding-edge Node v26 frequently lacks prebuilt `.node` binaries for third-party C++ addons like `better-sqlite3` or `@discordjs/opus`, triggering `node-gyp` compilation failures. Using Node's built-in **`node:sqlite`** (`Database` class, Stability 1.2 RC in Node 26) eliminates SQLite native addon compilation risk completely.
- **`@snazzah/davey`**: NAPI-RS native binding for Discord's `libdave`. Prebuilt binaries use N-API (ABI-stable across Node versions), making it resilient on Node 26.
- **`sodium-native`**: Provides AEAD XChaCha20-Poly1305; fallback is Node's built-in `crypto` AES-256-GCM (`aead_aes256_gcm_rtpsize`).
- **`opusscript` vs `@discordjs/opus`**: `@discordjs/opus` relies on C++ `node-gyp` compilation; `opusscript` (WASM/asm.js) works cross-platform with zero C++ compilation and serves as a reliable fallback if decode/re-encode is needed, while primary **Opus passthrough** needs neither for forwarding raw frames.
- **FFmpeg**: Not currently installed on PATH (`ffmpeg` check failed), which makes zero-decode **Opus passthrough** especially valuable on Windows localhost setups.

---

## 7. Known Technical Risks

1. **Multi-Packet / DAVE Epoch Drops**: During rapid channel join/leave events, MLS epoch transitions can drop a frame or emit `DecryptionFailed`. Mitigation: catch decrypt/stream errors without tearing down the `VoiceReceiver` subscription.
2. **Jitter Buffer & Clock Drift on `playOpusPacket`**: Raw forwarding relies on Discord's inbound 20 ms arrival cadence. Network jitter on the inbound link propagates to outbound `playOpusPacket` calls unless smoothed by a small (e.g., 20–40 ms) jitter buffer or `AudioPlayer` pacing.
3. **13-Bot Startup Burst / IP Ban Risk**: Starting 13 bots with misconfigured tokens in a tight loop could exhaust invalid-request quotas. Mitigation: circuit-breaker on `401 Unauthorized` (mark token invalid immediately, do not auto-retry).
4. **Windows UDP Firewall / Antivirus Interference**: Windows Defender Firewall or VPNs (e.g., WARP/WireGuard) can block or throttle 13 concurrent outbound UDP voice sockets.

---

## 8. Phased Test Plan

- **Phase 0 (Current)**:
  - Verify Windows Node v26.14.0 native addon loading (`@snazzah/davey`, `sodium-native`, `opusscript`, `@discordjs/voice`, `node:sqlite`).
  - Run `prototype/src/prototype.ts` with 2 real official bots (1 Listener, 1 Speaker), 1 authorized user, verifying Opus passthrough vs `StreamType.Opus` `AudioPlayer` vs decode/re-encode fallback, latency, reconnects, and cleanup.
- **Phase 1**: Dashboard foundation, SQLite persistence, RBAC/auth boundaries, API contracts, 13 bot cards + editable Display Names, Demo Mode clearly labeled.
- **Phase 2+**: Real Bot Manager integration (staggered 13-bot login), live channel discovery, 1-to-1 -> 1-to-4 -> 1-to-12 incremental stress testing with latency, CPU, packet loss, and memory measurements.
