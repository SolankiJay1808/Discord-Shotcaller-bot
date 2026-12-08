import cookieParser from 'cookie-parser';
import express from 'express';
import { existsSync } from 'node:fs';
import { createServer, type Server as HttpServer } from 'node:http';
import { join } from 'node:path';
import { BotManager, type BotManagerOptions } from './botManager/BotManager.js';
import { config } from './config.js';
import { AppDatabase } from './db/sqlite.js';
import { createAuthRouter } from './routes/auth.js';
import { createBotsRouter } from './routes/bots.js';
import { createChannelsRouter } from './routes/channels.js';
import { createDiscordRolesRouter } from './routes/discordRoles.js';
import { createHealthRouter } from './routes/health.js';
import { createProfilesRouter } from './routes/profiles.js';
import { createRelayRouter } from './routes/relay.js';
import { createLogsRouter, createSettingsRouter } from './routes/settings.js';
import { createUsersRouter } from './routes/users.js';
import { VoiceRelayEngine, type VoiceRelayEngineOptions } from './voice/VoiceRelayEngine.js';
import { RealtimeGateway } from './ws/gateway.js';

export interface AppServerHandle {
  app: express.Express;
  httpServer: HttpServer;
  db: AppDatabase;
  gateway: RealtimeGateway;
  botManager: BotManager;
  voiceRelay: VoiceRelayEngine;
  close: () => Promise<void>;
}

export interface CreateAppServerOptions {
  botManager?: BotManagerOptions;
  voiceRelay?: VoiceRelayEngineOptions;
}

export function createAppServer(
  dbPath: string = config.dbPath,
  options: CreateAppServerOptions = {},
): AppServerHandle {
  const db = new AppDatabase(dbPath);
  const app = express();
  const httpServer = createServer(app);
  const gateway = new RealtimeGateway(httpServer, db);
  const botManager = new BotManager(db, gateway, options.botManager);
  const voiceRelay = new VoiceRelayEngine(db, gateway, botManager, options.voiceRelay);

  app.disable('x-powered-by');
  app.use((_req, res, next) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('X-Frame-Options', 'DENY');
    res.setHeader('Referrer-Policy', 'no-referrer');
    res.setHeader(
      'Content-Security-Policy',
      "default-src 'self'; connect-src 'self' ws://localhost:5173 ws://127.0.0.1:5173 ws://localhost:3001 ws://127.0.0.1:3001 wss://localhost:* wss://127.0.0.1:*; img-src 'self' https://cdn.discordapp.com data:; style-src 'self' 'unsafe-inline'; script-src 'self';",
    );
    next();
  });
  app.use(express.json({ limit: '256kb' }));
  app.use(cookieParser());

  // API Routes
  app.use('/api/health', createHealthRouter(db));
  app.use('/api/auth', createAuthRouter(db));
  app.use('/api/bots', createBotsRouter(db, gateway, botManager, voiceRelay));
  app.use('/api/relay', createRelayRouter(db, gateway, voiceRelay));
  app.use('/api/channels', createChannelsRouter(db, gateway, botManager));
  app.use('/api/profiles', createProfilesRouter(db, gateway, voiceRelay));
  app.use('/api/users', createUsersRouter(db, gateway));
  app.use('/api/logs', createLogsRouter(db));
  app.use('/api/settings', createSettingsRouter(db, gateway, voiceRelay, botManager));
  app.use('/api/discord', createDiscordRolesRouter(db, gateway));

  // API 404 handler
  app.use('/api', (_req, res) => {
    res.status(404).json({ error: 'NOT_FOUND', message: 'API route not found.' });
  });

  // Serve built frontend when available (single-origin localhost production mode)
  if (existsSync(config.frontendDistDir)) {
    app.use(express.static(config.frontendDistDir));
    app.get('*', (_req, res) => {
      res.sendFile(join(config.frontendDistDir, 'index.html'));
    });
  }

  const close = async (): Promise<void> => {
    try {
      await voiceRelay.stopRelay({ id: null, username: 'system' });
    } catch {
      // Continue graceful teardown even if SQLite already failed/closed
    }
    try {
      await botManager.shutdownAll();
    } catch {
      // Ignore
    }
    try {
      gateway.close();
    } catch {
      // Ignore
    }
    httpServer.closeAllConnections?.();
    await new Promise<void>((resolve) => {
      httpServer.close(() => resolve());
    });
    try {
      db.close();
    } catch {
      // Ignore already closed DB
    }
  };

  return { app, httpServer, db, gateway, botManager, voiceRelay, close };
}
