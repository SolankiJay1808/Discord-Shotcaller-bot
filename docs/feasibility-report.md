# Phase 0 — Feasibility Report

**Date:** 2026-12-07  
**Workspace:** `d:\Discord Shotcaller bot`  
**Target Platform:** Windows x64 Localhost (`Node.js v26.14.0`)

---

## 1. Executive Summary & Honest Status

- **Runtime, Native Addon, DAVE E2EE, and SQLite Verification:** **PASSED (Local Verification)**
  - Node.js `v26.14.0` successfully loads `@discordjs/voice@0.19.2`, `discord.js@14.28.1`, `@snazzah/davey@0.1.12`/`0.2.0` (DAVE MLS E2EE), `sodium-native@5.2.2` (AEAD encryption), `opusscript@0.0.8` (Opus codec fallback), and built-in `node:sqlite` (`Database`) without requiring `ffmpeg` or `better-sqlite3` C++ builds.
- **Opus Passthrough Code Path Inspection:** **VERIFIED IN LIBRARY SOURCE**
  - Inspected `prototype/node_modules/@discordjs/voice/dist/index.mjs` (lines 1490–1709, 2407–2434). `VoiceConnection#playOpusPacket(opusPacket)` routes raw Opus frames through `state.networking.prepareAudioPacket()` (applying `DAVESession` E2EE encryption + AEAD RTP encryption with per-connection `sequence`, `timestamp`, `nonce`, and `ssrc`), sets speaking state (`op: 5`), and dispatches over UDP without FFmpeg or PCM transcoding.
- **Live 2-Bot Discord Voice Test & 12-Way Relay Claim:** **NOT YET EXECUTED (PENDING BOT TOKENS & CHANNEL IDS)**
  - `prototype/src/prototype.ts` compiles cleanly and is ready to execute against Discord.
  - Because no official Discord bot tokens, guild/channel IDs, or authorized user ID have been provided yet, **no live Discord voice connection or live audio flow has been tested**. Live end-to-end latency, DAVE epoch stability under live speech, and 12-way concurrent relay behavior are **not claimed as proven** until tested with real Discord accounts.

---

## 2. Development Environment Inspection

| Component | Observed Result | Notes |
| :--- | :--- | :--- |
| **OS / Arch** | Windows `win32` `x64` | Localhost environment |
| **Node.js** | `v26.14.0` | Includes built-in `node:sqlite` (`Database` + `DatabaseSync`) |
| **npm** | `11.21.3` | Package manager active (`pnpm` not installed) |
| **Python** | `3.13.4` | Available |
| **Rust (`rustc`)** | Installed (`C:\Users\Solan\.cargo\bin\rustc.exe`) | Available if NAPI-RS fallback builds are ever needed |
| **Visual Studio** | VS 2022 directory present | Not required when avoiding `node-gyp` native addons |
| **FFmpeg** | Not found on `PATH` | Reinforces using zero-decode Opus passthrough |
| **Git** | Not found on `PATH` | Local files managed directly |

---

## 3. Verified Package Versions & Local Benchmark Results

Executed `npm run typecheck` and `npm run verify-env` inside `prototype/` (`Command exited with code 0`):

| Package | Installed Version | Verification Result |
| :--- | :--- | :--- |
| `node:sqlite` | Built-in (Node `v26.14.0`) | **PASS** — `Database` class initialized in-memory table, inserted & queried `'ok'`. |
| `discord.js` | `14.28.1` | **PASS** — ESM import & TypeScript types clean. |
| `@discordjs/voice` | `0.19.2` | **PASS** — `StreamType.Opus` `AudioResource` + `AudioPlayer` created cleanly. |
| `@snazzah/davey` | `0.2.0` (top-level) / `0.1.12` (nested in `@discordjs/voice`) | **PASS** — `DAVESession` initialized and generated a `392`-byte MLS key package. |
| `sodium-native` | `5.2.2` | **PASS** — Loaded native AEAD (`crypto_aead_xchacha20poly1305_ietf_KEYBYTES = 32`). |
| `opusscript` | `0.0.8` | **PASS** — 500 encode+decode cycles (10 s of 20 ms 48 kHz stereo frames) completed in `79.39 ms` (`0.1588 ms/frame`). |
| `prism-media` | `1.3.5` | **PASS** — Detected in `@discordjs/voice` dependency report. |

