/**
 * Live 13-Bot / 12-Output Discord Soak & Stress Test Runner
 * Requires all 13 official Discord bot tokens and valid guild/channel assignments
 * saved in SQLite via the dashboard before executing.
 */
import { monitorEventLoopDelay } from 'node:perf_hooks';
import { BotManager } from '../botManager/BotManager.js';
import { config } from '../config.js';
import { AppDatabase } from '../db/sqlite.js';
import { VoiceRelayEngine } from '../voice/VoiceRelayEngine.js';

const durationSeconds = Number(process.env.SOAK_SECONDS ?? '60') || 60;

async function main(): Promise<void> {
  const db = new AppDatabase(config.dbPath);
  const noopGateway = {
    broadcast: () => {},
    notifyOperators: () => ({
      id: 'cli',
      timestamp: new Date().toISOString(),
      kind: 'info' as const,
      severity: 'info' as const,
      title: '',
      message: '',
    }),
    close: () => {},
  } as unknown as import('../ws/gateway.js').RealtimeGateway;

  const botManager = new BotManager(db, noopGateway);
  const relay = new VoiceRelayEngine(db, noopGateway, botManager);
  const loopDelay = monitorEventLoopDelay({ resolution: 20 });
  loopDelay.enable();

  const bots = db.listBots();
  const configured = bots.filter((b) => b.hasToken);
  if (configured.length < 13) {
    console.error(
      `[Live Soak] Only ${configured.length}/13 bots have registered official Discord tokens in ${config.dbPath}. Register all 13 bots before running the 13-bot live soak test.`,
    );
    db.close();
    process.exit(1);
  }

  console.log(`[Live Soak] Starting all 13 bots and running ${durationSeconds}s soak test...`);
  const bulk = await botManager.runBulk('start-all', { id: null, username: 'soak-cli' });
  console.log(`[Live Soak] Bot login results: ${bulk.succeeded}/${bulk.total} online, ${bulk.failed} failed`);

  const startRes = await relay.startRelay({ id: null, username: 'soak-cli' });
  console.log(`[Live Soak] Relay start: ok=${startRes.ok}, outputs=${startRes.relay.activeOutputs}/12`);

  const cpuStart = process.cpuUsage();
  const startWall = Date.now();
  await new Promise((r) => setTimeout(r, durationSeconds * 1000));
  const cpuDelta = process.cpuUsage(cpuStart);
  const wallMs = Date.now() - startWall;

  const finalStatus = relay.getStatus();
  console.log('\n=== Live 13-Bot Soak Results ===');
  console.log(JSON.stringify({
    wallMs,
    cpuUserMs: Number((cpuDelta.user / 1000).toFixed(1)),
    cpuSystemMs: Number((cpuDelta.system / 1000).toFixed(1)),
    eventLoopP50Ms: Number((loopDelay.percentile(50) / 1_000_000).toFixed(2)),
    eventLoopP99Ms: Number((loopDelay.percentile(99) / 1_000_000).toFixed(2)),
    activeOutputs: finalStatus.activeOutputs,
    telemetry: finalStatus.telemetry,
  }, null, 2));

  await relay.stopRelay({ id: null, username: 'soak-cli' });
  await botManager.shutdownAll();
  db.close();
}

void main();
