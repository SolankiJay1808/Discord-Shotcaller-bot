import * as sqlite from 'node:sqlite';
import { createRequire } from 'node:module';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { Readable } from 'node:stream';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const __dirname = dirname(fileURLToPath(import.meta.url));

function readPkgVersion(pkgName: string): string {
  const pkgPath = join(__dirname, '..', 'node_modules', ...pkgName.split('/'), 'package.json');
  const parsed = JSON.parse(readFileSync(pkgPath, 'utf8')) as { version?: string };
  return parsed.version ?? 'unknown';
}

interface CheckResult {
  name: string;
  ok: boolean;
  details: string;
}

async function runChecks(): Promise<void> {
  const results: CheckResult[] = [];

  // 1. Node & SQLite check
  try {
    const sqliteAny = sqlite as unknown as {
      Database?: typeof sqlite.DatabaseSync;
      DatabaseSync: typeof sqlite.DatabaseSync;
    };
    const DatabaseCtor = sqliteAny.Database ?? sqliteAny.DatabaseSync;
    const db = new DatabaseCtor(':memory:');
    db.exec('CREATE TABLE test (id INTEGER PRIMARY KEY, val TEXT);');
    db.prepare('INSERT INTO test (val) VALUES (?)').run('ok');
    const row = db.prepare('SELECT val FROM test').get() as { val: string } | undefined;
    db.close();
    results.push({
      name: 'node:sqlite',
      ok: row?.val === 'ok',
      details: `Loaded built-in node:sqlite (${sqliteAny.Database ? 'Database' : 'DatabaseSync'}), round-trip=${row?.val}`,
    });
  } catch (err) {
    results.push({
      name: 'node:sqlite',
      ok: false,
      details: err instanceof Error ? err.message : String(err),
    });
  }

  // 2. @snazzah/davey (DAVE E2EE MLS native binding)
  try {
    const davey = await import('@snazzah/davey');
    const pkg = require('@snazzah/davey/package.json') as { version: string };
    const session = new davey.DAVESession(1, '123456789012345678', '987654321098765432');
    const keyPkg = session.getSerializedKeyPackage();
    results.push({
      name: '@snazzah/davey',
      ok: Buffer.isBuffer(keyPkg) && keyPkg.length > 0,
      details: `v${pkg.version}, DAVESession initialized, keyPackage=${keyPkg.length} bytes`,
    });
  } catch (err) {
    results.push({
      name: '@snazzah/davey',
      ok: false,
      details: err instanceof Error ? err.message : String(err),
    });
  }

  // 3. sodium-native (AEAD / UDP voice encryption)
  try {
    const sodium = require('sodium-native') as {
      crypto_aead_xchacha20poly1305_ietf_KEYBYTES?: number;
      sodium_version_string?: () => string;
    };
    const pkg = require('sodium-native/package.json') as { version: string };
    results.push({
      name: 'sodium-native',
      ok: Boolean(sodium.crypto_aead_xchacha20poly1305_ietf_KEYBYTES),
      details: `v${pkg.version}, AEAD keybytes=${sodium.crypto_aead_xchacha20poly1305_ietf_KEYBYTES}`,
    });
  } catch (err) {
    results.push({
      name: 'sodium-native',
      ok: false,
      details: err instanceof Error ? err.message : String(err),
    });
  }

  // 4. opusscript (Opus decode/encode fallback benchmark)
  try {
    const OpusScript = require('opusscript') as new (
      samplingRate: number,
      channels: number,
      application: number,
    ) => {
      encode: (pcm: Buffer, frameSize: number) => Buffer;
      decode: (opus: Buffer) => Buffer;
      delete: () => void;
    };
    const pkg = require('opusscript/package.json') as { version: string };
    const encoder = new OpusScript(48000, 2, 2048); // VOIP
    const decoder = new OpusScript(48000, 2, 2048);
    const silencePcm = Buffer.alloc(960 * 2 * 2); // 20ms @ 48kHz stereo 16-bit
    const startNs = process.hrtime.bigint();
    const iterations = 500; // 10 seconds worth of 20ms frames
    let encodedBytes = 0;
    for (let i = 0; i < iterations; i++) {
      const encoded = encoder.encode(silencePcm, 960);
      encodedBytes += encoded.length;
      decoder.decode(encoded);
    }
    const elapsedMs = Number(process.hrtime.bigint() - startNs) / 1_000_000;
    encoder.delete();
    decoder.delete();
    results.push({
      name: 'opusscript',
      ok: encodedBytes > 0,
      details: `v${pkg.version}, 500x encode+decode cycle took ${elapsedMs.toFixed(2)}ms (${(elapsedMs / iterations).toFixed(4)}ms/frame)`,
    });
  } catch (err) {
    results.push({
      name: 'opusscript',
      ok: false,
      details: err instanceof Error ? err.message : String(err),
    });
  }

  // 5. @discordjs/voice + discord.js + AudioResource StreamType.Opus
  try {
    const voice = await import('@discordjs/voice');
    await import('discord.js');
    const voiceVersion = readPkgVersion('@discordjs/voice');
    const djsVersion = readPkgVersion('discord.js');

    const opusStream = new Readable({
      read() {
        this.push(Buffer.from([0xf8, 0xff, 0xfe]));
        this.push(null);
      },
    });
    const resource = voice.createAudioResource(opusStream, {
      inputType: voice.StreamType.Opus,
      inlineVolume: false,
    });
    const player = voice.createAudioPlayer();
    player.play(resource);
    player.stop(true);

    results.push({
      name: '@discordjs/voice & discord.js',
      ok: Boolean(resource && player),
      details: `discord.js v${djsVersion}, @discordjs/voice v${voiceVersion}, StreamType.Opus AudioResource created`,
    });
    // Also surface dependency report from @discordjs/voice
    console.log('\n--- @discordjs/voice generateDependencyReport() ---');
    console.log(voice.generateDependencyReport());
  } catch (err) {
    results.push({
      name: '@discordjs/voice & discord.js',
      ok: false,
      details: err instanceof Error ? err.message : String(err),
    });
  }

  console.log('\n--- Phase 0 Environment Verification Summary ---');
  let allOk = true;
  for (const r of results) {
    console.log(`[${r.ok ? 'PASS' : 'FAIL'}] ${r.name}: ${r.details}`);
    if (!r.ok) allOk = false;
  }

  if (!allOk) {
    process.exitCode = 1;
  }
}

void runChecks();