### Compatibility Notes Observed
1. **TypeScript `node:sqlite` Typings**: `@types/node` currently exposes `DatabaseSync` in TypeScript declarations while Node `v26.14.0` runtime exports both `Database` and `DatabaseSync` (`DatabaseSync` is a deprecated alias). Backend persistence will use a small typed shim (`sqlite.Database ?? sqlite.DatabaseSync`) so compilation and runtime both stay clean.
2. **Nested `@snazzah/davey` Version**: `@discordjs/voice@0.19.2` resolves `@snazzah/davey@0.1.12` in its dependency tree while top-level `latest` is `0.2.0`. Both load cleanly on Windows x64 Node `v26.14.0`.
3. **Zero FFmpeg / Zero `node-gyp` Dependency Strategy**: Because `ffmpeg` is absent and bleeding-edge Node `v26.14.0` often lags third-party C++ `.node` prebuilds (`better-sqlite3`, `@discordjs/opus`), relying on `node:sqlite` + Opus passthrough + `opusscript` fallback avoids Windows C++ toolchain fragility.

---

## 4. Minimal Prototype Capabilities (`prototype/src/prototype.ts`)

The Phase 0 prototype implements:
- Two separate official `discord.js` clients (`SHOTCALLER_BOT_TOKEN` and `SPEAKER_BOT_TOKEN`) with `GatewayIntentBits.Guilds` and `GatewayIntentBits.GuildVoiceStates`.
- Source connection with `selfDeaf: false`, `selfMute: true`, `daveEncryption: true`; Destination connection with `selfDeaf: true`, `selfMute: false`, `daveEncryption: true`.
- Strict user allowlist: `receiver.speaking.on('start', userId)` subscribes **only** when `userId === AUTHORIZED_USER_ID` (`EndBehaviorType.AfterSilence`, `250 ms`), counting and ignoring all other speakers.
- Three selectable relay modes for direct empirical comparison:
  1. `opus-passthrough` (default): forwards raw decrypted Opus `Buffer`s directly via `destConn.playOpusPacket()` and sends 5 Opus silence frames (`0xF8 0xFF 0xFE`) + `setSpeaking(false)` on utterance end.
  2. `opus-player`: pipes `AudioReceiveStream` into `createAudioResource(stream, { inputType: StreamType.Opus, inlineVolume: false })` played through an `AudioPlayer`.
  3. `decode-reencode`: decodes incoming Opus to 48 kHz stereo PCM via `opusscript` and re-encodes back to Opus to benchmark fallback overhead.
- Telemetry (in-memory only, zero audio disk writes): utterance count, packets received/forwarded/dropped, ignored speaker count, processing latency (`us`), inter-packet arrival delta (`ms`), reconnect attempts/successes, and RSS memory (`MB`).
- Reconnect & cleanup: handles `VoiceConnectionStatus.Disconnected` (`entersState` 5 s recovery -> `rejoin()`) and destroys connections/clients cleanly on `SIGINT`/`SIGTERM` or `TEST_DURATION_SECONDS`.

---

## 5. How to Run the Live Prototype When Test Credentials Are Ready

```powershell
cd "d:\Discord Shotcaller bot\prototype"
Copy-Item .env.example .env
# Populate SHOTCALLER_BOT_TOKEN, SPEAKER_BOT_TOKEN, SOURCE_GUILD_ID,
# SOURCE_CHANNEL_ID, DEST_GUILD_ID, DEST_CHANNEL_ID, AUTHORIZED_USER_ID
npm run prototype
```

---

## 6. Remaining Phase 0 Verification Required

- [ ] Run `prototype/src/prototype.ts` against 2 live official Discord bots (`opus-passthrough`, `opus-player`, and `decode-reencode` modes) with a live authorized speaker.
- [ ] Record measured end-to-end perceived audio quality, DAVE handshake stability during user join/leave, actual packet jitter, and disconnect/rejoin recovery timing.
- [ ] Later in integration phases, incrementally benchmark 1->1, 1->4, and 1->12 concurrent Speaker Bot audio flows before claiming 12-way relay readiness.
