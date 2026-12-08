import { monitorEventLoopDelay } from 'node:perf_hooks';
import { Router } from 'express';
import type { AppDatabase } from '../db/sqlite.js';

const loopMonitor = monitorEventLoopDelay({ resolution: 20 });
loopMonitor.enable();

export function createHealthRouter(db: AppDatabase): Router {
  const router = Router();

  router.get('/', (_req, res) => {
    try {
      const row = db.db.prepare('SELECT 1 AS ok').get() as { ok: number } | undefined;
      const settings = db.getSettings();
      const bots = db.listBots();
      const configuredTokens = bots.filter((b) => b.hasToken).length;
      const onlineBots = bots.filter(
        (b) => b.connectionState === 'online' || b.connectionState === 'voice_ready',
      ).length;

      res.json({
        ok: row?.ok === 1,
        service: 'discord-shotcaller-relay-backend',
        phase: 6,
        nodeVersion: process.version,
        sqliteConnected: row?.ok === 1,
        demoMode: settings.demoMode && configuredTokens === 0,
        liveDiscordGatewayEnabled: true,
        configuredBots: configuredTokens,
        onlineBots,
        eventLoopDelayMs: {
          p50: Number((loopMonitor.percentile(50) / 1_000_000).toFixed(2)),
          p99: Number((loopMonitor.percentile(99) / 1_000_000).toFixed(2)),
        },
        rssMb: Number((process.memoryUsage().rss / 1024 / 1024).toFixed(1)),
        timestamp: new Date().toISOString(),
      });
    } catch (err) {
      res.status(500).json({
        ok: false,
        error: 'HEALTH_CHECK_FAILED',
        message: err instanceof Error ? err.message : 'Database health check failed',
      });
    }
  });

  return router;
}
